import { act } from 'react'

/**
 * A frame clock the test advances: Reanimated reads its start times from
 * `performance.now` and its frames' times from `requestAnimationFrame`, so
 * both stand still until the test steps them, 16 ms a frame. An animation's
 * length is then counted in frames, whatever else the runner is doing. It
 * starts on a whole millisecond, so that ten frames are 160 ms exactly: from
 * a fraction they can add up to 159.99999999999818.
 */
export function frameClock(): {
  now: () => number
  sample: <T>(
    read: () => T,
    ms: number,
    from: number
  ) => Promise<Array<{ at: number; value: T }>>
  stop: () => void
} {
  let time = Math.ceil(performance.now())
  let frames = new Map<number, FrameRequestCallback>()
  let next = 1
  const nowWas = Object.getOwnPropertyDescriptor(performance, 'now')
  const requestWas = Object.getOwnPropertyDescriptor(
    globalThis,
    'requestAnimationFrame'
  )
  const cancelWas = Object.getOwnPropertyDescriptor(
    globalThis,
    'cancelAnimationFrame'
  )
  Object.defineProperty(performance, 'now', {
    configurable: true,
    writable: true,
    value: () => time
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: (callback: FrameRequestCallback) => {
      frames.set(next, callback)
      return next++
    }
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    writable: true,
    value: (id: number) => {
      frames.delete(id)
    }
  })
  return {
    now: () => time,
    sample: async (read, ms, from) => {
      const samples: Array<{ at: number; value: ReturnType<typeof read> }> = []
      while (time - from < ms) {
        time += 16
        const due = [...frames.values()]
        frames = new Map()
        await act(async () => {
          for (const callback of due) callback(time)
          // React, Reanimated's mappers and its callbacks to React run on
          // the runner's own timers.
          await new Promise(resolve => setTimeout(resolve, 4))
        })
        samples.push({ at: time - from, value: read() })
      }
      return samples
    },
    stop: () => {
      if (nowWas == null) Reflect.deleteProperty(performance, 'now')
      else Object.defineProperty(performance, 'now', nowWas)
      for (const [key, was] of [
        ['requestAnimationFrame', requestWas],
        ['cancelAnimationFrame', cancelWas]
      ] as const)
        if (was == null) Reflect.deleteProperty(globalThis, key)
        else Object.defineProperty(globalThis, key, was)
    }
  }
}
