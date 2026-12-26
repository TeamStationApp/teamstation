import {
  ReduceMotion,
  type SharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { holdHeaderGlass } from './pinnedGlass'
import { EASE_OUT, FADE_IN_MS, FADE_OUT_MS } from './presenceMotion'

/** How long a reveal waits for a layout that never comes. */
export const ARRIVE_LATEST_MS = 600

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
export const timing = (
  duration: number
): {
  duration: number
  easing: typeof EASE_OUT
  reduceMotion: ReduceMotion
} => ({
  duration,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
})
const LEAVE = timing(FADE_OUT_MS)
const RETURN = timing(FADE_IN_MS)

/**
 * With Reduce Motion: makes `move` while the page is faded out, in the one
 * fade that reveals the field just focused, or in one of its own when no
 * reveal comes.
 */
export type FadeWith = (move: () => void) => void

/** The cross-fade that stands in for a page's motion, with Reduce Motion on. */
export interface PageFade {
  /** Makes `move` while the column is out: at once, or once it has faded. */
  fade: (move: () => void) => void
  beside: FadeWith
  /** Makes the move given to `beside` now: the reveal it waited for is here. */
  flush: () => void
  /** Counts the time the column stays out from now, if it is out. */
  stay: () => void
  start: () => void
  /** Ends it all: the column back, no move left, the header's glass let go. */
  stop: () => void
}

/**
 * Fades the column of `page` by `opacity`. `outMs` answers how long the column
 * stays out from now, asked as each move is made.
 */
export function pageFade(
  page: object,
  opacity: SharedValue<number>,
  outMs: () => number
): PageFade {
  let live = false
  /** The column is there, going, or out. */
  let column: 'in' | 'leaving' | 'out' = 'in'
  let moves: Array<() => void> = []
  let frame: number | undefined
  let returning: ReturnType<typeof setTimeout> | undefined
  /** A move of the content's own that waits for the next reveal. */
  let besides: (() => void) | undefined
  let waiting: ReturnType<typeof setTimeout> | undefined

  const back = (): void => {
    if (column === 'in') holdHeaderGlass(page, false)
  }
  const comeBack = (): void => {
    clearTimeout(returning)
    returning = setTimeout(() => {
      column = 'in'
      scheduleOnUI(() => {
        'worklet'
        opacity.value = withTiming(1, RETURN, finished => {
          if (finished === true) scheduleOnRN(back)
        })
      })
    }, outMs())
  }
  const gone = (): void => {
    if (!live) return
    column = 'out'
    const due = moves
    moves = []
    for (const move of due) move()
    comeBack()
  }
  const fade = (move: () => void): void => {
    // The UI thread can ask for a move after the page has gone: the header's
    // glass held for it then would never be let go.
    if (!live) return
    if (column === 'out') {
      move()
      comeBack()
      return
    }
    moves.push(move)
    if (column === 'leaving') return
    column = 'leaving'
    // The column's panes may be drawing the header's glass: the header draws
    // its own first, and the fade starts on the frame after it has.
    holdHeaderGlass(page, true)
    frame = requestAnimationFrame(() => {
      scheduleOnUI(() => {
        'worklet'
        opacity.value = withTiming(0, LEAVE, finished => {
          if (finished === true) scheduleOnRN(gone)
        })
      })
    })
  }
  const flush = (): void => {
    clearTimeout(waiting)
    const move = besides
    besides = undefined
    if (move != null) fade(move)
  }

  return {
    fade,
    // One fade for both, not a jump or a blink before the keyboard's own.
    beside: move => {
      besides = move
      clearTimeout(waiting)
      waiting = setTimeout(flush, ARRIVE_LATEST_MS)
    },
    flush,
    stay: () => {
      if (column === 'out') comeBack()
    },
    start: () => {
      live = true
    },
    stop: () => {
      live = false
      besides = undefined
      moves = []
      if (column !== 'in') opacity.value = 1
      column = 'in'
      clearTimeout(returning)
      clearTimeout(waiting)
      if (frame != null) cancelAnimationFrame(frame)
      holdHeaderGlass(page, false)
    }
  }
}
