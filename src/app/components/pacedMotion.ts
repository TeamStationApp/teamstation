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
 * time it takes in one frame.
 */
export function paced<T extends number>(animation: T, most = STEP): T {
  'worklet'
  const starting = animation as unknown as
    AnimationObject<number> | (() => AnimationObject<number>)
  return defineAnimation<AnimationObject<number>>(starting, () => {
    'worklet'
    const inner = typeof starting === 'function' ? starting() : starting
    let clock = 0
    let last = 0
    return {
      isHigherOrder: true,
      current: inner.current,
      // Its own answer to Reduce Motion stands.
      reduceMotion: inner.reduceMotion,
      onStart: (outer, value, now, previous) => {
        clock = now
        last = now
        inner.onStart(inner, value, now, previous)
        outer.current = inner.current
      },
      onFrame: (outer, now) => {
        clock += Math.min(Math.max(0, now - last), most)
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
