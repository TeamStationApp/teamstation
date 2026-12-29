import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  bases,
  close,
  game,
  outs,
  runs,
  strike,
  TEAMS
} from '../../test/scoringGames'
import { BASEBALL_GAME_RULES, rulesForGame } from '../gameRules/forGame'
import type { DivisionPair } from '../gameRules/pairs'
import { type PresetId, PRESETS } from '../gameRules/presets'
import type { GameRules, RunsPerHalfInning } from '../gameRules/types'
import { gumboViolations } from '../gumbo/validate'
import { asGumboPlay, type GumboPlay } from '../gumboPlay'
import { replayBoxScore } from '../replay/replayBoxScore'
import { completeHalves } from '../sponsors/halves'
import { BASEBALL_STAT_FLAGS } from '../statFlags'
import { userIdOfGumbo } from '../userId'
import type { ScoringAction } from './actions'
import { applyAction } from './apply'
import { type GameRulesForGame, rulesOf } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  replayPlays,
  type Segment,
  segmentAfter,
  storedRecordOf
} from './gumbo'
import { withHalfOuts } from './linescore'
import { freshGame, newSetup } from './lineup'
import {
  atHomeRunLimit,
  closesAutomatically,
  currentSetupError,
  halfRuns,
  homeRunLimitOf,
  homeRunsOverFence,
  nextDecision,
  runLimitOf,
  runLimitReached,
  unsaidHomeRunKind
} from './rules'
import { copyState, type GamePlay, type GameState, setupOf } from './state'

/** The kit's nine a side: visitors 1-9, the home side 10-18 (P 10, C 11). */
function rosters(): Record<
  'away' | 'home',
  Array<{ userId: string; gumboId: number; shortName: string; jersey: string }>
> {
  const side = (
    start: number
  ): Array<{
    userId: string
    gumboId: number
    shortName: string
    jersey: string
  }> =>
    Array.from({ length: 9 }, (_, i) => ({
      userId: userIdOfGumbo(start + i),
      gumboId: start + i,
      shortName: `Player ${i + 1}`,
      jersey: String(i + 1)
    }))
  return { away: side(1), home: side(10) }
}

/** A preset's rules on both sides, with `change` over its switches. */
function rulesFor(
  presetId: PresetId,
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

/** A preset's rules as a division chain's. */
const chain = (
  presetId: PresetId,
  change: Partial<GameRules> = {}
): { presetId: PresetId; rules: GameRules } => ({
  presetId,
  rules: { ...PRESETS[presetId].rules, ...change }
})

/** Games between the divisions `d1` and `d2` under `pair`. */
const pairOf = (pair: Partial<DivisionPair>): DivisionPair => ({
  a: 'd1',
  b: 'd2',
  homeRuns: 'own',
  runLimit: 'off',
  exhibition: false,
  ...pair
})

/** The kit's game under `rules`, with the home catcher's place `catcher`. */
function gameUnder(
  rules: GameRulesForGame,
  catcher: number | null = 11
): GameState {
  const setup = newSetup(TEAMS, rosters(), false, rules.rules)
  setup.sides.home.defense.C = catcher
  return freshGame('g1', TEAMS, setup, undefined, rules)
}

const IPRIDE_C = rulesFor('ipride.C')
const LIMIT_5: RunsPerHalfInning = {
  runs: 5,
  innings: 'all',
  exemptLastAndExtra: false
}
/** Baseball with a 5-run limit, so no softball switch is in play. */
const RUN_LIMIT = rulesFor('baseball', { runsPerHalfInning: LIMIT_5 })
const CATCHER = 11

const overFence: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', homeRunKind: 'out-of-park' },
  { type: 'result', eventType: 'home_run' }
]
const inPark: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', homeRunKind: 'in-park' },
  { type: 'result', eventType: 'home_run' }
]
/** A home run said to be neither in the park nor over the fence. */
const unsaid: ScoringAction[] = [{ type: 'result', eventType: 'home_run' }]
const triple: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', fielder: 16 },
  { type: 'result', eventType: 'triple' },
  close
]
const double: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', fielder: 16 },
  { type: 'result', eventType: 'double' }
]
const HR = [...overFence, close]
const IN_PARK = [...inPark, close]
/** Baseball's walk and strikeout, from 0-0. */
const WALK = [ball, ball, ball, ball, close]
const K = [strike, strike, strike, close]
/** Softball's, from its 1-1. */
const SOFT_WALK = [ball, ball, ball, close]
const SOFT_K = [strike, strike, close]
/** Seven walks: four in, the bases loaded (5, 6, 7), none out. */
const LOADED_FOUR_IN = Array.from({ length: 7 }, () => WALK).flat()
/** Four solo home runs: four in, nobody on, none out. */
const FOUR_IN = [...HR, ...HR, ...HR, ...HR]

function currentPlay(state: GameState): GamePlay {
  return state.liveData.plays.currentPlay!
}
function lastFiled(state: GameState): GamePlay {
  return state.liveData.plays.allPlays.at(-1)!
}
function hits(state: GameState): number {
  return state.liveData.linescore.teams.away.hits
}
/** The play's runner rows: who, where from and to, out, scored. */
function rows(
  play: GamePlay
): Array<[number, number, number, boolean, boolean]> {
  return play.runners.map(runner => [
    runner.details.runner.id,
    runner.movement.start,
    runner.movement.end,
    runner.movement.isOut,
    runner.movement.runScored === true
  ])
}
function refused(state: GameState, action: ScoringAction): unknown {
  return applyAction(state, action).problems
}

/**
 * Scores the actions as a session does, folding each completed play with the
 * setup before its first action and the actions that made it.
 */
function score(
  start: GameState,
  actions: ScoringAction[]
): {
  state: GameState
  plays: GumboPlay[]
  current: ReturnType<typeof foldCurrentPlay>
} {
  let state = start
  let segment: Segment = { setupBefore: setupOf(start), actions: [] }
  const plays: GumboPlay[] = []
  for (const action of actions) {
    const applied = applyAction(state, action)
    expect(applied.problems, JSON.stringify(action)).deep.equals([])
    const split = segmentAfter(state, action, applied, segment)
    for (const { play, segment: done } of split.finished)
      plays.push(foldPlay(applied.state, play, done))
    segment = split.current
    state = applied.state
  }
  return {
    state,
    plays,
    current: foldCurrentPlay(state, state.liveData.plays.currentPlay, segment)
  }
}

/** The scored game replayed from what it stored, which must fold the same. */
function replayed(
  start: GameState,
  rules: GameRulesForGame,
  scored: ReturnType<typeof score>
): GameState {
  const again = replayPlays(
    { plays: scored.plays, currentPlay: scored.current },
    { gamePk: 'g1', teams: TEAMS, setup: setupOf(start), rules }
  )
  expect(again.problems).deep.equals([])
  expect(again.state).deep.equals(scored.state)
  return again.state
}

/** Documents of plays scored elsewhere: no TeamStation record. */
function documents(
  plays: Array<{
    batter: number
    eventType: string
    outs: number
    away?: number
    home?: number
    half?: 'top' | 'bottom'
    inning?: number
  }>
): GumboPlay[] {
  return plays.map((play, atBatIndex) =>
    asGumboPlay({
      about: {
        atBatIndex,
        inning: play.inning ?? 1,
        halfInning: play.half ?? 'top'
      },
      result: {
        eventType: play.eventType,
        awayScore: play.away ?? 0,
        homeScore: play.home ?? 0
      },
      count: { outs: play.outs },
      matchup: { batter: { id: play.batter } }
    })
  )
}

/** The documents read as plays scored elsewhere, under `rules`. */
function derived(rules: GameRulesForGame, plays: GumboPlay[]): GameState {
  const replay = replayPlays(
    { plays, currentPlay: null },
    {
      gamePk: 'g1',
      teams: TEAMS,
      setup: setupOf(gameUnder(rules)),
      rules
    }
  )
  expect(replay.problems).deep.equals([])
  return replay.state
}

type Json = Record<string, unknown>
const detailOf = (play: GumboPlay): Json =>
  (play.teamStation as { detail: Json }).detail
const runnersOf = (play: GumboPlay): Json[] => play.runners ?? []

