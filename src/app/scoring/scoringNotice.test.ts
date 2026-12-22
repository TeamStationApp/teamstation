import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GamePlay } from '../../common/scoring/state'
import { scoringSession } from '../../test/scoringSession'
import { lstrings } from '../locales/strings'
import { OFFLINE_BANNER } from '../sync/useOffline'
import { gameFixture } from './isUnscoredGame.test'
import {
  nextReconnect,
  outranksEvent,
  ruleNoticeOf,
  scoringNotice
} from './scoringNotice'

const saved = { pending: 0, offline: false, readOnly: false, problem: null }
const line = (
  input: Partial<Parameters<typeof scoringNotice>[0]>
): ReturnType<typeof scoringNotice> =>
  scoringNotice({
    status: saved,
    phoneOffline: false,
    reconnecting: false,
    ...input
  })

describe('the scoring notice', function () {
  type Input = Parameters<typeof line>[0]
  const rows: Array<[Input, string]> = [
    [{ held: 'Not sent: refused' }, 'Not sent: refused'],
    // A failed save outranks a rule's notice: those plays will not go out
    // unless the scorer acts. Offline and its waiting plays stay below it.
    [{ status: { ...saved, problem: 'refused' } }, 'Not saved: refused'],
    [
      { rule: { id: '4', text: 'Run limit reached — 5 runs. Side retired.' } },
      'Run limit reached — 5 runs. Side retired.'
    ],
    [{ rosterConflict: true }, lstrings.scoring_roster_conflict],
    [{ event: 'Game reset.' }, 'Game reset.'],
    [{ phoneOffline: true }, OFFLINE_BANNER],
    [
      { status: { ...saved, offline: true, pending: 2 } },
      'Offline — 2 plays waiting'
    ],
    [{ reconnecting: true }, 'Saving…']
  ]
  for (const [i, [high, text]] of rows.entries()) {
    for (const [low] of rows.slice(i))
      it(`gives ${text} precedence over ${JSON.stringify(low)}`, function () {
        const input = {
          ...low,
          ...high,
          status: { ...saved, ...low.status, ...high.status }
        }
        expect(line(input)).deep.equals({
          text,
          kind: i === 0 ? 'held' : i === 2 ? 'rule' : 'report',
          ...(i === 2 ? { id: '4' } : {})
        })
        expect(
          line({ ...input, status: { ...input.status, readOnly: true } })
        ).equals(null)
      })
  }
  for (const [name, input, outranks] of [
    ['a held game', { held: 'Not sent: refused' }, true],
    ['a refused save', { status: { ...saved, problem: 'refused' } }, true],
    ['a roster conflict', { rosterConflict: true }, true],
    ['a game only read', { status: { ...saved, readOnly: true } }, true],
    [
      'plays waiting',
      { status: { ...saved, offline: true, pending: 2 } },
      false
    ],
    ['nothing', {}, false]
  ] as const)
    it(`${outranks ? 'keeps' : 'does not keep'} an event from being seen for ${name}`, function () {
      expect(outranksEvent({ status: saved, ...input })).equals(outranks)
    })
  it('keeps ordinary saves silent and uses the singular for one queued play', function () {
    expect(line({})).equals(null)
    expect(line({ status: { ...saved, pending: 1 } })).equals(null)
    expect(line({ status: { ...saved, offline: true } })).equals(null)
    expect(
      line({ status: { ...saved, offline: true, pending: 1 } })?.text
    ).equals('Offline — 1 play waiting')
  })
})

describe('the reconnect latch', function () {
  it('turns on offline, holds while busy back online, and clears when idle', function () {
    expect(nextReconnect(false, false, true)).equals(false)
    expect(nextReconnect(false, true, false)).equals(true)
    expect(nextReconnect(true, true, true)).equals(true)
    expect(nextReconnect(true, false, true)).equals(true)
    expect(nextReconnect(true, false, false)).equals(false)
    expect(nextReconnect(false, false, false)).equals(false)
  })
})

describe('a rule’s notice', function () {
  const filed = (
    eventType: string,
    details: Record<string, unknown> = {}
  ): ReturnType<typeof scoringSession> => {
    const session = scoringSession(gameFixture)
    session.gameData.rules = rulesForGame({
      homeRules: {
        presetId: 'ipride.C',
        rules: {
          ...PRESETS['ipride.C'].rules,
          runsPerHalfInning: {
            runs: 5,
            innings: 'all',
            exemptLastAndExtra: false
          }
        }
      },
      awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
    })
    session.liveData.plays.allPlays.push({
      about: { atBatIndex: 7 },
      result: { eventType },
      source: { system: 'teamstation', teamstation: details }
    } as unknown as GamePlay)
    return session
  }

  it('says what the run limit and the home-run limit did, keyed by the play', function () {
    expect(
      ruleNoticeOf(filed('single', { halfEndedBy: 'runLimit' }))
    ).deep.equals({
      id: '7',
      text: 'Run limit reached — 5 runs. Side retired.'
    })
    expect(
      ruleNoticeOf(filed('ts_hr_over_limit', { halfEndedBy: 'homeRunLimit' }))
    ).deep.equals({
      id: '7',
      text: 'Over the home-run limit — batter out, inning over.'
    })
    expect(ruleNoticeOf(filed('ts_hr_over_limit'))).deep.equals({
      id: '7',
      text: 'Over the home-run limit — batter out.'
    })
    expect(ruleNoticeOf(filed('single'))).equals(undefined)
    expect(ruleNoticeOf(scoringSession(gameFixture))).equals(undefined)
  })

  it('comes after a held game and a failed save, and before every other report', function () {
    const rule = { id: '7', text: 'Over the home-run limit — batter out.' }
    expect(line({ held: 'Not sent', rule })?.kind).equals('held')
    expect(
      line({ rule, status: { ...saved, problem: 'refused' } })
    ).deep.equals({ text: 'Not saved: refused', kind: 'report' })
    expect(line({ rule, phoneOffline: true })).deep.equals({
      ...rule,
      kind: 'rule'
    })
    expect(
      line({ rule, status: { ...saved, offline: true, pending: 2 } })
    ).deep.equals({ ...rule, kind: 'rule' })
    expect(line({ rule, rosterConflict: true })?.kind).equals('rule')
  })

  it('brings the rule notice back once a failed save recovers, still waiting for its Done', function () {
    const rule = { id: '7', text: 'Over the home-run limit — batter out.' }
    expect(
      line({ rule, status: { ...saved, problem: 'refused' } })?.kind
    ).equals('report')
    expect(line({ rule })).deep.equals({ ...rule, kind: 'rule' })
  })
})
