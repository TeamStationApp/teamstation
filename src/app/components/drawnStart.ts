import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

/**
 * Frames a change waits on the phones before it moves. What changes is drawn
 * in the commit that brings it, others often follow (the focus moves on, a
 * save answers), and until they are on the screen a phone draws no step of an
 * animation: one begun at once was over, or two thirds over, when first seen.
 * What waits is paced as well (`paced`), for a commit or a keyboard that holds
 * the phone up later than that.
 */
export const START_FRAMES = 4

/** Frames a change waits before it eases: `START_FRAMES`, or none on the web. */
export const startFrames = (): number =>
  Platform.OS === 'web' ? 0 : START_FRAMES

/**
 * Runs `move` once `frames` frames have been drawn, counted by the thread that
 * draws. A phone that is busy with a large commit draws none for a while, and
 * the frames the app counts (`useDrawnStart`) go by meanwhile: what follows
 * would be drawn in one with what it was to follow. The function returned
 * drops it.
 */
export function afterDrawn(frames: number, move: () => void): () => void {
  let on = true
  const tell = (): void => {
    if (on) move()
  }
  scheduleOnUI(() => {
    'worklet'
    let left = frames
    const look = (): void => {
      left--
      if (left > 0) requestAnimationFrame(look)
      else scheduleOnRN(tell)
    }
    requestAnimationFrame(look)
  })
  return () => {
    on = false
  }
}

/** Starts a motion once its commits are drawn. */
export interface DrawnStart {
  /** Runs `move` after `frames` frames, in place of one still waiting. */
  begin: (frames: number, move: () => void) => void
  /** Drops the one waiting. */
  drop: () => void
}

/** The view's `DrawnStart`; one still waiting as the view goes is dropped. */
export function useDrawnStart(): DrawnStart {
  const waiting = useRef<number | undefined>(undefined)
  const start = useRef<DrawnStart>({
    begin: (frames, move) => {
      start.drop()
      const wait = (left: number): void => {
        waiting.current = requestAnimationFrame(() => {
          waiting.current = undefined
          if (left > 1) wait(left - 1)
          else move()
        })
      }
      wait(frames)
    },
    drop: () => {
      if (waiting.current != null) cancelAnimationFrame(waiting.current)
      waiting.current = undefined
    }
  }).current
  useEffect(() => start.drop, [start])
  return start
}
