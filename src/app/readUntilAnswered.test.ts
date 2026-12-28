import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  forbidden,
  HttpError,
  notFound,
  rateLimited,
  unauthorized,
  unavailable,
  updateRequired
} from '../common/errors'
import type { RejoinClock } from './player/liveRejoin'
import { ReadUntilAnswered } from './readUntilAnswered'

/** A screen's read asked again until one is answered. */

/** Lets every answer already given reach whoever waits for it. */
const answered = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve))
}

interface ManualClock extends RejoinClock {
  now: () => number
  advance: (ms: number) => Promise<void>
  pending: () => number
}

function manualClock(): ManualClock {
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
    pending: () => timers.length
  }
}

type Answer = 'ok' | Error

const offline = (): Error =>
  new HttpError('offline', 'Cannot reach TeamStation.')

/** Reads that answer what `now` is at the time, each try's time noted. */
function reading({ random = 0 }: { random?: number } = {}): {
  clock: ManualClock
  retries: ReadUntilAnswered
  tries: number[]
  answers: (next: Answer) => void
} {
  const clock = manualClock()
  const tries: number[] = []
  let now: Answer = 'ok'
  const retries = new ReadUntilAnswered(
    async () => {
      tries.push(Math.round(clock.now()))
      if (now instanceof Error) throw now
    },
    { clock, random: () => random }
  )
  retries.start()
  return {
    clock,
    retries,
    tries,
    answers: next => {
      now = next
    }
  }
}

/** Reads each of which a test answers when it likes, by its place. */
function held(): {
  clock: ManualClock
  retries: ReadUntilAnswered
  reads: Array<{
    answer: () => Promise<void>
    fail: (e: Error) => Promise<void>
  }>
} {
  const clock = manualClock()
  const reads: ReturnType<typeof held>['reads'] = []
  const retries = new ReadUntilAnswered(
    async () => {
      await new Promise<void>((resolve, reject) => {
        reads.push({
          answer: async () => {
            resolve()
            await answered()
          },
          fail: async error => {
            reject(error)
            await answered()
          }
        })
      })
    },
    { clock, random: () => 0 }
  )
  retries.start()
  return { clock, retries, reads }
}

