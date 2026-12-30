import {
  type AnimationObject,
  cancelAnimation,
  defineAnimation,
  type SharedValue
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

/** The most of its time an animation takes in one frame: two at 60 a second. */
const STEP = 34

/** One frame at 60 a second: the most for what is short, or barely seen. */
export const ONE_FRAME = 17

/**
 * For what eases at once with the render it comes in: the most its first
 * frames play, in ms. A phone can play four or five before it shows that
 * render, and whole ones, as the ease is steepest, would be seen as a jump.
 */
export const FIRST_STEPS: readonly number[] = [5, 5, 5, 10]

/**
 * Stops what moves these where they are, for a new move that waits to start:
 * they would go on to the old end meanwhile, and be told to have reached it.
 * Read on the UI thread, so that a value just set there is not lost.
 */
export function standStill(...values: Array<SharedValue<number>>): void {
  scheduleOnUI(() => {
    'worklet'
    for (const value of values) cancelAnimation(value)
  })
}

/**
 * Has an animation keep time by the frames drawn. Where the phone draws none
 * for a while (its keyboard coming up can hold the app for the length of an
 * entrance) it goes on from where it was seen last, rather than landing
 * at its end in the next frame, never seen to move. `most` is the most of its
 * time it takes in one frame, and `first` that in each of the first ones.
 * Values given in one render are timed from moments apart: with `first`, each
 * plays the whole of its first step in the first frame, and they keep level.
 */
export function paced<T extends number>(
  animation: T,
  most = STEP,
  first: readonly number[] = []
): T {
  'worklet'
  const starting = animation as unknown as
    AnimationObject<number> | (() => AnimationObject<number>)
  return defineAnimation<AnimationObject<number>>(starting, () => {
    'worklet'
    const inner = typeof starting === 'function' ? starting() : starting
    let clock = 0
    let given = 0
    let last = 0
    let steps = 0
    return {
      isHigherOrder: true,
      current: inner.current,
      // Its own answer to Reduce Motion stands.
      reduceMotion: inner.reduceMotion,
      onStart: (outer, value, now, previous) => {
        clock = now
        given = now
        last = now
        steps = 0
        inner.onStart(inner, value, now, previous)
        outer.current = inner.current
      },
      onFrame: (outer, now) => {
        const passed = Math.max(0, now - last)
        // The frame it is given in plays nothing, and is not the first. The
        // first can be timed from before that.
        const begins = steps === 0 && now !== given
        clock +=
          begins && first.length > 0
            ? first[0]
            : Math.min(passed, first[steps] ?? most)
        if (begins || passed > 0) steps++
        last = now
        const finished = inner.onFrame(inner, clock)
        outer.current = inner.current
        return finished
      },
      callback: (finished?: boolean) => {
        inner.callback?.(finished)
      }
    }
  }) as unknown as T
}
