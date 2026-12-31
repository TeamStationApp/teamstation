import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  PixelRatio,
  Platform,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useLeavingCopy } from './leavingCopy'
import { FADE_EASE, fromFirstFrame } from './presenceMotion'
import { pulledBack, scrollerOf } from './scrollAnchoring'

/** One thing drawn, under the `id` that named it. */
interface Copy {
  id: string
  /** What it draws: its host's children, as last given while it was shown. */
  node: React.ReactNode
  /** Fades in as it is first drawn, rather than standing there at once. */
  enters: boolean
  /** Until when, with `hold`, it keeps its children as first drawn. */
  heldUntil: number
  /** With `stays`, how far below its box's top it leaves. */
  leavesAt?: number
}

/** Where a box stands in the window, as last laid out. */
const topOf = (
  box: React.ComponentRef<typeof View> | null
): number | undefined =>
  (box as unknown as HTMLElement | null)?.getBoundingClientRect().top

/** What the copy around it draws. */
const CopyNode = createContext<React.ReactNode>(null)

/**
 * A copy's contents. They come by context, past the copy's own memoized view,
 * so new children are drawn in the same commit as their host (a text field
 * in here never shows a value a keystroke old) and the view around them is
 * not drawn again.
 */
function Contents(): React.ReactElement {
  return <>{useContext(CopyNode)}</>
}

/** How long a copy takes to fade in, and the shorter way out. */
export const FADE_IN_MS = 160
const FADE_OUT_MS = 120
/** A few frames more, before a fade in starts. */
const FRAMES_MS = 50

/**
 * A pixel more than a copy's width as laid out, for it to keep out of the
 * flow: the phones round that width to whole pixels, and one rounded down
 * would wrap its text. The web's needs none.
 */
const SPARE_PIXEL = Platform.OS === 'web' ? 0 : 1 / PixelRatio.get()

/**
 * Whether what comes stands at once, rather than fading in, given whether it
 * holds glass, such as a tab strip's pill. iOS never draws glass made under a
 * transparent parent, not even once that parent is opaque, so there what holds
 * some is never transparent as it comes: what it takes the place of fades out
 * over it. Everything that fades in with a strip in it asks this.
 */
export const standsAtOnce = (glass: boolean): boolean =>
  glass && Platform.OS === 'ios'

type Anchor = 'stretch' | 'start' | 'end' | 'topEnd' | 'center'

/**
 * A view's width as laid out. A browser reports it rounded: kept at that, its
 * words could wrap onto a line more or a line fewer as they leave.
 */
export function widthOf(
  view: React.ComponentRef<typeof View> | null,
  reported: number
): number {
  if (Platform.OS !== 'web' || view == null) return reported
  const exact = Number.parseFloat(
    getComputedStyle(view as unknown as HTMLElement).width
  )
  return Number.isNaN(exact) ? reported : exact
}

/**
 * One copy's view, the same one from its first draw until it has faded out:
 * in the flow while it is the one shown, then over the new copy, out of the
 * flow, as it leaves. Its opacity is its own shared value, so its fade goes
 * on from where it stands however its host moves, scrolls or draws again, and
 * a copy called back while it leaves comes back from where it had faded to.
 */
const FadingCopy = React.memo(function FadingCopy({
  copy,
  leaving,
  anchor,
  fill,
  onGone,
  onStood
}: {
  copy: Copy
  leaving: boolean
  anchor: Anchor
  fill: boolean
  onGone: (id: string) => void
  onStood?: (id: string) => void
}): React.ReactElement {
  const { id, enters } = copy
  // Until it first fades it has no style of Reanimated's, which would be
  // worked out again in every commit of the page while the copy just stands.
  const fades = useRef(enters)
  if (leaving) fades.current = true
  const opacity = useSharedValue(enters ? 0 : 1)
  const headed = useRef(enters ? 0 : 1)
  // Its width as laid out in the flow, which it keeps out of it.
  const width = useRef<number | undefined>(undefined)
  const view = useRef<React.ComponentRef<typeof View>>(null)
  useEffect(() => {
    const to = leaving ? 0 : 1
    if (headed.current === to) return
    headed.current = to
    // From the same frame as the `Reveal`s that move in this render.
    opacity.value = fromFirstFrame(
      withTiming(
        to,
        {
          duration: leaving ? FADE_OUT_MS : FADE_IN_MS,
          easing: FADE_EASE,
          // The viewer's Reduce Motion setting keeps a fade.
          reduceMotion: ReduceMotion.Never
        },
        finished => {
          if (finished !== true) return
          if (leaving) scheduleOnRN(onGone, id)
          else if (onStood != null) scheduleOnRN(onStood, id)
        }
      )
    )
  }, [leaving, opacity, onGone, onStood, id])
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const outOfReach = useLeavingCopy(leaving)
  return (
    <Animated.View
      ref={view}
      {...outOfReach}
      pointerEvents={leaving ? 'none' : undefined}
      aria-hidden={leaving ? true : undefined}
      onLayout={event => {
        if (!leaving)
          width.current =
            widthOf(view.current, event.nativeEvent.layout.width) + SPARE_PIXEL
      }}
      style={[
        fill && (leaving ? OVER_ALL : FILL),
        leaving && !fill && OVER[anchor],
        leaving && copy.leavesAt != null && { top: copy.leavesAt },
        leaving &&
          !fill &&
          anchor !== 'stretch' &&
          width.current != null && {
            width: width.current,
            ...(anchor === 'center' && { marginLeft: -width.current / 2 })
          },
        !enters && WHOLE,
        fades.current && fade
      ]}
    >
      <Contents />
    </Animated.View>
  )
})

