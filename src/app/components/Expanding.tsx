import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import { Platform, type StyleProp, type ViewStyle } from 'react-native'
import Animated, {
  Easing,
  measure,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import {
  easeInOutCubic,
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  STALL_MS,
  steadyTiming,
  useStateMotion
} from './stateMotion'

/**
 * A row, a line or a section that grows open from no height and collapses
 * back, fading as it goes, so what sits below it moves with its height
 * rather than jumping (`ui-state-animation`, expand and collapse). Height
 * and opacity ease on the UI thread, on a clock slow frames cannot skip
 * (`steadyTiming`). The content lays out at its own height
 * inside and is clipped only while the view is shorter than it, so a drag
 * inside a settled one is never cut off. Under Reduce Motion the change is a
 * short cross-fade whose height eases with it, so nothing below snaps.
 *
 * It stays drawn while it collapses, showing what it last showed, and draws
 * nothing once shut. A size change of its own pushes its siblings through
 * layout on every frame, never through a scale, so on the web nothing it
 * holds is stretched or squashed while it moves.
 */
export function Expanding({
  open,
  appear = false,
  gap = 0,
  ms,
  resize = false,
  gentleClose = false,
  gentle = false,
  style,
  testID,
  children
}: {
  /** Whether it is open; shut, it collapses and then draws nothing. */
  open: boolean
  /**
   * Whether it grows in when it is first drawn open: on for a row added to
   * a list on screen, off for what the screen draws with it.
   */
  appear?: boolean
  /**
   * The gap its container puts between children, which it takes up only
   * as it opens, so that gap does not snap in or out either.
   */
  gap?: number
  /**
   * How long it takes to open and to close, in place of the usual enter and
   * exit times: one block swapping for another in the same column passes
   * the same `ms` to both, so the pair moves on one clock.
   */
  ms?: number
  /**
   * Whether, while open and settled, a change of its content's own height
   * eases its height from the old to the new (at `ms`, or the enter time)
   * instead of snapping, so what sits below moves with a wrapping row or a
   * text that changes its line count. `gentle` eases it in and out rather
   * than out: for a content that changes once, as a `gentleClose` block
   * above it collapses, so its own growth does not push down first what
   * that collapse then moves up. A content that changes on every frame, as
   * a row in it collapses, keeps the ease out, which follows it closely.
   */
  resize?: boolean | 'gentle'
  /**
   * Whether it collapses on an ease in and out rather than an ease out: its
   * first frames clip almost nothing, so a line at its bottom fades with the
   * rest instead of being cut off at once, and what sits below starts
   * moving gently, while its opacity still eases out from the first frame.
   * For a row taken out of a list while the user watches.
   */
  gentleClose?: boolean
  /**
   * `gentleClose` both ways: it opens on an ease in and out too. For one
   * block swapping for another on one clock, so the pair's heights still add
   * up as they move and neither cuts off a line in its first frame.
   */
  gentle?: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}): React.ReactElement | null {
  const motion = useStateMotion()
  const web = Platform.OS === 'web'
  const least = web ? 0 : LEAST_PHONE_HEIGHT
  const resizes = resize !== false
  const fades = gentleClose || gentle
  const enterMs = ms ?? (motion.reducedMotion ? REDUCED_MS : ENTER_MS)
  const exitMs = ms ?? (motion.reducedMotion ? REDUCED_MS : EXIT_MS)
  /** Whether it has collapsed all the way, so it draws nothing. */
  const [shut, setShut] = useState(!open)
  const shown = useRef(children)
  if (open) shown.current = children
  /** The content's own height, once laid out. */
  const natural = useSharedValue(0)
  /**
   * With `resize`, the height it is drawn at once open, easing to `natural`;
   * below 0 until its content has laid out. An empty content's is 0.
   */
  const held = useSharedValue(-1)
  /** How far open it is: 0 shut, 1 open. */
  const progress = useSharedValue(open && !appear ? 1 : 0)
  /**
   * With `gentleClose`, its opacity, which eases out on its own clock while
   * the height eases in and out: it is already fading in the first frame,
   * so no line of it goes from full to gone in one.
   */
  const fade = useSharedValue(open && !appear ? 1 : 0)
  const [clipped, setClipped] = useState(open && appear)
  /** With `resize`, clipped while its height eases to a new content height. */
  const [resizing, setResizing] = useState(false)
  /**
   * With `resize` on a phone, whether its content has laid out once, so its
   * held height stands in for it and the content lies over it, out of the
   * flow (`freed`). Yoga lays a child of a view of a set height out no taller
   * than that height unless the view scrolls: a content left in the flow of
   * the held height could never grow past it, a line that wraps to a second
   * one drawn cut off at the first, and would never report the height to
   * ease to. Laid over it from its top, it lays out at its own height.
   */
  const [free, setFree] = useState(false)
  const settled = useRef(open && !appear)
  const first = useRef(true)
  /** Which opening or collapse is running, so one replaced ends nothing. */
  const moving = useRef(0)
  const moved = useCallback((which: number, opened: boolean): void => {
    if (which !== moving.current) return
    if (opened) {
      settled.current = true
      setClipped(false)
    } else setShut(true)
  }, [])
  const inner = useAnimatedRef<Animated.View>()
  useEffect(() => {
    const opening = first.current ? open && appear : true
    first.current = false
    if (!opening) return
    settled.current = false
    setClipped(true)
    if (open) setShut(false)
    const which = ++moving.current
    // On a phone a settled view does not listen for its layout (see
    // `listens`): it measures what it shows as it starts to collapse.
    if (!web && !open)
      scheduleOnUI(() => {
        'worklet'
        const box = measure(inner)
        if (box != null) natural.value = box.height
      })
    const duration = open ? enterMs : exitMs
    if (fades)
      fade.value = steadyTiming(open ? 1 : 0, {
        duration,
        // Opening, `gentle` fades in with the height: a line it uncovers
        // half-way shows half, never whole in one frame. Under Reduce Motion,
        // where its short change reads as a cross-fade, it fades in on a
        // straight line: a busy web page that drops a frame or two still
        // draws it part-way, where an ease in and out would go from nothing
        // to whole between two frames.
        easing:
          open && gentle
            ? motion.reducedMotion
              ? Easing.linear
              : easeInOutCubic
            : easeOutCubic
      })
    progress.value = steadyTiming(
      open ? 1 : 0,
      {
        duration,
        easing: (open ? gentle : fades) ? easeInOutCubic : easeOutCubic
      },
      finished => {
        'worklet'
        if (finished === true) scheduleOnRN(moved, which, open)
      }
    )
    const timer = setTimeout(() => {
      moved(which, open)
    }, duration + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
    // Only a change of `open` moves it; `appear` counts at the first draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const laidOut = useRef<number | undefined>(undefined)
  /** Which resize is running, as `moving`. */
  const sizing = useRef(0)
  /** With `resize`, whether its height is easing to a new content height. */
  const easing = useRef(false)
  const resized = useCallback((which: number): void => {
    if (which !== sizing.current) return
    easing.current = false
    setResizing(false)
  }, [])
  const sized = useAnimatedStyle(() => ({
    height:
      progress.value >= 1
        ? resizes && held.value >= 0
          ? Math.max(held.value, least)
          : 'auto'
        : Math.max(natural.value * progress.value, least),
    opacity: fades ? fade.value : progress.value,
    marginTop: -gap * (1 - progress.value)
  }))
  const absent = !open && shut
  /**
   * On the web, checks in each render, before the browser paints it, whether
   * the content now lays out at a height other than the one it holds, and
   * clips then. Its layout event comes only after that frame is drawn: until
   * then the content would overflow the height it holds, unclipped, and a
   * scroller around it would show a scrollbar for that frame, narrowing
   * everything in it. Reading the height lays the page out, once a render.
   */
  useLayoutEffect(() => {
    if (!web || !resizes || absent || !settled.current) return
    const was = laidOut.current
    const node = inner.current as unknown as HTMLElement | null
    if (was === undefined || node == null || !('offsetHeight' in node)) return
    // As its layout event measures it.
    const height = node.offsetHeight
    if (height === 0 || height === was) return
    setResizing(true)
  })
  if (absent) return null
  /**
   * Whether it listens for its content's layout. On a phone a layout event
   * comes for every move, too: a settled view in a long list (a pool row)
   * would send one on every frame that a row above it grows or collapses.
   * It listens while it opens or shuts, or eases its own height.
   */
  const listens = web || resizes || clipped
  return (
    <Animated.View
      testID={testID}
      style={[
        style,
        (clipped || resizing) && (web ? clipWeb : clipPhone),
        sized
      ]}
    >
      <Animated.View
        ref={inner}
        style={free && freed}
        onLayout={
          listens
            ? event => {
                const { width, height } = event.nativeEvent.layout
                // Not drawn at all, as on a page hidden behind another: it
                // has no height to ease from or to.
                if (width === 0 && height === 0) return
                const was = laidOut.current
                laidOut.current = height
                natural.value = height
                if (!resizes) return
                // From here on its held height is set (below, or before).
                if (!web) setFree(true)
                if (!settled.current || was === undefined) {
                  held.value = height
                  return
                }
                // It only moved: it is at this height, or on its way there.
                // Clipped as it rendered a height it came back from, it clips
                // no more.
                if (was === height) {
                  if (!easing.current) setResizing(false)
                  return
                }
                // Open and settled: ease from the height it shows to the new one.
                // A content that changes on every frame, as a row in it grows
                // or collapses, moves the height on with it.
                setResizing(true)
                easing.current = true
                const which = ++sizing.current
                held.value = steadyTiming(
                  height,
                  {
                    duration: enterMs,
                    easing: resize === 'gentle' ? easeInOutCubic : easeOutCubic
                  },
                  finished => {
                    'worklet'
                    if (finished === true) scheduleOnRN(resized, which)
                  }
                )
              }
            : undefined
        }
      >
        {shown.current}
      </Animated.View>
    </Animated.View>
  )
}

/**
 * How it clips while it is shorter than its content. A phone draws both the
 * same, but Yoga lays a text inside a view of a set height out no taller
 * than that height, unless the view scrolls: hidden, a card of text opening
 * from nothing would learn its padding's height alone, ease to that, and
 * jump to its full height at the end.
 */
export const clipping = {
  overflow: Platform.OS === 'web' ? 'hidden' : 'scroll'
} as const
const clipWeb = { overflow: 'hidden' } as const
const clipPhone = { overflow: 'scroll' } as const

/**
 * A `resize` content on a phone once laid out: over its view from the top,
 * as wide, at its own height (`free`).
 */
const freed = { position: 'absolute', top: 0, left: 0, right: 0 } as const

/**
 * The least height it is drawn at. On a phone, Yoga gives what is inside a
 * view of no height no height either, without laying it out, so an opening
 * one would never learn how high its content is: it keeps a sliver, less
 * than a pixel.
 */
export const LEAST_HEIGHT = Platform.OS === 'web' ? 0 : 0.1
const LEAST_PHONE_HEIGHT = 0.1

/** One item of `useKept`: shut while it collapses after it was taken away. */
export interface Kept<T> {
  key: string
  item: T
  open: boolean
  /** Added after the list was first drawn, so it grows in. */
  appear: boolean
}

/**
 * The most items of a list that ease in, or out, for one change: about a
 * phone's screen of rows. Each lays the list out again on every frame.
 */
export const MOST_EASED = 10

/**
 * `items`, with each one just taken away kept in its place, shut, for
 * longer than an `Expanding` takes to collapse it (one that has collapsed
 * draws nothing); an item that comes back before then opens again where it
 * is. Of a change of more than `MOST_EASED` items the first ones ease; the
 * rest come drawn or go at once (`useBulkChanges` tells the list, which can
 * cross-fade whole instead).
 */
export function useKept<T>(
  items: readonly T[],
  keyOf: (item: T) => string
): Array<Kept<T>> {
  const motion = useStateMotion()
  const exitMs = motion.reducedMotion ? REDUCED_MS : EXIT_MS
  const initial = useRef<Set<string> | null>(null)
  const drawn = useRef<Array<Kept<T>>>([])
  const gone = useRef(new Set<string>())
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const current = items.map(item => ({ key: keyOf(item), item }))
  initial.current ??= new Set(current.map(one => one.key))
  const first = initial.current
  const now = new Set(current.map(one => one.key))
  // One that leaves was not there from the first draw when it comes back:
  // it grows in like any other that arrives later.
  for (const key of first) if (!now.has(key)) first.delete(key)
  const before = new Set(drawn.current.map(one => one.key))
  const arrived = current.filter(one => !before.has(one.key))
  for (const one of arrived.slice(MOST_EASED)) first.add(one.key)
  const left = drawn.current.filter(was => was.open && !now.has(was.key))
  for (const was of left.slice(MOST_EASED)) gone.current.add(was.key)
  const result: Array<Kept<T>> = current.map(one => ({
    ...one,
    open: true,
    appear: !first.has(one.key)
  }))
  // Each one that has left goes back after the nearest one that was above
  // it and is still drawn, or first.
  drawn.current.forEach((was, index) => {
    if (now.has(was.key) || gone.current.has(was.key)) return
    let at = 0
    for (let above = index - 1; above >= 0; above--) {
      const found = result.findIndex(
        one => one.key === drawn.current[above].key
      )
      if (found >= 0) {
        at = found + 1
        break
      }
    }
    result.splice(at, 0, { ...was, open: false })
  })
  for (const key of now) gone.current.delete(key)
  drawn.current = result
  const leaving = result
    .filter(one => !one.open)
    .map(one => one.key)
    .join('\n')
  useEffect(() => {
    if (leaving === '') return
    const keys = leaving.split('\n')
    const timer = setTimeout(() => {
      for (const key of keys) gone.current.add(key)
      redraw()
    }, exitMs + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [leaving, exitMs])
  return result
}

/**
 * Counts the changes of `keys` too large to ease item by item (more than
 * `MOST_EASED` come or go at once): a list that cross-fades on it moves as
 * one view, however many rows an import brings.
 */
export function useBulkChanges(keys: readonly string[]): number {
  const held = useRef<{ keys: ReadonlySet<string>; changes: number }>(undefined)
  const now = new Set(keys)
  held.current ??= { keys: now, changes: 0 }
  const was = held.current.keys
  const moved =
    keys.filter(key => !was.has(key)).length +
    [...was].filter(key => !now.has(key)).length
  if (moved > 0)
    held.current = {
      keys: now,
      changes: held.current.changes + (moved > MOST_EASED ? 1 : 0)
    }
  return held.current.changes
}

/** `children` by key, as `useKept` keeps them. */
export function useKeptChildren(
  children: React.ReactNode
): Array<Kept<React.ReactNode>> {
  const rows = React.Children.toArray(children)
  return useKept(rows, row =>
    React.isValidElement(row) ? String(row.key) : String(rows.indexOf(row))
  )
}
