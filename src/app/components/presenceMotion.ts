import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef
} from 'react'
import { Platform } from 'react-native'
import {
  type BaseAnimationBuilder,
  Easing,
  FadeIn,
  FadeOut,
  FadingTransition,
  LinearTransition,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useDrawnStart } from './drawnStart'
import { ONE_FRAME, paced, standStill } from './pacedMotion'
import { useMotionPreference } from './useMotionPreference'

const easeOut = Easing.bezierFn(0.2, 0.9, 0.3, 1)

/**
 * Eases to a stop, with no overshoot: the app's screen transitions' curve,
 * for `withTiming`. The web plays a layout animation's builder only at a
 * constant rate or speeding up, so the builders here fade, but for `WEB_SLIDE`.
 */
export const EASE_OUT = (progress: number): number => {
  'worklet'
  // A first frame can arrive a moment before the animation's start time, and
  // the curve would carry that negative progress back past the start value,
  // steeply at its start (as `capsuleMotion` clamps its own).
  return easeOut(Math.min(1, Math.max(0, progress)))
}

/** `EASE_OUT` as a CSS timing function, for what the browser itself eases. */
export const EASE_OUT_CSS = 'cubic-bezier(0.2, 0.9, 0.3, 1)'

/**
 * What floats and grows from the control it belongs to (`GrowPresence`, the
 * web's menus): the size it starts at, and how long it comes and goes.
 */
export const GROW_FROM = 0.3
export const GROW_IN_MS = 160
export const GROW_OUT_MS = 120

/** `progress` from 0 to 1, for a curve that would run backwards before 0. */
const within = (progress: number): number => {
  'worklet'
  return Math.min(1, Math.max(0, progress))
}

/**
 * A fade's curve, for `withTiming`: it eases out gently, so a slow frame
 * (many rows drawn at once) still shows what fades part of the way.
 */
export const FADE_EASE = (progress: number): number => {
  'worklet'
  const left = 1 - within(progress)
  return 1 - left * left
}

/**
 * The curve what grows, shrinks or moves what is below it takes: a cubic ease
 * out, gentler at its start than `EASE_OUT`, so a slow frame does not take a
 * whole row away.
 */
export const SIZE_EASE = (progress: number): number => {
  'worklet'
  const left = 1 - within(progress)
  return 1 - left * left * left
}

// Each builder here is the motion the viewer's Reduce Motion setting already
// chose (`useMotionPreference`), so Reanimated's own reading of that setting
// must not skip it as well.

const FADE_IN_MS = 160
/** How long `FADE_OUT` takes. */
export const FADE_OUT_MS = 120

/**
 * How long a change that waits for its commit takes on the phones, either way:
 * the curve is most of the way in two frames of a shorter one, and a phone
 * that drops the first shows a jump.
 */
const DRAWN_MS = 220

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = FadeIn.duration(FADE_IN_MS).reduceMotion(
  ReduceMotion.Never
)

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = FadeOut.duration(FADE_OUT_MS).reduceMotion(
  ReduceMotion.Never
)

/**
 * A `Reveal`'s `onGone` for a row of a virtualized list, called with the
 * row's key. With Reduce Motion on a `Reveal` says it has gone as its fade
 * starts, and a list whose row is dropped then moves the row's place away
 * under what still fades: the row is dropped once the fade is over.
 */
export function useGoneRow(drop: (key: string) => void): (key: string) => void {
  const reduced = useMotionPreference(true)
  const latest = useRef(drop)
  latest.current = drop
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const held = timers.current
    return () => {
      for (const timer of held) clearTimeout(timer)
    }
  }, [])
  return useCallback(
    key => {
      if (!reduced) {
        latest.current(key)
        return
      }
      const timer = setTimeout(
        () => {
          timers.current.delete(timer)
          latest.current(key)
        },
        // A few frames more, for a fade that started late.
        FADE_OUT_MS + 50
      )
      timers.current.add(timer)
    },
    [reduced]
  )
}

/**
 * On the web, before `box` goes by `FADE_OUT`: Reanimated then moves what it
 * holds into a stand-in, where each `FADE_IN` or cross-fade to a new place
 * (`useMovedTransition`) that has played in it would play over again, so
 * those are taken off first. (Reanimated takes off only animations made with
 * values of their own, and one of those, once over, leaves its view out of
 * the page's flow.)
 */
