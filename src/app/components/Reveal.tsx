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
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { afterDrawn, EASE_OUT, FADE_IN, FADE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/**
 * Whether what changes in this render is out of sight, so every `Reveal` under
 * it takes its new place, height or absence at once, playing nothing.
 */
export const RevealAtRest = createContext(false)

/** The same for a motion made without a `Reveal`. */
export function useRevealAtRest(): boolean {
  return useContext(RevealAtRest)
}

/**
 * Whether what is drawn under it has yet to change (`still`), so that every
 * view that eases is a plain one there, laid out the same: a phone draws a
 * row's dozen of those slowly while a list is flung. It is `woken` for its
 * first change, drawn as it stands by the views that then ease it.
 */
export type RowLife = 'still' | 'woken' | undefined
export const RevealLife = createContext<RowLife>(undefined)

export function useStill(): boolean {
  return useContext(RevealLife) === 'still'
}

/** The height of a view that stands at its children's own. */
const AUTO = -1

/** How a view is drawn: moving; on a phone only fading, or at rest in pixels. */
type Way = 0 | 1 | 2
const MOVES = 0
const FADES = 1
const STANDS = 2

/**
 * On the phones, the room a box that stands at its children's height leaves
 * around them, for a card's elevation or a pill's shadow, which it would
 * otherwise cut.
 */
const ROOM = 8

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
const SIZE = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
/**
 * The same, sent further on its way: an ease begun anew stands still for its
 * first frame, while what moves beside it goes on, so it begins a frame in.
 */
const FURTHER = {
  ...SIZE,
  easing: (progress: number): number => {
    'worklet'
    return EASE_OUT(progress + 1 / 13)
  }
}
const SHOW = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const HIDE = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * The height a view has just been laid out at, read in the commit that drew
 * it, before the frame is painted: the browser lays a page out in that commit,
 * and so does React Native's own layout on the phones. None for a view not
 * laid out: its layout comes later.
 */
function heightNow(
  view: React.ComponentRef<typeof View> | null
): number | undefined {
  const node = view as unknown as HTMLElement | null
  if (node?.offsetParent == null) return undefined
  return Platform.OS === 'web'
    ? node.offsetHeight
    : node.getBoundingClientRect().height
}

/**
 * On the web, where the box around a view is drawn now, as a place out of the
 * page's flow: where it was last painted, its parent's own animations since
 * included. None for a box not laid out, and elsewhere.
 */
function placeNow(
  view: React.ComponentRef<typeof View> | null
): ViewStyle | undefined {
  if (Platform.OS !== 'web') return undefined
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box?.offsetParent == null) return undefined
  return {
    position: 'absolute',
    top: box.offsetTop,
    left: box.offsetLeft,
    // Never less than it has: its words would wrap again.
    width: Math.max(
      box.offsetWidth,
      Math.ceil(box.getBoundingClientRect().width)
    ),
    marginTop: 0,
    marginBottom: 0
  }
}

/**
 * On the web, draws the box around a view at a height (and an opacity) in the
 * frame being laid out: what Reanimated is given now, it draws only in its
 * next frame.
 */
function pin(
  view: React.ComponentRef<typeof View> | null,
  height: number,
  opacity?: number
): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.height = `${height}px`
  box.style.overflow = 'hidden'
  if (opacity != null) box.style.opacity = String(opacity)
}

/** On the web, takes back what drew the box around a view (`pin`). */
function release(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.height = ''
  box.style.overflow = ''
  box.style.opacity = ''
}

/** Where the box around a view is drawn in the window now, on the web. */
function drawnAt(
  view: React.ComponentRef<typeof View> | null
): { top: number; left: number } | undefined {
  if (Platform.OS !== 'web') return undefined
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box?.offsetParent == null) return undefined
  const { top, left } = box.getBoundingClientRect()
  return { top, left }
}

/**
 * On the web, ends the fades that brought in what a view holds: moved into
 * Reanimated's copy of it, each would start again from nothing. One part way
 * stays as faint as it is. The view is on its way out, or drawn anew
 * (`brighten`).
 */
