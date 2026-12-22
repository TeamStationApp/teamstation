import { expect } from 'chai'
import { describe, it } from 'mocha'

import { replayBoxScore } from '../../common/replay/replayBoxScore'
import { replayTimelineOf } from '../../common/replay/replayTimeline'
import type { ScoringAction } from '../../common/scoring/actions'
import {
  AWAY_PLAYERS,
  finalGame,
  HOME_PLAYERS,
  MemoryStore,
  REPLAY_TEAMS,
  replayContext,
  scored,
  tenFielderSetup
} from '../../test/replayGameFixture'
import { softballGame } from '../../test/softballRules'
import { expandedGameStatLines } from './expandedStats'
import { gameStatLines } from './gumboStats'

/**
 * The replay's box score at the final out and the stats builder's lines for
 * the same stored plays agree, player by player.
 */
describe('replay box score against the stats builder', function () {
  this.timeout(20000)

  it('gives every batter and pitcher the lines the builder gives', async function () {
    const stored = await finalGame()
    const timeline = replayTimelineOf(stored, replayContext())
    const box = replayBoxScore(timeline.end)
    const known = new Set(
      [...AWAY_PLAYERS, ...HOME_PLAYERS].map(player => player.gumboId)
    )
    const result = gameStatLines(
      stored.plays,
      { homeTeamId: REPLAY_TEAMS.home.id, awayTeamId: REPLAY_TEAMS.away.id },
      known
    )
    if (result.kind !== 'lines') throw new Error(result.detail)
    // The game and the builder both name a player by their scoring id.
    const built = new Map(result.lines.map(line => [line.gumboId, line]))
    const detailed = expandedGameStatLines(
      stored.plays,
      { homeTeamId: REPLAY_TEAMS.home.id, awayTeamId: REPLAY_TEAMS.away.id },
      known
    )
    if (detailed.kind !== 'lines') throw new Error(detailed.detail)
    const expanded = new Map(detailed.lines.map(line => [line.gumboId, line]))
    let batters = 0
    let pitchers = 0
    for (const side of [box.away, box.home]) {
      for (const line of side.batting) {
        const other = built.get(line.id)
        if (other == null) {
          expect([
            line.ab,
            line.r,
            line.h,
            line.rbi,
            line.bb,
            line.k
          ]).deep.equals([0, 0, 0, 0, 0, 0])
          continue
        }
        batters++
        expect(
          [line.ab, line.r, line.h, line.rbi, line.bb, line.k],
          line.name
        ).deep.equals([
          other.ab,
          other.r,
          other.h,
          other.rbi,
          other.bb,
          other.k
        ])
      }
      for (const line of side.pitching) {
        const other = built.get(line.id)!
        pitchers++
        expect(
          [line.outs, line.h, line.r, line.er, line.bb, line.k],
          line.name
        ).deep.equals([
          other.pitch_outs,
          other.pitch_h,
          other.pitch_r,
          other.pitch_er,
          other.pitch_bb,
          other.pitch_k
        ])
        expect(line.lbfp, line.name).a('number')
        const { extra } = expanded.get(line.id)!
        expect([line.pc, line.lbfp], line.name).deep.equals([
          extra.pitches,
          extra.lbfp
        ])
      }
    }
    expect(batters).greaterThan(15)
    expect(pitchers).equals(3)
  })

  it('agrees on a slowpitch game, counted by its rules', async function () {
    const rules = softballGame({ homeRunLimit: 1 })
    const setup = tenFielderSetup()
    const a = (index: number): number => setup.sides.away.players[index]
    const h = (index: number): number => setup.sides.home.players[index]
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const overFence: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', homeRunKind: 'out-of-park' },
      { type: 'result', eventType: 'home_run' }
    ]
    // iPride C: each at-bat starts 1-1, one courtesy foul, one home run
    // over the fence, and the next is an inning-ending out.
    const actions: ScoringAction[] = [
      // Top of the 1st: Soto homers; Judge's is over the limit.
      ...overFence,
      close,
      ...overFence,
      close,
      // Bottom of the 1st: Betts fouls out after his courtesy foul.
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'F' },
      { type: 'pitch', call: 'F' },
      close,
      // Freeman reaches on Volpe's error.
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: -6,
        location: { x: -10, z: -34 },
        fielder: a(4)
      },
      { type: 'result', eventType: 'field_error' },
      { type: 'fieldingPlay', fielders: [a(4)], error: a(4) },
      close,
      // An illegal pitch to Ohtani with Freeman on, then a ground out.
      { type: 'batteryEvent', kind: 'illegal_pitch' },
      {
        type: 'ballInPlay',
        contact: 'swing',
        launchAngle: -4,
        location: { x: -14, z: -30 },
        fielder: a(4)
      },
      { type: 'result', eventType: 'field_out', outBy: 'throw' },
      {
        type: 'runnerMovement',
        runner: h(2),
        to: '1B',
        out: true,
        fielders: [a(4), a(2)]
      },
      close,
      { type: 'gameFlow', kind: 'endGame' }
    ]
    const stored = await scored(actions, setup, new MemoryStore(), rules)
    const types = stored.plays.map(play => play.result.eventType)
    expect(types).includes('ts_hr_over_limit')
    expect(
      stored.plays.some(play =>
        (
          (play.playEvents ?? []) as Array<{
            details?: { eventType?: string }
          }>
        ).some(event => event.details?.eventType === 'illegal_pitch')
      )
    ).equals(true)
    expect(types).includes('field_error')
    const timeline = replayTimelineOf(stored, replayContext(setup, rules))
    const box = replayBoxScore(timeline.end)
    const known = new Set(
      [...AWAY_PLAYERS, ...HOME_PLAYERS].map(player => player.gumboId)
    )
    const result = gameStatLines(
      stored.plays,
      { homeTeamId: REPLAY_TEAMS.home.id, awayTeamId: REPLAY_TEAMS.away.id },
      known
    )
    if (result.kind !== 'lines') throw new Error(result.detail)
    const built = new Map(result.lines.map(line => [line.gumboId, line]))
    // The foul-out is a strikeout.
    expect(built.get(h(0))).include({ pa: 1, ab: 1, k: 1 })
    // The over-limit home run is an at-bat, and its putout the pitcher's
    // only out: the two the limit added are nobody's.
    expect(built.get(a(1))).include({ ab: 1, h: 0, hr: 0 })
    expect(built.get(setup.sides.home.defense.P!)).include({ pitch_outs: 1 })
    const detailed = expandedGameStatLines(
      stored.plays,
      { homeTeamId: REPLAY_TEAMS.home.id, awayTeamId: REPLAY_TEAMS.away.id },
      known
    )
    if (detailed.kind !== 'lines') throw new Error(detailed.detail)
    const expanded = new Map(detailed.lines.map(line => [line.gumboId, line]))
    let batters = 0
    for (const side of [box.away, box.home]) {
      for (const line of side.batting) {
        const other = built.get(line.id)
        if (other == null) continue
        batters++
        expect(
          [line.ab, line.r, line.h, line.rbi, line.bb, line.k],
          line.name
        ).deep.equals([
          other.ab,
          other.r,
          other.h,
          other.rbi,
          other.bb,
          other.k
        ])
      }
      for (const line of side.pitching) {
        const other = built.get(line.id)!
        expect(
          [line.outs, line.h, line.r, line.bb, line.k, line.hbp],
          line.name
        ).deep.equals([
          other.pitch_outs,
          other.pitch_h,
          other.pitch_r,
          other.pitch_bb,
          other.pitch_k,
          other.pitch_hbp
        ])
        const { extra } = expanded.get(line.id)!
        expect(line.lbfp, line.name).a('number')
        expect([line.pc, line.lbfp], line.name).deep.equals([
          extra.pitches,
          extra.lbfp
        ])
      }
    }
    expect(batters).greaterThan(4)
  })
})
