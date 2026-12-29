import { expect } from 'chai'
import { beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

import { installFrameClock } from './frameClock'
import {
  holdTimeout,
  installSteadyClock,
  onSteadyClock,
  steadily
} from './steadyClock'

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
/** Holds the machine up, as a busy one does. */
const stall = (ms: number): void => {
  const until = process.hrtime.bigint() + BigInt(ms) * 1_000_000n
  while (process.hrtime.bigint() < until);
}

describe('the steady clock', function () {
  onSteadyClock()

  it('draws every frame before a wait is over, however long the machine stalls', async function () {
    const drawn: number[] = []
    const began = performance.now()
    const draw = (time: number): void => {
      drawn.push(time - began)
      stall(20)
      loop = requestAnimationFrame(draw)
    }
    let loop = requestAnimationFrame(draw)
    await wait(50)
    expect(performance.now() - began).equals(50)
    expect(drawn).has.length(3)
    for (const [at, time] of drawn.entries())
      expect(time).within(at * 16, (at + 1) * 16)
    cancelAnimationFrame(loop)
  })

  it('draws its frames between waits of a frame each, whichever moment they end on', async function () {
    for (let moment = 0; moment < 16; moment++) {
      let drawn = 0
      const draw = (): void => {
        drawn++
        loop = requestAnimationFrame(draw)
      }
      let loop = requestAnimationFrame(draw)
      for (let waits = 0; waits < 10; waits++) await wait(16)
      cancelAnimationFrame(loop)
      // The one due as the last wait ends may still be to come.
      expect(drawn, `from moment ${moment}`).within(9, 10)
      // The next round's waits end a millisecond later in the frame.
      await wait(1)
    }
  })

  it('draws the frame due as a wait ends, though the one asked for is cancelled there and asked for again', async function () {
    for (let moment = 0; moment < 16; moment++) {
      let drawn = 0
      const draw = (): void => {
        drawn++
      }
      let next = requestAnimationFrame(draw)
      for (let waits = 0; waits < 10; waits++) {
        await wait(16)
        cancelAnimationFrame(next)
        next = requestAnimationFrame(draw)
      }
      cancelAnimationFrame(next)
      // With the waits' ends on the frames, each asked for as one is due is
      // drawn, and the next is asked for a frame later: every other one.
      expect(drawn, `from moment ${moment}`).within(5, 10)
      await wait(1)
    }
  })

  it('goes on after another clock laid over it is taken off', async function () {
    const frames = installFrameClock(performance.now())
    frames.advance(1600)
    frames.restore()
    let from = performance.now()
    await wait(16)
    expect(performance.now() - from, 'after a frame clock').equals(16)
    await steadily(async () => {
      await wait(1600)
    }).call(this)
    from = performance.now()
    await wait(16)
    expect(performance.now() - from, 'after a steady clock').equals(16)
  })

  it('stands still while a test only draws', async function () {
    const began = performance.now()
    const timer = setTimeout(() => undefined, 1)
    for (let turn = 0; turn < 3; turn++)
      await new Promise(resolve => setImmediate(resolve))
    expect(performance.now()).equals(began)
    clearTimeout(timer)
  })

  it('runs timers in the order they are due, repeats an interval, and clears both', async function () {
    const order: string[] = []
    const wall = Date.now()
    setTimeout(
      (name: string) => {
        order.push(name)
      },
      30,
      'late'
    )
    setTimeout(() => {
      order.push('soon')
    }, 5)
    const never = setTimeout(() => {
      order.push('never')
    }, 6)
    clearTimeout(never)
    const beat = setInterval(() => {
      order.push('beat')
    }, 10)
    await wait(35)
    clearInterval(beat)
    await wait(35)
    expect(order).deep.equals(['soon', 'beat', 'beat', 'late', 'beat'])
    expect(Date.now() - wall).equals(70)
  })
})

describe('one test on the steady clock', function () {
  const own = globalThis.setTimeout
  it(
    'has the clock for its own time',
    steadily(async () => {
      const began = performance.now()
      expect(globalThis.setTimeout).not.equals(own)
      await wait(1000)
      expect(performance.now() - began).equals(1000)
    })
  )

  it(
    'keeps its own timer and frame when those of a clock laid over it are cleared late',
    steadily(async () => {
      const ran: string[] = []
      setTimeout(() => {
        ran.push('timer')
      }, 5)
      requestAnimationFrame(() => {
        ran.push('frame')
      })
      const restore = installSteadyClock()
      const timer = setTimeout(() => undefined, 5)
      const frame = requestAnimationFrame(() => undefined)
      restore()
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      await wait(20)
      expect(ran).deep.equals(['timer', 'frame'])
    })
  )

  it(
    'clears its own timers and frame while a clock laid over it is on',
    steadily(async () => {
      const ran: string[] = []
      const timer = setTimeout(() => {
        ran.push('timer')
      }, 50)
      const beat = setInterval(() => {
        ran.push('interval')
      }, 50)
      const frame = requestAnimationFrame(() => {
        ran.push('frame')
      })
      const restore = installSteadyClock()
      clearTimeout(timer)
      clearInterval(beat)
      cancelAnimationFrame(frame)
      restore()
      await wait(120)
      clearInterval(beat)
      expect(ran).deep.equals([])
    })
  )

  it('gives the machine’s own back, and leaves what was set on it alone', async function () {
    expect(globalThis.setTimeout).equals(own)
    let ran = false
    const before = setTimeout(() => {
      ran = true
    }, 5)
    // Its own, or one a test file before this left in its place.
    const now = Object.getOwnPropertyDescriptor(performance, 'now')
    const restore = installSteadyClock()
    clearTimeout(before)
    restore()
    await wait(20)
    expect(ran).equals(false)
    expect(Object.getOwnPropertyDescriptor(performance, 'now')).deep.equals(now)
  })
})

const OVER = 'Timeout of 500ms exceeded on the steady clock.'

/** What `run` fails with, or undefined when it passes. */
const failure = async (
  run: Mocha.AsyncFunc,
  self: Mocha.Context
): Promise<string | undefined> =>
  await run.call(self).then(
    () => undefined,
    (error: unknown) => (error as Error).message
  )

describe('a test held to its timeout on the steady clock', function () {
  onSteadyClock()

  /** A test of this body and timeout, held. */
  const held = (
    fn: Mocha.AsyncFunc,
    timeout: () => number = () => 500
  ): { fn: Mocha.AsyncFunc } => {
    const test = { fn, timeout }
    holdTimeout(test as unknown as Mocha.Runnable)
    return test
  }
  const taking = (ms: number) => async (): Promise<void> => {
    await wait(ms)
  }

  it('passes under it, and fails at it', async function () {
    expect(await failure(held(taking(499)).fn, this)).equals(undefined)
    expect(await failure(held(taking(500)).fn, this)).equals(OVER)
  })

  it('goes by the timeout set as the body runs, and by none at 0', async function () {
    let ms = 100
    const later = held(
      async () => {
        ms = 500
        await wait(300)
      },
      () => ms
    )
    expect(await failure(later.fn, this)).equals(undefined)
    const never = held(taking(60_000), () => 0)
    expect(await failure(never.fn, this)).equals(undefined)
  })

  it('leaves the body’s own failure as it is, and puts the body back for a retry', async function () {
    const body = async (): Promise<void> => {
      await wait(3000)
      throw new Error('its own')
    }
    const test = held(body)
    expect(test.fn).not.equals(body)
    expect(await failure(test.fn, this)).equals('its own')
    expect(test.fn).equals(body)
  })

  it('holds a function it made to the new test’s limit alone, its body run once', async function () {
    let runs = 0
    const first = held(async () => {
      runs++
      await wait(600)
    })
    const retry = held(first.fn, () => 1000)
    expect(await failure(retry.fn, this)).equals(undefined)
    expect(runs).equals(1)
    const short = held(retry.fn)
    expect(await failure(short.fn, this)).equals(OVER)
  })

  it('ends a body inside act first, so that the next one draws', async function () {
    let ended = false
    const test = held(async () => {
      await act(async () => {
        await wait(3000)
      })
      ended = true
    })
    expect(await failure(test.fn, this)).equals(OVER)
    expect(ended).equals(true)
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => {
      root.render(<p>drawn</p>)
    })
    expect(host.textContent).equals('drawn')
    await act(async () => {
      root.unmount()
    })
  })
})

describe('a suite that holds its tests to their timeouts', function () {
  onSteadyClock({ holdTimeouts: true })

  const calling = function (this: Mocha.Context, done: Mocha.Done): void {
    this.timeout(500)
    setTimeout(done, 600)
  }
  beforeEach(function () {
    const test = this.currentTest!
    if (test.title.startsWith('leaves')) expect(test.fn).equals(calling)
    if (!test.title.startsWith('fails')) return
    const run = test.fn as Mocha.AsyncFunc
    test.fn = async function (this: Mocha.Context) {
      expect(await failure(run, this)).equals(OVER)
    }
  })

  it('fails one that outruns its own', async function () {
    this.timeout(500)
    await wait(500)
  })

  it('passes one that does not', async function () {
    this.timeout(500)
    await wait(499)
  })

  it('leaves one that takes done as it is', calling)
})

describe('a suite that does not ask for it', function () {
  onSteadyClock()

  it('lets a test take longer than its timeout', async function () {
    this.timeout(500)
    const began = performance.now()
    await wait(3000)
    expect(performance.now() - began).equals(3000)
  })
})
