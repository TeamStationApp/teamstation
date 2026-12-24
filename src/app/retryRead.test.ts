import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  forbidden,
  HttpError,
  rateLimited,
  unavailable,
  updateRequired
} from '../common/errors'
import { readWithRetry, type RetryClock } from './retryRead'

/**
 * A read asked again by itself after a failure that may pass: at once, then
 * after 1, 2 and 4 seconds, each wait up to a fifth longer.
 */

/** Lets every answer already given reach whoever waits for it. */
const answered = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

function manualClock(): RetryClock & {
  advance: (ms: number) => Promise<void>
  /** Time passes and no timer runs, as while the device sleeps. */
  sleep: (ms: number) => void
  pending: () => number
} {
  let now = 0
  let timers: Array<{ at: number; run: () => void; id: number }> = []
  let next = 1
  return {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = next++
      timers.push({ at: now + ms, run, id })
      return id
    },
    clearTimeout: id => {
      timers = timers.filter(timer => timer.id !== id)
    },
    // Each timer runs at its own time, and what it read is answered then.
    advance: async ms => {
      const until = now + ms
      for (;;) {
        const [due] = timers
          .filter(timer => timer.at <= until + 1e-6)
          .sort((a, b) => a.at - b.at)
        if (due == null) break
        timers = timers.filter(timer => timer !== due)
        now = Math.max(now, due.at)
        due.run()
        await answered()
      }
      now = until
    },
    sleep: ms => {
      now += ms
    },
    pending: () => timers.length
  }
}

/** Reads through `answers` in turn, the last repeating, noting each try. */
function reading(
  answers: Array<string | Error>,
  {
    random = 0,
    takesMs = 0,
    once
  }: {
    random?: number
    once?: boolean
    /** How long each try takes to fail. */
    takesMs?: number
  } = {}
): {
  clock: ReturnType<typeof manualClock>
  tries: number[]
  loaded: string[]
  failed: unknown[]
  stop: () => void
} {
  const clock = manualClock()
  const tries: number[] = []
  const loaded: string[] = []
  const failed: unknown[] = []
  const stop = readWithRetry(
    async () => {
      tries.push(Math.round(clock.now()))
      const answer = answers[Math.min(tries.length, answers.length) - 1]
      if (takesMs > 0)
        await new Promise<void>(resolve => {
          clock.setTimeout(resolve, takesMs)
        })
      if (answer instanceof Error) throw answer
      return answer
    },
    {
      loaded: value => {
        loaded.push(value)
      },
      failed: error => {
        failed.push(error)
      }
    },
    { clock, random: () => random, once }
  )
  return { clock, tries, loaded, failed, stop }
}

const busy = (): Error => unavailable('The server is busy; try again')

