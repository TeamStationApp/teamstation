import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import {
  copyState,
  EMPTY_SPOT,
  type GamePlay
} from '../../common/scoring/state'
import { after, F, game } from '../../test/scoringGames'
import { scoringSession } from '../../test/scoringSession'
import { lstrings } from '../locales/strings'
import { OFFLINE_BANNER } from '../sync/useOffline'
import { gameFixture } from './isUnscoredGame.test'
import {
  newestMark,
  nextReconnect,
  outranksEvent,
  type RuleNotice,
  ruleNoticesOf,
  scoringNotice,
  unseenNotice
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
    [
      'a rule notice waiting for its Done',
      { rule: { id: '3', text: 'Empty spot — automatic out. 1 out.' } },
      true
    ],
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

const ruleNoticeOf = (
  state: Parameters<typeof ruleNoticesOf>[0]
): RuleNotice | undefined => ruleNoticesOf(state).at(-1)

describe('a rule’s notice', function () {
  it('says what a play did before the empty spot after it', function () {
    const chain = {
      presetId: 'baseball' as const,
      rules: {
        ...PRESETS.baseball.rules,
        shortLineup: 'automaticOut' as const,
        homeRunLimit: 0,
        homeRunOverLimit: 'out' as const
      }
    }
    const state = game()
    state.gameData.rules = rulesForGame({ homeRules: chain, awayRules: chain })
    const hit = after(
      state,
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [1, EMPTY_SPOT, 3, 4]
      },
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'home_run' },
      { type: 'gameFlow', kind: 'closePlay' }
    )
    expect(ruleNoticesOf(hit).map(notice => notice.text)).deep.equals([
      lstrings.scoring_rule_notice_hr_out,
      'Empty spot — automatic out. 2 outs.'
    ])
  })

  it('stays put away while its play stands, and comes back with it', function () {
    const chain = {
      presetId: 'baseball' as const,
      rules: {
        ...PRESETS.baseball.rules,
        homeRunLimit: 0,
        homeRunOverLimit: 'out' as const
      }
    }
    const opening = game()
    opening.gameData.rules = rulesForGame({
      homeRules: chain,
      awayRules: chain
    })
    const close = { type: 'gameFlow', kind: 'closePlay' } as const
    const hit = after(
      opening,
      { type: 'ballInPlay', contact: 'swing', fielder: F.CF },
      { type: 'result', eventType: 'home_run' },
      close
    )
    const done = ruleNoticesOf(hit)[0].at
    const strike = { type: 'pitch', call: 'S' } as const
    const later = after(hit, strike, strike, strike, close)
    // The next batter's play has no notice, and leaves the mark where it is.
    expect(ruleNoticesOf(later)).deep.equals([])
    expect(newestMark(later)).to.be.at.least(done)
    expect(newestMark(hit)).to.be.at.least(done)
    // Undone, the home run can be said again.
    expect(newestMark(opening)).to.be.below(done)
  })

  it('keeps the runner’s notice put away when he is moved and moved back', function () {
    const chain = {
      presetId: 'baseball' as const,
      rules: {
        ...PRESETS.baseball.rules,
        extraInningRunner: { fromInning: 2 }
      }
    }
    const opening = game()
    opening.gameData.rules = rulesForGame({
      homeRules: chain,
      awayRules: chain
    })
    const end = { type: 'gameFlow', kind: 'endHalf' } as const
    const half = after(opening, end, end)
    const [{ at: done }] = ruleNoticesOf(half)
    const runner = half.automaticRunner!.runner!
    const place = { type: 'gameFlow', kind: 'placeRunner', runner } as const
    const moved = after(half, { ...place, base: '3B' })
    expect(ruleNoticesOf(moved)).deep.equals([])
    // The mark stays, so taking the move back brings no notice.
    expect(newestMark(moved)).to.be.at.least(done)
    // Taken back past the half's start, he can be named again.
    expect(newestMark(after(opening, end))).to.be.below(done)
    // While he waits for the half's first play he is still to be named.
    const waiting = copyState(half)
    waiting.automaticRunner = { runner: null }
    expect(newestMark(waiting)).to.be.below(done)
  })

  it('is shown after an earlier one of the same action is done', function () {
    const first = { id: 'runner-8-top', at: 14, text: 'On second.' }
    const second = { id: '7', at: 15, text: 'Automatic out.' }
    expect(unseenNotice([first, second], 9)).equals(first)
    expect(unseenNotice([first, second], first.at)).equals(second)
    expect(unseenNotice([first, second], second.at)).equals(undefined)
  })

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
      at: 15,
      text: 'Run limit reached — 5 runs. Side retired.'
    })
    expect(
      ruleNoticeOf(filed('ts_hr_over_limit', { halfEndedBy: 'homeRunLimit' }))
    ).deep.equals({
      id: '7',
      at: 15,
      text: 'Over the home-run limit — batter out, inning over.'
    })
    expect(ruleNoticeOf(filed('ts_hr_over_limit'))).deep.equals({
      id: '7',
      at: 15,
      text: 'Over the home-run limit — batter out.'
    })
    expect(ruleNoticeOf(filed('single'))).equals(undefined)
    expect(ruleNoticeOf(scoringSession(gameFixture))).equals(undefined)
  })

  it('says an empty spot’s out until something newer, whatever is played after it', function () {
    const session = filed('ts_automatic_out')
    const plays = session.liveData.plays.allPlays
    const said = (outs: number): string | undefined => {
      Object.assign(plays[0], { count: { outs } })
      return ruleNoticeOf(session)?.text
    }
    expect(said(1)).equals('Empty spot — automatic out. 1 out.')
    expect(said(2)).equals('Empty spot — automatic out. 2 outs.')
    const play = (atBatIndex: number, eventType: string): void => {
      plays.push({
        about: { atBatIndex },
        result: { eventType }
      } as unknown as GamePlay)
    }
    play(8, 'single')
    expect(ruleNoticeOf(session)).deep.include({ id: '7', at: 15 })
    play(9, 'ts_hr_over_limit')
    expect(ruleNoticeOf(session)).deep.include({ id: '9', at: 19 })
  })

  it('names the runner the rules put on second, for his half', function () {
    const session = scoringSession(gameFixture)
    session.liveData.linescore.currentInning = 8
    session.automaticRunner = { runner: null }
    expect(ruleNoticeOf(session)).equals(undefined)
    session.automaticRunner = { runner: 9 }
    const { fullName } = session.gameData.players[9]
    const placed = {
      id: 'runner-8-top',
      at: 0,
      text: `Extra-inning runner — ${fullName} on second.`
    }
    expect(ruleNoticeOf(session)).deep.equals(placed)
    // A play of his half leaves it where it was; a rule's play comes after it.
    const about = { atBatIndex: 0, inning: 8, halfInning: 'top' }
    const play = { about, result: { eventType: 'walk' } }
    session.liveData.plays.allPlays.push(play as unknown as GamePlay)
    expect(ruleNoticeOf(session)).deep.equals(placed)
    play.result.eventType = 'ts_hr_over_limit'
    expect(ruleNoticeOf(session)?.at).equals(1)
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
