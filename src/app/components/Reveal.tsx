import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { SIZE } from './easedSize'
import { useArrival } from './FadesIn'
import { fromFirstFrame } from './fromFirstFrame'
import {
  EASE_OUT,
  FADE_IN,
  FADE_OUT,
  LAND_IN,
  type LayoutMotion
} from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** The height of a view that stands at its children's own. */
const AUTO = -1

/**
 * On the phones, the room a box that stands at its children's height leaves
 * around them, for a card's elevation or a pill's shadow, which it would
 * otherwise cut.
 */
const ROOM = 8

const SEEN = { opacity: 1 }

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
const SHOW = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
/**
 * For a card (`fadesEvenly`): as long as it grows, and at one pace, so that
 * its last row, which the growing edge uncovers in a frame or two, is still
 * coming then.
 */
const SHOW_EVENLY = {
  duration: SIZE.duration,
  easing: Easing.linear,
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

/** On the web, the box around a view. */
function boxOf(
  view: React.ComponentRef<typeof View> | null
): HTMLElement | null | undefined {
  return (view as unknown as HTMLElement | null)?.parentElement
}

/** On the web, whether a view is laid out, and so can be seen to fade. */
function laidOut(view: React.ComponentRef<typeof View> | null): boolean {
  if (Platform.OS !== 'web') return false
  const node = view as unknown as HTMLElement | null
  return (
    node != null &&
    (node.offsetParent != null || getComputedStyle(node).position === 'fixed')
  )
}

/**
 * On the web, where a box is drawn now, as a place out of the page's flow:
 * where it was last painted, its parent's own animations since included. None
 * for a box not laid out, and elsewhere.
 */
function placeNow(box: HTMLElement | null | undefined): ViewStyle | undefined {
  if (Platform.OS !== 'web') return undefined
  if (box?.offsetParent == null) return undefined
  return {
    position: 'absolute',
    top: box.offsetTop,
    left: box.offsetLeft,
    width: box.offsetWidth,
    marginTop: 0,
    marginBottom: 0
  }
}

/**
 * As it goes over the page, it takes no part in how long the page is: a page
 * at its end would otherwise scroll once as it goes and again once it is out.
 */
const OVER_PAGE = { height: 0, contain: 'layout' } as unknown as ViewStyle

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
  const box = boxOf(view)
  if (box == null) return
  box.style.height = `${height}px`
  box.style.overflow = 'hidden'
  if (opacity != null) box.style.opacity = String(opacity)
}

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
  layout?: LayoutMotion
  /**
   * On the phones too, eases a change of its children's height made in a
   * render (the web always does), standing at their height in pixels so that
   * the render is drawn at the old one: for children a render resizes, never
   * for one that holds `Reveal`s of its own, which it would follow a frame
   * late. A `style` with padding of its own takes the place of the room it
   * leaves around them there.
   */
  resizes?: boolean
  /**
   * On the web too, eases a change its children's height takes between
   * renders, for words that wrap anew as what stands beside them takes a new
   * width. (The phones ease it with `resizes`.)
   */
  rewraps?: boolean
  /**
   * On the phones, with `resizes`: how far past its right edge what it holds
   * may be drawn, for words on their way out that keep a wider line. The box
   * would otherwise cut them at its new width.
   */
  overhang?: number
  /**
   * As it grows, fades in at one pace for as long as that takes, rather than
   * ahead of it: for a card with something to press at its foot, which its
   * edge would otherwise uncover whole.
   */
  fadesEvenly?: boolean
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
  /**
   * As it goes, by how much what holds it will shrink, its gap included, and
   * how long that takes: 0 when it goes at once.
   */
  onShrink?: (height: number, ms: number) => void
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
  const { still = false } = props
  // Most only ever fade, and a list draws many: those keep no motion of their
  // own. One that has moved keeps what it moves with.
  const fades = useRef(still)
  if (!still) fades.current = false
  return fades.current ? <Still {...props} /> : <Moving {...props} />
}

