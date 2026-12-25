import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import type { CollectorRow } from '../platform/logCollector'
import { playedOn } from './appReturn'
import type { CounterReading } from './counter'
import { askReturnLimit, type ReturnLimit, returnLimit } from './returnReload'
import { STEP_RULES } from './verdict'

const SHOWN = Date.parse('2026-12-01T12:00:00Z')
const VIDEO = 'vid_one'
/** The phone's clock, this far ahead of the machine's. */
const AHEAD = 400

const row = (
  event: string,
  afterShownMs: number,
  properties: Record<string, unknown> = {}
): CollectorRow => ({
  D: new Date(SHOWN + afterShownMs).toISOString(),
  A: 'TS',
  I: `${event}-${afterShownMs}`,
  N: 'development',
  E: event,
  P: properties
})
const front = row('app_foreground', AHEAD)
const recovery = (
  afterShownMs: number,
  kind = 'reload',
  videoId = VIDEO
): CollectorRow =>
  row('playback_recovery', afterShownMs, { rk: kind, vi: videoId })

const limitOf = (
  rows: CollectorRow[],
  startMs: number | null = 9000
): ReturnLimit =>
  returnLimit({ rows, videoId: VIDEO, shownAtMs: SHOWN, startMs })

/** A picture left at frame 190 that stands until `startMs`, then plays. */
const judged = (startMs: number, limit: ReturnLimit): string[] => {
  const at = (atMs: number, frame: number): CounterReading => ({ atMs, frame })
  const before = [0, 1, 2, 3].map(i => at(SHOWN - 7000 + i * 500, 100 + i * 30))
  const standing = [0, 1, 2].map(i => at(SHOWN + 500 + i * 500, 230))
  const playing = Array.from({ length: 20 }, (_, i) =>
    at(SHOWN + startMs + i * 500, 230 + i * 30)
  )
  return playedOn({
    before,
    after: [...standing, ...playing],
    awayAtMs: SHOWN - 4500,
    shownAtMs: SHOWN,
    budgetMs: limit.budgetMs
  }).reasons
}

describe('returnLimit', () => {
  it('passes a reloaded stream at 9 s and fails it at 11 s', () => {
    const rows = [front, recovery(AHEAD + 1000)]
    assert.deepEqual(judged(9000, limitOf(rows, 9000)), [])
    assert.deepEqual(judged(11_000, limitOf(rows, 11_000)), [
      'moved only 11000 ms after the app was shown'
    ])
    assert.match(
      limitOf(rows).why,
      /^10000 ms: playback_recovery \(reload\) 1000 ms after the return; .* 400 ms from/
    )
  })

  it('says when it was loaded again, by this machine’s clock', () => {
    assert.equal(
      limitOf([front, recovery(AHEAD + 1000)]).reloadedAtMs,
      SHOWN + 1000
    )
    assert.equal(limitOf([front]).reloadedAtMs, null)
  })

  it('fails a start at 5 s when nothing was loaded again', () => {
    const limit = limitOf([front], 5000)
    assert.deepEqual(judged(5000, limit), [
      'moved only 5000 ms after the app was shown'
    ])
    assert.match(limit.why, /^4000 ms: no playback_recovery/)
  })

  it('fails a start at 5 s when it cannot be told', () => {
    for (const rows of [[], [recovery(1000)]]) {
      const limit = limitOf(rows, 5000)
      assert.deepEqual(judged(5000, limit), [
        'moved only 5000 ms after the app was shown'
      ])
      assert.match(limit.why, /^4000 ms: the stack holds no app_foreground/)
    }
  })

  it('counts only a reload of this video, between this return and the start', () => {
    const budget = (rows: CollectorRow[], startMs: number | null): number =>
      limitOf([front, ...rows], startMs).budgetMs
    const short = STEP_RULES.startBudgetMs
    assert.equal(budget([recovery(AHEAD - 1)], 5000), short)
    assert.equal(budget([recovery(AHEAD)], 5000), 10_000)
    assert.equal(budget([recovery(AHEAD + 5000)], 5000), 10_000)
    assert.equal(budget([recovery(AHEAD + 5001)], 5000), short)
    assert.equal(budget([recovery(AHEAD + 5001)], null), 10_000)
    assert.equal(budget([recovery(1500, 'reload', 'vid_two')], 5000), short)
    assert.equal(budget([recovery(1500, 'give_up')], 5000), short)
  })

  it('places a reload by the phone’s own foreground nearest the return', () => {
    // The app's first opening, and a clock too far off to be matched.
    const opened = row('app_foreground', -4000)
    assert.equal(
      limitOf([opened, front, recovery(-3000)]).budgetMs,
      STEP_RULES.startBudgetMs
    )
    assert.match(
      limitOf([row('app_foreground', 5001), recovery(6000)]).why,
      /no app_foreground/
    )
  })

  it('fails the step when the black-picture rule loaded it, however fast', () => {
    for (const rows of [
      [front, recovery(1500, 'stall_reload')],
      [recovery(1500, 'stall_reload')]
    ])
      assert.match(limitOf(rows, 600).reasons.join(), /black-picture rule/)
    assert.deepEqual(limitOf([front, recovery(1500)]).reasons, [])
    assert.deepEqual(
      limitOf([front, recovery(1500, 'stall_reload', 'vid_two')]).reasons,
      []
    )
  })
})

describe('askReturnLimit', () => {
  const seen = { videoId: VIDEO, shownAtMs: SHOWN, startMs: 9000 }
  const quick = { waitMs: 40, everyMs: 5 }
  interface Search {
    event: string
    from: string
    app: string
  }

  it('waits for a batch that arrives late, and asks for this return’s events', async () => {
    const asked: Array<[string, string, Search]> = []
    const limit = await askReturnLimit(
      {
        call: async (method, route, body) => {
          const search = body as Search
          asked.push([method, route, search])
          if (asked.length <= 2) return { rows: [] }
          return {
            rows: search.event === 'app_foreground' ? [front] : [recovery(1500)]
          }
        }
      },
      seen,
      { waitMs: 5000, everyMs: 1 }
    )
    assert.equal(limit.budgetMs, 10_000)
    assert.equal(asked.length, 4)
    assert.deepEqual(asked[0].slice(0, 2), ['POST', 'logs/search'])
    assert.equal(asked[0][2].from, new Date(SHOWN - 5000).toISOString())
    assert.equal(asked[0][2].app, 'TS')
  })

  it('gives the short limit when no reload comes in time', async () => {
    const limit = await askReturnLimit(
      {
        call: async (_method, _route, body) => ({
          rows: (body as Search).event === 'app_foreground' ? [front] : []
        })
      },
      seen,
      quick
    )
    assert.match(limit.why, /^4000 ms: no playback_recovery/)
  })

  it('gives the short limit when the search fails, and says why', async () => {
    const limit = await askReturnLimit(
      {
        call: async () => {
          throw new Error('answered with 500')
        }
      },
      seen,
      quick
    )
    assert.equal(limit.budgetMs, STEP_RULES.startBudgetMs)
    assert.match(limit.why, /could not be searched: Error: answered with 500/)
  })

  it('stops asking at a reload by the black-picture rule', async () => {
    let calls = 0
    const limit = await askReturnLimit(
      {
        call: async () => {
          calls += 1
          return { rows: [recovery(1500, 'stall_reload')] }
        }
      },
      seen,
      { waitMs: 5000, everyMs: 1 }
    )
    assert.equal(limit.reasons.length, 1)
    assert.equal(calls, 2)
  })
})
