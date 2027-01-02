import { act } from 'react'

/**
 * A clock a test turns by hand, for animations measured frame by frame.
 *
 * Reanimated on the web takes an animation's start from `performance.now()`
 * and advances it on `requestAnimationFrame`. This replaces both: frames run
 * only inside `advance`, in 16 ms steps, each with its own timestamp, which is
 * recorded so a test can compute where an easing curve should be at the last
 * frame actually run rather than at a time that falls between frames.
 *
 * `restore` gives back the clock it was put in over, so the last clock put on
 * comes off first. A test that restores it in `afterEach` over a steady clock
 * needs that one on for its suite (`onSteadyClock`): `steadily` has taken its
 * own off by then, and `restore` would put back a clock that has stopped.
 */
export interface FrameClock {
  /** Steps `ms` in 16 ms frames, running what each frame has queued. */
  advance: (ms: number) => void
  /** Passes `ms` with no frame drawn, as a phone kept busy does. */
  stall: (ms: number) => void
  /** Runs one frame, `ms` after the last: a late one, past 16. */
  frame: (ms: number) => void
  now: () => number
  /** How many callbacks wait for the next frame. */
  waiting: () => number
  /** The timestamps of every frame run so far. */
  frames: number[]
  restore: () => void
}

export const FRAME_MS = 16

export function installFrameClock(start = 1000): FrameClock {
  const scope = globalThis as unknown as {
    requestAnimationFrame: (callback: FrameRequestCallback) => number
    cancelAnimationFrame: (id: number) => void
  }
  const windowScope = window as unknown as typeof scope
  const saved = {
    request: scope.requestAnimationFrame,
    cancel: scope.cancelAnimationFrame,
    windowRequest: windowScope.requestAnimationFrame,
    windowCancel: windowScope.cancelAnimationFrame,
    now: Object.getOwnPropertyDescriptor(performance, 'now')
  }
  let time = start
  let next = 1
  let queue = new Map<number, FrameRequestCallback>()
  const frames: number[] = []
  const request = (callback: FrameRequestCallback): number => {
    const id = next++
    queue.set(id, callback)
    return id
  }
  const cancel = (id: number): void => {
    queue.delete(id)
  }
  scope.requestAnimationFrame = request
  scope.cancelAnimationFrame = cancel
  windowScope.requestAnimationFrame = request
  windowScope.cancelAnimationFrame = cancel
  performance.now = () => time
  const frame = (ms: number): void => {
    time += ms
    frames.push(time)
    const due = queue
    queue = new Map()
    for (const callback of due.values()) callback(time)
  }
  return {
    frames,
    now: () => time,
    frame,
    waiting: () => queue.size,
    advance(ms: number): void {
      const steps = Math.round(ms / FRAME_MS)
      for (let step = 0; step < steps; step++) frame(FRAME_MS)
    },
    stall(ms: number): void {
      time += ms
    },
    restore(): void {
      scope.requestAnimationFrame = saved.request
      scope.cancelAnimationFrame = saved.cancel
      windowScope.requestAnimationFrame = saved.windowRequest
      windowScope.cancelAnimationFrame = saved.windowCancel
      // The clock's own `now` shadowed the prototype's, or that of the steady
      // clock it was put in over; this gives back whichever it was.
      if (saved.now == null) delete (performance as { now?: () => number }).now
      else Object.defineProperty(performance, 'now', saved.now)
    }
  }
}

/**
 * Runs `ms` of a clock's frames under React's `act`, drawing after each what
 * Reanimated changed in it.
 */
export async function runFrames(clock: FrameClock, ms: number): Promise<void> {
  await act(async () => {
    for (let passed = 0; passed < ms; passed += FRAME_MS) {
      clock.advance(FRAME_MS)
      // Reanimated draws a frame's values in a microtask of their own.
      await Promise.resolve()
    }
  })
}

/**
 * Turns the clock a frame at a time until `met`, or for two seconds of it.
 * What each frame draws is seen before the next: a machine that
 * stalls takes longer over a fade, and never draws less of it.
 */
export async function framesUntil(
  clock: FrameClock,
  met: () => boolean
): Promise<void> {
  for (let ran = 0; ran < 2000 && !met(); ran += FRAME_MS)
    await act(async () => {
      clock.advance(FRAME_MS)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
}

/** The x and y offsets of an element's inline `transform`, in px. */
export function translationOf(element: HTMLElement): { x: number; y: number } {
  const transform = element.style.transform
  const x = /translateX\((-?[\d.e-]+)px\)/.exec(transform)
  const y = /translateY\((-?[\d.e-]+)px\)/.exec(transform)
  return { x: x == null ? 0 : Number(x[1]), y: y == null ? 0 : Number(y[1]) }
}
