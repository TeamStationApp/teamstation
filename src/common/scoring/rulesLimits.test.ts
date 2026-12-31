import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  bases,
  close,
  endHalf,
  game,
  outs,
  runs,
  strike,
  TEAMS
} from '../../test/scoringGames'
import { ipride, softballGame } from '../../test/softballRules'
import { BASEBALL_GAME_RULES, rulesForGame } from '../gameRules/forGame'
import type { BetweenDivisions, HomeRunAnswer } from '../gameRules/stored'
import { gumboViolations } from '../gumbo/validate'
import { asGumboPlay, type GumboPlay } from '../gumboPlay'
import { replayBoxScore } from '../replay/replayBoxScore'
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
  segmentAfter
} from './gumbo'
import { begun, freshGame, newSetup, scoredOn } from './lineup'
import { carriedScore } from './reopenEffect'
import {
  atHomeRunLimit,
  closesAutomatically,
  currentSetupError,
  homeRunLimitOf,
  homeRunsOverFence,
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

/** The kit's game under `rules`, with the home catcher's place `catcher`. */
function gameUnder(
  rules: GameRulesForGame,
  catcher: number | null = 11
): GameState {
  const setup = newSetup(TEAMS, rosters(), false, rules.rules)
  setup.sides.home.defense.C = catcher
  return freshGame('g1', TEAMS, setup, undefined, rules)
}

const IPRIDE_C = softballGame({ homeRunLimit: 1 })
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
/** Baseball's strikeout, from 0-0. */
const K = [strike, strike, strike, close]
/** Softball's, from its 1-1. */
const SOFT_WALK = [ball, ball, ball, close]
const SOFT_K = [strike, strike, close]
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
    const rules = softballGame({ homeRunLimit: 1, overLimit: 'out' })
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
    it('holds each team to its own where nothing says otherwise', function () {
      const rules = rulesForGame({
        homeRules: ipride({ homeRunLimit: 1 }),
        awayRules: ipride({ homeRunLimit: 5 })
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

    it('takes the league’s rule between divisions: the home team’s, the lower or the higher', function () {
      const under = (between: BetweenDivisions): GameRulesForGame =>
        rulesForGame({
          homeRules: ipride({ homeRunLimit: 1 }),
          awayRules: ipride({ homeRunLimit: 5 }),
          between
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
    const rules = softballGame({ homeRunLimit: 0 })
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
        homeRules: ipride({ homeRunLimit: 1 }),
        awayRules: ipride({ homeRunLimit: null })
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

describe('rule choices left to game start', function () {
  const ANSWER = 'Select game rule choices before scoring'
  const choosing = (answer: HomeRunAnswer | null = null): GameRulesForGame =>
    rulesForGame({
      homeRules: ipride({ homeRunLimit: 1 }),
      awayRules: ipride({ homeRunLimit: 5 }),
      between: 'choose',
      answer
    })
  const live = { requireCurrentSetup: true }

  it('refuse the first pitch until they are answered', function () {
    const rules = choosing()
    expect(rules.pending).deep.equals(['homeRuns'])
    const start = gameUnder(rules)
    expect(currentSetupError(start)).equals(ANSWER)
    expect(applyAction(start, ball, live).problems).deep.equals([
      { code: 'notNow', message: ANSWER }
    ])
  })

  it('are still asked on the score a game was reopened with, until something is scored on it', function () {
    const carried = (rules: GameRulesForGame): GameState => {
      const state = copyState(gameUnder(rules))
      state.liveData.plays.allPlays = carriedScore({
        linescore: {
          innings: [{ num: 1, away: { runs: 2 }, home: { runs: 1 } }]
        },
        awayScore: 2,
        homeScore: 1
      }) as unknown as GameState['liveData']['plays']['allPlays']
      return state
    }
    const asked = carried(choosing())
    expect(begun(asked)).equals(true)
    expect(currentSetupError(asked)).equals(ANSWER)
    expect(applyAction(asked, ball, live).problems).deep.equals([
      { code: 'notNow', message: ANSWER }
    ])
    const answered = carried(choosing('own'))
    expect(currentSetupError(answered)).equals(undefined)
    expect(scoredOn(answered)).equals(false)
    expect(scoredOn(after(answered, ball))).equals(true)
  })

  it('come after a missing pitcher and an empty order', function () {
    const start = gameUnder(choosing())
    const noPitcher = copyState(start)
    noPitcher.liveData.boxscore.teams.home.defense.P = null
    expect(currentSetupError(noPitcher)).equals('Missing pitcher')
    const noOrder = copyState(start)
    noOrder.liveData.boxscore.teams.away.battingOrder = []
    expect(currentSetupError(noOrder)).equals('No players in lineup')
  })

  const flow: ScoringAction[] = [
    { type: 'gameFlow', kind: 'endHalf', keepAtBat: true },
    { type: 'gameFlow', kind: 'override', inning: 3, top: true, outs: 1 }
  ]

  it('refuse an override and the end of a half, which lock the rules too, until they are answered', function () {
    for (const action of flow) {
      expect(
        applyAction(gameUnder(choosing()), action, live).problems
      ).deep.equals([{ code: 'notNow', message: ANSWER }])
      expect(
        applyAction(gameUnder(choosing('own')), action, live).problems
      ).deep.equals([])
    }
  })

  it('leave lineups, the end of the game and replays alone', function () {
    const start = gameUnder(choosing())
    for (const action of [
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [9, 8, 7, 6, 5, 4, 3, 2, 1]
      },
      { type: 'gameFlow', kind: 'endGame' }
    ] as ScoringAction[])
      expect(applyAction(start, action, live).problems).deep.equals([])
    for (const action of [ball, ...flow])
      expect(applyAction(start, action).problems).deep.equals([])
  })

  it('refuse nothing once answered, or once the game has begun', function () {
    const answered = gameUnder(choosing('own'))
    expect(rulesOf(answered).pending).deep.equals([])
    expect(currentSetupError(answered)).equals(undefined)
    expect(applyAction(answered, ball, live).problems).deep.equals([])
    const begun = after(gameUnder(choosing()), ball)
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

describe('what ends a half', function () {
  const half = (state: GameState): [number, boolean] => {
    const { currentInning, isTopInning } = state.liveData.linescore
    return [currentInning, isTopInning]
  }

  it('is never how many runs are in, how far ahead a side is or the inning', function () {
    let state = gameUnder(BASEBALL_GAME_RULES)
    for (let run = 0; run < 25; run++) state = after(state, ...HR)
    expect(runs(state)).equals(25)
    expect(half(state)).deep.equals([1, true])
    // The scorer ends each half here; no inning is the last, and no extra
    // half starts with a runner on.
    for (let i = 0; i < 20; i++) state = after(state, endHalf)
    expect(half(state)).deep.equals([11, true])
    expect(state.final).not.equals(true)
    expect(bases(state)).deep.equals([null, null, null])
  })

  it('is three outs, or a home run past a limit that ends the inning', function () {
    const outed = after(gameUnder(BASEBALL_GAME_RULES), ...K, ...K, ...K)
    expect(half(outed)).deep.equals([1, false])
    const over = after(gameUnder(IPRIDE_C), ...HR, ...HR)
    expect(half(over)).deep.equals([1, false])
  })

  it('reads a stored play that carries a rule scoring no longer has', function () {
    const start = gameUnder(BASEBALL_GAME_RULES)
    const scored = score(start, [...HR, ball])
    const plays = scored.plays.map(play => {
      const copy = JSON.parse(JSON.stringify(play)) as GumboPlay
      Object.assign(detailOf(copy), { halfEndedBy: 'runLimit' })
      return copy
    })
    const again = replayPlays(
      { plays, currentPlay: scored.current },
      {
        gamePk: 'g1',
        teams: TEAMS,
        setup: setupOf(start),
        rules: BASEBALL_GAME_RULES
      }
    )
    expect(again.problems).deep.equals([])
    expect(runs(again.state)).equals(1)
    expect(half(again.state)).deep.equals([1, true])
  })
})