export function settleFades(box: unknown): void {
  if (Platform.OS !== 'web' || box == null) return
  const played = (box as HTMLElement).querySelectorAll<HTMLElement>(
    '[style*="animation-name"]'
  )
  // One still playing is Reanimated's to end: cut off, it would put its view
  // out of the flow.
  for (const node of played)
    if (
      node.style.animationName === 'FadeIn' ||
      node.getAnimations?.().length === 0
    )
      node.style.animationName = ''
}

/**
 * The web fades out over the first fifth of the transition and in over its
 * last two, the apps over a half each: 80 ms out on both.
 */
const CROSS_FADE_MS = Platform.OS === 'web' ? 400 : 160
const CROSS_FADE = FadingTransition.duration(CROSS_FADE_MS).reduceMotion(
  ReduceMotion.Never
)

/**
 * A number behind what changes its look where it stands, an opacity or a mix
 * of two colours: it eases to each new one from where it is, a little faster
 * down than up. Nothing moves, so Reduce Motion keeps it. Given `frames`, as
 * a phone needs where the change comes in a heavy commit, it waits that many,
 * takes longer (`DRAWN_MS`) and is paced by those drawn (`START_FRAMES`).
 * `onDone` hears each number it has reached, and none it turned back from.
 */
export function useEasedValue(
  to: number,
  frames = 0,
  onDone?: (reached: number) => void
): SharedValue<number> {
  const value = useSharedValue(to)
  const heard = useRef(onDone)
  heard.current = onDone
  const tell = useCallback((reached: number) => {
    heard.current?.(reached)
  }, [])
  const start = useDrawnStart()
  const last = useRef(to)
  useLayoutEffect(() => {
    const from = last.current
    if (from === to) return
    last.current = to
    const timing = {
      duration: frames > 0 ? DRAWN_MS : to > from ? FADE_IN_MS : FADE_OUT_MS,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    }
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true) scheduleOnRN(tell, to)
    }
    if (frames === 0) value.value = withTiming(to, timing, done)
    else {
      standStill(value)
      start.begin(frames, () => {
        value.value = paced(withTiming(to, timing, done), ONE_FRAME)
      })
    }
  }, [value, to, frames, start, tell])
  return value
}

/** The style of a view that stands where it is as it dims and brightens. */
export function useEasedOpacity(
  to: number,
  frames = 0,
  onDone?: (reached: number) => void
): ReturnType<typeof useAnimatedStyle<{ opacity: number }>> {
  const opacity = useEasedValue(to, frames, onDone)
  return useAnimatedStyle(() => ({ opacity: opacity.value }))
}

/**
 * The `layout` of a view that what comes and goes above it moves, keeping its
 * own size. Moving, it needs none: what comes and goes eases its own height
 * (`Reveal`), and this view goes along through the layout. With Reduce
 * Motion on, it fades out where it was and in where it goes. On the web that
 * transition draws a view whose own size changed squashed, so there it is
 * given only in the render in which `arrangement`, which names what is above
 * it, changed. One that changes again before that fade is over is given no
 * other, which would start by showing the view whole: it comes back at its
 * newest place in the fade under way.
 */
export function useMovedTransition(
  arrangement: string
): BaseAnimationBuilder | undefined {
  return useMovedTransitions({ only: arrangement }).only
}

/**
 * `useMovedTransition` for several lists at once, each with its own
 * arrangement: for the rows of sections which move themselves. On the web a
 * row that moved along with its section would play the section's move once
 * more on top of it, so it is given one only when its own list changed.
 */
