import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  View,
  type ViewProps,
  type ViewStyle
} from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import {
  FADE_IN,
  FADE_OUT,
  HIDE_MOTION,
  type MovedTransition,
  SHOW_MOTION,
  SIZE_MOTION
} from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'
import { withLeaving } from './withLeaving'

/** The height of a view that stands at its children's own. */
export const AUTO = -1

/**
 * On the phones, the room a box that stands at its children's height leaves
 * around them, for a card's elevation or a pill's shadow, which it would
 * otherwise cut.
 */
const ROOM = 8

/**
 * How the box cuts what is taller than it while it stands at a height. On the
 * phones `scroll`, which cuts just as `hidden` does: Yoga lays a column out
 * inside the height of its box unless that box scrolls, so a text whose
 * layout is told as the box grows would be told squashed, and it would stop
 * growing there (`follow`). In a browser a flow child keeps its own height.
 */
const cut = (): 'hidden' | 'scroll' =>
  Platform.OS === 'web' ? 'hidden' : 'scroll'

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
  layout?: MovedTransition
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
   * Given, the height it draws in each frame is in this value: 0 while it is
   * gone, and `AUTO` where only the layout knows it. For what has to end
   * where it does on the UI thread, in the same frame (the pill band's glass).
   * It then stands at its children's height in pixels, with no room left
   * around them. Give it one that starts at 0.
   */
  drawn?: SharedValue<number>
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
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
export function Reveal({
  shown = true,
  appear = false,
  still = false,
  resizes = false,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  drawn: told,
  onGone,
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
  const autoAtRest = Platform.OS === 'web' || (!resizes && told == null)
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
  if (shown) kept.current = children
  const showing = useRef(shown)
  showing.current = shown
  const ended = useRef(onGone)
  ended.current = onGone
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
  // While it is out both stand at nothing, so that the first frame it is drawn
  // in when it comes shows none of it: what is given in the commit that draws
  // it, Android draws a frame after that commit.
  const absent = moving && (appear || !shown)
  const room = autoAtRest || told != null ? 0 : ROOM
  // Its height while it draws nothing: its margins take the room around its
  // children off again, so with less than that it would pull up what is below.
  const none = 2 * room
  const own = useSharedValue(absent ? none : AUTO)
  const height = told ?? own
  const opacity = useSharedValue(absent ? 0 : 1)
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fade (`FADE_OUT`). On the
  // web the style is on only while moving, so it never only fades there.
  const fades = useSharedValue(Platform.OS !== 'web' && !moving)
  const fading = useRef(!moving)
  const overflow = cut()
  const animated = useAnimatedStyle(() =>
    fades.value
      ? { height: 'auto', overflow: 'visible' }
      : height.value === AUTO
        ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
        : { opacity: opacity.value, height: height.value, overflow }
  )
  const gone = useCallback(() => {
    if (told != null) told.value = 0
    if (movingNow.current) {
      height.value = none
      opacity.value = 0
    }
    setOut(true)
    ended.current?.()
  }, [told, height, opacity, none])
  // Taken off the page as it stands (its place has changed): it draws nothing.
  useLayoutEffect(
    () => () => {
      if (told != null) told.value = 0
    },
    [told]
  )
  const ease = useCallback(
    (to: number) => {
      target.current = to
      height.value = withTiming(to, SIZE_MOTION, done => {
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
      opacity.value = withTiming(1, SHOW_MOTION)
      ease(to)
    },
    [ease, opacity]
  )

  // Each render: whether it comes, goes or changes size.
  useLayoutEffect(() => {
    const was = last.current
    last.current = { drawn, shown }
    if (Platform.OS !== 'web' && fading.current !== !moving) {
      fading.current = !moving
      if (moving) {
        fades.value = false
        if (!drawn) {
          height.value = none
          opacity.value = 0
        }
      } else
        scheduleOnUI(() => {
          'worklet'
          height.value = AUTO
          opacity.value = 1
          requestAnimationFrame(() => {
            fades.value = true
          })
        })
    }
    // Standing there as it is first drawn, it is as tall as its layout.
    const standing = told != null && was == null && shown && !coming
    if (standing) height.value = AUTO
    if (!drawn) {
      // Drawn first already gone (an item that left while its list was not
      // drawn), there is nothing to wait for; gone at once, it has gone.
      if (was == null) ended.current?.()
      else if (was.drawn && !out) gone()
      return
    }
    const now = heightNow(inner.current)
    if (shown && coming) {
      // With Reduce Motion on, or still, it fades in (`FADE_IN`, `Inside`).
      if (!moving) {
        if (told != null) height.value = AUTO
        return
      }
      growing.current = true
      pin(inner.current, 0, 0)
      height.value = none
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
        opacity.value = withTiming(1, SHOW_MOTION)
        ease(now ?? natural.current!)
        return
      }
      if (now == null) return
      const before = natural.current
      natural.current = now
      if (!standing && height.value !== AUTO) {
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
      gone()
      return
    }
    growing.current = false
    sizing.current = false
    natural.current = from
    height.value = from
    height.value = withTiming(none, SIZE_MOTION, done => {
      if (done === true) scheduleOnRN(gone)
    })
    opacity.value = withTiming(0, HIDE_MOTION)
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
  // Taken away with what it is in, rather than going itself, it fades with
  // that, or not at all: Reanimated's web half would put a copy of it on the
  // page that is left, over what took its place.
  const web = Platform.OS === 'web'
  const standsOnWeb = shown && web
  const fadesIn = !moving && coming
  return (
    <Animated.View
      testID={testID}
      // Each way of moving alone: Reanimated's own fades and moves would
      // otherwise fight the opacity it eases.
      entering={web && fadesIn ? FADE_IN : undefined}
      exiting={moving || standsOnWeb ? undefined : FADE_OUT}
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
      <Inside
        view={inner}
        fadesIn={!web && fadesIn}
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
      </Inside>
    </Animated.View>
  )
}

/**
 * The children's own view. On the phones it fades them in itself: a view
 * Reanimated's `entering` fades is there whole for the frame before that
 * starts, on an iPhone too. `fadesIn` counts only as it is first drawn.
 */
function Inside({
  view,
  fadesIn,
  style,
  ...rest
}: ViewProps & {
  view: React.RefObject<React.ComponentRef<typeof View> | null>
  fadesIn: boolean
}): React.ReactElement {
  const opacity = useSharedValue(fadesIn ? 0 : 1)
  useLayoutEffect(() => {
    if (opacity.value < 1) opacity.value = withTiming(1, SHOW_MOTION)
  }, [opacity])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return Platform.OS === 'web' ? (
    <View ref={view} style={style} {...rest} />
  ) : (
    <Animated.View ref={view} style={[style, faded]} {...rest} />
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
 * has gone (`gone`). Items of `before`, first drawn elsewhere, go too.
 */
export function useLeaving<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  before: readonly T[] = items
): { entries: Array<LeavingEntry<T>>; gone: (key: string) => void } {
  const [given, setGiven] = useState(items)
  const [drawn, setDrawn] = useState<Array<LeavingEntry<T>>>(() => {
    const standing = before.map(item => ({
      key: keyOf(item),
      item,
      shown: true,
      fresh: false
    }))
    return before === items ? standing : merged(standing, items, keyOf)
  })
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
  const before = new Set(drawn.map(entry => entry.key))
  const given = items.map(item => {
    const key = keyOf(item)
    return { key, item, shown: true, fresh: !before.has(key) }
  })
  const keys = new Set(given.map(entry => entry.key))
  return withLeaving(drawn, given, entry => entry.key).map(entry =>
    keys.has(entry.key) ? entry : { ...entry, shown: false }
  )
}
