import { act as reactAct } from 'react'

import { DISMISS_MS } from '../app/components/modalPresence'
import { EXIT_MS, REDUCED_MS, STALL_MS } from '../app/components/stateMotion'

/** The timers that take a view away once its exit has been drawn. */
const LEAVING = new Set<number | undefined>([EXIT_MS, REDUCED_MS, DISMISS_MS])
/** The timers that stand in for a fade that never reports its end. */
const STALLED = new Set<number | undefined>([
  EXIT_MS + STALL_MS,
  REDUCED_MS + STALL_MS
])
/** By when such a fade has reported it, or is not going to. */
const FADED_MS = 300
/** The longest a test waits for its screen to hold still. */
const MOST_MS = 3000

/** The motion under way: each timer, and when the wait for it is over. */
const moving = new Map<unknown, number>()

const { setTimeout: start, clearTimeout: stop } = globalThis

globalThis.setTimeout = ((
  run: (...args: unknown[]) => void,
  ms?: number,
  ...args: unknown[]
) => {
  const leaves = LEAVING.has(ms)
  if (!leaves && !STALLED.has(ms)) return start(run, ms, ...args)
  const timer = start(() => {
    moving.delete(timer)
    run(...args)
  }, ms)
  moving.set(timer, leaves ? Infinity : Date.now() + FADED_MS)
  return timer
}) as unknown as typeof setTimeout
globalThis.clearTimeout = ((timer?: NodeJS.Timeout) => {
  moving.delete(timer)
  stop(timer)
}) as typeof clearTimeout

const stillMoving = (): boolean => {
  for (const until of moving.values()) if (until > Date.now()) return true
  return false
}

async function settle(): Promise<void> {
  const end = Date.now() + MOST_MS
  while (stillMoving() && Date.now() < end)
    await reactAct(async () => {
      await new Promise(resolve => start(resolve, 10))
    })
}

/**
 * React's `act`, which when awaited also lets the motion the change started
 * run out: a sheet that closes has gone, and a tab's new pane is drawn. For a
 * test of what a screen does; one of how it moves uses React's own.
 */
export const act = ((run: () => unknown) => {
  const done = reactAct(run as () => Promise<unknown>)
  return {
    async then(
      resolve: (value: unknown) => unknown,
      reject: (error: unknown) => unknown
    ) {
      return await (async () => {
        const value = await done
        await settle()
        return value
      })().then(resolve, reject)
    }
  }
}) as typeof reactAct
