import { mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError } from '../../../e2e/core/result'
import {
  DROPPED,
  type TrafficShape
} from '../../../e2e/rigs/platform/phoneNetwork'
import type { ConcurrentScoringRig } from './concurrentScoring'
import { IMPAIRED, networkRecovery } from './networkRecovery'

type Call = { phone: number } & ({ set: TrafficShape } | { reset: true })

/**
 * A rig whose scorers and saved game agree at once: a pitch counts unless
 * its phone's traffic is dropped, which is how the held ball loses to the
 * newer strike.
 */
function fakeRig(
  options: {
    setError?: (phone: number) => Error | undefined
    resetError?: (phone: number) => Error | undefined
    afterReset?: (dir: string, resets: number) => void
    convergeError?: Error
  } = {}
): { rig: ConcurrentScoringRig; calls: Call[]; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'networkRecovery-'))
  const calls: Call[] = []
  const dropped = [false, false]
  let resetCount = 0
  const count = { balls: 0, strikes: 0 }
  const phone = (index: number): unknown => ({
    async setTrafficShape(shape: TrafficShape) {
      calls.push({ phone: index, set: shape })
      const error = options.setError?.(index)
      if (error != null) throw error
      dropped[index] = shape.lossPct === 100
    },
    async resetTrafficShape() {
      calls.push({ phone: index, reset: true })
      const error = options.resetError?.(index)
      if (error != null) throw error
      dropped[index] = false
      resetCount += 1
      options.afterReset?.(dir, resetCount)
    }
  })
  const rig = {
    ctx: { artifact: (name: string) => join(dir, name) },
    clients: [{ m: phone(0) }, { m: phone(1) }],
    fixture: { ids: { game: 'game-1' } },
    api: { gameEvents: async () => ({ currentPlay: { count } }) },
    open: async () => {},
    summary: async () => `${count.balls} balls ${count.strikes} strikes`,
    pitch: async (index: number, label: string) => {
      if (dropped[index]) return
      if (label === 'Ball') count.balls += 1
      else count.strikes += 1
    },
    converge: async () => {
      if (options.convergeError != null) throw options.convergeError
    },
    capture: async () => {}
  }
  return { rig: rig as unknown as ConcurrentScoringRig, calls, dir }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

const resets = [
  { phone: 0, reset: true },
  { phone: 1, reset: true }
]

describe('networkRecovery', function () {
  for (const older of [0, 1] as const) {
    it(`impairs both phones, clears, drops phone ${older}, and clears both, in order`, async function () {
      const { rig, calls, dir } = fakeRig()
      await networkRecovery(rig, older)
      expect(calls).deep.equals([
        { phone: 0, set: IMPAIRED },
        { phone: 1, set: IMPAIRED },
        ...resets,
        { phone: older, set: DROPPED },
        ...resets,
        ...resets
      ])
      const evidence = JSON.parse(
        readFileSync(join(dir, 'network-recovery.json'), 'utf8')
      ) as Array<{ value: Record<string, unknown> }>
      expect(evidence.at(-1)?.value).deep.equals({
        shape: { phone: 1, cleared: true }
      })
      expect(evidence.map(entry => entry.value)).deep.include({
        status: 'passed'
      })
      expect(evidence.map(entry => entry.value)).deep.include({
        shape: { phone: older, ...DROPPED }
      })
    })
  }

  it('clears both phones after a scoring error and rethrows it', async function () {
    const failure = new Error('screens never converged')
    const { rig, calls } = fakeRig({ convergeError: failure })
    expect(await rejection(networkRecovery(rig, 0))).equals(failure)
    expect(calls.slice(-2)).deep.equals(resets)
  })

  it('keeps the scoring error when a clear after it fails too', async function () {
    const failure = new Error('screens never converged')
    let resetsSeen = 0
    const { rig, calls } = fakeRig({
      convergeError: failure,
      resetError: index => {
        resetsSeen += 1
        return resetsSeen > 4 && index === 0
          ? new Error('reset lost')
          : undefined
      }
    })
    expect(await rejection(networkRecovery(rig, 0))).equals(failure)
    expect(calls.slice(-2)).deep.equals(resets)
  })

  it("tries the other phone's clear when one fails, then throws", async function () {
    const lost = new Error('reset lost')
    let resetsSeen = 0
    const { rig, calls } = fakeRig({
      resetError: index => {
        resetsSeen += 1
        return resetsSeen > 4 && index === 0 ? lost : undefined
      }
    })
    expect(await rejection(networkRecovery(rig, 1))).equals(lost)
    expect(calls.filter(call => 'reset' in call).length).equals(6)
  })

  it('names a failed evidence write after the phones were cleared as that, not as a failed clear', async function () {
    const { rig, calls } = fakeRig({
      // Once both phones are cleared the first time, the evidence file can no longer be written: a directory takes
      // its path (the file moved aside), which no write passes, root's included, as a read-only mode would.
      afterReset: (dir, resets) => {
        if (resets !== 2) return
        const evidence = join(dir, 'network-recovery.json')
        renameSync(evidence, `${evidence}.before`)
        mkdirSync(evidence)
      }
    })
    const thrown = await rejection(networkRecovery(rig, 0))
    expect((thrown as Error).message).matches(
      /^Writing network-recovery\.json failed after the phones were cleared: /
    )
    expect(calls.slice(0, 4)).deep.equals([
      { phone: 0, set: IMPAIRED },
      { phone: 1, set: IMPAIRED },
      ...resets
    ])
  })

  it('blocks with mason-gap:network-shaping on a phone Mason cannot shape', async function () {
    const unsupported = Object.assign(new Error('not on this phone'), {
      code: 'UNSUPPORTED'
    })
    const { rig, calls } = fakeRig({
      setError: index => (index === 1 ? unsupported : undefined)
    })
    const thrown = await rejection(networkRecovery(rig, 0))
    expect(thrown).instanceOf(BlockedError)
    expect((thrown as Error).message).matches(/^mason-gap:network-shaping/)
    expect(calls).deep.equals([
      { phone: 0, set: IMPAIRED },
      { phone: 1, set: IMPAIRED },
      ...resets
    ])
  })
})
