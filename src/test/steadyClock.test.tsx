import { expect } from 'chai'
import { describe, it } from 'mocha'

import { installSteadyClock, onSteadyClock, steadily } from './steadyClock'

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
      requestAnimationFrame(draw)
    }
    const loop = requestAnimationFrame(draw)
    await wait(50)
    expect(performance.now() - began).equals(50)
    expect(drawn).has.length(3)
    for (const [at, time] of drawn.entries())
      expect(time).within(at * 16, (at + 1) * 16)
    cancelAnimationFrame(loop)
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

  it('gives the machine’s own back, and leaves what was set on it alone', async function () {
    expect(globalThis.setTimeout).equals(own)
    let ran = false
    const before = setTimeout(() => {
      ran = true
    }, 5)
    const restore = installSteadyClock()
    clearTimeout(before)
    restore()
    await wait(20)
    expect(ran).equals(false)
    expect(Object.prototype.hasOwnProperty.call(performance, 'now')).equals(
      false
    )
  })
})
