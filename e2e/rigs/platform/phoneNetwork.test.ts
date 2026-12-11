import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../core/result'
import {
  clear,
  drop,
  DROPPED,
  type ShapedDevice,
  shapeLink,
  stall,
  STALL_MS,
  stalled,
  type TrafficShape,
  whileShaped
} from './phoneNetwork'

/** A Mason device that records its shaping calls and fails as told. */
function device(
  fail: { set?: Error; reset?: Error; resetAfter?: number } = {}
): ShapedDevice & { calls: Array<TrafficShape | 'reset'> } {
  const calls: Array<TrafficShape | 'reset'> = []
  let resets = 0
  return {
    calls,
    async setTrafficShape(shape) {
      calls.push(shape)
      if (fail.set != null) throw fail.set
    },
    async resetTrafficShape() {
      calls.push('reset')
      resets += 1
      if (fail.reset != null && resets > (fail.resetAfter ?? 0))
        throw fail.reset
    }
  }
}

const unsupported = Object.assign(new Error('not on this phone'), {
  code: 'UNSUPPORTED'
})
const noShaper = new Error(
  'setTrafficShape failed: no traffic shaper is configured for this device'
)

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

describe('phoneNetwork', function () {
  describe('shapes', function () {
    it('drop sends DROPPED, every packet lost both ways', async function () {
      const m = device()
      await drop(m)
      expect(m.calls).deep.equals([{ lossPct: 100, direction: 'both' }])
      expect(DROPPED).deep.equals({ lossPct: 100, direction: 'both' })
    })

    it('stall sends stalled(STALL_MS) by default', async function () {
      const m = device()
      await stall(m)
      expect(STALL_MS).equals(30000)
      expect(m.calls).deep.equals([stalled(STALL_MS)])
      expect(stalled(STALL_MS)).deep.equals({
        latencyMs: 30000,
        direction: 'both'
      })
    })

    it('stall(m, 5000) sends 5000 ms', async function () {
      const m = device()
      await stall(m, 5000)
      expect(m.calls).deep.equals([{ latencyMs: 5000, direction: 'both' }])
    })

    it('shapeLink sends a custom shape as given', async function () {
      const m = device()
      const shape: TrafficShape = {
        mbit: 1,
        lossPct: 2,
        latencyMs: 500,
        jitterMs: 100,
        direction: 'upload'
      }
      await shapeLink(m, shape)
      expect(m.calls).deep.equals([shape])
    })

    it('clear resets the shape', async function () {
      const m = device()
      await clear(m)
      expect(m.calls).deep.equals(['reset'])
    })
  })

  describe('a phone Mason cannot shape', function () {
    for (const [label, error] of [
      ['an UNSUPPORTED code', unsupported],
      ['a "no traffic shaper is configured" text', noShaper]
    ] as const) {
      it(`blocks with mason-gap:network-shaping on set, for ${label}`, async function () {
        const thrown = await rejection(drop(device({ set: error })))
        expect(thrown).instanceOf(BlockedError)
        expect((thrown as Error).message).matches(
          /^mason-gap:network-shaping: Mason has no traffic shaping for this phone \(/
        )
        expect((thrown as Error).message).contains(error.message)
      })

      it(`blocks with mason-gap:network-shaping on reset, for ${label}`, async function () {
        const thrown = await rejection(clear(device({ reset: error })))
        expect(thrown).instanceOf(BlockedError)
        expect((thrown as Error).message).matches(
          /^mason-gap:network-shaping: /
        )
      })
    }

    it('passes any other error through as it is', async function () {
      const other = new Error('device session lost')
      expect(await rejection(stall(device({ set: other })))).equals(other)
      expect(await rejection(clear(device({ reset: other })))).equals(other)
    })
  })

  describe('whileShaped', function () {
    it('clears before and after the action, and answers its value', async function () {
      const m = device()
      const value = await whileShaped(m, async () => {
        await drop(m)
        return 7
      })
      expect(value).equals(7)
      expect(m.calls).deep.equals(['reset', DROPPED, 'reset'])
    })

    it('clears after a throwing action and rethrows its error', async function () {
      const m = device()
      const failure = new Error('assertion failed')
      const thrown = await rejection(
        whileShaped(m, async () => {
          await drop(m)
          throw failure
        })
      )
      expect(thrown).equals(failure)
      expect(m.calls).deep.equals(['reset', DROPPED, 'reset'])
    })

    it("keeps the action's error when the last clear fails too", async function () {
      const m = device({ reset: new Error('reset lost'), resetAfter: 1 })
      const failure = new Error('assertion failed')
      const thrown = await rejection(
        whileShaped(m, async () => {
          throw failure
        })
      )
      expect(thrown).equals(failure)
      expect(m.calls).deep.equals(['reset', 'reset'])
    })

    it("throws the last clear's failure after a passing action", async function () {
      const lost = new Error('reset lost')
      const m = device({ reset: lost, resetAfter: 1 })
      expect(await rejection(whileShaped(m, async () => 1))).equals(lost)
    })

    it('blocks before the action when the first clear is unsupported', async function () {
      const m = device({ reset: unsupported })
      let ran = false
      const thrown = await rejection(
        whileShaped(m, async () => {
          ran = true
        })
      )
      expect(thrown).instanceOf(BlockedError)
      expect((thrown as Error).message).matches(/^mason-gap:network-shaping/)
      expect(ran).equals(false)
      expect(m.calls).deep.equals(['reset'])
    })
  })
})