/**
 * One that is `still` from its first draw, in one box. It fades in as it
 * comes. As it goes the web draws it out of the page's flow, where it stood,
 * and fades it there; the phones fade it where it was, or with Reduce Motion on
 * draw it no more.
 */
function Still({
  shown = true,
  appear = false,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  onGone,
  style,
  testID,
  children
}: Omit<
  RevealProps,
  'still' | 'resizes' | 'rewraps' | 'overhang' | 'fadesEvenly' | 'onShrink'
>): React.ReactElement | null {
  const web = Platform.OS === 'web'
  const reduced = useMotionPreference(true)
  const [out, setOut] = useState(!shown)
  if (shown && out) setOut(false)
  // On the phones it goes in this render: one made of it later could push the
  // views below it to their new places before their own `layout` has begun.
  if (!web && !shown && !out) setOut(true)
  const drawn = shown || (!out && web)
  const kept = useRef(children)
  if (shown) kept.current = children
  const ended = useRef(onGone)
  ended.current = onGone
  // Whether its last commit drew it: none before its first.
  const last = useRef<boolean | null>(null)
  const wasShown = useRef(shown)
  const coming =
    drawn && last.current !== true && (last.current != null || appear)
  const box = useRef<React.ComponentRef<typeof Animated.View>>(null)
  const arrival = useArrival()
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
  useLayoutEffect(() => {
    const was = last.current
    const before = wasShown.current
    last.current = drawn
    wasShown.current = shown
    if (shown) {
      if (web && coming) arrival.arrive(box.current)
      else if (web && !before) arrival.comeBack()
      return
    }
    if (was != null && !before) return
    if (was === true && laidOut(box.current)) arrival.leave(gone)
    else gone()
  })
  if (!drawn) return null
  return (
    <Animated.View
      ref={box}
      testID={testID}
      entering={!web && coming ? (reduced ? LAND_IN : FADE_IN) : undefined}
      // As `Moving` does.
      exiting={web || reduced ? undefined : FADE_OUT}
      layout={layout}
      aria-hidden={!shown}
      style={[
        {
          marginTop: -gapBefore,
          marginBottom: -gapAfter,
          paddingTop: gapBefore,
          paddingBottom: gapAfter
        },
        style,
        web && arrival.style,
        !shown && { pointerEvents: 'none' },
        !shown && placeNow(box.current as unknown as HTMLElement | null)
      ]}
    >
      {shown ? children : kept.current}
    </Animated.View>
  )
}

