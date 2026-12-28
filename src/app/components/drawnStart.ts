import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'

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