/**
 * One thing taking another's place where it stands, without the box it sits
 * in growing while they cross: the new copy fades in in the flow while the
 * old one, drawn over it out of the flow (`position: 'absolute'`), fades out.
 * `id` names what is drawn; a new `id` starts the swap. The first draw stands
 * at once unless it `appear`s, and so on iOS does every copy that holds glass
 * or fills the box (`standsAtOnce`).
 */
export function InPlaceFade({
  id,
  from,
  appear = false,
  anchor = 'stretch',
  hold = false,
  fill = false,
  glass = false,
  stays = false,
  onStood,
  style,
  children
}: {
  id: string
  /**
   * What stood in its place, drawn by something else until now: it fades out
   * over the first copy, which fades in. Read as it is first drawn.
   */
  from?: { id: string; node: React.ReactNode }
  /** Fades in as it is first drawn too, rather than standing there at once. */
  appear?: boolean
  /**
   * Where the old copy is drawn over the new: across the box (`stretch`, for
   * text that wraps to the box), or at its leading or trailing edge at its
   * own width (`start`, for text whose box changes width; `end`, for a button
   * whose label changes length; `topEnd`, for text in a `Reveal` that eases
   * its height, whose top edge holds still), or about its middle (`center`).
   */
  anchor?: Anchor
  /**
   * Holds a new copy as first drawn through its fade in, though its host
   * draws it again meanwhile: for words and pictures with nothing in them to
   * press, whose handlers would be held back with them.
   */
  hold?: boolean
  /**
   * Its copies fill it, for a body with `flex: 1` that scrolls inside; else
   * each is as tall as what it draws. A page of its own, it may hold glass,
   * and comes as one that does.
   */
  fill?: boolean
  /**
   * There is glass in it, such as a tab strip's pill: on iOS a new copy stands
   * at once, under the old one fading out (`standsAtOnce`).
   */
  glass?: boolean
  /**
   * The old copy fades out where it stood in the window, though what is above
   * the box moves it in the same render. Not for one that `fill`s it.
   */
  stays?: boolean
  /**
   * Told, with its `id`, that a copy has faded in, which takes longer than any
   * it took the place of needs to go. Give one that does not change.
   */
  onStood?: (id: string) => void
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const now = Date.now()
  const drawn = (joins: boolean): Copy => {
    const enters = joins && !standsAtOnce(fill || glass)
    return {
      id,
      node: children,
      enters,
      heldUntil: enters && hold ? now + FADE_IN_MS + FRAMES_MS : 0
    }
  }
  // The copy shown, then those leaving over it, the last to go first.
  const [copies, setCopies] = useState<Copy[]>(() =>
    from == null
      ? [drawn(appear)]
      : [drawn(true), { ...from, enters: false, heldUntil: 0 }]
  )
  const box = useRef<React.ComponentRef<typeof View>>(null)
  // Where the box stood before the swap this render draws.
  const stood = useRef<number | undefined>(undefined)
  let shown = copies
  if (copies[0].id !== id) {
    if (stays) stood.current = topOf(box.current)
    // One still leaving comes back as it was.
    const back = copies.find(copy => copy.id === id)
    if (back != null) back.leavesAt = undefined
    shown = [back ?? drawn(true), ...copies.filter(copy => copy !== back)]
    setCopies(shown)
  }
  const current = shown[0]
  const latest = useRef(shown)
  // Ends the watch the last swap set for the page's scroll.
  const unwatch = useRef<() => void>(undefined)
  // Laid out by now, and not painted yet.
  useLayoutEffect(() => {
    latest.current = shown
    const was = stood.current
    stood.current = undefined
    if (was == null) return
    if (Platform.OS !== 'web') {
      const by = (topOf(box.current) ?? was) - was
      if (Math.abs(by) >= 0.5)
        setCopies(list =>
          list.map((copy, index) =>
            index === 0
              ? copy
              : { ...copy, leavesAt: (copy.leavesAt ?? 0) - by }
          )
        )
      return
    }
    const node = box.current as unknown as HTMLElement
    const [drawnNow, justLeft] = node.children as unknown as HTMLElement[]
    // What was put straight onto it as it left, should it be called back.
    drawnNow.style.top = ''
    drawnNow.style.paddingBottom = ''
    // The old copies stand in the page as they did, though the box in it has
    // moved by so much.
    let last = was
    const moveTo = (top: number): void => {
      const moved = top - last
      last = top
      if (Math.abs(moved) < 0.5) return
      // Straight onto the views: a render would come after the paint.
      latest.current.forEach((copy, index) => {
        if (index === 0) return
        copy.leavesAt = (copy.leavesAt ?? 0) - moved
        const view = node.children[index] as HTMLElement
        view.style.top = `${copy.leavesAt}px`
      })
    }
    // Until they do, a page at its end may be pulled back. Put back at once,
    // before `usePinnedHead` hears of a scroll nobody made.
    const pulled = pulledBack(node)
    moveTo(node.getBoundingClientRect().top - (pulled?.by ?? 0))
    pulled?.putBack()
    // The one that just left holds up the page's end again, but for the space
    // there was under it: it is given that, down to where the window ended.
    const page = scrollerOf(node)
    const short = pulledBack(node)
    if (page != null && short != null) {
      const foot = page.getBoundingClientRect().top + page.clientHeight
      const { bottom } = justLeft.getBoundingClientRect()
      justLeft.style.paddingBottom = `${foot + short.by - bottom}px`
      short.putBack()
    }
    moveTo(node.getBoundingClientRect().top)
    if (typeof ResizeObserver === 'undefined') return
    // What moves the page after this and before it is painted, as
    // `usePinnedHead` does from its observer, or as it hears of a scroll, moves
    // them too. A listener and an observer made now hear after its own.
    const settle = (): void => {
      moveTo(node.getBoundingClientRect().top)
    }
    const observer = new ResizeObserver(() => {
      unwatch.current?.()
      settle()
    })
    unwatch.current?.()
    unwatch.current = () => {
      observer.disconnect()
      page?.removeEventListener('scroll', settle)
    }
    page?.addEventListener('scroll', settle)
    observer.observe(node)
  })
  useEffect(() => () => unwatch.current?.(), [])
  const gone = useCallback((left: string) => {
    setCopies(list =>
      list.filter((copy, index) => index === 0 || copy.id !== left)
    )
  }, [])
  // The copy shown draws the children given now; one leaving, its last.
  if (now >= current.heldUntil) current.node = children
  // Draws again once the fade is over, for children held back through it.
  const [, redraw] = useState(0)
  useEffect(() => {
    const wait = current.heldUntil - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(() => {
      redraw(count => count + 1)
    }, wait)
    return () => {
      clearTimeout(timer)
    }
  }, [current])
  return (
    <View ref={box} style={fill ? [FILL, style] : style}>
      {shown.map((copy, index) => (
        <CopyNode.Provider key={copy.id} value={copy.node}>
          <FadingCopy
            copy={copy}
            leaving={index > 0}
            anchor={anchor}
            fill={fill}
            onGone={gone}
            onStood={onStood}
          />
        </CopyNode.Provider>
      ))}
    </View>
  )
}

/** How a copy that has always stood is drawn. */
const WHOLE: ViewStyle = { opacity: 1 }

const FILL: ViewStyle = { flex: 1 }
const OVER_ALL: ViewStyle = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0
}
const OVER: Record<Anchor, ViewStyle> = {
  stretch: { position: 'absolute', top: 0, left: 0, right: 0 },
  start: { position: 'absolute', top: 0, left: 0 },
  // Midway down, as its row holds the box: a line stays where it stood when
  // what takes its place is two.
  end: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    justifyContent: 'center'
  },
  topEnd: { position: 'absolute', top: 0, right: 0 },
  center: { position: 'absolute', top: 0, left: '50%' }
}