describe('the home-run limit', function () {
  describe('an over-the-fence home run past the limit is an out', function () {
    const rules = rulesFor('ipride.C', { overLimit: 'out' })
    /** One over the fence, then first and third with one out. */
    const cornersAtLimit = (start: GameState): GameState =>
      after(start, ...HR, ...triple, ...SOFT_WALK, ...SOFT_K)

    it('scores the first, and counts it against the visitors only', function () {
      const first = after(gameUnder(rules), ...HR)
      expect(lastFiled(first).result.eventType).equals('home_run')
      expect(runs(first)).equals(1)
      expect(homeRunsOverFence(first, 'away')).equals(1)
      expect(homeRunsOverFence(first, 'home')).equals(0)
      expect(atHomeRunLimit(first, 'away')).equals(true)
      expect(atHomeRunLimit(first, 'home')).equals(false)
    })

    it('puts the batter out on the next, the catcher’s putout, and holds the runners', function () {
      const corners = cornersAtLimit(gameUnder(rules))
      expect(bases(corners)).deep.equals([3, null, 2])
      expect(outs(corners)).equals(1)
      const before = { runs: runs(corners), hits: hits(corners) }
      const over = after(corners, ...overFence)
      const play = currentPlay(over)
      expect(play.result.eventType).equals('ts_hr_over_limit')
      expect(play.result.event).equals('Home Run Over Limit')
      expect(play.source.teamstation.outcome).equals('Home Run Over Limit')
      expect(play.source.teamstation.homeRunKind).equals('out-of-park')
      expect(outs(over)).equals(2)
      expect(bases(over)).deep.equals([3, null, 2])
      expect(runs(over)).equals(before.runs)
      expect(hits(over)).equals(before.hits)
      expect(play.result.rbi).equals(0)
      expect(rows(play)).deep.equals([[5, 0, 0, true, false]])
      expect(play.runners[0].credits).deep.equals([
        {
          player: { id: CATCHER, fullName: 'Player 2' },
          credit: 'f_putout',
          position: 'C'
        }
      ])
      expect(play.source.teamstation).not.have.property('halfEndedBy')
      expect(play.source.teamstation).not.have.property('outsAdded')
      expect(homeRunsOverFence(over, 'away')).equals(1)
      expect(closesAutomatically(over)).equals(true)
      const next = after(over, close)
      expect(lastFiled(next).result.eventType).equals('ts_hr_over_limit')
      expect(next.liveData.linescore.isTopInning).equals(true)
      expect(next.liveData.linescore.offense.batter!.id).equals(6)
      expect(outs(next)).equals(2)
      expect(bases(next)).deep.equals([3, null, 2])
    })

    it('gives the putout to the catcher’s place when nobody plays it', function () {
      const over = after(gameUnder(rules, null), ...HR, ...overFence)
      expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
      expect(currentPlay(over).runners[0].credits).deep.equals([
        { credit: 'f_putout', position: 'C' }
      ])
    })

    it('stores the out with the ball that left the park, and replays it', function () {
      const start = gameUnder(rules)
      const scored = score(start, [
        ...HR,
        {
          type: 'ballInPlay',
          contact: 'swing',
          homeRunKind: 'out-of-park',
          location: { x: 10, z: -150 },
          launchAngle: 30,
          landingHeight: 6
        },
        { type: 'result', eventType: 'home_run' },
        close
      ])
      const stored = scored.plays[1]
      expect(gumboViolations(stored)).deep.equals([])
      expect(stored.result.eventType).equals('ts_hr_over_limit')
      // The highlight is the batter's: the catcher's putout is the engine's.
      expect(
        ((stored.credits ?? []) as unknown as Json[]).map(c => [
          c.eventType,
          c.head,
          (c.credit as Json).role
        ])
      ).deep.equals([['ts_hr_over_limit', 'Home run over the limit', 'batter']])
      const storedRows = runnersOf(stored)
      expect(storedRows).length(1)
      expect((storedRows[0].details as Json).runner).deep.include({ id: 2 })
      expect(storedRows[0].movement).deep.include({ isOut: true })
      expect(storedRows[0].credits).deep.equals([
        {
          player: { id: CATCHER, fullName: 'Player 2' },
          position: {
            code: '2',
            name: 'Catcher',
            type: 'Catcher',
            abbreviation: 'C'
          },
          credit: 'f_putout'
        }
      ])
      const inPlay = ((stored.playEvents ?? []) as unknown as Json[]).find(
        event => (event.details as Json).isInPlay === true
      )!
      expect(inPlay.hitData).to.have.property('coordinates')
      expect(detailOf(stored)).include({
        homeRunKind: 'out-of-park',
        landingHeight: 6
      })
      expect(detailOf(stored)).not.have.property('halfEndedBy')
      const again = replayed(start, rules, scored)
      expect(outs(again)).equals(1)
      expect(runs(again)).equals(1)
      expect(bases(again)).deep.equals([null, null, null])
    })
  })

  describe('an inning-ending out', function () {
    it('ends the half with the outs it added marked', function () {
      const start = gameUnder(IPRIDE_C)
      const over = after(start, ...HR, ...double, close, ...overFence)
      const play = currentPlay(over)
      expect(play.result.eventType).equals('ts_hr_over_limit')
      expect(outs(over)).equals(3)
      expect(play.count.outs).equals(3)
      expect(play.source.teamstation.halfEndedBy).equals('homeRunLimit')
      expect(play.source.teamstation.outsAdded).equals(2)
      expect(runs(over)).equals(1)
      expect(rows(play)).deep.equals([[3, 0, 0, true, false]])
      expect(closesAutomatically(over)).equals(true)
      const next = after(over, close)
      expect(next.liveData.linescore.currentInning).equals(1)
      expect(next.liveData.linescore.isTopInning).equals(false)
      expect(outs(next)).equals(0)
      expect(bases(next)).deep.equals([null, null, null])
    })

    it('stores the marker on the play, and replays it', function () {
      const start = gameUnder(IPRIDE_C)
      const scored = score(start, [
        ...HR,
        ...double,
        close,
        ...overFence,
        close
      ])
      const stored = scored.plays[2]
      expect(gumboViolations(stored)).deep.equals([])
      expect(stored.count?.outs).equals(3)
      expect(detailOf(stored)).include({
        halfEndedBy: 'homeRunLimit',
        outsAdded: 2
      })
      expect(runnersOf(stored)).length(1)
      const again = replayed(start, IPRIDE_C, scored)
      expect(again.liveData.linescore.isTopInning).equals(false)
    })

    it('is the third out like any other with two out, and marks nothing', function () {
      const over = after(
        gameUnder(IPRIDE_C),
        ...HR,
        ...SOFT_K,
        ...SOFT_K,
        ...overFence
      )
      const play = currentPlay(over)
      expect(play.result.eventType).equals('ts_hr_over_limit')
      expect(outs(over)).equals(3)
      expect(play.source.teamstation).not.have.property('halfEndedBy')
      expect(play.source.teamstation).not.have.property('outsAdded')
    })
  })

  describe('each team’s own limit', function () {
    it('holds each team to its own with no pair', function () {
      const rules = rulesForGame({
        homeRules: chain('ipride.C'),
        awayRules: chain('ipride.A')
      })
      expect(rules.homeRunLimit).deep.equals({ home: 1, away: 5 })
      const top = after(gameUnder(rules), ...HR, ...HR, ...HR)
      expect(
        top.liveData.plays.allPlays.map(play => play.result.eventType)
      ).deep.equals(['home_run', 'home_run', 'home_run'])
      expect(runs(top)).equals(3)
      expect(homeRunLimitOf(top, 'away')).equals(5)
      const bottom = after(top, ...SOFT_K, ...SOFT_K, ...SOFT_K, ...HR)
      expect(lastFiled(bottom).result.eventType).equals('home_run')
      expect(runs(bottom, 'home')).equals(1)
      const over = after(bottom, ...overFence)
      expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
      expect(runs(over, 'home')).equals(1)
    })

    it('takes the pair’s rule: the home team’s, the lower or the higher', function () {
      const under = (homeRuns: DivisionPair['homeRuns']): GameRulesForGame =>
        rulesForGame({
          homeRules: chain('ipride.C'),
          awayRules: chain('ipride.A'),
          pair: pairOf({ homeRuns })
        })
      const home = under('home')
      expect(home.homeRunLimit).deep.equals({ home: 1, away: 1 })
      const over = after(gameUnder(home), ...HR, ...overFence)
      expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
      for (const [rule, limit] of [
        ['lower', 1],
        ['higher', 5]
      ] as const) {
        const state = gameUnder(under(rule))
        expect(homeRunLimitOf(state, 'away'), rule).equals(limit)
        expect(homeRunLimitOf(state, 'home'), rule).equals(limit)
      }
    })
  })

  it('allows none over the fence under a limit of 0, and still scores one in the park', function () {
    const rules = rulesFor('ipride.D')
    const over = after(gameUnder(rules), ...overFence)
    expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
    expect(runs(over)).equals(0)
    expect(outs(over)).equals(3)
    expect(currentPlay(over).source.teamstation.outsAdded).equals(2)
    const inside = after(gameUnder(rules), ...inPark)
    expect(currentPlay(inside).result.eventType).equals('home_run')
    expect(runs(inside)).equals(1)
    expect(homeRunsOverFence(inside, 'away')).equals(0)
  })

  it('never counts a home run in the park', function () {
    const inside = after(gameUnder(IPRIDE_C), ...IN_PARK)
    expect(lastFiled(inside).result.eventType).equals('home_run')
    expect(lastFiled(inside).source.teamstation.homeRunKind).equals('in-park')
    expect(homeRunsOverFence(inside, 'away')).equals(0)
    const fence = after(inside, ...HR)
    expect(lastFiled(fence).result.eventType).equals('home_run')
    expect(homeRunsOverFence(fence, 'away')).equals(1)
    const over = after(fence, ...overFence)
    expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
    const later = after(over, close, ...SOFT_K, ...SOFT_K, ...SOFT_K, ...inPark)
    expect(later.liveData.linescore.currentInning).equals(2)
    expect(currentPlay(later).result.eventType).equals('home_run')
    expect(runs(later)).equals(3)
    expect(homeRunsOverFence(later, 'away')).equals(1)
  })

  describe('a home run with no kind', function () {
    it('went over the fence under a limit, and counts', function () {
      const start = gameUnder(IPRIDE_C)
      const scored = score(start, [...unsaid, close])
      const first = scored.state
      expect(lastFiled(first).result.eventType).equals('home_run')
      expect(lastFiled(first).source.teamstation.homeRunKind).equals(
        'out-of-park'
      )
      expect(detailOf(scored.plays[0])).include({ homeRunKind: 'out-of-park' })
      expect(homeRunsOverFence(first, 'away')).equals(1)
      const over = after(first, ...unsaid)
      expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
      expect(currentPlay(over).source.teamstation.homeRunKind).equals(
        'out-of-park'
      )
      replayed(start, IPRIDE_C, scored)
    })

    it('stayed in the park with no limit, as before', function () {
      const pending = after(game(), ...unsaid)
      expect(pending.pending?.homeRunKind).equals('in-park')
      expect(currentPlay(pending).source.teamstation.homeRunKind).equals(
        'in-park'
      )
      expect(homeRunsOverFence(pending, 'away')).equals(0)
    })

    it('is read by the batting team’s own limit', function () {
      const rules = rulesForGame({
        homeRules: chain('ipride.C'),
        awayRules: chain('ipride.C', { homeRunLimit: null })
      })
      expect(rules.homeRunLimit).deep.equals({ home: 1, away: null })
      const top = after(gameUnder(rules), ...unsaid)
      expect(unsaidHomeRunKind(top, 'away')).equals('in-park')
      expect(unsaidHomeRunKind(top, 'home')).equals('out-of-park')
      expect(currentPlay(top).source.teamstation.homeRunKind).equals('in-park')
      const bottom = after(
        top,
        close,
        ...SOFT_K,
        ...SOFT_K,
        ...SOFT_K,
        ...unsaid
      )
      expect(bottom.liveData.linescore.isTopInning).equals(false)
      expect(currentPlay(bottom).source.teamstation.homeRunKind).equals(
        'out-of-park'
      )
      expect(homeRunsOverFence(bottom, 'home')).equals(1)
      expect(homeRunsOverFence(bottom, 'away')).equals(0)
    })

    it('counts in a document read under a limit, and not without one', function () {
      const plays = documents([
        { batter: 1, eventType: 'home_run', outs: 0, away: 1 }
      ])
      const limited = derived(IPRIDE_C, plays)
      expect(limited.liveData.plays.allPlays[0].appeared).not.equals(undefined)
      expect(homeRunsOverFence(limited, 'away')).equals(1)
      expect(atHomeRunLimit(limited, 'away')).equals(true)
      expect(
        homeRunsOverFence(derived(BASEBALL_GAME_RULES, plays), 'away')
      ).equals(0)
    })

    it('in a document is read by the kind its detail says', function () {
      const [home] = documents([
        { batter: 1, eventType: 'home_run', outs: 0, away: 1 }
      ])
      const said = (kind: string): GumboPlay =>
        asGumboPlay({ ...home, teamStation: { detail: { homeRunKind: kind } } })
      const inParkDoc = derived(IPRIDE_C, [said('in-park')])
      expect(inParkDoc.liveData.plays.allPlays[0].appeared).not.equals(
        undefined
      )
      expect(homeRunsOverFence(inParkDoc, 'away')).equals(0)
      expect(atHomeRunLimit(inParkDoc, 'away')).equals(false)
      const next = after(inParkDoc, ...overFence)
      expect(currentPlay(next).result.eventType).equals('home_run')
      expect(atHomeRunLimit(next, 'away')).equals(true)
      const overDoc = derived(IPRIDE_C, [said('out-of-park')])
      expect(homeRunsOverFence(overDoc, 'away')).equals(1)
      // With no limit the kind it says still counts.
      expect(
        homeRunsOverFence(
          derived(BASEBALL_GAME_RULES, [said('out-of-park')]),
          'away'
        )
      ).equals(1)
    })
  })

  it('does not count a home run returned to a triple', function () {
    const hit = after(gameUnder(IPRIDE_C), ...overFence)
    expect(homeRunsOverFence(hit, 'away')).equals(1)
    const returned = after(hit, {
      type: 'runnerMovement',
      runner: 1,
      to: '3B',
      reason: 'Back'
    })
    expect(currentPlay(returned).result.eventType).equals('triple')
    expect(homeRunsOverFence(returned, 'away')).equals(0)
    expect(atHomeRunLimit(returned, 'away')).equals(false)
    const next = after(returned, close, ...overFence)
    expect(currentPlay(next).result.eventType).equals('home_run')
  })
})