describe('a read asked again', function () {
  afterEach(function () {
    mock.timers.reset()
  })

  it('R1 asks once and sets no timer when it succeeds', async function () {
    const read = reading(['roster'])
    await answered()
    expect(read.loaded).deep.equals(['roster'])
    expect(read.clock.pending()).equals(0)
    await read.clock.advance(60_000)
    expect(read.tries).deep.equals([0])
    expect(read.failed).deep.equals([])
  })

  it('R2 asks again after 1, 2 and 4 seconds until it succeeds, and says so once', async function () {
    const read = reading([
      busy(),
      new HttpError('offline', 'Cannot reach TeamStation.'),
      new HttpError('internal', 'Something went wrong'),
      'roster'
    ])
    await answered()
    await read.clock.advance(60_000)
    expect(read.tries).deep.equals([0, 1000, 3000, 7000])
    expect(read.loaded).deep.equals(['roster'])
    expect(read.failed).deep.equals([])
  })

  it('R3 gives up after four failures, with the last one, and asks no fifth time', async function () {
    const last = busy()
    const read = reading([busy(), busy(), busy(), last])
    await answered()
    await read.clock.advance(6999)
    expect(read.failed).deep.equals([])
    await read.clock.advance(60_000)
    expect(read.tries).deep.equals([0, 1000, 3000, 7000])
    expect(read.failed).deep.equals([last])
    expect(read.failed[0]).equals(last)
    expect(read.clock.pending()).equals(0)
  })

  it('R4 takes a refusal, an old build and an answer of the wrong shape as final', async function () {
    for (const error of [
      forbidden(),
      updateRequired('Update TeamStation'),
      new TypeError('Expected a string')
    ]) {
      const read = reading([error])
      await answered()
      expect(read.failed, error.message).deep.equals([error])
      await read.clock.advance(60_000)
      expect(read.tries, error.message).deep.equals([0])
    }
  })

  it('R5 waits as long as a rate limit asks, never less for the jitter, and gives up on a long one', async function () {
    for (const [random, second] of [
      [0, 3000],
      [1, 3600]
    ] as const) {
      const read = reading([rateLimited('Slow down', 3), 'roster'], { random })
      await answered()
      await read.clock.advance(60_000)
      expect(read.tries).deep.equals([0, second])
      expect(read.loaded).deep.equals(['roster'])
    }
    const long = reading([rateLimited('Slow down', 60)])
    await answered()
    expect(long.failed).to.have.length(1)
    expect(long.clock.pending()).equals(0)
    // One that names no time is a busy server's.
    const unnamed = reading([new HttpError('rateLimited', 'Slow down'), 'ok'])
    await answered()
    await unnamed.clock.advance(60_000)
    expect(unnamed.tries).deep.equals([0, 1000])
  })

  it('R6 starts no try later than 15 seconds after the first', async function () {
    for (const [random, second] of [
      [0, 11_000],
      [1, 11_200]
    ] as const) {
      const read = reading([busy()], { random, takesMs: 10_000 })
      await answered()
      await read.clock.advance(120_000)
      expect(read.tries).deep.equals([0, second])
      expect(read.failed).to.have.length(1)
      expect(read.clock.pending()).equals(0)
    }
  })

  it('R10 asks once more when its timer fires late, past the 15 seconds, and no more after that', async function () {
    const HOUR = 3_600_000
    for (const [answer, loaded, failed] of [
      ['roster', ['roster'], 0],
      [busy(), [], 1]
    ] as const) {
      const read = reading([busy(), answer])
      await answered()
      read.clock.sleep(HOUR)
      await read.clock.advance(0)
      expect(read.tries).deep.equals([0, HOUR])
      expect(read.loaded).deep.equals(loaded)
      expect(read.failed).to.have.length(failed)
      expect(read.clock.pending()).equals(0)
      await read.clock.advance(60_000)
      expect(read.tries).deep.equals([0, HOUR])
    }
  })

  it('R11 asked for once only, takes the first failure as the end', async function () {
    const read = reading([busy(), 'roster'], { once: true })
    await answered()
    await read.clock.advance(60_000)
    expect(read.tries).deep.equals([0])
    expect(read.failed).to.have.length(1)
    expect(read.loaded).deep.equals([])
  })

  it('R7 stopped, drops its wait, and an answer still on its way, good or bad', async function () {
    const waiting = reading([busy(), 'roster'])
    await answered()
    expect(waiting.clock.pending()).equals(1)
    waiting.stop()
    expect(waiting.clock.pending()).equals(0)
    await waiting.clock.advance(60_000)
    expect(waiting.tries).deep.equals([0])
    for (const answer of ['roster', busy()]) {
      const asking = reading([answer], { takesMs: 500 })
      await answered()
      asking.stop()
      await asking.clock.advance(60_000)
      expect(asking.tries).deep.equals([0])
      expect(asking.loaded).deep.equals([])
      expect(asking.failed).deep.equals([])
      expect(asking.clock.pending()).equals(0)
    }
  })

  it('R8 runs on the global clock and its own jitter when given neither', async function () {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
    let tries = 0
    const loaded: string[] = []
    readWithRetry(
      async () => {
        tries++
        if (tries === 1) throw busy()
        return 'roster'
      },
      {
        loaded: value => {
          loaded.push(value)
        },
        failed: () => undefined
      }
    )
    await answered()
    mock.timers.tick(999)
    await answered()
    expect(tries).equals(1)
    // The jitter is at most a fifth.
    mock.timers.tick(201)
    await answered()
    expect(tries).equals(2)
    expect(loaded).deep.equals(['roster'])
    // Stopped while it waits, the global timer is cleared.
    let asked = 0
    const stop = readWithRetry(
      async () => {
        asked++
        throw busy()
      },
      { loaded: () => undefined, failed: () => undefined }
    )
    await answered()
    stop()
    mock.timers.tick(60_000)
    await answered()
    expect(asked).equals(1)
  })

  it('R9 makes each wait up to a fifth longer, and still asks four times', async function () {
    for (const [random, tries] of [
      [0.5, [0, 1100, 3300, 7700]],
      [1, [0, 1200, 3600, 8400]]
    ] as const) {
      const read = reading([busy()], { random })
      await answered()
      await read.clock.advance(60_000)
      expect(read.tries).deep.equals(tries)
      expect(read.failed).to.have.length(1)
    }
  })
})
