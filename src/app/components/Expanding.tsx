import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  type View,
  type ViewStyle
} from 'react-native'
import Animated, {
  Easing,
  measure,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { ContentEase } from './contentEase'
import { outOfReach, useLeavingCopy } from './leavingCopy'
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
 *
 * Under a pinned head it tells each change as it starts (`ContentEase`).
 */
export function Expanding({
  open,
  appear = false,
  gap = 0,
  ms,
  resize = false,
  resizeOn,
  gentleClose = false,
  gentle = false,
  solid = false,
  quiet = false,
  together = false,
  style,
  testID,
  ref,
  onLayout,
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
   * With `resize`, what its content shows, as one key: only a change of height
   * that comes with another key eases, and any other is taken at once. For a
   * long list that draws the rows near the screen, whose height moves as it
   * scrolls by what those rows turn out to measure, and whose rows ease on
   * their own as they come and go: at rest it is as high as its content by
   * layout alone, so what sits below moves in the same frame as such a row.
   */
  resizeOn?: string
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
  /**
   * For content with Liquid Glass in it, which iOS never draws once it was
   * made under a transparent parent: there only its height eases, at full
   * opacity. Elsewhere it changes nothing.
   */
  solid?: boolean
  /**
   * Out of reach while it shuts: hidden from assistive tech, and it takes no
   * touch, so a control that is going cannot be pressed. On the web it takes
   * no focus either: a sheet that closes gives focus back to the button that
   * opened it, and the browser would scroll the closing box to that button.
   */
  quiet?: boolean
  /**
   * Whether, first drawn growing in, it starts once its content has laid out
   * and not as it is drawn: a sibling's `resize` in the same change starts
   * then too, so the two heights add up on one clock and what sits below
   * goes one way.
   */
  together?: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  /** Its outer view, and that view's layout: null while it is shut. */
  ref?: React.Ref<React.ComponentRef<typeof View>>
  onLayout?: (event: LayoutChangeEvent) => void
  children?: React.ReactNode
}): React.ReactElement | null {
  const motion = useStateMotion()
  const resizes = resize !== false
  /** Whether it eases for another `resizeOn` alone. */
  const byKey = resizes && resizeOn !== undefined
  const fades = gentleClose || gentle
  const opaque = solid && Platform.OS === 'ios'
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
   * below 0 until its content has laid out, and with `resizeOn` whenever it
   * is as high as its content by layout alone. An empty content's is 0.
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
  const settled = useRef(open && !appear)
  /** What `open` was when it last began to move, or was first drawn. */
  const movedTo = useRef<boolean | undefined>(undefined)
  /** With `together`, what starts the opening once it has laid out. */
  const waiting = useRef<(() => void) | undefined>(undefined)
  /** Which opening or collapse is running, so one replaced ends nothing. */
  const moving = useRef(0)
  const laidOut = useRef<number | undefined>(undefined)
  /** Which resize is running, as `moving`. */
  const sizing = useRef(0)
  /** Whether a height is easing to a new one, which another then moves on. */
  const easing = useRef(false)
  /** The key as last drawn, and the one its height last eased for. */
  const keyed = useRef(resizeOn)
  keyed.current = resizeOn
  const easedOn = useRef(resizeOn)
  /**
   * With `resizeOn`, whether `held` draws it, whatever its content's height.
   * Only this thread hands the height back to layout (`rest`), so a new key
   * finds either `held` in charge or the height last laid out.
   */
  const fixed = useRef(false)
  /**
   * The height it had as another key came, in the style of the very commit
   * that draws the new content: a shared value is written too late for that,
   * and the new content would stand at its full height for a frame. It goes
   * once `held` draws that height.
   */
  const [pin, setPin] = useState<number | null>(null)
  const pinned = useRef(false)
  /** The content's height, laid out while pinned: what it eases to next. */
  const pending = useRef<number | undefined>(undefined)
  const [pinnedOn, setPinnedOn] = useState(resizeOn)
  if (pinnedOn !== resizeOn) {
    setPinnedOn(resizeOn)
    if (
      byKey &&
      open &&
      pin === null &&
      settled.current &&
      !fixed.current &&
      laidOut.current !== undefined
    )
      setPin(laidOut.current)
  }
  /** Hands the height back to layout, once nothing eases it or is about to. */
  const rest = useCallback((): void => {
    if (
      !fixed.current ||
      easing.current ||
      pending.current !== undefined ||
      !settled.current ||
      easedOn.current !== keyed.current
    )
      return
    fixed.current = false
    held.value = -1
    setResizing(false)
  }, [held])
  const moved = useCallback(
    (which: number, opened: boolean): void => {
      if (which !== moving.current) return
      if (opened) {
        settled.current = true
        setClipped(false)
        rest()
        return
      }
      setShut(true)
      if (keyed.current === undefined) return
      // Opened again, its content is laid out anew.
      sizing.current++
      easing.current = false
      fixed.current = false
      laidOut.current = undefined
      held.value = -1
      setResizing(false)
    },
    [held, rest]
  )
  const inner = useAnimatedRef<Animated.View>()
  const tell = useContext(ContentEase)
  useEffect(() => {
    // Pinned, it starts from the pin's height once `held` has it.
    if (pin !== null) return
    const was = movedTo.current
    movedTo.current = open
    if (was === undefined ? !(open && appear) : was === open) return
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
    let timer: ReturnType<typeof setTimeout> | undefined
    const start = (): void => {
      waiting.current = undefined
      clearTimeout(timer)
      // Closing from a height it never read, it tells nothing: the head then
      // follows it frame by frame.
      const height = laidOut.current
      if (open) tell?.((height ?? 0) + gap, duration)
      else if (height !== undefined) tell?.(-height - gap, duration)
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
      timer = setTimeout(() => {
        moved(which, open)
      }, duration + STALL_MS)
    }
    if (together && open && appear && laidOut.current === undefined) {
      waiting.current = start
      // A content that never lays out opens all the same.
      timer = setTimeout(start, STALL_MS)
    } else start()
    return () => {
      waiting.current = undefined
      clearTimeout(timer)
    }
    // Only a change of `open` moves it; `appear` counts at the first draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pin === null])
  const resized = useCallback(
    (which: number): void => {
      if (which !== sizing.current) return
      easing.current = false
      if (keyed.current === undefined) setResizing(false)
      else rest()
    },
    [rest]
  )
  /**
   * Eases from the height it shows to `height`. A content that changes on
   * every frame, as a row in it grows or collapses, moves the height on with it.
   */
  const ease = (height: number, from?: number): void => {
    if (from !== undefined && enterMs >= LEAST_TOLD_MS)
      tell?.(height - from, enterMs)
    easedOn.current = keyed.current
    easing.current = true
    setResizing(true)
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
  const handOver = useCallback((): void => {
    fixed.current = true
    if (pending.current !== undefined) setResizing(true)
    setPin(null)
  }, [])
  useLayoutEffect(() => {
    if (pin !== null) {
      pinned.current = true
      if (Platform.OS === 'web') {
        // On the page's one thread the view is drawn at it early in the next
        // frame, before what asks for that frame after it.
        held.value = pin
        requestAnimationFrame(handOver)
        return
      }
      scheduleOnUI(() => {
        'worklet'
        held.value = pin
        // By the next frame the view is drawn at it.
        requestAnimationFrame(() => {
          scheduleOnRN(handOver)
        })
      })
      return
    }
    if (!pinned.current) return
    pinned.current = false
    const height = pending.current
    pending.current = undefined
    if (height === undefined) rest()
    else ease(height, held.value)
    // Only a pin that comes or goes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin])
  // A change that left the height as it was is over too: a scroll after it
  // is not eased in its place.
  useEffect(() => {
    if (resizeOn === undefined) return
    const spent = setTimeout(() => {
      easedOn.current = resizeOn
      rest()
    }, KEY_MS)
    return () => {
      clearTimeout(spent)
    }
  }, [resizeOn, rest])
  const sized = useAnimatedStyle(() => ({
    height:
      progress.value >= 1
        ? resizes && held.value >= 0
          ? Math.max(held.value, LEAST_HEIGHT)
          : 'auto'
        : Math.max(
            // Shutting or opening as it eases, it goes on from where it is.
            (byKey && held.value >= 0 ? held.value : natural.value) *
              progress.value,
            LEAST_HEIGHT
          ),
    opacity: opaque ? 1 : fades ? fade.value : progress.value,
    marginTop: -gap * (1 - progress.value)
  }))
  const leaving = useLeavingCopy(quiet && !open)
  if (!open && shut) return null
  /**
   * Whether it listens for its content's layout. On a phone a layout event
   * comes for every move, too: a settled view in a long list (a pool row)
   * would send one on every frame that a row above it grows or collapses.
   * It listens while it opens or shuts, or eases its own height.
   */
  const listens = web || resizes || clipped
  const content = (
    <Animated.View
      ref={inner}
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
              waiting.current?.()
              if (!resizes) return
              if (byKey) {
                if (was === height) return
                if (pinned.current) pending.current = height
                else if (settled.current && !fixed.current) return
                else if (
                  was !== undefined &&
                  (easing.current ||
                    settled.current ||
                    easedOn.current !== keyed.current)
                ) {
                  if (!fixed.current) held.value = was
                  fixed.current = true
                  ease(height, was)
                } else {
                  // Opening or shutting, it takes a height of its own at once.
                  easedOn.current = keyed.current
                  fixed.current = true
                  held.value = height
                }
                return
              }
              if (!settled.current || was === undefined) {
                held.value = height
                return
              }
              // It only moved: it is at this height, or on its way there.
              if (was === height) return
              // Open and settled: ease from the height it shows to the new one.
              ease(height, was)
            }
          : undefined
      }
    >
      {shown.current}
    </Animated.View>
  )
  return (
    <Animated.View
      ref={ref}
      testID={testID}
      {...(quiet && outOfReach(!open))}
      {...leaving}
      onLayout={onLayout}
      style={[
        style,
        (clipped || resizing || pin !== null) && clipping,
        pin !== null && pinnedAt(pin),
        sized,
        quiet && !open && { pointerEvents: 'none' }
      ]}
    >
      {resizes && measuring != null ? (
        <Measuring held={held} pin={pin}>
          {content}
        </Measuring>
      ) : (
        content
      )}
    </Animated.View>
  )
}

const web = Platform.OS === 'web'

/** Shorter than a frame it only follows what eases in it, which tells. */
const LEAST_TOLD_MS = 17

/**
 * How long after another `resizeOn` a new height still counts as its own:
 * what it shows may fade out first, and is laid out only then.
 */
const KEY_MS = 500

/**
 * Draws it `height` high whatever `sized` says: that style is written over
 * any `height` given here, on the phones in every commit.
 */
const pinnedAt = (height: number): ViewStyle => {
  const at = Math.max(height, LEAST_HEIGHT)
  return { minHeight: at, maxHeight: at }
}

/**
 * How it clips while it is shorter than its content. A phone draws both the
 * same, but Yoga lays a text inside a view of a set height out no taller
 * than that height, unless the view scrolls: hidden, a card of text opening
 * from nothing would learn its padding's height alone, ease to that, and
 * jump to its full height at the end.
 */
export const clippingOn = (
  os: typeof Platform.OS
): { overflow: 'hidden' | 'scroll' } => ({
  overflow: os === 'web' ? 'hidden' : 'scroll'
})
export const clipping = clippingOn(Platform.OS)

/**
 * The least height it is drawn at. On a phone, Yoga gives what is inside a
 * view of no height no height either, without laying it out, so an opening
 * one would never learn how high its content is: it keeps a sliver, less
 * than a pixel.
 */
export const leastHeightOn = (os: typeof Platform.OS): number =>
  os === 'web' ? 0 : 0.1
export const LEAST_HEIGHT = leastHeightOn(Platform.OS)

/** How far past its content `measuringOn` clips: beyond any shadow. */
const CLIP_ROOM = 48

/**
 * With `resize`, what stands between it and its content. It is drawn at a set
 * height once settled as well, where a phone would lay a text out no taller
 * (`clippingOn`): one that comes to need another line would lose it, and the
 * height it needs would never be known. A view that scrolls lays its content
 * out as tall as it is. That one clips too, so its edges are put well outside
 * the content's, for a button in it to keep its shadow.
 */
export const measuringOn = (os: typeof Platform.OS): ViewStyle | undefined =>
  os === 'web'
    ? undefined
    : {
        overflow: 'scroll',
        margin: -CLIP_ROOM,
        padding: CLIP_ROOM,
        pointerEvents: 'box-none'
      }
const measuring = measuringOn(Platform.OS)

/**
 * The least height of the view of `measuringOn`, which clips: that of what is
 * drawn at `held`, with the room around it. It would otherwise be as low as a
 * shorter new content at once, and cut off the old one, which a
 * `StateCrossFade` lays over it, while that still fades.
 */
export function measuringHeight(held: number): number {
  'worklet'
  return Math.max(held, 0) + 2 * CLIP_ROOM
}

/** The view of `measuringOn`, as tall as `held` has it drawn, or `pin`. */
function Measuring({
  held,
  pin,
  children
}: {
  held: SharedValue<number>
  pin: number | null
  children: React.ReactNode
}): React.ReactElement {
  const roomy = useAnimatedStyle(() => ({
    minHeight: measuringHeight(held.value)
  }))
  return (
    <Animated.View
      style={[
        measuring,
        pin !== null && { height: measuringHeight(pin) },
        roomy
      ]}
    >
      {children}
    </Animated.View>
  )
}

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
 *
 * With another `whole` the list is swapped as one, unseen: every item is drawn
 * at rest, and none that left is kept.
 */
export function useKept<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  whole = ''
): Array<Kept<T>> {
  const motion = useStateMotion()
  const exitMs = motion.reducedMotion ? REDUCED_MS : EXIT_MS
  const initial = useRef<Set<string> | null>(null)
  const drawn = useRef<Array<Kept<T>>>([])
  const gone = useRef(new Set<string>())
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const current = items.map(item => ({ key: keyOf(item), item }))
  const swapped = useRef(whole)
  if (swapped.current !== whole) {
    swapped.current = whole
    initial.current = null
    drawn.current = []
    gone.current.clear()
  }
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

/**
 * Counts the changes of `keys` that put those that stay in another order: a
 * list that cross-fades on it moves as one view, where its rows would trade
 * places in one frame. One that comes or goes alone counts for nothing.
 */
export function useReorders(keys: readonly string[]): number {
  const held = useRef<{ keys: readonly string[]; changes: number }>(undefined)
  held.current ??= { keys, changes: 0 }
  const { keys: was, changes } = held.current
  const now = new Set(keys)
  const before = new Set(was)
  const stayed = was.filter(key => now.has(key))
  const moved = keys
    .filter(key => before.has(key))
    .some((key, at) => key !== stayed[at])
  held.current = { keys, changes: changes + (moved ? 1 : 0) }
  return held.current.changes
}

/** `children` by key, as `useKept` keeps them. */
export function useKeptChildren(
  children: React.ReactNode,
  whole?: string
): Array<Kept<React.ReactNode>> {
  const rows = React.Children.toArray(children)
  return useKept(
    rows,
    row =>
      React.isValidElement(row) ? String(row.key) : String(rows.indexOf(row)),
    whole
  )
}
