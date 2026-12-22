import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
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
  type CSSAnimationKeyframes,
  cubicBezier,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import type { EaseContent } from './contentEase'
import { EASE_OUT, FADE_IN, FADE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/** The height of a view that stands at its children's own. */
const AUTO = -1

/**
 * On the phones, the room a box that stands at its children's height leaves
 * around them, for a card's elevation or a pill's shadow, which it would
 * otherwise cut.
 */
const ROOM = 8

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.

/** How a box eases its height, for what moves along inside it too. */
export const RESIZE = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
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

/** `EASE_OUT`'s curve, for a grow in CSS keyframes (`growsOnceDrawn`). */
const GROW_EASING = cubicBezier(0.2, 0.9, 0.3, 1)

/**
 * How long past its grow in CSS keyframes it still waits for the grow to
 * report its end, if it never does (a screen hidden as it grew).
 */
const LATE_MS = 400

/** A grow from nothing to a height, fading in, in CSS keyframes. */
function growingTo(height: number): CSSAnimationKeyframes {
  return {
    from: { height: 0, opacity: 0 },
    to: { height, opacity: 1 }
  }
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
    width: box.offsetWidth,
    height: box.offsetHeight,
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

/**
 * On the web, draws the box around a view as tall as its children again, at
 * once: what was drawn at a height there (`pin`) Reanimated may never draw
 * over, when what it was last given is the same.
 */
function unpin(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.height = 'auto'
  box.style.overflow = 'visible'
}

/**
 * On the web, takes off the fades in that have ended inside a view about to
 * fade out. Reanimated fades out a copy that it moves the view's children
 * into, and the browser plays a CSS animation again for an element moved.
 */
function settle(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const node = view as unknown as HTMLElement | null
  for (const child of node?.querySelectorAll<HTMLElement>('*') ?? [])
    if (
      child.style.animationName !== '' &&
      child.getAnimations?.().length === 0
    )
      child.style.animationName = ''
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
   * Its own move: when what is above it comes or goes while it only fades
   * (`useMovedTransition`), or as its list is put back in order
   * (`useReorderedTransition`), which slides it while it moves.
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
  /**
   * On the web, grows from nothing in CSS keyframes, which the browser starts
   * with the first frame it draws its children in, however long that frame
   * takes to lay them out (a player's stats tables): a grow timed from the
   * commit would spend itself while that frame is laid out, and show only its
   * end. Elsewhere, and as it shrinks or eases a new height, it moves as
   * without it.
   */
  growsOnceDrawn?: boolean
  /**
   * Told as each of its height eases starts, by how far it grows (or
   * shrinks, below 0) by the end and over how long: for a box under a pinned
   * head, given the head's content `ease` (`ContentEase`, which the phones'
   * head has), so the head follows the content's end on the UI thread and
   * sizes its room once, rather than on every frame of the ease.
   */
  onEase?: EaseContent
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
  /** The children's own look: padding and gaps. */
  style?: StyleProp<ViewStyle>
  /**
   * Its own place among its siblings, for a box that shares a row with
   * others: how it grows, and how narrow it may be.
   */
  boxStyle?: StyleProp<ViewStyle>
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
export function Reveal({
  shown = true,
  appear = false,
  still = false,
  resizes = false,
  growsOnceDrawn = false,
  onEase,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  onGone,
  style,
  boxStyle,
  testID,
  children
}: RevealProps): React.ReactElement | null {
  const reduced = useMotionPreference(true)
  const moving = !reduced && !still
  const movingNow = useRef(moving)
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
  // Going with Reduce Motion on, or still, it is drawn once more on the web,
  // so that Reanimated's copy of it fades from where it stands (Reanimated
  // reads where a view is only as it is drawn); elsewhere it goes at once.
  const atOnce = !moving && Platform.OS !== 'web'
  const drawn = shown || (!out && !atOnce)
  // What it draws while it goes: its children as they last were on show.
  const kept = useRef(children)
  const showing = useRef(shown)
  const ended = useRef(onGone)
  const told = useRef(onEase)
  // How it was at its last commit: none before its first.
  const last = useRef<{ drawn: boolean; shown: boolean } | null>(null)
  // Whether the view it draws now comes in, rather than standing there:
  // drawn again after it went, or first drawn to appear.
  const coming =
    drawn && last.current?.drawn !== true && (last.current != null || appear)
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
  // On the web, asked to grow once drawn, the height it grows to in CSS
  // keyframes, while it does.
  const keyframed = Platform.OS === 'web' && growsOnceDrawn
  const [growth, setGrowth] = useState<number | undefined>(undefined)
  const growthNow = useRef<number | undefined>(undefined)
  // The same keyframes through its renders, so the grow never starts again.
  const keyframes = useMemo(
    () => (growth == null ? undefined : growingTo(growth)),
    [growth]
  )
  const height = useSharedValue(appear && moving ? 0 : AUTO)
  const opacity = useSharedValue(appear && moving ? 0 : 1)
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fades (`FADE_IN`). On the
  // web the style is on only while moving, so it never only fades there.
  const fades = useSharedValue(Platform.OS !== 'web' && !moving)
  const fading = useRef(!moving)
  const animated = useAnimatedStyle(() =>
    fades.value
      ? { height: 'auto', overflow: 'visible' }
      : height.value === AUTO
        ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
        : { opacity: opacity.value, height: height.value, overflow: 'hidden' }
  )
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
  // Easing from `from` (where it was easing to, unless given) to `to`.
  const ease = useCallback(
    (to: number, from: number | undefined = target.current) => {
      if (from != null && Math.abs(to - from) >= 1)
        told.current?.(to - from, RESIZE.duration)
      target.current = to
      height.value = withTiming(to, RESIZE, done => {
        if (done === true && autoAtRest) height.value = AUTO
      })
    },
    [height, autoAtRest]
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
        height.value === AUTO
      )
        return
      if (sizing.current && was != null) {
        if (Math.abs(next - was) < 0.5) return
        const at = height.value + next - was
        pin(inner.current, at)
        height.value = at
        ease(next, was)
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
      if (keyframed) {
        // It stands at the height it grows to, which its keyframes cover
        // from the first frame drawn until they end (`grown`).
        target.current = to
        height.value = to
        opacity.value = 1
        // Until they start it is drawn at none, as they start: a box around
        // it that measures itself in this commit, to ease its own height,
        // would otherwise count the whole of it, then follow it back to none.
        pin(inner.current, 0, 1)
        growthNow.current = to
        setGrowth(to)
        return
      }
      opacity.value = withTiming(1, SHOW)
      ease(to, 0)
    },
    [ease, height, opacity, keyframed]
  )
  // Its grow in CSS keyframes is over.
  const unkeyframe = useCallback(() => {
    growthNow.current = undefined
    setGrowth(undefined)
  }, [])
  // Its grow in CSS keyframes has ended: as tall as its children, or easing
  // to a height they took as it grew.
  const grown = useCallback(() => {
    const grew = growthNow.current
    if (grew == null) return
    unkeyframe()
    if (!showing.current) return
    const now = natural.current
    if (now != null && Math.abs(now - grew) >= 1) ease(now)
    else if (autoAtRest) {
      unpin(inner.current)
      height.value = AUTO
    }
  }, [ease, height, autoAtRest, unkeyframe])
  useEffect(() => {
    if (growth == null) return
    const late = setTimeout(grown, RESIZE.duration + LATE_MS)
    return () => {
      clearTimeout(late)
    }
  }, [growth, grown])

  // Each render drawn: whether it comes, goes or changes size. What the
  // refs hold is set here, not in the render: one given up for a newer (a
  // transition's) must leave nothing behind.
  useLayoutEffect(() => {
    movingNow.current = moving
    showing.current = shown
    ended.current = onGone
    told.current = onEase
    if (shown) kept.current = children
    const was = last.current
    last.current = { drawn, shown }
    if (Platform.OS !== 'web' && fading.current !== !moving) {
      fading.current = !moving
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
      // Drawn first already gone (an item that left while its list was not
      // drawn), there is nothing to wait for; gone at once, it has gone.
      if (was == null) ended.current?.()
      else if (was.drawn && !out) gone()
      return
    }
    const now = heightNow(inner.current)
    if (shown && coming) {
      // With Reduce Motion on, or still, it fades in (`FADE_IN`).
      if (!moving) return
      growing.current = true
      if (keyframed && now != null) {
        grow(now)
        return
      }
      pin(inner.current, 0, 0)
      height.value = 0
      opacity.value = 0
      if (now != null) grow(now)
      return
    }
    if (shown) {
      if (!moving) {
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
        opacity.value = withTiming(1, SHOW)
        // It was shrinking to nothing.
        ease(now ?? natural.current!, 0)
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
    // With Reduce Motion on, or still, it goes now: this render drew it once
    // more where it stands, out of the page's flow, for its fade over the page
    // (`FADE_OUT`) to start there. Never laid out, it has no height to shrink
    // from.
    const from = moving ? (now ?? natural.current) : undefined
    if (from == null) {
      settle(inner.current)
      gone()
      return
    }
    growing.current = false
    sizing.current = false
    // Going as it grew in CSS keyframes: it shrinks from where it stands.
    if (growthNow.current != null) unkeyframe()
    natural.current = from
    told.current?.(-from, RESIZE.duration)
    height.value = from
    height.value = withTiming(0, RESIZE, done => {
      if (done === true) scheduleOnRN(gone)
    })
    opacity.value = withTiming(0, HIDE)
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
  const leaving = !shown && !moving ? placeNow(inner.current) : undefined
  const room = autoAtRest ? 0 : ROOM
  return (
    <Animated.View
      testID={testID}
      // Each way of moving alone: Reanimated's own fades would otherwise
      // fight the opacity it eases. A `layout` given while it moves only
      // slides it (it is given in the render that reorders, when its height
      // stands).
      entering={!moving && coming ? FADE_IN : undefined}
      // On the web Reanimated plays a view's exit as it is taken away, even
      // with whatever held it (a card that faded out): there it fades out
      // only in the render that draws it going, never as a copy of children
      // left on show over the page.
      exiting={
        moving || (shown && Platform.OS === 'web') ? undefined : FADE_OUT
      }
      layout={layout}
      aria-hidden={!shown}
      style={[
        boxStyle,
        {
          marginTop: -gapBefore - room,
          marginBottom: -gapAfter - room,
          marginHorizontal: -room
        },
        !shown && { pointerEvents: 'none' },
        leaving,
        (moving || Platform.OS !== 'web') && animated,
        keyframes != null &&
          shown && {
            animationName: keyframes,
            animationDuration: RESIZE.duration,
            animationTimingFunction: GROW_EASING
          }
      ]}
      onCSSAnimationEnd={growth == null ? undefined : grown}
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