function settle(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const node = view as unknown as HTMLElement | null
  for (const held of node?.querySelectorAll<HTMLElement>('[style]') ?? [])
    if (held.style.animationName !== '') {
      const seen = getComputedStyle(held).opacity
      held.style.animationName = ''
      if (Number(seen) < 1) {
        held.dataset.faint = ''
        held.style.opacity = seen
      }
    }
}

/** On the web, takes back what `settle` left faint: it stays after all. */
function brighten(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const node = view as unknown as HTMLElement | null
  for (const held of node?.querySelectorAll<HTMLElement>('[data-faint]') ??
    []) {
    delete held.dataset.faint
    held.style.opacity = ''
  }
}

/** What a `Reveal` is on its way to when that is no height: out, or nothing. */
const LEAVES = -2
const NOWHERE = -3

export interface RevealProps {
  /**
   * Whether its children are on show; on by default. Turned off, they go,
   * drawn as they last were, and it then draws nothing until it is on again,
   * when they come.
   */
  shown?: boolean
  /** Comes as it is first drawn, rather than standing there at once. */
  appear?: boolean
  /**
   * Comes and goes by fading where it stands, never growing or shrinking:
   * for what takes another's place, as a spinner gives way to what it waited
   * for.
   */
  still?: boolean
  /**
   * The gap its parent leaves before it (the parent's `gap`), which comes
   * and goes with it. Not for its parent's first child.
   */
  gapBefore?: number
  /** The gap its parent leaves after it: for its parent's first child. */
  gapAfter?: number
  /**
   * Its own move when what is above it comes or goes (`useMovedTransition`),
   * while it only fades.
   */
  layout?: BaseAnimationBuilder
  /**
   * On the phones too, eases a change of its children's height made in a
   * render (the web always does), standing at their height in pixels so that
   * the render is drawn at the old one: for children a render resizes, never
   * for one that holds `Reveal`s of its own, which it would follow a frame
   * late. A `style` with padding of its own takes the place of the room it
   * leaves around them there.
   */
  resizes?: boolean
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
  /** Once it has grown to its whole height. Not when it only fades in. */
  onShown?: () => void
  /** The children's own look: padding and gaps. */
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/**
 * Children that come and go on a screen already showing, moving what is
 * below them through the layout, never through a transform. They come by
 * growing from nothing as they fade in, and go by shrinking to nothing as
 * they fade out, quicker, on every platform. It also eases a change of their
 * height made in a render, from their old height to their new one. With
 * Reduce Motion on, or `still`, nothing grows or shrinks: they fade in where
 * they stand, and fade out over the page while what was below them takes
 * their place.
 */
export function Reveal(props: RevealProps): React.ReactElement | null {
  const still = useStill()
  // One that has had nothing to show yet costs nothing: it is made, coming in,
  // once it has.
  const waited = useRef(false)
  const [met, setMet] = useState(props.shown !== false)
  if (!met) {
    if (props.shown === false) waited.current = true
    else setMet(true)
  }
  if (still) return <Plain {...props} />
  if (!met) return <Absent onGone={props.onGone} />
  return <Moving {...props} appear={props.appear === true || waited.current} />
}

/** Drawn first already gone (an item that left while its list was not drawn). */
function Absent(props: Pick<RevealProps, 'onGone'>): null {
  const ended = useRef(props.onGone)
  useEffect(() => {
    ended.current?.()
  }, [])
  return null
}

function Plain({
  shown = true,
  gapBefore = 0,
  gapAfter = 0,
  style,
  testID,
  children
}: Pick<
  RevealProps,
  'shown' | 'gapBefore' | 'gapAfter' | 'style' | 'testID' | 'children'
>): React.ReactElement | null {
  if (!shown) return null
  // Nothing of its own to lay out or be found by: no view at all.
  if (gapBefore === 0 && gapAfter === 0 && style == null && testID == null)
    return <>{children}</>
  return (
    <View
      testID={testID}
      style={{ marginTop: -gapBefore, marginBottom: -gapAfter }}
    >
      <View style={[{ paddingTop: gapBefore, paddingBottom: gapAfter }, style]}>
        {children}
      </View>
    </View>
  )
}

function Moving({
  shown = true,
  appear = false,
  still = false,
  resizes = false,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  onGone,
  onShown,
  style,
  testID,
  children
}: RevealProps): React.ReactElement | null {
  const reduced = useMotionPreference(true)
  const rest = useRevealAtRest()
  const moving = !reduced && !still
  const movingNow = useRef(moving)
  movingNow.current = moving
  // Standing, on the web it is as tall as its children, which an observer
  // follows frame by frame (`follow`). On the phones, asked to (`resizes`),
  // it stands at their height in pixels, so that a render that changes it is
  // drawn first at the old one, for it to ease from: Reanimated's height
  // holds through the render, and what it is given in the render's commit
  // comes only after.
  const autoAtRest = Platform.OS === 'web' || !resizes
  const room = autoAtRest ? 0 : ROOM
  // Its height with nothing of its children: the room around them, which its
  // margins take back. Any less would draw what is beside it into its place.
  const none = 2 * room
  // Out of the page: gone, or never shown.
  const [out, setOut] = useState(!shown)
  // Going while it only fades, on the web: where in the window it was last
  // painted, and how far its place in the page is from there. What holds it
  // can move in the render that takes it out of the flow (a panel that stands
  // on its bottom edge shrinks from its top), so it is put back where it was
  // before its copy is made: measured once what holds it has settled.
  const painted = useRef<{ top: number; left: number } | undefined>(undefined)
  const taken = useRef<ViewStyle | undefined>(undefined)
  const [placing, setPlacing] = useState<{
    measured: boolean
    top: number
    left: number
  }>()
  if (shown && placing != null) setPlacing(undefined)
  // On again after it went: it is in the page again, in this render.
  if (shown && out) setOut(false)
  // Going with Reduce Motion on, or still, it is drawn once more on the web,
  // so that Reanimated's copy of it fades from where it stands (Reanimated
  // reads where a view is only as it is drawn); elsewhere it goes at once.
  const atOnce = !moving && Platform.OS !== 'web'
  const drawn = shown || (!out && !atOnce && !rest)
  // What it draws while it goes: its children as they last were on show.
  const kept = useRef(children)
  if (shown) kept.current = children
  const showing = useRef(shown)
  showing.current = shown
  const ended = useRef(onGone)
  ended.current = onGone
  const grown = useRef(onShown)
  grown.current = onShown
  // How it was at its last commit: none before its first.
  const last = useRef<{ drawn: boolean; shown: boolean } | null>(null)
  // Whether the view it draws now comes in, rather than standing there:
  // drawn again after it went, or first drawn to appear.
  const comes =
    drawn && last.current?.drawn !== true && (last.current != null || appear)
  const coming = comes && !rest
  const inner = useRef<React.ComponentRef<typeof View>>(null)
  // Its children's height as last laid out; none before they have been.
  const natural = useRef<number | undefined>(undefined)
  // The height it eases to.
  const target = useRef<number | undefined>(undefined)
  // Whether it waits for its children's layout to grow to.
  const growing = useRef(false)
  // Whether it eases a change of its children's height made in a render,
  // rather than growing from nothing, or shrinking.
  const sizing = useRef(false)
  // Whether, on the web, an observer keeps `natural` frame by frame.
  const observing = useRef(false)
  const height = useSharedValue(appear && moving && !rest ? none : AUTO)
  const opacity = useSharedValue(appear && moving && !rest ? 0 : 1)
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fades (`FADE_IN`). On the
  // web the style is on only while moving, so it never only fades there.
  // Standing at a height in pixels, it cuts nothing until it eases again.
  const way = useSharedValue<Way>(
    Platform.OS !== 'web' && !moving ? FADES : MOVES
  )
  const fading = useRef(!moving)
  // What cuts it part way to its children's height. On the phones `scroll`
  // cuts as `hidden` does, and also has their layout measured with no limit
  // on its height: in a box with no room yet, a view that only holds others
  // would measure none, and the box, standing at that, never make room.
  const cut = Platform.OS === 'web' ? 'hidden' : 'scroll'
  const animated = useAnimatedStyle(() =>
    way.value === FADES
      ? { height: 'auto', overflow: 'visible' }
      : way.value === STANDS
        ? { opacity: opacity.value, height: height.value, overflow: 'visible' }
        : height.value === AUTO
          ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
          : { opacity: opacity.value, height: height.value, overflow: cut }
  )
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
  const whole = useCallback(() => {
    if (showing.current) grown.current?.()
  }, [])
  // The height it was last sent to, where its motions run.
  const aim = useSharedValue(NOWHERE)
  const ease = useCallback(
    (to: number, comes = false, further = false, drawing = false) => {
      target.current = to
      way.value = MOVES
      aim.value = to
      const go = (): void => {
        'worklet'
        height.value = withTiming(to, further ? FURTHER : SIZE, done => {
          if (done !== true) return
          if (autoAtRest) height.value = AUTO
          else way.value = STANDS
          if (comes) scheduleOnRN(whole)
        })
      }
      if (!drawing) {
        go()
        return
      }
      afterDrawn(() => {
        'worklet'
        return aim.value === to
      }, go)
    },
    [height, way, aim, autoAtRest, whole]
  )
  // A height its children take between renders (one growing inside it, say).
  // Standing as tall as they are (on the web), it follows them as it is.
  // Since it eased a render's change, it moves with them in the same frame,
  // easing only what was left of its own; otherwise it eases to their new
  // height.
  const follow = useCallback(
    (next: number) => {
      const was = natural.current
      natural.current = next
      if (
        !showing.current ||
        !movingNow.current ||
        growing.current ||
        (autoAtRest ? height.value === AUTO : target.current == null)
      )
        return
      if (sizing.current && was != null) {
        if (Math.abs(next - was) < 0.5) return
        const at = height.value + next - was
        pin(inner.current, at)
        height.value = at
        ease(next)
        return
      }
      if (Math.abs((target.current ?? next) - next) < 1) return
      ease(next, false, Platform.OS === 'web')
    },
    [ease, height, autoAtRest]
  )
  // Made in the render that draws it (`drawing`), it begins with what goes in
  // that render, so that neither stands whole beside the other.
  const grow = useCallback(
    (to: number, drawing = false) => {
      growing.current = false
      sizing.current = false
      natural.current = to
      ease(to, true, false, drawing)
      const show = (): void => {
        'worklet'
        opacity.value = withTiming(1, SHOW)
      }
      if (!drawing) {
        show()
        return
      }
      // Whatever height it is sent to by then, for that may be corrected before
      // this render is drawn: only going, or standing at rest, overtakes it.
      afterDrawn(() => {
        'worklet'
        return aim.value >= 0
      }, show)
    },
    [ease, opacity, aim]
  )

  // Each render: whether it comes, goes or changes size.
  useLayoutEffect(() => {
    const was = last.current
    last.current = { drawn, shown }
    if (Platform.OS !== 'web' && fading.current !== !moving) {
      fading.current = !moving
      if (moving) way.value = MOVES
      else
        scheduleOnUI(() => {
          'worklet'
          height.value = AUTO
          opacity.value = 1
          requestAnimationFrame(() => {
            way.value = FADES
          })
        })
    }
    if (!drawn) {
      // Drawn first already gone (an item that left while its list was not
      // drawn), there is nothing to wait for; gone at once, it has gone.
      if (was == null) ended.current?.()
      else if (was.drawn && !out) gone()
      return
    }
    if (shown && was?.shown === false) brighten(inner.current)
    const now = heightNow(inner.current)
    if (shown && rest && moving) {
      // Out of sight: whatever it was on its way to, it is there.
      const same =
        !comes &&
        !growing.current &&
        was?.shown === true &&
        now === natural.current &&
        (Platform.OS !== 'web' || height.value === AUTO)
      if (same) return
      growing.current = false
      sizing.current = false
      aim.value = NOWHERE
      if (now != null) natural.current = now
      opacity.value = 1
      if (autoAtRest) {
        target.current = undefined
        height.value = AUTO
        release(inner.current)
      } else if (now != null) {
        target.current = now
        height.value = now
        way.value = STANDS
      }
      return
    }
    if (shown && coming) {
      // With Reduce Motion on, or still, it fades in (`FADE_IN`).
      if (!moving) return
      growing.current = true
      pin(inner.current, 0, 0)
      way.value = MOVES
      height.value = none
      opacity.value = 0
      if (now != null) grow(now, true)
      return
    }
    if (shown) {
      if (!moving) {
        if (now != null) natural.current = now
        // As tall as its children while it only fades, should it move again.
        // The web drops its style in this render, which leaves the box as it
        // was last drawn, perhaps part way.
        if (target.current != null) {
          target.current = undefined
          aim.value = NOWHERE
          height.value = AUTO
          release(inner.current)
        }
        return
      }
      // Still waiting to grow: its height may have come with this render.
      if (growing.current) {
        if (now != null) grow(now, true)
        return
      }
      if (was?.shown === false) {
        // On again while it was going: back to its height.
        sizing.current = false
        opacity.value = withTiming(1, SHOW)
        ease(now ?? natural.current!)
        return
      }
      if (now == null) return
      const before = natural.current
      natural.current = now
      // On the phones what the shared value was just given is not read back
      // yet: there the height it was sent to says that it stands or eases.
      if (autoAtRest ? height.value !== AUTO : target.current != null) {
        // Its children changed size while it eased, or, on the phones, while
        // it stood at their height: it eases to their new one.
        if (Math.abs((target.current ?? now) - now) >= 1) {
          if (!autoAtRest) sizing.current = true
          ease(now, false, false, true)
        }
        return
      }
      if (!autoAtRest) {
        // On the phones, it stands at their height from its first layout.
        target.current = now
        height.value = now
        way.value = STANDS
        return
      }
      // Its children changed size in this render: drawn at the height they
      // had, it eases to their new one, moving what is below it. On the
      // phones, as tall as they are, it has drawn their new one already.
      if (before == null || Math.abs(now - before) < 1) return
      if (Platform.OS !== 'web') return
      sizing.current = true
      pin(inner.current, before)
      height.value = before
      ease(now)
      return
    }
    if (placing != null) {
      if (placing.measured) {
        gone()
        return
      }
      const at = drawnAt(inner.current)
      setPlacing({
        measured: true,
        top: painted.current!.top - (at?.top ?? painted.current!.top),
        left: painted.current!.left - (at?.left ?? painted.current!.left)
      })
      return
    }
    if (was?.shown !== true) return
    // With Reduce Motion on, or still, it goes now: this render drew it once
    // more where it stands, out of the page's flow, for its fade over the page
    // (`FADE_OUT`) to start there. Never laid out, it has no height to shrink
    // from.
    const from = moving ? (now ?? natural.current) : undefined
    if (from == null) {
      settle(inner.current)
      if (painted.current == null) gone()
      else setPlacing({ measured: false, top: 0, left: 0 })
      return
    }
    growing.current = false
    sizing.current = false
    natural.current = from
    // One still on its way in shrinks from where it is. (A phone does not read
    // back at once whether it is.)
    if (Platform.OS !== 'web' || height.value === AUTO) height.value = from
    way.value = MOVES
    aim.value = LEAVES
    const leaves = (): boolean => {
      'worklet'
      return aim.value === LEAVES
    }
    afterDrawn(leaves, () => {
      'worklet'
      height.value = withTiming(none, SIZE, done => {
        if (done === true) scheduleOnRN(gone)
      })
      opacity.value = withTiming(0, HIDE)
    })
  })

  // On the web, its children's height as each frame lays them out, before
  // the frame is painted (`follow`). One that only fades needs none.
  useLayoutEffect(() => {
    const node = inner.current as unknown as HTMLElement | null
    if (
      Platform.OS !== 'web' ||
      !moving ||
      node == null ||
      typeof ResizeObserver === 'undefined'
    )
      return
    observing.current = true
    const observer = new ResizeObserver(([entry]) => {
      follow(entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height)
    })
    observer.observe(node, { box: 'border-box' })
    return () => {
      observer.disconnect()
      observing.current = false
    }
  }, [drawn, follow, moving])

  const onLayout = (event: LayoutChangeEvent): void => {
    const next = event.nativeEvent.layout.height
    if (growing.current) {
      if (showing.current) grow(next)
      return
    }
    // On the web the observer has it already, frame by frame.
    if (!observing.current) follow(next)
  }

  if (!drawn) return null
  // Going while it only fades: out of the page's flow where it stands, so what
  // was below takes its place in this render, through its own `layout`.
  const going = !shown && !moving
  if (!going) {
    taken.current = undefined
    painted.current = undefined
  } else if (placing == null && taken.current == null) {
    taken.current = placeNow(inner.current)
    painted.current = drawnAt(inner.current)
  }
  const leaving = going
    ? [
        taken.current,
        placing != null && {
          marginTop: placing.top,
          marginLeft: placing.left
        }
      ]
    : undefined
  return (
    <Animated.View
      testID={testID}
      // Each way of moving alone: Reanimated's own fades and moves would
      // otherwise fight the opacity it eases.
      entering={!moving && coming ? FADE_IN : undefined}
      // On the web only while it goes of itself: Reanimated's copy of one
      // unmounted with what holds it would be put back in the page, and fade
      // there over what took its place.
      exiting={
        moving || rest || (Platform.OS === 'web' && shown)
          ? undefined
          : FADE_OUT
      }
      layout={moving ? undefined : layout}
      aria-hidden={!shown}
      style={[
        {
          marginTop: -gapBefore - room,
          marginBottom: -gapAfter - room,
          marginHorizontal: -room
        },
        !shown && { pointerEvents: 'none' },
        leaving,
        (moving || Platform.OS !== 'web') && animated
      ]}
    >
      <View
        ref={inner}
        style={[
          {
            paddingTop: gapBefore + room,
            paddingBottom: gapAfter + room,
            paddingHorizontal: room
          },
          style
        ]}
        onLayout={onLayout}
      >
        {shown ? children : kept.current}
      </View>
    </Animated.View>
  )
}

/** One of the items `useLeaving` draws. */
export interface LeavingEntry<T> {
  key: string
  item: T
  /** Still among the items given; off while it goes. */
  shown: boolean
  /** Given after the first items: it comes, rather than standing at once. */
  fresh: boolean
}

/**
 * The items to draw, each in a `Reveal`: those given, in their order, and
 * each one no longer given kept in its place, not shown, until its `Reveal`
 * has gone (`gone`).
 */
export function useLeaving<T>(
  items: readonly T[],
  keyOf: (item: T) => string
): { entries: Array<LeavingEntry<T>>; gone: (key: string) => void } {
  const [given, setGiven] = useState(items)
  const [drawn, setDrawn] = useState<Array<LeavingEntry<T>>>(() =>
    items.map(item => ({ key: keyOf(item), item, shown: true, fresh: false }))
  )
  let entries = drawn
  if (items !== given) {
    entries = merged(drawn, items, keyOf)
    setGiven(items)
    setDrawn(entries)
  }
  const gone = useCallback((key: string) => {
    setDrawn(list => list.filter(entry => entry.shown || entry.key !== key))
  }, [])
  return { entries, gone }
}

/** The items given, in order, with each drawn one no longer given left where it was, going. */
function merged<T>(
  drawn: Array<LeavingEntry<T>>,
  items: readonly T[],
  keyOf: (item: T) => string
): Array<LeavingEntry<T>> {
  const keys = new Set(items.map(keyOf))
  const before = new Map(drawn.map(entry => [entry.key, entry]))
  const entry = (item: T): LeavingEntry<T> => {
    const key = keyOf(item)
    return { key, item, shown: true, fresh: before.get(key) == null }
  }
  const result: Array<LeavingEntry<T>> = []
  let next = 0
  for (const old of drawn) {
    if (!keys.has(old.key)) {
      result.push({ ...old, shown: false })
      continue
    }
    while (next < items.length) {
      const item = items[next++]
      result.push(entry(item))
      if (keyOf(item) === old.key) break
    }
  }
  for (; next < items.length; next++) result.push(entry(items[next]))
  return result
}