export function useMovedTransitions<K extends string>(
  arrangements: Record<K, string>
): Record<K, BaseAnimationBuilder | undefined> {
  const reduced = useMotionPreference(true)
  const last = useRef(arrangements)
  const was = last.current
  // By the clock the fades themselves run on, which nobody can set.
  const fadesUntil = useRef<Partial<Record<K, number>>>({})
  const now = performance.now()
  useEffect(() => {
    const before = last.current
    if (before === arrangements) return
    last.current = arrangements
    if (!reduced) return
    const at = performance.now()
    for (const key of Object.keys(arrangements) as K[])
      if (
        before[key] !== arrangements[key] &&
        at >= (fadesUntil.current[key] ?? 0)
      )
        fadesUntil.current[key] = at + CROSS_FADE_MS
  })
  const moves: Partial<Record<K, BaseAnimationBuilder>> = {}
  for (const key of Object.keys(arrangements) as K[])
    moves[key] =
      reduced &&
      (Platform.OS !== 'web' ||
        (was[key] !== arrangements[key] &&
          now >= (fadesUntil.current[key] ?? 0)))
        ? CROSS_FADE
        : undefined
  return moves as Record<K, BaseAnimationBuilder | undefined>
}

// `EASE_OUT` itself on the phones, not its curve alone: a first frame that came
// before the start time put every row beyond where it stood. The web reads only
// a curve, and plays it at a constant rate.
const SLIDE = LinearTransition.duration(200)
  .easing(EASE_OUT)
  .reduceMotion(ReduceMotion.Never)
const WEB_SLIDE = LinearTransition.duration(200)
  .easing(Easing.bezier(0.2, 0.9, 0.3, 1))
  .reduceMotion(ReduceMotion.Never)

/** Whether the keys two orders share (each a line of them) changed places. */
function reordered(before: string, after: string): boolean {
  if (before === after) return false
  const was = before.split(' ')
  const is = after.split(' ')
  const held = new Set(is)
  const had = new Set(was)
  return (
    was.filter(key => held.has(key)).join(' ') !==
    is.filter(key => had.has(key)).join(' ')
  )
}

/** The rows, those `order` names in the order it names them; any other keeps its place. */
function inOrder<T extends { key: string }>(
  rows: readonly T[],
  order: string
): readonly T[] {
  const byKey = new Map(rows.map(row => [row.key, row]))
  const held = order.split(' ').filter(key => byKey.has(key))
  const named = new Set(held)
  let next = 0
  return rows.map(row => (named.has(row.key) ? byKey.get(held[next++])! : row))
}

/**
 * The rows of a list to draw, and their `layout` in the render in which they
 * changed places other than by the reader's own drop: a Cancel putting the
 * rows back slides each to its place, or with Reduce Motion fades it out where
 * it was and in where it goes. Rows that only join or leave move none: their
 * own `Reveal`s do. A drop lands in its own gap, so it is given none: its
 * handler turns `dropped` on, and the commit that draws it turns it off. Not
 * the render, which React may run again before that commit.
 *
 * Android works out what a commit moves before the views it drew have told
 * Reanimated of their `layout`, so one given with the move comes too late and
 * the rows jump. There they are drawn once more in the order they had, with
 * the slide, and take their new places a frame later.
 */
export function useReorderedRows<T extends { key: string; shown: boolean }>(
  rows: readonly T[],
  dropped: { current: boolean }
): { rows: readonly T[]; layout: BaseAnimationBuilder | undefined } {
  const reduced = useMotionPreference(true)
  const order = rows
    .filter(row => row.shown)
    .map(row => row.key)
    .join(' ')
  const last = useRef(order)
  // Whether the views have been told of the slide, and the frame that waits
  // for that.
  const told = useRef(false)
  const frame = useRef<number>(undefined)
  const [, drawAgain] = useReducer((count: number) => count + 1, 0)
  const moves = reordered(last.current, order) && !dropped.current
  const holds = moves && !reduced && Platform.OS === 'android' && !told.current
  useEffect(() => {
    if (holds) {
      frame.current ??= requestAnimationFrame(() => {
        frame.current = undefined
        told.current = true
        drawAgain()
      })
      return
    }
    last.current = order
    dropped.current = false
    told.current = false
  })
  useEffect(
    () => () => {
      if (frame.current != null) cancelAnimationFrame(frame.current)
      frame.current = undefined
    },
    []
  )
  const slide = Platform.OS === 'web' ? WEB_SLIDE : SLIDE
  return {
    rows: holds ? inOrder(rows, last.current) : rows,
    layout: !moves ? undefined : reduced ? CROSS_FADE : slide
  }
}
