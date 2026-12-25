import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { Platform, type View, type ViewStyle } from 'react-native'
import type Animated from 'react-native-reanimated'
import {
  type AnimatedRef,
  cancelAnimation,
  measure,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

import { useTheme } from '../theme/ThemeContext'
import { SIZE } from './easedSize'
import { fromFirstFrame } from './fromFirstFrame'
import { useHeaderSlot } from './headerSlot'
import { HeldBox, type HeldTurn, useHeldTurn } from './HeldBox'
import { MovedView } from './MovedView'
import { landing } from './presenceMotion'
import { columnSpace, useScreenBottom } from './Screen'
import { useMotionPreference } from './useMotionPreference'

type Node = React.ComponentRef<typeof View>
type Scroller = AnimatedRef<Animated.ScrollView>

/** A laid out view, as a browser and React Native both answer for one. */
interface Measured {
  getBoundingClientRect: () => { top: number; height: number }
}

/**
 * The page's scroll view, as far as this needs it; `scrollTop` and the
 * listeners are the browser's. Named here because this file is in the phone's
 * program too, which has no DOM.
 */
interface PageNode extends Measured {
  getInnerViewRef?: () => unknown
  scrollTop: number
  addEventListener: (
    name: string,
    listener: () => void,
    options: { passive: boolean }
  ) => void
  removeEventListener: (name: string, listener: () => void) => void
}

type Observer = new (call: () => void) => {
  observe: (node: unknown) => void
  disconnect: () => void
}

/** The page is not being moved. */
const STILL = -1

/**
 * How many frames a phone is sent the page's last place for, at the most: the
 * page is as long as that only once its last layout is on the screen.
 */
const LANDING = 30

/** Holds the page where it was moved to, then lets go of it. */
function land(
  scroll: Scroller,
  at: SharedValue<number>,
  offset: SharedValue<number>,
  to: number,
  frames: number
): void {
  'worklet'
  // Let go of, or on its way elsewhere, meanwhile.
  if (at.value !== to) return
  scrollTo(scroll, 0, to, false)
  if (frames === 0 || Math.abs(offset.value - to) < 1) at.value = STILL
  else
    requestAnimationFrame(() => {
      land(scroll, at, offset, to, frames - 1)
    })
}

const rectOf = (node: unknown): { top: number; height: number } =>
  (node as Measured).getBoundingClientRect()

export interface OpensInView {
  /** For the screen's `scrollRef`. */
  scroll: Scroller
  /** For the screen's `onScrollBeginDrag`: a finger on the page keeps it. */
  handleScrollBeginDrag: () => void
  /**
   * For what holds the whole page (`OpensInViewPage`): on the phones,
   * with Reduce Motion on, the page fades out where it was and in where it is
   * moved to, as what moves on it does (`useMovedTransition`).
   */
  style: ViewStyle | undefined
  /** The `ref` of the view that opens as `name`. */
  view: (name: string) => (node: Node | null) => void
  /** The `ref` of the failure that comes above them. */
  failure: React.RefObject<Node | null>
  /** Moves the page so that the view just opened as `name` is in view. */
  show: (name: string) => void
  /**
   * Moves the page so that the failure that has just come is in view, and as
   * much of the open view below it as there is room for.
   */
  showFailure: () => void
  /** Leaves the page where it is, however far it has come. */
  letGo: () => void
  /**
   * For the `HeldBox` around a phone's page (`OpensInViewPage`): takes the
   * page out of sight and back if its new height moves it.
   */
  below: HeldTurn
}

/**
 * Brings what opens at the end of a page into view: views of which one is
 * open at a time, each in a `Reveal`, with nothing after them. The page moves
 * only as far as shows the whole view clear of the tab bar, or as far as
 * shows its top if there is no room for all of it, and not at all if it is in
 * view already. A failure that comes above the open view, pushing it down,
 * takes the page with it too. The page moves as the `Reveal` grows, by the
 * same clock and curve. With Reduce Motion on nothing slides: the page fades
 * out where it was and in where it goes, as `MovedView` does for a page the
 * browser scrolls.
 *
 * `OpenedInView`, drawn after the views, says when.
 */
export function useOpensInView(): OpensInView {
  const web = Platform.OS === 'web'
  const scroll = useAnimatedRef<Animated.ScrollView>()
  const offset = useScrollOffset(web ? null : scroll)
  /** Where the page is on its way, in this frame. */
  const at = useSharedValue(STILL)
  const reduced = useMotionPreference(true)
  const { fade, below: whole } = useHeldTurn(() => false)
  const style = useAnimatedStyle(() => ({ opacity: fade.value }))
  const { headerHeight } = useHeaderSlot()
  const top = headerHeight + columnSpace(useTheme())
  const bottom = useScreenBottom()
  const views = useRef(new Map<string, Node>())
  const failure = useRef<Node>(null)
  const unwatch = useRef<(() => void) | undefined>(undefined)

  useAnimatedReaction(
    () => at.value,
    to => {
      if (to !== STILL) scrollTo(scroll, 0, to, false)
    }
  )

  const letGo = useCallback((): void => {
    unwatch.current?.()
    unwatch.current = undefined
    cancelAnimation(at)
    at.value = STILL
  }, [at])
  useEffect(() => () => unwatch.current?.(), [])

  const view = useCallback(
    (name: string) => (node: Node | null) => {
      if (node == null) views.current.delete(name)
      else views.current.set(name, node)
    },
    []
  )

  /** Moves the page to `to`, or to its end if that comes first. */
  const move = useCallback(
    (page: PageNode, to: number): void => {
      if (reduced && web) {
        // In the commit that drew it, before `MovedView` reads where the page
        // now stands.
        scrollTo(scroll, 0, to, false)
        return
      }
      if (reduced) {
        fade.value = 0
        fade.value = landing()
        at.value = to
        scheduleOnUI(() => {
          'worklet'
          // `at` moves the page a frame after it is set.
          requestAnimationFrame(() => {
            land(scroll, at, offset, to, LANDING)
          })
        })
        return
      }
      at.value = web ? page.scrollTop : offset.value
      at.value = fromFirstFrame(
        withTiming(to, SIZE, done => {
          if (done === true) land(scroll, at, offset, to, LANDING)
        })
      )
      const { ResizeObserver } = globalThis as { ResizeObserver?: Observer }
      if (!web || ResizeObserver == null) return
      // The page is only as long as what has opened so far: it is moved again
      // once this frame's growth is laid out, before the frame is painted.
      const watch = new ResizeObserver(() => {
        if (at.value !== STILL) scrollTo(scroll, 0, at.value, false)
      })
      watch.observe(page.getInnerViewRef?.())
      page.addEventListener('wheel', letGo, { passive: true })
      page.addEventListener('touchmove', letGo, { passive: true })
      unwatch.current = () => {
        watch.disconnect()
        page.removeEventListener('wheel', letGo)
        page.removeEventListener('touchmove', letGo)
      }
    },
    [at, fade, letGo, offset, reduced, scroll, web]
  )

  /** The page, where it stands, and how to read a view's place on it. */
  const read = useCallback(():
    | { page: PageNode; from: number; topOf: (node: Node) => number }
    | undefined => {
    const page = scroll.current as unknown as PageNode | null
    const content = page?.getInnerViewRef?.()
    if (page == null || content == null) return undefined
    return {
      page,
      from: web ? page.scrollTop : offset.value,
      topOf: node => rectOf(node).top - rectOf(content).top
    }
  }, [offset, scroll, web])

  const show = useCallback(
    (name: string): void => {
      letGo()
      const now = read()
      const opened = views.current.get(name)
      if (now == null || opened == null) return
      const { height } = rectOf(opened)
      // Not laid out.
      if (height === 0) return
      // It ends where the first of them stands, one that is closing included:
      // each gives up its room as the next one takes it.
      const place = Math.min(...[...views.current.values()].map(now.topOf))
      const to = Math.min(
        place + height + bottom - rectOf(now.page).height,
        place - top
      )
      if (to - now.from >= 1) move(now.page, to)
    },
    [bottom, letGo, move, read, top]
  )

  const showFailure = useCallback((): void => {
    letGo()
    const now = read()
    if (now == null || failure.current == null) return
    if (rectOf(failure.current).height === 0) return
    // The open view is the page's last, so the page's end shows all of it.
    const to = now.topOf(failure.current) - top
    if (Math.abs(to - now.from) >= 1) move(now.page, to)
  }, [letGo, move, read, top])

  const below = useMemo(() => {
    const { hold, land: fall } = whole
    return {
      hold,
      land: (height: number) => {
        'worklet'
        const page = measure(scroll)
        if (page == null) return
        // Where its end then is, and a page past it is moved to.
        const end = Math.max(0, top + height + bottom - page.height)
        if (offset.value - end >= 1) fall(height)
      }
    }
  }, [bottom, offset, scroll, top, whole])

  return useMemo(
    () => ({
      scroll,
      handleScrollBeginDrag: letGo,
      letGo,
      // Drawn by an `Animated.View`, which takes it as any other style.
      style: web ? undefined : (style as ViewStyle),
      view,
      failure,
      below,
      show,
      showFailure
    }),
    [letGo, scroll, below, show, showFailure, style, view, web]
  )
}

/**
 * Shows the view that opens, `open`, and a failure that comes while it is
 * open, by its words. It draws nothing: it is a component of its own, drawn
 * after the views and inside the page's `MovedView`, since layout effects run
 * in that order, once the views are laid out and before the page is seen to
 * have moved.
 */
export function OpenedInView({
  page,
  open,
  failure = ''
}: {
  page: OpensInView
  open: string | undefined
  failure?: string
}): null {
  const latest = useRef({ page, open })
  latest.current = { page, open }
  useLayoutEffect(() => {
    if (open == null) latest.current.page.letGo()
    else latest.current.page.show(open)
  }, [open])
  useLayoutEffect(() => {
    if (failure !== '' && latest.current.open != null)
      latest.current.page.showFailure()
  }, [failure])
  return null
}

/**
 * The page these open on: a `MovedView`, `whole`. A phone's page at its end
 * moves as what is open there closes, for it is no longer as long. With Reduce
 * Motion on it is kept as long as it was until it has faded out, and fades in
 * where it then stands. A browser's is drawn in its new place at once, and
 * fades as `MovedView` does.
 */
export function OpensInViewPage({
  page,
  arrangement,
  style,
  children
}: {
  page: OpensInView
  arrangement: string
  style: ViewStyle
  children: React.ReactNode
}): React.ReactElement {
  const whole = (
    <MovedView arrangement={arrangement} whole style={[style, page.style]}>
      {children}
    </MovedView>
  )
  if (Platform.OS === 'web') return whole
  return <HeldBox below={page.below}>{whole}</HeldBox>
}