function Moving({
  shown = true,
  appear = false,
  still = false,
  resizes = false,
  rewraps = false,
  overhang = 0,
  fadesEvenly = false,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  onGone,
  onShrink,
  style,
  testID,
  children
}: RevealProps): React.ReactElement | null {
  const reduced = useMotionPreference(true)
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
  // Out of the page: gone, or never shown.
  const [out, setOut] = useState(!shown)
  // On again after it went: it is in the page again, in this render.
  if (shown && out) setOut(false)
  // Going with Reduce Motion on, or still, the web fades it itself, where it
  // stood; elsewhere it goes at once, and Reanimated fades it.
  const atOnce = !moving && Platform.OS !== 'web'
  // It goes in this render, as `Still` does.
  if (atOnce && !shown && !out) setOut(true)
  const drawn = shown || (!out && !atOnce)
  // What it draws while it goes: its children as they last were on show.
  const kept = useRef(children)
  if (shown) kept.current = children
  const come = fadesEvenly ? SHOW_EVENLY : SHOW
  const showing = useRef(shown)
  showing.current = shown
  const wraps = useRef(rewraps)
  wraps.current = rewraps
  const ended = useRef(onGone)
  ended.current = onGone
  const shrinks = useRef(onShrink)
  shrinks.current = onShrink
  // How it was at its last commit: none before its first.
  const last = useRef<{ drawn: boolean; shown: boolean } | null>(null)
  // Whether the view it draws now comes in, rather than standing there:
  // drawn again after it went, or first drawn to appear.
  const coming =
    drawn && last.current?.drawn !== true && (last.current != null || appear)
  const box = useRef<React.ComponentRef<typeof Animated.View>>(null)
  const inner = useRef<React.ComponentRef<typeof View>>(null)
  const arrival = useArrival()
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
  // On the phones, drawing nothing, it is kept at nothing: the view it comes
  // back in is mounted with what these hold then, a frame before what the
  // commit that draws it gives them is seen, and would stand there whole.
  const empties = moving && Platform.OS !== 'web'
  const empty = moving && (appear || (empties && !shown))
  const height = useSharedValue(empty ? 0 : AUTO)
  const opacity = useSharedValue(empty ? 0 : 1)
  const emptied = useRef(empty)
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fades (`FADE_IN`). On the
  // web the style is on only while moving, so it never only fades there.
  const fades = useSharedValue(Platform.OS !== 'web' && !moving)
  const fading = useRef(!moving)
  // How it cuts off what it is too short for. The phones cut off a view that
  // scrolls just the same, and lay out its children at their own height
  // however short it is; what stands in any other view of no height they
  // measure as its padding alone.
  const cut = Platform.OS === 'web' ? 'hidden' : 'scroll'
  const animated = useAnimatedStyle(() =>
    fades.value
      ? { height: 'auto', overflow: 'visible' }
      : height.value === AUTO
        ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
        : { opacity: opacity.value, height: height.value, overflow: cut }
  )
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
  const ease = useCallback(
    (to: number) => {
      target.current = to
      height.value = fromFirstFrame(
        withTiming(to, SIZE, done => {
          if (done === true && autoAtRest) height.value = AUTO
        })
      )
    },
    [height, autoAtRest]
  )
  // A height its children take between renders (one growing inside it, say).
  // Standing as tall as they are (on the web), it follows them as it is,
  // unless asked to ease that too (`rewraps`).
  // Since it eased a render's change, it moves with them in the same frame,
  // easing only what was left of its own; otherwise it eases to their new
  // height.
  const follow = useCallback(
    (next: number) => {
      const was = natural.current
      natural.current = next
      if (!showing.current || !movingNow.current || growing.current) return
      if (height.value === AUTO) {
        if (!wraps.current || was == null || Math.abs(next - was) < 1) return
        // Before this frame is painted: drawn at the height they had.
        pin(inner.current, was)
        height.value = was
        ease(next)
        return
      }
      if (sizing.current && was != null && !wraps.current) {
        if (Math.abs(next - was) < 0.5) return
        const at = height.value + next - was
        pin(inner.current, at)
        height.value = at
        ease(next)
        return
      }
      if (Math.abs((target.current ?? next) - next) >= 1) ease(next)
    },
    [ease, height]
  )
  const grow = useCallback(
    (to: number) => {
      growing.current = false
      sizing.current = false
      natural.current = to
      opacity.value = fromFirstFrame(withTiming(1, come))
      ease(to)
    },
    [come, ease, opacity]
  )

  // Each render: whether it comes, goes or changes size.
  useLayoutEffect(() => {
    const was = last.current
    last.current = { drawn, shown }
    if (Platform.OS !== 'web' && fading.current !== !moving) {
      fading.current = !moving
      emptied.current = false
      if (moving) fades.value = false
      else
        scheduleOnUI(() => {
          'worklet'
          height.value = AUTO
          opacity.value = 1
          requestAnimationFrame(() => {
            fades.value = true
          })
        })
    }
    if (!drawn) {
      if (empties && !emptied.current) {
        emptied.current = true
        height.value = 0
        opacity.value = 0
      }
      // Drawn first already gone (an item that left while its list was not
      // drawn), there is nothing to wait for; gone at once, it has gone.
      if (was == null) ended.current?.()
      else if (was.drawn && atOnce) gone()
      return
    }
    emptied.current = false
    const now = heightNow(inner.current)
    if (shown && coming) {
      // With Reduce Motion on, or still, it fades in (`FADE_IN`).
      if (!moving) {
        if (Platform.OS === 'web') arrival.arrive(box.current)
        return
      }
      growing.current = true
      pin(inner.current, 0, 0)
      height.value = 0
      opacity.value = 0
      if (now != null) grow(now)
      return
    }
    if (shown) {
      if (!moving) {
        if (Platform.OS === 'web' && was?.shown === false) arrival.comeBack()
        if (now != null) natural.current = now
        // As tall as its children while it only fades, should it move again.
        if (target.current != null) {
          target.current = undefined
          height.value = AUTO
        }
        return
      }
      // Still waiting to grow: its height may have come with this render.
      if (growing.current) {
        if (now != null) grow(now)
        return
      }
      if (was?.shown === false) {
        // On again while it was going: back to its height.
        sizing.current = false
        opacity.value = fromFirstFrame(withTiming(1, come))
        ease(now ?? natural.current!)
        return
      }
      if (now == null) return
      const before = natural.current
      natural.current = now
      if (height.value !== AUTO) {
        // Its children changed size while it eased, or, on the phones, while
        // it stood at their height: it eases to their new one.
        if (Math.abs((target.current ?? now) - now) >= 1) {
          if (!autoAtRest) sizing.current = true
          ease(now)
        }
        return
      }
      if (!autoAtRest) {
        // On the phones, it stands at their height from its first layout.
        target.current = now
        height.value = now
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
    if (was?.shown !== true) return
    // With Reduce Motion on, or still, it gives up its room now: this render
    // drew it where it stood, out of the page's flow, and it fades there over
    // the page. Never laid out, it has no height to shrink from.
    const from = moving ? (now ?? natural.current) : undefined
    const gaps = gapBefore + gapAfter
    if (from == null) {
      shrinks.current?.((natural.current ?? gaps) - gaps, 0)
      if (!moving && laidOut(box.current)) arrival.leave(gone)
      else gone()
      return
    }
    shrinks.current?.(from - gaps, SIZE.duration)
    growing.current = false
    sizing.current = false
    natural.current = from
    height.value = from
    height.value = fromFirstFrame(
      withTiming(0, SIZE, done => {
        if (done === true) scheduleOnRN(gone)
      })
    )
    opacity.value = fromFirstFrame(withTiming(0, HIDE))
  })

  // On the web, its children's height as each frame lays them out, before
  // the frame is painted (`follow`).
  useLayoutEffect(() => {
    const node = inner.current as unknown as HTMLElement | null
    if (
      Platform.OS !== 'web' ||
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
  }, [drawn, follow])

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
  const place = !shown && !moving ? placeNow(boxOf(inner.current)) : undefined
  const leaving = place == null ? undefined : { ...place, ...OVER_PAGE }
  const room = autoAtRest ? 0 : ROOM
  const over = autoAtRest ? 0 : overhang
  return (
    <Animated.View
      ref={box}
      testID={testID}
      // Each way of moving alone: Reanimated's own fades and moves would
      // otherwise fight the opacity it eases.
      entering={
        !moving && coming && Platform.OS !== 'web'
          ? reduced
            ? LAND_IN
            : FADE_IN
          : undefined
      }
      exiting={
        // With Reduce Motion on it is gone at once: fading, it would be seen
        // over what takes its place.
        moving || reduced || Platform.OS === 'web' ? undefined : FADE_OUT
      }
      layout={moving ? undefined : layout}
      aria-hidden={!shown}
      style={[
        {
          marginTop: -gapBefore - room,
          marginBottom: -gapAfter - room,
          marginHorizontal: -room
        },
        over > 0 && { marginRight: -room - over },
        !shown && { pointerEvents: 'none' },
        leaving,
        moving || Platform.OS !== 'web' ? animated : arrival.style,
        // Reanimated draws a new view with the opacity its style had when
        // this was first drawn, for one that then gives none.
        !moving && Platform.OS !== 'web' && SEEN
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
          over > 0 && { paddingRight: room + over },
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
