import { writeFile } from 'node:fs/promises'

import {
  clear as clearLink,
  DROPPED,
  type ShapedDevice,
  shapeLink,
  type TrafficShape
} from '../../../e2e/rigs/platform/phoneNetwork'
import type { ConcurrentScoringRig } from './concurrentScoring'

/** The impaired link both phones score through before the outage. */
export const IMPAIRED: TrafficShape = {
  latencyMs: 500,
  jitterMs: 100,
  lossPct: 2,
  mbit: 1
}

/**
 * Real routed impairment, restored even when a scoring assertion fails. Each
 * phone's link is shaped through Mason's per-device shaping
 * (`e2e/rigs/platform/phoneNetwork`), never by this machine; a phone Mason
 * cannot shape blocks with `mason-gap:network-shaping`. `older` is the scorer
 * whose traffic is held while the other authors a newer pitch.
 */
export async function networkRecovery(
  rig: ConcurrentScoringRig,
  older: 0 | 1
): Promise<void> {
  const newer = 1 - older
  const evidence: unknown[] = []
  const record = async (value: unknown): Promise<void> => {
    evidence.push({ at: Date.now(), value })
    await writeFile(
      rig.ctx.artifact('network-recovery.json'),
      JSON.stringify(evidence, null, 2)
    )
  }
  const phones = (): ShapedDevice[] => [rig.clients[0].m, rig.clients[1].m]
  const shape = async (index: number, values: TrafficShape): Promise<void> => {
    await shapeLink(phones()[index], values)
    await record({ shape: { phone: index, ...values } })
  }
  // Each phone is cleared even when the other's clear fails; the first
  // failure is thrown once both have been tried. The clears are recorded
  // after: a failed write of the evidence is named as that, never taken for
  // a failed clear, and never hides one.
  const clear = async (): Promise<void> => {
    const failures: unknown[] = []
    const cleared: number[] = []
    for (const [index, phone] of phones().entries()) {
      try {
        await clearLink(phone)
        cleared.push(index)
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      for (const index of cleared)
        await record({ shape: { phone: index, cleared: true } })
    } catch (error) {
      if (failures.length === 0)
        throw new Error(
          `Writing network-recovery.json failed after the phones were cleared: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error }
        )
    }
    if (failures.length > 0) throw failures[0]
  }
  const count = async (): Promise<{ balls?: unknown; strikes?: unknown }> => {
    const read = await rig.api.gameEvents(rig.fixture.ids.game)
    return read.currentPlay?.count ?? {}
  }
  const waitFor = async (
    check: () => Promise<boolean>,
    label: string
  ): Promise<void> => {
    const until = Date.now() + 90000
    while (!(await check())) {
      if (Date.now() > until) throw new Error(`Timed out waiting for ${label}`)
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  const synced = async (
    balls: number,
    strikes: number,
    since: number
  ): Promise<void> => {
    let lastMismatch: number | null = null
    await waitFor(async () => {
      const started = Date.now()
      const [a, b, stored] = await Promise.all([
        rig.summary(0),
        rig.summary(1),
        count()
      ])
      const finished = Date.now()
      const matches =
        a !== '' &&
        a === b &&
        a.includes(`${balls} balls ${strikes} strikes`) &&
        stored.balls === balls &&
        stored.strikes === strikes
      await record({
        inspectionStartedMs: started - since,
        inspectionFinishedMs: finished - since,
        matches,
        screens: [a, b],
        stored
      })
      if (!matches) lastMismatch = started - since
      else
        await record({
          recoveryUpperBoundMs: finished - since,
          lastMismatchingInspectionStartedMs: lastMismatch
        })
      return matches
    }, 'both scorers and saved game to agree')
  }
  await rig.open()
  let failed = false
  try {
    for (const index of [0, 1]) await shape(index, IMPAIRED)
    const started = Date.now()
    await rig.pitch(0, 'Ball', true)
    await record({ action: 'Ball', author: 0, started, finished: Date.now() })
    await synced(1, 0, started)
    await clear()
    // Hold the older scorer’s routed traffic. WDA remains on its USB tunnel.
    await shape(older, DROPPED)
    await rig.pitch(older, 'Ball', true)
    await record({ action: 'older Ball', author: older })
    await rig.pitch(newer, 'Called Strike', true)
    await record({ action: 'newer Called Strike', author: newer })
    await waitFor(async () => {
      const current = await count()
      return current.balls === 1 && current.strikes === 1
    }, 'the first accepted strike to save before releasing the held ball')
    await clear()
    const restored = Date.now()
    await record({ networkRestoredAt: restored })
    await synced(1, 1, restored)
    await rig.converge(
      newer,
      'first accepted physical pitch after delayed conflicting delivery'
    )
    await rig.capture('network-recovered')
    await record({ status: 'passed' })
  } catch (error) {
    failed = true
    throw error
  } finally {
    // After a failure, a clear that fails too must not hide it (Mason also
    // resets the shape when the session ends).
    if (failed) await clear().catch(() => {})
    else await clear()
  }
}