describe('the run limit', function () {
  describe('ends the half at the run that reaches it', function () {
    it('scores no runner past it on a home run', function () {
      const loaded = after(gameUnder(RUN_LIMIT), ...LOADED_FOUR_IN)
      expect(runs(loaded)).equals(4)
      expect(bases(loaded)).deep.equals([7, 6, 5])
      expect(halfRuns(loaded)).equals(4)
      expect(runLimitReached(loaded)).equals(false)
      const slam = after(loaded, ...overFence)
      const play = currentPlay(slam)
      expect(runs(slam)).equals(5)
      expect(rows(play)).deep.equals([[5, 3, 4, false, true]])
      expect(play.result.eventType).equals('home_run')
      expect(play.result.rbi).equals(1)
      expect(hits(slam)).equals(1)
      expect(halfRuns(slam)).equals(5)
      expect(runLimitReached(slam)).equals(true)
      expect(outs(slam)).equals(3)
      expect(play.count.outs).equals(3)
      expect(play.source.teamstation.halfEndedBy).equals('runLimit')
      expect(play.source.teamstation.outsAdded).equals(3)
      expect(slam.homeQueue).deep.equals([])
      expect(nextDecision(slam)).equals('close')
      expect(closesAutomatically(slam)).equals(true)
      const next = after(slam, close)
      expect(lastFiled(next).result.eventType).equals('home_run')
      expect(next.liveData.linescore.isTopInning).equals(false)
      expect(outs(next)).equals(0)
      expect(bases(next)).deep.equals([null, null, null])
      expect(halfRuns(next)).equals(0)
    })

    it('ends it on a walk that forces the run in', function () {
      const loaded = after(gameUnder(RUN_LIMIT), ...LOADED_FOUR_IN, ...K)
      expect(outs(loaded)).equals(1)
      const walked = after(loaded, ball, ball, ball, ball)
      const play = currentPlay(walked)
      expect(runs(walked)).equals(5)
      expect(outs(walked)).equals(3)
      expect(play.source.teamstation.halfEndedBy).equals('runLimit')
      expect(play.source.teamstation.outsAdded).equals(2)
      expect(closesAutomatically(walked)).equals(true)
      const next = after(walked, close)
      expect(lastFiled(next).result.eventType).equals('walk')
      expect(next.liveData.linescore.isTopInning).equals(false)
    })

    it('asks about no runner behind it, and refuses one sent home', function () {
      const corners = after(
        gameUnder(RUN_LIMIT),
        ...FOUR_IN,
        ...triple,
        ...WALK,
        { type: 'baseRunning', kind: 'steal', runner: 6, to: '2B' }
      )
      expect(bases(corners)).deep.equals([null, 6, 5])
      const hit = after(corners, ...double)
      expect(hit.homeQueue).deep.equals([5, 6])
      const home = after(hit, { type: 'runnerMovement', runner: 5, to: 'home' })
      expect(runs(home)).equals(5)
      expect(outs(home)).equals(3)
      expect(nextDecision(home)).equals('close')
      expect(home.homeQueue).deep.equals([])
      const sent: ScoringAction = {
        type: 'runnerMovement',
        runner: 6,
        to: 'home'
      }
      const notOnPlay = [
        { code: 'unknownPlayer', message: 'That runner is not on the play' }
      ]
      expect(refused(home, sent)).deep.equals(notOnPlay)
      const closed = after(home, close)
      expect(closed.liveData.linescore.isTopInning).equals(false)
      expect(runs(closed)).equals(5)
      expect(refused(closed, sent)).deep.equals(notOnPlay)
    })

    it('refuses the runner on a base the run after it', function () {
      const loaded = after(
        gameUnder(RUN_LIMIT),
        ...Array.from({ length: 6 }, () => WALK).flat()
      )
      expect(runs(loaded)).equals(3)
      expect(bases(loaded)).deep.equals([6, 5, 4])
      const hit = after(
        loaded,
        ...double,
        { type: 'runnerMovement', runner: 4, to: 'home' },
        { type: 'runnerMovement', runner: 5, to: 'home' }
      )
      expect(runs(hit)).equals(5)
      expect(bases(hit)).deep.equals([null, 7, 6])
      expect(
        refused(hit, { type: 'runnerMovement', runner: 6, to: 'home' })
      ).deep.equals([
        {
          code: 'illegal',
          message: 'The third out ended the half: Player 6 cannot score'
        }
      ])
    })

    describe('on a fielder’s choice, once its calls are all made', function () {
      /** A call on the relay short to second: safe, or out at `putout`. */
      const relayCall = (choiceCall: {
        runner: number
        to: number
        putout?: number
      }): ScoringAction => ({
        type: 'fieldingPlay',
        fielders: [14, 13],
        locations: [
          { x: 1, z: 2 },
          { x: 3, z: 4 }
        ],
        choiceCall: { ...choiceCall, location: { x: 3, z: 4 } }
      })
      const choice: ScoringAction[] = [
        { type: 'ballInPlay', contact: 'swing', fielder: 14 },
        { type: 'result', eventType: 'fielders_choice' }
      ]
      /** With the bases loaded: the runner from third safe at home. */
      const home = relayCall({ runner: 5, to: 4 })
      /** The runner from second safe at home. */
      const second = relayCall({ runner: 6, to: 4 })
      /** The runner from first forced out at second. */
      const forced = relayCall({ runner: 7, to: 2, putout: 1 })

      /** The play under the limit and in baseball, which must agree. */
      function bothWays(actions: ScoringAction[]): GamePlay {
        const limited = after(gameUnder(RUN_LIMIT), ...actions)
        const baseball = after(game(), ...actions)
        const play = currentPlay(limited)
        expect(runs(limited)).equals(4)
        expect(runs(baseball)).equals(4)
        expect(outs(limited)).equals(3)
        expect(play.count.outs).equals(3)
        expect(play.source.teamstation).not.have.property('halfEndedBy')
        expect(play.source.teamstation).not.have.property('outsAdded')
        expect(halfRuns(limited)).equals(4)
        expect(runLimitReached(limited)).equals(false)
        expect(rows(play)).deep.equals(rows(currentPlay(baseball)))
        return play
      }

      it('lets a forced third out take the run back, in either order', function () {
        const twoOut = [...LOADED_FOUR_IN, ...K, ...K]
        const batter: ScoringAction = {
          type: 'runnerMovement',
          runner: 1,
          to: '1B'
        }
        // The scoring controls send a confirmed putout again on its relay.
        const resent: ScoringAction = {
          type: 'runnerMovement',
          runner: 7,
          to: '2B',
          out: true,
          fieldingRoute: [
            { id: 14, point: { x: 1, z: 2 } },
            { id: 13, point: { x: 3, z: 4 } }
          ]
        }
        for (const calls of [
          [home, forced, batter],
          [forced, home, batter],
          [home, forced, resent]
        ]) {
          const play = bothWays([...twoOut, ...choice, ...calls])
          expect(
            rows(play).filter(([, , , out]) => out),
            JSON.stringify(calls)
          ).deep.equals([[7, 1, 2, true, false]])
          expect(rows(play).some(([, , , , scored]) => scored)).equals(false)
          const start = gameUnder(RUN_LIMIT)
          const scored = score(start, [...twoOut, ...choice, ...calls, close])
          const stored = scored.plays.at(-1)!
          expect(stored.count?.outs).equals(3)
          expect(stored.result.awayScore).equals(4)
          expect(detailOf(stored)).not.have.property('halfEndedBy')
          const again = replayed(start, RUN_LIMIT, scored)
          expect(again.liveData.linescore.isTopInning).equals(false)
          expect(runs(again)).equals(4)
        }
      })

      it('lets the batter’s out at first on a double play take it back, in either order', function () {
        const oneOut = [...LOADED_FOUR_IN, ...K]
        const batterOut: ScoringAction = {
          type: 'runnerMovement',
          runner: 9,
          to: '1B',
          out: true,
          fielders: [13, 12]
        }
        for (const calls of [
          [home, forced, batterOut],
          [forced, batterOut, home]
        ]) {
          const play = bothWays([...oneOut, ...choice, ...calls])
          expect(
            rows(play).filter(([, , , out]) => out),
            JSON.stringify(calls)
          ).deep.equals([
            [7, 1, 2, true, false],
            [9, 0, 1, true, false]
          ])
        }
      })

      it('keeps both runners’ crossings when a forced third out takes their runs back, in either order', function () {
        const twoOut = [...LOADED_FOUR_IN, ...K, ...K]
        const batter: ScoringAction = {
          type: 'runnerMovement',
          runner: 1,
          to: '1B'
        }
        for (const calls of [
          [home, second, forced, batter],
          [second, home, forced, batter]
        ]) {
          const order = JSON.stringify(calls)
          // The first home call's run reaches the limit, and the second's
          // passes it: neither counts once the force is the third out.
          const play = bothWays([...twoOut, ...choice, ...calls])
          expect(rows(play), order).to.deep.include.members([
            [5, 3, 4, false, false],
            [6, 2, 4, false, false],
            [7, 1, 2, true, false]
          ])
          const start = gameUnder(RUN_LIMIT)
          const scored = score(start, [...twoOut, ...choice, ...calls, close])
          const stored = scored.plays.at(-1)!
          expect(
            runnersOf(stored).map(
              runner => ((runner.details as Json).runner as Json).id
            ),
            order
          ).to.include.members([5, 6, 7])
          expect(stored.result.awayScore).equals(4)
          expect(detailOf(stored)).not.have.property('halfEndedBy')
          const again = replayed(start, RUN_LIMIT, scored)
          expect(rows(lastFiled(again)), order).deep.equals(
            rows(lastFiled(scored.state))
          )
          expect(runs(again)).equals(4)
        }
      })

      it('takes back only the runs past it at a third out that is no force, in either order', function () {
        const twoOut = [...LOADED_FOUR_IN, ...K, ...K]
        /** The runner from first thrown out going to third. */
        const toThird = relayCall({ runner: 7, to: 3, putout: 1 })
        const batter: ScoringAction = {
          type: 'runnerMovement',
          runner: 1,
          to: '1B'
        }
        for (const calls of [
          [home, second, toThird, batter],
          [second, home, toThird, batter]
        ]) {
          const order = JSON.stringify(calls)
          expect(runs(after(game(), ...twoOut, ...choice, ...calls))).equals(6)
          const start = gameUnder(RUN_LIMIT)
          const scored = score(start, [...twoOut, ...choice, ...calls, close])
          const play = lastFiled(scored.state)
          expect(runs(scored.state), order).equals(5)
          expect(
            rows(play).filter(([, , , , run]) => run),
            order
          ).deep.equals([[5, 3, 4, false, true]])
          expect(
            rows(play).filter(([id]) => id === 6),
            order
          ).deep.equals([])
          expect(rows(play).filter(([, , , out]) => out)).deep.equals([
            [7, 1, 3, true, false]
          ])
          expect(play.count.outs).equals(3)
          // The third out is a runner's: the limit added none.
          expect(play.source.teamstation).not.have.property('halfEndedBy')
          expect(play.source.teamstation).not.have.property('outsAdded')
          const stored = scored.plays.at(-1)!
          expect(gumboViolations(stored)).deep.equals([])
          expect(stored.result.awayScore).equals(5)
          const again = replayed(start, RUN_LIMIT, scored)
          expect(rows(lastFiled(again)), order).deep.equals(rows(play))
        }
      })

      it('ends the half at a run they really score, and scores no runner past it', function () {
        const batter: ScoringAction = {
          type: 'runnerMovement',
          runner: 8,
          to: '1B'
        }
        for (const calls of [
          [home, second, forced],
          [forced, home, second]
        ]) {
          const ended = after(
            gameUnder(RUN_LIMIT),
            ...LOADED_FOUR_IN,
            ...choice,
            ...calls,
            batter,
            close
          )
          const play = lastFiled(ended)
          const order = JSON.stringify(calls)
          expect(runs(ended), order).equals(5)
          expect(rows(play).filter(([, , , , scored]) => scored)).deep.equals([
            [5, 3, 4, false, true]
          ])
          expect(rows(play).filter(([id]) => id === 6)).deep.equals([])
          // The force at second is the half's first out, and stands.
          expect(rows(play).filter(([, , , out]) => out)).deep.equals([
            [7, 1, 2, true, false]
          ])
          expect(play.count.outs).equals(3)
          expect(play.source.teamstation.halfEndedBy).equals('runLimit')
          expect(play.source.teamstation.outsAdded).equals(2)
          expect(ended.liveData.linescore.isTopInning).equals(false)
          expect(outs(ended)).equals(0)
          expect(halfRuns(ended)).equals(0)
        }
      })

      it('gives the limiting run to the lead runner, in either order, as a wild pitch does', function () {
        // Four in, one out, the bases loaded: 5 on third, 6 on second, 7 on first.
        const oneOut = [...LOADED_FOUR_IN, ...K]
        const toSecond = relayCall({ runner: 7, to: 2 })
        const batter: ScoringAction = {
          type: 'runnerMovement',
          runner: 9,
          to: '1B'
        }
        const lead: Array<[number, number, number, boolean, boolean]> = [
          [5, 3, 4, false, true]
        ]
        const wildPitch = after(gameUnder(RUN_LIMIT), ...oneOut, ball, {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [
            { runner: 7, to: '2B' },
            { runner: 6, to: 'home' },
            { runner: 5, to: 'home' }
          ]
        })
        expect(rows(lastFiled(wildPitch))).deep.equals(lead)
        for (const calls of [
          [home, second, toSecond],
          [second, home, toSecond]
        ]) {
          const start = gameUnder(RUN_LIMIT)
          const scored = score(start, [
            ...oneOut,
            ...choice,
            ...calls,
            batter,
            close
          ])
          const play = lastFiled(scored.state)
          const order = JSON.stringify(calls)
          expect(runs(scored.state), order).equals(5)
          expect(rows(play), order).deep.equals([
            ...lead,
            [7, 1, 2, false, false],
            [9, 0, 1, false, false]
          ])
          expect(play.source.teamstation.halfEndedBy).equals('runLimit')
          expect(play.source.teamstation.outsAdded).equals(2)
          const stored = scored.plays.at(-1)!
          expect(
            runnersOf(stored).map(
              runner => ((runner.details as Json).runner as Json).id
            ),
            order
          ).deep.equals([5, 7, 9])
          const again = replayed(start, RUN_LIMIT, scored)
          expect(rows(lastFiled(again)), order).deep.equals(rows(play))
          expect(runs(again)).equals(5)
        }
      })

      describe('called home one by one', function () {
        // Four in, one out, the bases loaded: the choice puts the batter on
        // first and 7 on second, and sends 6 and 5 home.
        const headedHome: ScoringAction[] = [
          ...LOADED_FOUR_IN,
          ...K,
          ...choice,
          { type: 'runnerMovement', runner: 9, to: '1B' },
          { type: 'runnerMovement', runner: 7, to: '2B' },
          { type: 'runnerMovement', runner: 6, to: 'home' },
          { type: 'runnerMovement', runner: 5, to: 'home' }
        ]
        const safe = (runner: number): ScoringAction => ({
          type: 'runnerMovement',
          runner,
          to: 'home'
        })
        /** The lead runner, from third, thrown out at home. */
        const leadOut: ScoringAction = {
          type: 'runnerMovement',
          runner: 5,
          to: 'home',
          out: true,
          fielders: [14, 11]
        }
        const placed: Array<[number, number, number, boolean, boolean]> = [
          [7, 1, 2, false, false],
          [9, 0, 1, false, false]
        ]

        it('holds a trailing runner’s run for the lead runner, who scores the limiting run, in either order', function () {
          const queued = after(gameUnder(RUN_LIMIT), ...headedHome)
          expect(queued.homeQueue).deep.equals([5, 6])
          const held = after(queued, safe(6))
          expect(runs(held)).equals(5)
          expect(outs(held)).equals(1)
          expect(currentPlay(held).source.teamstation).not.have.property(
            'halfEndedBy'
          )
          expect(nextDecision(held)).equals('homeDecision')
          expect(held.homeQueue).deep.equals([5])
          // The lead runner's run reaches the limit and takes the trailing
          // runner's back: the game is as if he had been called first, but
          // for the one action more it took.
          const lead = after(queued, safe(5))
          const trailing = after(held, safe(5))
          expect(trailing.meta.sequence).equals(lead.meta.sequence + 1)
          expect({
            ...trailing,
            meta: { ...trailing.meta, sequence: lead.meta.sequence }
          }).deep.equals(lead)
          expect(refused(lead, safe(6))).deep.equals([
            { code: 'unknownPlayer', message: 'That runner is not on the play' }
          ])
          for (const calls of [[safe(5)], [safe(6), safe(5)]]) {
            const order = JSON.stringify(calls)
            const start = gameUnder(RUN_LIMIT)
            const scored = score(start, [...headedHome, ...calls, close])
            const play = lastFiled(scored.state)
            expect(runs(scored.state), order).equals(5)
            expect(rows(play), order).deep.equals([
              ...placed,
              [5, 3, 4, false, true]
            ])
            expect(play.source.teamstation.halfEndedBy).equals('runLimit')
            expect(play.source.teamstation.outsAdded).equals(2)
            expect(scored.state.liveData.linescore.isTopInning).equals(false)
            const again = replayed(start, RUN_LIMIT, scored)
            expect(rows(lastFiled(again)), order).deep.equals(rows(play))
            expect(runs(again)).equals(5)
          }
        })

        it('gives the limiting run to the trailing runner once the lead runner is out at home, in either order', function () {
          for (const [calls, made] of [
            [
              [safe(6), leadOut],
              [
                [6, 2, 4, false, true],
                [5, 3, 4, true, false]
              ]
            ],
            [
              [leadOut, safe(6)],
              [
                [5, 3, 4, true, false],
                [6, 2, 4, false, true]
              ]
            ]
          ] as const) {
            const order = JSON.stringify(calls)
            const start = gameUnder(RUN_LIMIT)
            const scored = score(start, [...headedHome, ...calls, close])
            const play = lastFiled(scored.state)
            expect(runs(scored.state), order).equals(5)
            expect(rows(play), order).deep.equals([...placed, ...made])
            expect(play.count.outs).equals(3)
            expect(play.source.teamstation.halfEndedBy).equals('runLimit')
            expect(play.source.teamstation.outsAdded).equals(1)
            const again = replayed(start, RUN_LIMIT, scored)
            expect(rows(lastFiled(again)), order).deep.equals(rows(play))
          }
        })

        it('takes back the trailing runner’s held run past it when the game ends before the lead runner is called, and replays so', function () {
          // The choice puts the batter on first and sends 7, 6 and 5 home.
          // 7 and 6 are called home, past the limit, while 5 is undecided.
          const twoCalled: ScoringAction[] = [
            ...LOADED_FOUR_IN,
            ...K,
            ...choice,
            { type: 'runnerMovement', runner: 9, to: '1B' },
            { type: 'runnerMovement', runner: 7, to: 'home' },
            { type: 'runnerMovement', runner: 6, to: 'home' },
            { type: 'runnerMovement', runner: 5, to: 'home' },
            safe(7),
            safe(6)
          ]
          const endGame: ScoringAction = { type: 'gameFlow', kind: 'endGame' }
          const start = gameUnder(RUN_LIMIT)
          const held = after(start, ...twoCalled)
          expect(runs(held)).equals(6)
          expect(outs(held)).equals(1)
          expect(held.homeQueue).deep.equals([5])
          const applied = applyAction(held, endGame)
          expect(applied.problems).deep.equals([])
          expect(
            applied.transitions.flatMap(t =>
              t.type === 'runsTakenBack' ? [t.runs] : []
            )
          ).deep.equals([1])

          const scored = score(start, [...twoCalled, endGame])
          expect(scored.state).deep.equals(applied.state)
          expect(scored.state.final).equals(true)
          expect(runs(scored.state)).equals(5)
          const play = lastFiled(scored.state)
          expect(play.source.teamstation.partialResult).equals(true)
          // 6 crossed ahead of 7, so 6 keeps the run that reached the limit.
          expect(rows(play)).deep.equals([
            [9, 0, 1, false, false],
            [6, 2, 4, false, true]
          ])
          expect(play.result.awayScore).equals(5)
          expect(play.count.outs).equals(3)
          expect(play.source.teamstation.halfEndedBy).equals('runLimit')
          expect(play.source.teamstation.outsAdded).equals(2)
          const stored = scored.plays.find(
            doc => doc.about.atBatIndex === play.about.atBatIndex
          )!
          expect(gumboViolations(stored)).deep.equals([])
          expect(stored.result.awayScore).equals(5)
          expect(detailOf(stored)).include({
            halfEndedBy: 'runLimit',
            outsAdded: 2
          })
          expect(scored.plays.at(-1)!.result.awayScore).equals(5)
          const again = replayed(start, RUN_LIMIT, scored)
          expect(rows(lastFiled(again))).deep.equals(rows(play))
          expect(runs(again)).equals(5)

          // With no limit both runs stand, and nothing is marked.
          const baseball = after(game(), ...twoCalled, endGame)
          expect(runs(baseball)).equals(6)
          expect(rows(lastFiled(baseball))).deep.equals([
            [9, 0, 1, false, false],
            [7, 1, 4, false, true],
            [6, 2, 4, false, true]
          ])
          expect(lastFiled(baseball).source.teamstation).not.have.property(
            'halfEndedBy'
          )
        })
      })
    })
    describe('on a dropped third strike, once the batter’s call is in', function () {
      /** Two out, four in, 7 on third, 8 at bat with two strikes. */
      const twoStrikes = [...FOUR_IN, ...K, ...K, ...triple, strike, strike]
      const dropped: ScoringAction = { type: 'result', eventType: 'strikeout' }
      const runHome: ScoringAction = {
        type: 'runnerMovement',
        runner: 7,
        to: 'home',
        reason: 'Passed Ball'
      }
      const batterOut: ScoringAction = {
        type: 'runnerMovement',
        runner: 8,
        to: '1B',
        out: true,
        fielders: [CATCHER, 13]
      }
      const batterSafe: ScoringAction = {
        type: 'runnerMovement',
        runner: 8,
        to: '1B',
        reason: 'Passed Ball'
      }

      it('lets the batter’s out at first take the run back, in either order', function () {
        const actions = [...twoStrikes, dropped, runHome, batterOut]
        const limited = after(gameUnder(RUN_LIMIT), ...actions)
        const baseball = after(game(), ...actions)
        expect(runs(limited)).equals(4)
        expect(runs(baseball)).equals(4)
        expect(outs(limited)).equals(3)
        const play = currentPlay(limited)
        expect(play.source.teamstation).not.have.property('halfEndedBy')
        expect(rows(play)).deep.equals(rows(currentPlay(baseball)))
        const start = gameUnder(RUN_LIMIT)
        const scored = score(start, [...actions, close])
        expect(scored.plays.at(-1)!.result.awayScore).equals(4)
        expect(runs(replayed(start, RUN_LIMIT, scored))).equals(4)
        // Called first, the third out leaves no run to score, as in baseball.
        for (const rules of [RUN_LIMIT, null]) {
          const out = after(
            rules == null ? game() : gameUnder(rules),
            ...twoStrikes,
            dropped,
            batterOut
          )
          expect(runs(out)).equals(4)
          expect(refused(out, runHome)).deep.equals([
            {
              code: 'illegal',
              message: 'The third out ended the half: Player 7 cannot score'
            }
          ])
        }
      })

      it('ends the half at the run once the batter is safe at first, in either order', function () {
        for (const calls of [
          [runHome, batterSafe],
          [batterSafe, runHome]
        ]) {
          const actions = [...twoStrikes, dropped, ...calls]
          const limited = after(gameUnder(RUN_LIMIT), ...actions)
          expect(runs(limited), JSON.stringify(calls)).equals(5)
          expect(outs(limited)).equals(3)
          const detail = currentPlay(limited).source.teamstation
          expect(detail.halfEndedBy).equals('runLimit')
          const start = gameUnder(RUN_LIMIT)
          const scored = score(start, [...actions, close])
          expect(scored.plays.at(-1)!.result.awayScore).equals(5)
          expect(runs(replayed(start, RUN_LIMIT, scored))).equals(5)
        }
      })

      it('settles a held run when End Game files the strikeout', function () {
        const endGame: ScoringAction = { type: 'gameFlow', kind: 'endGame' }
        const actions = [...twoStrikes, dropped, runHome, endGame]
        const ended = after(gameUnder(RUN_LIMIT), ...actions)
        expect(runs(ended)).equals(5)
        expect(lastFiled(ended).source.teamstation.halfEndedBy).equals(
          'runLimit'
        )
      })
    })

    it('takes the end back with the run that reached it', function () {
      const inside = after(gameUnder(RUN_LIMIT), ...FOUR_IN, ...inPark)
      expect(runs(inside)).equals(5)
      expect(outs(inside)).equals(3)
      expect(currentPlay(inside).source.teamstation.outsAdded).equals(3)
      const returned = after(inside, {
        type: 'runnerMovement',
        runner: 5,
        to: '3B',
        reason: 'Back'
      })
      const play = currentPlay(returned)
      expect(runs(returned)).equals(4)
      expect(outs(returned)).equals(0)
      expect(play.count.outs).equals(0)
      expect(play.source.teamstation).not.have.property('halfEndedBy')
      expect(play.source.teamstation).not.have.property('outsAdded')
      expect(bases(returned)).deep.equals([null, null, 5])
      expect(play.result.eventType).equals('triple')
      expect(closesAutomatically(returned)).equals(false)
      expect(runLimitReached(returned)).equals(false)
    })

    it('stores each limited half as complete, and replays it', function () {
      for (const actions of [
        [...LOADED_FOUR_IN, ...HR],
        [...LOADED_FOUR_IN, ...K, ...WALK],
        [...FOUR_IN, ...IN_PARK]
      ]) {
        const start = gameUnder(RUN_LIMIT)
        const scored = score(start, actions)
        const stored = scored.plays.at(-1)!
        expect(gumboViolations(stored)).deep.equals([])
        expect(stored.count?.outs).equals(3)
        expect(detailOf(stored)).include({ halfEndedBy: 'runLimit' })
        expect(detailOf(stored).outsAdded).a('number')
        const again = replayed(start, RUN_LIMIT, scored)
        expect(again.liveData.linescore.isTopInning).equals(false)
        expect(runs(again)).equals(5)

        // Readers that end a half at three outs read it as ended.
        const halves = withHalfOuts(scored.plays)
        expect(halves.at(-1)!.about.halfOuts).equals(3)
        expect(completeHalves(halves)).deep.equals([
          { inning: 1, half: 'top', atBatIndex: stored.about.atBatIndex }
        ])
        const elsewhere = scored.plays.map(play => {
          const { teamStation: _, ...rest } = play
          return asGumboPlay(rest)
        })
        const read = derived(RUN_LIMIT, elsewhere)
        expect(read.meta.derived).equals(true)
        expect(read.liveData.linescore.isTopInning).equals(false)
        expect(outs(read)).equals(0)
        expect(runs(read)).equals(5)
      }
    })
  })

  describe('ends the half at once between pitches', function () {
    /** Four in, one out, a runner on third, and a 1-1 count. */
    const toThird = [...FOUR_IN, ...K, ...triple, ball, strike]
    const third = after(gameUnder(RUN_LIMIT), ...toThird)

    const between: Array<[string, ScoringAction, string]> = [
      [
        'a wild pitch',
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 6, to: 'home' }]
        },
        'wild_pitch'
      ],
      ['a balk', { type: 'batteryEvent', kind: 'balk' }, 'balk'],
      [
        'a steal of home',
        { type: 'baseRunning', kind: 'steal', runner: 6, to: 'home' },
        'stolen_base_home'
      ]
    ]
    for (const [name, action, eventType] of between)
      it(`on ${name}`, function () {
        expect(bases(third)).deep.equals([null, null, 6])
        const ended = after(third, action)
        const play = lastFiled(ended)
        expect(play.about.atBatIndex).equals(6)
        expect(play.matchup.batter.id).equals(7)
        expect(play.result.eventType).equals(eventType)
        expect(play.count).deep.equals({ balls: 1, strikes: 1, outs: 3 })
        expect(play.source.teamstation.halfEndedBy).equals('runLimit')
        expect(play.source.teamstation.outsAdded).equals(2)
        expect(runs(ended)).equals(5)
        expect(ended.pending).equals(null)
        expect(ended.liveData.linescore.isTopInning).equals(false)
        expect(outs(ended)).equals(0)
        expect(currentPlay(ended).matchup.batter.id).equals(10)
        const back = after(ended, ...K, ...K, ...K)
        expect(back.liveData.linescore.currentInning).equals(2)
        expect(back.liveData.linescore.isTopInning).equals(true)
        expect(currentPlay(back).matchup.batter.id).equals(7)

        const start = gameUnder(RUN_LIMIT)
        const scored = score(start, [...toThird, action])
        const stored = scored.plays.at(-1)!
        expect(gumboViolations(stored)).deep.equals([])
        expect(stored.result.eventType).equals(eventType)
        expect(stored.count?.outs).equals(3)
        expect(detailOf(stored)).include({
          halfEndedBy: 'runLimit',
          outsAdded: 2
        })
        replayed(start, RUN_LIMIT, scored)
      })

    it('drops the later advances of the same wild pitch, and replays so', function () {
      const start = gameUnder(RUN_LIMIT)
      const wildPitch: ScoringAction = {
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [
          { runner: 6, to: 'home' },
          { runner: 7, to: '3B' }
        ]
      }
      const scored = score(start, [
        ...FOUR_IN,
        ...K,
        ...triple,
        ...WALK,
        { type: 'baseRunning', kind: 'steal', runner: 7, to: '2B' },
        ball,
        strike,
        wildPitch
      ])
      const ended = scored.state
      const play = lastFiled(ended)
      expect(play.result.eventType).equals('wild_pitch')
      expect(rows(play)).deep.equals([
        [7, 1, 2, false, false],
        [6, 3, 4, false, true]
      ])
      expect(runs(ended)).equals(5)
      expect(ended.liveData.linescore.isTopInning).equals(false)
      const stored = scored.plays.at(-1)!
      expect(gumboViolations(stored)).deep.equals([])
      expect(storedRecordOf(stored)!.actions).deep.includes(wildPitch)
      replayed(start, RUN_LIMIT, scored)
      expect(
        refused(ended, { type: 'runnerMovement', runner: 7, to: '3B' })
      ).deep.equals([
        { code: 'unknownPlayer', message: 'That runner is not on the play' }
      ])
      expect(
        refused(ended, { type: 'baseRunning', kind: 'steal', runner: 7 })
      ).deep.equals([
        { code: 'unknownPlayer', message: 'That runner is not on base' }
      ])
    })

    it('files the at-bat by the run, not by an earlier runner’s out', function () {
      const caught = after(
        gameUnder(RUN_LIMIT),
        ...FOUR_IN,
        ...triple,
        ...WALK,
        ball,
        strike,
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 6,
          to: '2B',
          fielders: [11, 13]
        }
      )
      expect(outs(caught)).equals(1)
      const ended = after(caught, {
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: 5, to: 'home' }]
      })
      expect(lastFiled(ended).result.eventType).equals('wild_pitch')
      expect(lastFiled(ended).source.teamstation.outsAdded).equals(2)
      expect(ended.liveData.linescore.isTopInning).equals(false)
    })

    it('refuses a run that would reach it before the ball in play has its result, which then scores it as baseball does', function () {
      const hit: ScoringAction[] = [
        ...FOUR_IN,
        ...K,
        ...triple,
        { type: 'ballInPlay', contact: 'swing', fielder: 16 }
      ]
      const home: ScoringAction = {
        type: 'runnerMovement',
        runner: 6,
        to: 'home'
      }
      const single: ScoringAction = { type: 'result', eventType: 'single' }
      const inPlay = after(gameUnder(RUN_LIMIT), ...hit)
      expect(bases(inPlay)).deep.equals([null, null, 6])
      expect(refused(inPlay, home)).deep.equals([
        { code: 'notNow', message: 'A ball in play needs its result' }
      ])
      const start = gameUnder(RUN_LIMIT)
      const scored = score(start, [...hit, single, home, close])
      const ended = scored.state
      const play = lastFiled(ended)
      expect(play.matchup.batter.id).equals(7)
      expect(play.result.eventType).equals('single')
      expect(rows(play)).deep.equals([
        [7, 0, 1, false, false],
        [6, 3, 4, false, true]
      ])
      expect(play.source.teamstation.halfEndedBy).equals('runLimit')
      expect(runs(ended)).equals(5)
      expect(ended.liveData.linescore.isTopInning).equals(false)
      expect(currentPlay(ended).matchup.batter.id).equals(10)
      replayed(start, RUN_LIMIT, scored)

      // With no limit the run between the ball and its result is taken.
      const baseball = after(gameUnder(BASEBALL_GAME_RULES), ...hit, home)
      expect(runs(baseball)).equals(5)
      const singled = after(baseball, single, close)
      expect(lastFiled(singled).matchup.batter.id).equals(7)
      expect(lastFiled(singled).result.eventType).equals('single')
      expect(runs(singled)).equals(5)
      expect(singled.liveData.linescore.isTopInning).equals(true)
    })

    describe('on an illegal pitch’s award', function () {
      const rules = rulesFor('ipride.C', {
        illegalPitchPenalty: 'ballAndAdvance',
        homeRunLimit: null,
        runsPerHalfInning: LIMIT_5
      })
      const illegalPitch: ScoringAction = {
        type: 'batteryEvent',
        kind: 'illegal_pitch'
      }

      it('files the at-bat and throws no ball', function () {
        const onThird = after(
          gameUnder(rules),
          ...FOUR_IN,
          ...SOFT_K,
          ...triple
        )
        expect(bases(onThird)).deep.equals([null, null, 6])
        expect(onThird.liveData.boxscore.teams.home.pitchCounts).deep.equals({
          10: 7
        })
        const applied = applyAction(onThird, illegalPitch)
        expect(applied.problems).deep.equals([])
        const ended = applied.state
        // The illegal pitch counts for the pitcher, though no ball follows.
        expect(ended.liveData.boxscore.teams.home.pitchCounts).deep.equals({
          10: 8
        })
        const play = lastFiled(ended)
        expect(play.matchup.batter.id).equals(7)
        expect(play.result.eventType).equals('illegal_pitch')
        expect(play.count).deep.equals({ balls: 1, strikes: 1, outs: 3 })
        expect(play.source.teamstation.halfEndedBy).equals('runLimit')
        expect(runs(ended)).equals(5)
        expect(ended.liveData.linescore.isTopInning).equals(false)
        const next = currentPlay(ended)
        expect(next.matchup.batter.id).equals(10)
        expect(next.playEvents).deep.equals([])
        expect([
          ended.liveData.linescore.balls,
          ended.liveData.linescore.strikes
        ]).deep.equals([1, 1])

        const start = gameUnder(rules)
        const scored = score(start, [
          ...FOUR_IN,
          ...SOFT_K,
          ...triple,
          illegalPitch
        ])
        const stored = scored.plays.at(-1)!
        expect(gumboViolations(stored)).deep.equals([])
        expect(stored.result.eventType).equals('illegal_pitch')
        replayed(start, rules, scored)
      })

      it('puts the ball on the batter when the half goes on', function () {
        const onThird = after(
          gameUnder(rules),
          ...HR,
          ...HR,
          ...HR,
          ...SOFT_K,
          ...triple
        )
        const thrown = after(onThird, illegalPitch)
        expect(runs(thrown)).equals(4)
        expect(thrown.liveData.linescore.isTopInning).equals(true)
        expect(outs(thrown)).equals(1)
        expect(currentPlay(thrown).matchup.batter.id).equals(6)
        expect([
          thrown.liveData.linescore.balls,
          thrown.liveData.linescore.strikes
        ]).deep.equals([2, 1])
      })
    })
  })

  describe('counts the runs of plays read from their documents', function () {
    it('by their scores, and ends the half at the run that reaches it', function () {
      const read = derived(
        RUN_LIMIT,
        documents([
          { batter: 1, eventType: 'single', outs: 0, away: 0 },
          { batter: 2, eventType: 'home_run', outs: 0, away: 2 },
          { batter: 3, eventType: 'single', outs: 0, away: 3 }
        ])
      )
      expect(read.meta.derived).equals(true)
      expect(halfRuns(read)).equals(3)
      expect(currentPlay(read).matchup.batter.id).equals(4)
      const two = after(read, ...WALK, ...overFence)
      const play = currentPlay(two)
      expect(runs(two)).equals(5)
      expect(rows(play)).deep.equals([
        [4, 1, 4, false, true],
        [5, 0, 4, false, true]
      ])
      expect(outs(two)).equals(3)
      expect(play.source.teamstation.halfEndedBy).equals('runLimit')
    })

    it('not an earlier half’s, and begins the next half after a limited one', function () {
      const top = [
        { batter: 1, eventType: 'home_run', outs: 0, away: 1 },
        { batter: 2, eventType: 'home_run', outs: 0, away: 2 },
        // The engine stores a limited half with fewer than three out rows.
        { batter: 3, eventType: 'home_run', outs: 3, away: 3 }
      ]
      const bottom = derived(RUN_LIMIT, documents(top))
      expect(bottom.liveData.linescore.isTopInning).equals(false)
      expect(outs(bottom)).equals(0)
      expect(runs(bottom)).equals(3)
      expect(halfRuns(bottom)).equals(0)
      const scored = derived(
        RUN_LIMIT,
        documents([
          ...top,
          {
            batter: 10,
            eventType: 'home_run',
            outs: 0,
            away: 3,
            home: 1,
            half: 'bottom'
          }
        ])
      )
      expect(halfRuns(scored)).equals(1)
    })

    it('says no run is taken back when the half is already past it and the play scores none', function () {
      const read = derived(
        RUN_LIMIT,
        documents(
          [1, 2, 3, 4, 5, 6, 7].map(batter => ({
            batter,
            eventType: 'home_run',
            outs: 0,
            away: batter
          }))
        )
      )
      expect(halfRuns(read)).equals(7)
      expect(outs(read)).equals(0)
      const applied = applyAction(read, {
        type: 'result',
        eventType: 'single'
      })
      expect(applied.problems).deep.equals([])
      expect(
        applied.transitions.filter(t => t.type === 'runsTakenBack')
      ).deep.equals([])
      expect(runs(applied.state)).equals(7)
      expect(outs(applied.state)).equals(3)
      expect(currentPlay(applied.state).source.teamstation.halfEndedBy).equals(
        'runLimit'
      )
    })

    describe('ends the half between pitches, and takes back a run past it', function () {
      /** Five home runs scored elsewhere: five in, none out, nobody on. */
      const fiveIn = documents(
        [1, 2, 3, 4, 5].map(batter => ({
          batter,
          eventType: 'home_run',
          outs: 0,
          away: batter
        }))
      )
      /** Runner 3 put on third, and a ball to batter 6. */
      const placed: ScoringAction[] = [
        { type: 'gameFlow', kind: 'placeRunner', runner: 3, base: '3B' },
        ball
      ]
      /** Runner 3 put on first instead, so nobody can score. */
      const onFirst: ScoringAction[] = [
        { type: 'gameFlow', kind: 'placeRunner', runner: 3, base: '1B' },
        ball
      ]
      /** The same with an override, which writes him no row. */
      const overridden: ScoringAction[] = [
        { type: 'gameFlow', kind: 'override', bases: [null, null, 3] },
        ball
      ]
      const placedRow: [number, number, number, boolean, boolean] = [
        3,
        0,
        3,
        false,
        false
      ]
      const wildPitch: ScoringAction = {
        type: 'batteryEvent',
        kind: 'wild_pitch',
        advances: [{ runner: 3, to: 'home' }]
      }
      const cases: Array<{
        name: string
        before: ScoringAction[]
        action: ScoringAction
        eventType: string
        rows: Array<[number, number, number, boolean, boolean]>
        events: string[]
        /** The runs taken back, by transition. */
        takenBack?: number[]
      }> = [
        {
          name: 'a steal of home',
          before: placed,
          action: { type: 'baseRunning', kind: 'steal', runner: 3, to: 'home' },
          eventType: 'stolen_base_home',
          rows: [placedRow],
          events: ['placed_runner', 'B']
        },
        {
          name: 'a wild pitch',
          before: placed,
          action: wildPitch,
          eventType: 'wild_pitch',
          rows: [placedRow],
          events: ['placed_runner', 'B']
        },
        {
          name: 'a wild pitch, the play with no row',
          before: overridden,
          action: wildPitch,
          eventType: 'wild_pitch',
          rows: [],
          events: ['B']
        },
        {
          name: 'a balk',
          before: placed,
          action: { type: 'batteryEvent', kind: 'balk' },
          eventType: 'balk',
          rows: [placedRow],
          events: ['placed_runner', 'B', 'balk']
        },
        {
          name: 'a balk that scores nobody',
          before: onFirst,
          action: { type: 'batteryEvent', kind: 'balk' },
          eventType: 'balk',
          rows: [
            [3, 0, 1, false, false],
            [3, 1, 2, false, false]
          ],
          events: ['placed_runner', 'B', 'balk'],
          takenBack: []
        }
      ]
      for (const {
        name,
        before,
        action,
        eventType,
        rows: kept,
        events,
        takenBack = [1]
      } of cases)
        it(`on ${name}, and replays it`, function () {
          const read = derived(RUN_LIMIT, fiveIn)
          expect(halfRuns(read)).equals(5)
          expect(outs(read)).equals(0)
          expect(read.liveData.linescore.isTopInning).equals(true)
          const on = after(read, ...before)
          expect(bases(on)).includes(3)
          const applied = applyAction(on, action)
          expect(applied.problems).deep.equals([])
          expect(
            applied.transitions.flatMap(t =>
              t.type === 'runsTakenBack' ? [t.runs] : []
            )
          ).deep.equals(takenBack)

          const scored = score(read, [...before, action])
          const ended = scored.state
          expect(ended).deep.equals(applied.state)
          const play = lastFiled(ended)
          expect(play.matchup.batter.id).equals(6)
          expect(play.result.eventType).equals(eventType)
          expect(rows(play)).deep.equals(kept)
          expect(
            play.playEvents.map(event => event.details.code ?? event.type)
          ).deep.equals(events)
          expect(play.count).deep.equals({ balls: 1, strikes: 0, outs: 3 })
          expect(play.source.teamstation.halfEndedBy).equals('runLimit')
          expect(play.source.teamstation.outsAdded).equals(3)
          expect(runs(ended)).equals(5)
          expect(halfRuns(ended)).equals(0)
          expect(ended.pending).equals(null)
          expect(ended.liveData.linescore.isTopInning).equals(false)
          expect(outs(ended)).equals(0)
          expect(bases(ended)).deep.equals([null, null, null])
          expect(currentPlay(ended).matchup.batter.id).equals(10)

          const stored = scored.plays.at(-1)!
          expect(gumboViolations(stored)).deep.equals([])
          expect(stored.result.eventType).equals(eventType)
          expect(detailOf(stored)).include({
            halfEndedBy: 'runLimit',
            outsAdded: 3
          })
          expect(runnersOf(stored)).length(kept.length)
          const again = replayPlays(
            {
              plays: [...fiveIn, ...scored.plays],
              currentPlay: scored.current
            },
            {
              gamePk: 'g1',
              teams: TEAMS,
              setup: setupOf(gameUnder(RUN_LIMIT)),
              rules: RUN_LIMIT
            }
          )
          expect(again.problems).deep.equals([])
          expect(again.state).deep.equals(ended)
        })

      /** The half ended by `actions` after `fiveIn`, checked as stored and replayed. */
      function takenBack(actions: ScoringAction[]): {
        ended: GameState
        stored: GumboPlay
      } {
        const read = derived(RUN_LIMIT, fiveIn)
        const scored = score(read, actions)
        const ended = scored.state
        expect(runs(ended)).equals(5)
        expect(ended.liveData.linescore.isTopInning).equals(false)
        const stored = scored.plays.at(-1)!
        expect(gumboViolations(stored)).deep.equals([])
        const again = replayPlays(
          { plays: [...fiveIn, ...scored.plays], currentPlay: scored.current },
          {
            gamePk: 'g1',
            teams: TEAMS,
            setup: setupOf(gameUnder(RUN_LIMIT)),
            rules: RUN_LIMIT
          }
        )
        expect(again.problems).deep.equals([])
        expect(again.state).deep.equals(ended)
        return { ended, stored }
      }
      const throwingError = {
        reason: 'Throwing Error',
        error: 10
      } as const

      it('charges no error with the run it takes back', function () {
        const { ended, stored } = takenBack([
          ...placed,
          {
            type: 'runnerMovement',
            runner: 3,
            to: 'home',
            ...throwingError
          }
        ])
        const play = lastFiled(ended)
        expect(rows(play)).deep.equals([placedRow])
        expect(play.runners.flatMap(runner => runner.credits)).deep.equals([])
        expect(ended.liveData.linescore.teams.home.errors).equals(0)
        expect(runnersOf(stored)).length(1)
      })

      it('drops the reserved advance the run past it took, and its error', function () {
        const reserved: ScoringAction = {
          type: 'pitch',
          call: 'B',
          beforeAdvances: [{ ...throwingError, runners: [3] }]
        }
        const on = after(derived(RUN_LIMIT, fiveIn), ...placed, reserved)
        const reservation = currentPlay(on).playEvents.findIndex(
          event => event.details.code === 'runner_action'
        )
        expect(reservation).equals(2)
        const { ended, stored } = takenBack([
          ...placed,
          reserved,
          {
            type: 'runnerMovement',
            runner: 3,
            to: 'home',
            ...throwingError,
            advanceEvent: reservation
          }
        ])
        const play = lastFiled(ended)
        expect(rows(play)).deep.equals([placedRow])
        expect(
          play.playEvents.map(event => [
            event.index,
            event.details.code ?? event.type,
            event.details.runnerEntry
          ])
        ).deep.equals([
          [0, 'placed_runner', undefined],
          [1, 'B', undefined],
          [2, 'B', undefined]
        ])
        expect(ended.liveData.linescore.teams.home.errors).equals(0)
        // The stored play keeps the placement and both pitches, no advance.
        expect(
          (stored.playEvents as Json[]).map(event => event.isPitch === true)
        ).deep.equals([false, true, true])
      })
    })
  })

  describe('applies to the innings it names', function () {
    const inning = (rules: GameRulesForGame, number: number): GameState =>
      after(gameUnder(rules), {
        type: 'gameFlow',
        kind: 'override',
        inning: number,
        top: true
      })
    const limit = (change: Partial<RunsPerHalfInning>): RunsPerHalfInning => ({
      ...LIMIT_5,
      ...change
    })

    it('in a list', function () {
      const rules = rulesFor('baseball', {
        runsPerHalfInning: limit({ innings: [1, 2] })
      })
      expect(runLimitOf(gameUnder(rules))).equals(5)
      expect(runLimitOf(inning(rules, 2))).equals(5)
      const free = inning(rules, 3)
      expect(runLimitOf(free)).equals(null)
      const six = after(free, ...FOUR_IN, ...HR, ...HR)
      expect(runs(six)).equals(6)
      expect(outs(six)).equals(0)
      expect(runLimitReached(six)).equals(false)
    })

    it('but the scheduled last inning and after, where it spares them', function () {
      const rules = rulesFor('baseball', {
        scheduledInnings: 7,
        runsPerHalfInning: limit({ exemptLastAndExtra: true })
      })
      expect(runLimitOf(inning(rules, 6))).equals(5)
      expect(runLimitOf(inning(rules, 7))).equals(null)
      expect(runLimitOf(inning(rules, 8))).equals(null)
      const unscheduled = rulesFor('baseball', {
        scheduledInnings: null,
        runsPerHalfInning: limit({ exemptLastAndExtra: true })
      })
      expect(runLimitOf(inning(unscheduled, 8))).equals(5)
    })

    it('and none with no limit', function () {
      const six = after(game(), ...FOUR_IN, ...HR, ...HR)
      expect(runLimitOf(six)).equals(null)
      expect(runs(six)).equals(6)
      expect(halfRuns(six)).equals(6)
      expect(runLimitReached(six)).equals(false)
      expect(lastFiled(six).source.teamstation).not.have.property('halfEndedBy')
    })
  })

  it('takes no run from a home run over the limit', function () {
    const rules = rulesFor('ipride.C', { runsPerHalfInning: LIMIT_5 })
    const four = after(
      gameUnder(rules),
      ...HR,
      ...IN_PARK,
      ...IN_PARK,
      ...IN_PARK
    )
    expect(halfRuns(four)).equals(4)
    const over = after(four, ...overFence)
    expect(currentPlay(over).result.eventType).equals('ts_hr_over_limit')
    expect(halfRuns(over)).equals(4)
    expect(runLimitReached(over)).equals(false)
    expect(currentPlay(over).source.teamstation.halfEndedBy).equals(
      'homeRunLimit'
    )
  })
})

