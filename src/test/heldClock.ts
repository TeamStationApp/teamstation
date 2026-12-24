/* eslint-disable @typescript-eslint/unbound-method -- Keep the real clocks to put back. */
import { act } from 'react'
// @ts-expect-error -- The package has no types for its own files.
import AnimatedImplementation from 'react-native-web/dist/cjs/vendor/react-native/Animated/AnimatedImplementation'

/** What React Native's `Animated` starts its animations with. */
type Driver = Record<'delay' | 'loop' | 'sequence' | 'timing', unknown>
const driverOf = ({ delay, loop, sequence, timing }: Driver): Driver => ({
  delay,
  loop,
  sequence,
  timing
})

/** The shortest timer that waits on the held clock: React's own stay real. */
const LONG_TIMER_MS = 100

export interface HeldClock {
  /** Draws the next frame, `ms` on, however long this machine takes over it. */
  frame: (ms?: number) => Promise<void>
  /** Lets `ms` go by with no frame drawn, as on a page nobody sees. */
  pass: (ms: number) => Promise<void>
  release: () => void
}

/**
 * Holds the clock that animations and the app's longer timers run on, so
 * that a slow machine is never past the end of one before its first frame.
 * A test bundle's `animated`, React Native's `Animated`, is one that never
 * moves: it runs for real meanwhile.
 */
export function holdClock(animated: Driver): HeldClock {
  const real = {
    performanceNow: performance.now,
    dateNow: Date.now,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout
  }
  const still = driverOf(animated)
  Object.assign(animated, driverOf(AnimatedImplementation as Driver))
  // A whole number, so that adding to it never rounds: a frame drawn right at
  // the end of an animation is then at its end.
  const started = Math.ceil(real.performanceNow.call(performance))
  const epoch = real.dateNow() - started
  let clock = started
  const timers = new Map<object, { at: number; run: () => void }>()
  performance.now = () => clock
  Date.now = () => epoch + clock
  globalThis.setTimeout = ((
    run: (...args: unknown[]) => void,
    ms = 0,
    ...args: unknown[]
  ) => {
    if (ms < LONG_TIMER_MS) return real.setTimeout(run, ms, ...args)
    const timer = {}
    timers.set(timer, {
      at: clock + ms,
      run: () => {
        run(...args)
      }
    })
    return timer
  }) as typeof setTimeout
  globalThis.clearTimeout = ((timer: object) => {
    if (!timers.delete(timer)) real.clearTimeout(timer as never)
  }) as typeof clearTimeout
  function advance(ms: number): void {
    clock += ms
    for (const [timer, { at, run }] of [...timers])
      if (at <= clock && timers.delete(timer)) run()
  }
  return {
    pass: async ms => {
      await act(async () => {
        advance(ms)
      })
    },
    frame: async (ms = 16) => {
      await act(async () => {
        advance(ms)
        // The animation's own turn, the styles it then draws, and one to spare.
        for (let turn = 0; turn < 3; turn++)
          await new Promise(resolve => requestAnimationFrame(resolve))
      })
    },
    release: () => {
      performance.now = real.performanceNow
      Date.now = real.dateNow
      globalThis.setTimeout = real.setTimeout
      globalThis.clearTimeout = real.clearTimeout
      Object.assign(animated, still)
    }
  }
}
