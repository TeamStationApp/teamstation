/**
 * A clock a test turns by hand, for timers whose order and spacing are what
 * the test checks.
 *
 * On the wall clock, a worker stalled past a timer's end runs it late, and a
 * timer set from that one starts late too, past any margin a test allows. With
 * this clock installed, `setTimeout` and `clearTimeout` keep their timers in a
 * queue of its own: each fires only from `advance` or `settle`, in the order it
 * falls due (in the order set, for the same moment), at exactly its time. A
 * timer set before `installTimerClock` keeps the real clock. Mocha keeps its
 * own references to the real timers, so a test's timeout still applies.
 */
export interface TimerClock {
  /** Milliseconds since the clock was installed. */
  now: () => number
  /** Moves the clock `ms` on, firing every timer due by then, synchronously. */
  advance: (ms: number) => void
  /**
   * Runs `work` to its end: lets every promise ready to go on do so, then
   * fires the next timer, and so on until `work` settles. Fails when it is
   * still waiting and no timer is left to fire.
   */
  settle: <T>(work: Promise<T>) => Promise<T>
  restore: () => void
}

interface Timer {
  at: number
  fire: () => void
}

export function installTimerClock(): TimerClock {
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const realImmediate = globalThis.setImmediate
  const due = new Map<number, Timer>()
  let time = 0
  let next = 1

  globalThis.setTimeout = ((
    callback: (...args: unknown[]) => void,
    ms = 0,
    ...args: unknown[]
  ) => {
    const id = next++
    due.set(id, {
      at: time + Math.max(0, ms),
      fire: () => {
        callback(...args)
      }
    })
    return id
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = (id: unknown) => {
    if (typeof id === 'number' && due.delete(id)) return
    realClear(id as Parameters<typeof clearTimeout>[0])
  }

  /** The timer due first by `end`: the earliest set, among those due together. */
  const first = (end: number): [number, Timer] | undefined => {
    let found: [number, Timer] | undefined
    for (const entry of due)
      if (entry[1].at <= end && (found == null || entry[1].at < found[1].at))
        found = entry
    return found
  }
  const fire = ([id, timer]: [number, Timer]): void => {
    due.delete(id)
    time = timer.at
    timer.fire()
  }
  /** Every promise ready to go on runs before an immediate does. */
  const promisesRun = async (): Promise<void> => {
    await new Promise(resolve => realImmediate(resolve))
  }

  return {
    now: () => time,
    advance: ms => {
      const end = time + ms
      for (let timer = first(end); timer != null; timer = first(end))
        fire(timer)
      time = end
    },
    settle: async work => {
      let done = false
      work.then(
        () => {
          done = true
        },
        () => {
          done = true
        }
      )
      for (;;) {
        await promisesRun()
        if (done) return await work
        const timer = first(Infinity)
        if (timer == null)
          throw new Error('the work waits on nothing the clock can fire')
        fire(timer)
      }
    },
    restore: () => {
      globalThis.setTimeout = realSet
      globalThis.clearTimeout = realClear
    }
  }
}