describe('rule choices left to game start', function () {
  const ANSWER = "Answer the game's rule choices before scoring"
  const choosing = (
    pair: Partial<DivisionPair>,
    choices = {},
    homeChange: Partial<GameRules> = {}
  ): GameRulesForGame =>
    rulesForGame({
      homeRules: chain('ipride.C', homeChange),
      awayRules: chain('ipride.A'),
      pair: pairOf(pair),
      choices
    })
  const live = { requireCurrentSetup: true }

  it('refuse the first pitch until they are answered', function () {
    const homeRuns = choosing({ homeRuns: 'choose' })
    expect(homeRuns.pending).deep.equals(['homeRuns'])
    const runLimit = choosing(
      { runLimit: 'choose' },
      {},
      {
        runsPerHalfInning: LIMIT_5
      }
    )
    expect(runLimit.pending).deep.equals(['runLimit'])
    for (const rules of [homeRuns, runLimit]) {
      const start = gameUnder(rules)
      expect(currentSetupError(start)).equals(ANSWER)
      expect(applyAction(start, ball, live).problems).deep.equals([
        { code: 'notNow', message: ANSWER }
      ])
    }
  })

  it('come after a missing pitcher and an empty order', function () {
    const start = gameUnder(choosing({ homeRuns: 'choose' }))
    const noPitcher = copyState(start)
    noPitcher.liveData.boxscore.teams.home.defense.P = null
    expect(currentSetupError(noPitcher)).equals('Missing pitcher')
    const noOrder = copyState(start)
    noOrder.liveData.boxscore.teams.away.battingOrder = []
    expect(currentSetupError(noOrder)).equals('No players in lineup')
  })

  it('leave lineups, game flow and replays alone', function () {
    const start = gameUnder(choosing({ homeRuns: 'choose' }))
    for (const action of [
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [9, 8, 7, 6, 5, 4, 3, 2, 1]
      },
      { type: 'gameFlow', kind: 'endHalf', keepAtBat: true }
    ] as ScoringAction[])
      expect(applyAction(start, action, live).problems).deep.equals([])
    expect(applyAction(start, ball).problems).deep.equals([])
  })

  it('refuse nothing once answered, or once the game has begun', function () {
    const answered = gameUnder(
      choosing({ homeRuns: 'choose' }, { homeRuns: 'own' })
    )
    expect(rulesOf(answered).pending).deep.equals([])
    expect(currentSetupError(answered)).equals(undefined)
    expect(applyAction(answered, ball, live).problems).deep.equals([])
    const begun = after(gameUnder(choosing({ homeRuns: 'choose' })), ball)
    expect(currentSetupError(begun)).equals(undefined)
    expect(applyAction(begun, ball, live).problems).deep.equals([])
  })
})

describe('the replay box score’s columns', function () {
  it('carries the game’s flags: no HBP where a hit batter is a ball or strike', function () {
    const flags = replayBoxScore(gameUnder(IPRIDE_C)).statFlags
    expect(flags?.hitBatter).equals(false)
    expect(flags?.illegalPitch).equals(true)
  })

  it('carries Baseball’s flags for a Baseball game', function () {
    expect(
      replayBoxScore(gameUnder(BASEBALL_GAME_RULES)).statFlags
    ).deep.equals(BASEBALL_STAT_FLAGS)
  })
})
