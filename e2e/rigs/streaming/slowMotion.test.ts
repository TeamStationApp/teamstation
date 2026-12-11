import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import {
  type GestureDevice,
  type GestureResult,
  HOLD_TAP_GAP,
  holdSteps,
  holdThenTap,
  SLOW_MOTION_FPS
} from './slowMotion'

const HOLD = { x: 300, y: 400 }
const NEXT = { x: 170, y: 400 }

function device(answer: (steps: unknown[]) => Promise<GestureResult>): {
  device: GestureDevice
  sent: unknown[][]
} {
  const sent: unknown[][] = []
  return {
    sent,
    device: {
      run: async steps => {
        sent.push(steps)
        return await answer(steps)
      }
    }
  }
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('expected a failure')
    },
    (error: unknown) => error as Error
  )
}

describe('slow motion on a leased phone', function () {
  it('films at 60 fps', function () {
    expect(SLOW_MOTION_FPS).equals(60)
  })

  it("holds and taps an iPhone through Mason's one atomic command", async function () {
    expect(
      holdSteps('ios', { hold: HOLD, durationMs: 5000, tap: NEXT })
    ).deep.equals([
      { holdAndTap: { x: 300, y: 400, duration: 5000, tap: NEXT } }
    ])
    const phone = device(async () => ({ passed: 1, failed: 0, skipped: 0 }))
    const done = await holdThenTap(phone.device, 'ios', {
      hold: HOLD,
      durationMs: 30000,
      tap: null
    })
    expect(done.passed).equals(1)
    expect(phone.sent).deep.equals([
      [{ holdAndTap: { x: 300, y: 400, duration: 30000, tap: null } }]
    ])
  })

  it('holds an Android phone with a stationary swipe, then taps', async function () {
    const phone = device(async steps => ({
      passed: steps.length,
      failed: 0,
      results: steps.map(() => ({ type: 'step', durationMs: 1 }))
    }))
    await holdThenTap(phone.device, 'android', {
      hold: HOLD,
      durationMs: 5000,
      tap: NEXT
    })
    await holdThenTap(phone.device, 'android', {
      hold: HOLD,
      durationMs: 30000,
      tap: null
    })
    expect(phone.sent).deep.equals([
      [
        {
          swipe: {
            startX: 300,
            startY: 400,
            endX: 300,
            endY: 400,
            duration: 5000,
            waitToSettleTimeoutMs: 0
          }
        },
        {
          tapOnPoint: {
            x: 170,
            y: 400,
            waitToSettleTimeoutMs: 0,
            retryTapIfNoChange: false
          }
        }
      ],
      [
        {
          swipe: {
            startX: 300,
            startY: 400,
            endX: 300,
            endY: 400,
            duration: 30000,
            waitToSettleTimeoutMs: 0
          }
        }
      ]
    ])
  })

  it('blocks an iPhone Mason cannot hold and tap in one command, naming the gap', async function () {
    for (const refusal of [
      Object.assign(new Error('no'), { code: 'UNSUPPORTED' }),
      new Error('unknown step holdAndTap')
    ]) {
      const phone = device(async () => {
        throw refusal
      })
      const error = await failure(
        holdThenTap(phone.device, 'ios', {
          hold: HOLD,
          durationMs: 5000,
          tap: NEXT
        })
      )
      expect(error).instanceOf(BlockedError)
      expect(error.message).match(new RegExp(`^${HOLD_TAP_GAP}: `))
    }
    // Any other failure, and Android's, stays what it was.
    const broken = device(async () => {
      throw new Error('device went away')
    })
    const other = await failure(
      holdThenTap(broken.device, 'ios', {
        hold: HOLD,
        durationMs: 1,
        tap: null
      })
    )
    expect(other).not.instanceOf(BlockedError)
    const android = device(async () => {
      throw Object.assign(new Error('no'), { code: 'UNSUPPORTED' })
    })
    const refused = await failure(
      holdThenTap(android.device, 'android', {
        hold: HOLD,
        durationMs: 1,
        tap: null
      })
    )
    expect(refused).not.instanceOf(BlockedError)
  })

  it('fails a trial whose gestures Mason did not all do', async function () {
    const trial = { hold: HOLD, durationMs: 5000, tap: NEXT }
    for (const [answer, said] of [
      [{ passed: 1, failed: 1 }, 'a gesture step failed'],
      [{ passed: 1, skipped: 1 }, 'Mason skipped a gesture'],
      [{ passed: 1 }, 'Mason did 1 of the 2 gesture steps'],
      [{}, 'Mason did undefined of the 2 gesture steps']
    ] as const) {
      const phone = device(async () => answer)
      const error = await failure(holdThenTap(phone.device, 'android', trial))
      expect(error.message).equals(said)
    }
  })
})
