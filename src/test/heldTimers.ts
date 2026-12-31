import { act } from 'react'

/**
 * Holds every `setTimeout` of one of these lengths until the test ends them,
 * so what happens inside such a time, and what happens after it, is the
 * test's to say and not the machine's. Others run as they are.
 */
export function holdTimers(...lengths: number[]): {
  /** Ends every one of `ms` started so far, in order. */
  end: (ms: number) => Promise<void>
  restore: () => void
} {
  const { setTimeout: start, clearTimeout: stop } = globalThis
  const held = new Map<unknown, { ms: number; run: () => void }>()
  globalThis.setTimeout = ((
    run: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    if (ms == null || !lengths.includes(ms)) return start(run, ms, ...args)
    // A real timer's handle, with nothing left to run.
    const handle = start(() => undefined, 0)
    held.set(handle, {
      ms,
      run: () => {
        run(...args)
      }
    })
    return handle
  }) as typeof setTimeout
  globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
    held.delete(handle)
    stop(handle)
  }) as unknown as typeof clearTimeout
  return {
    end: async ms => {
      await act(async () => {
        for (const [handle, timer] of [...held]) {
          if (timer.ms !== ms || !held.delete(handle)) continue
          timer.run()
        }
      })
    },
    restore: () => {
      globalThis.setTimeout = start
      globalThis.clearTimeout = stop
    }
  }
}