describe('a read made again until one is answered', function () {
  it('U1 sets no timer while its reads are answered', async function () {
    const { clock, retries, tries } = reading()
    for (let count = 0; count < 3; count++) {
      await retries.read()
      expect(clock.pending()).equals(0)
      await clock.advance(120_000)
    }
    expect(tries).deep.equals([0, 120_000, 240_000])
  })

  it('U2 asks again after 1, 2, 4, 8, 16, 30 and 30 seconds with no end, and starts over once answered', async function () {
    const { clock, retries, tries, answers } = reading()
    answers(offline())
    await retries.read()
    await clock.advance(91_000)
    expect(tries).deep.equals([
      0, 1000, 3000, 7000, 15_000, 31_000, 61_000, 91_000
    ])
    await clock.advance(600_000)
    expect(tries).to.have.length(28)
    expect(clock.pending()).equals(1)

    answers('ok')
    await clock.advance(30_000)
    expect(tries).to.have.length(29)
    expect(clock.pending()).equals(0)

    answers(unavailable('Busy'))
    await retries.read()
    const failedAt = clock.now()
    await clock.advance(1000)
    expect(tries.at(-1)).equals(failedAt + 1000)
  })

  it('U2 makes each wait up to a fifth longer', async function () {
    const { clock, retries, tries, answers } = reading({ random: 1 })
    answers(new HttpError('internal', 'Something went wrong'))
    await retries.read()
    await clock.advance(37_200 + 36_000)
    expect(tries).deep.equals([0, 1200, 3600, 8400, 18_000, 37_200, 73_200])
  })

  it('U3 takes a refusal, an old build and an answer of the wrong shape as answers, and drops what was owed', async function () {
    for (const error of [
      unauthorized(),
      forbidden(),
      notFound(),
      updateRequired('Update TeamStation'),
      new TypeError('Expected a string')
    ]) {
      const { clock, retries, tries, answers } = reading()
      answers(error)
      await retries.read()
      expect(clock.pending(), error.message).equals(0)

      answers(offline())
      await retries.read()
      expect(clock.pending()).equals(1)
      answers(error)
      await clock.advance(120_000)
      expect(tries, error.message).deep.equals([0, 0, 1000])
      expect(clock.pending(), error.message).equals(0)
    }
  })

  it('U3 waits at least as long as a rate limit asks', async function () {
    const { clock, retries, tries, answers } = reading()
    answers(rateLimited('Slow down', 45))
    await retries.read()
    await clock.advance(44_999)
    expect(tries).deep.equals([0])
    await clock.advance(1)
    expect(tries).deep.equals([0, 45_000])
    // One that asks for less than the wait, or names no time, waits as usual.
    answers(rateLimited('Slow down', 1))
    await clock.advance(45_000)
    answers(new HttpError('rateLimited', 'Slow down'))
    await clock.advance(4000)
    await clock.advance(8000)
    expect(tries).deep.equals([0, 45_000, 90_000, 94_000, 102_000])
  })

  it('U4 reads now in place of a retry that waits', async function () {
    const { clock, retries, tries, answers } = reading()
    answers(offline())
    await retries.read()
    await clock.advance(500)
    await retries.read()
    expect(clock.pending()).equals(1)
    // The second failure in a row waits two seconds.
    await clock.advance(1999)
    expect(tries).deep.equals([0, 500])
    answers('ok')
    await clock.advance(60_000)
    expect(tries).deep.equals([0, 500, 2500])
  })

  it('U4 counts the newest read alone, whatever an older one comes to', async function () {
    const failsLate = held()
    failsLate.retries.read().catch(() => undefined)
    failsLate.retries.read().catch(() => undefined)
    await failsLate.reads[1].answer()
    await failsLate.reads[0].fail(offline())
    expect(failsLate.clock.pending()).equals(0)

    for (const older of ['answered', 'refused']) {
      const { clock, retries, reads } = held()
      retries.read().catch(() => undefined)
      retries.read().catch(() => undefined)
      await reads[1].fail(offline())
      expect(clock.pending()).equals(1)
      if (older === 'answered') await reads[0].answer()
      else await reads[0].fail(notFound())
      expect(clock.pending(), older).equals(1)
      await clock.advance(1000)
      expect(reads, older).to.have.length(3)
    }
  })

  it('U5 retries the whole read after a part of it failed another way', async function () {
    const { clock, retries, tries } = reading()
    retries.failed(offline())
    expect(clock.pending()).equals(1)
    await clock.advance(600)
    // One waits already: it is left as it is.
    retries.failed(offline())
    expect(clock.pending()).equals(1)
    await clock.advance(400)
    expect(tries).deep.equals([1000])
    expect(clock.pending()).equals(0)
  })

  it('U5 keeps that retry through a whole read answered meanwhile, and not through one refused', async function () {
    for (const [ends, asked] of [
      ['answered', 2],
      ['refused', 1]
    ] as const) {
      const { clock, retries, reads } = held()
      retries.read().catch(() => undefined)
      retries.failed(offline())
      if (ends === 'answered') await reads[0].answer()
      else await reads[0].fail(notFound())
      await clock.advance(60_000)
      expect(reads, ends).to.have.length(asked)
    }
  })

  it('U5 arms nothing for a part refused, and leaves what is owed', async function () {
    const { clock, retries, tries, answers } = reading()
    retries.failed(notFound())
    expect(clock.pending()).equals(0)

    answers(offline())
    await retries.read()
    await clock.advance(400)
    retries.failed(notFound())
    expect(clock.pending()).equals(1)
    await clock.advance(599)
    expect(tries).deep.equals([0])
    await clock.advance(1)
    expect(tries).deep.equals([0, 1000])

    retries.pause()
    retries.failed(notFound())
    retries.resume()
    await clock.advance(1000)
    expect(tries).deep.equals([0, 1000, 2000])
  })

  it('U6 asks nothing while paused, and a second after it resumes', async function () {
    const { clock, retries, tries, answers } = reading()
    // With nothing owed it arms nothing, nor when it was never paused.
    retries.resume()
    retries.pause()
    retries.resume()
    expect(clock.pending()).equals(0)

    answers(offline())
    await retries.read()
    retries.resume()
    expect(clock.pending(), 'not paused: the one timer').equals(1)
    retries.pause()
    expect(clock.pending()).equals(0)
    await clock.advance(60_000)
    expect(tries).deep.equals([0])
    retries.resume()
    await clock.advance(999)
    expect(tries).deep.equals([0])
    await clock.advance(1)
    expect(tries).deep.equals([0, 61_000])
  })

  it('U6 owes a failure that lands while paused, and a read on return takes its place', async function () {
    const { clock, retries, reads } = held()
    retries.read().catch(() => undefined)
    retries.pause()
    await reads[0].fail(offline())
    expect(clock.pending()).equals(0)
    retries.resume()
    expect(clock.pending()).equals(1)
    retries.read().catch(() => undefined)
    expect(clock.pending()).equals(0)
    await reads[1].answer()
    await clock.advance(60_000)
    expect(reads).to.have.length(2)
  })

  it('U6 arms nothing before it starts or once stopped, for a late failure too', async function () {
    const clock = manualClock()
    const idle = new ReadUntilAnswered(
      async () => {
        throw offline()
      },
      { clock }
    )
    await idle.read()
    expect(clock.pending()).equals(0)

    const waiting = reading()
    waiting.answers(offline())
    await waiting.retries.read()
    waiting.retries.stop()
    expect(waiting.clock.pending()).equals(0)

    const late = held()
    late.retries.read().catch(() => undefined)
    late.retries.stop()
    await late.reads[0].fail(offline())
    late.retries.failed(offline())
    late.retries.pause()
    late.retries.resume()
    expect(late.clock.pending()).equals(0)
  })

  it('runs on the global clock and its own jitter when given neither', async function () {
    const retries = new ReadUntilAnswered(async () => {
      throw offline()
    })
    const real = globalThis.setTimeout
    const waits: number[] = []
    globalThis.setTimeout = ((_run: () => void, ms: number) => {
      waits.push(ms)
      return 1
    }) as unknown as typeof setTimeout
    try {
      retries.start()
      await retries.read()
    } finally {
      globalThis.setTimeout = real
      retries.stop()
    }
    expect(waits).to.have.length(1)
    expect(waits[0]).within(1000, 1200)
  })
})
