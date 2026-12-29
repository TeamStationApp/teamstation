import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import type { GameRules } from '../../common/gameRules/types'
import type {
  BallInPlayAction,
  ResultAction,
  ScoringAction
} from '../../common/scoring/actions'
import { overrideOf } from '../../common/scoring/rules'
import { applyAction } from '../../common/scoring/session'
import { copyState, EMPTY_SPOT, setupOf } from '../../common/scoring/state'
import { game as scoringGame } from '../../test/scoringGames'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { gameFixture } from './isUnscoredGame.test'
import {
  describeCompletedPlays,
  describeEntryPlays,
  describeLastPlay,
  describePlay,
  lastPlaySpan,
  type PlayDescription
} from './playDescription'
import type { Outcome } from './scoringContract'
import {
  initialScoringState,
  scoringReducer,
  sessionAt
} from './scoringMachine'
import { playerRef } from './scoringSelectors'
import type { ScoringState } from './scoringTypes'

describe('setup history descriptions', () => {
  it('says a batter left with nobody in the spot', () => {
    const before = scoringSession(gameFixture)
    const action = { type: 'lineup', kind: 'vacate', player: 3 } as const
    const after = copyState(before)
    after.liveData.boxscore.teams.away.battingOrder[2] = -1
    expect(describePlay(before, [action], after)?.primary).match(
      /^Player 3.* out of the lineup, the spot left empty$/
    )
  })
  it('says that scoring went on past the run-ahead rule', () => {
    const before = scoringSession(gameFixture)
    const action = { type: 'gameFlow', kind: 'dismissRunAhead' } as const
    expect(
      describePlay(before, [action], applyAction(before, action).state)?.primary
    ).equals('Played on past the run-ahead rule')
  })
  it('identifies the runner and base, and distinguishes outs-only changes from other corrections', () => {
    const before = scoringSession(gameFixture)
    const placed = applyAction(before, {
      type: 'gameFlow',
      kind: 'placeRunner',
      runner: 9,
      base: '2B'
    })
    expect(
      describePlay(
        before,
        [{ type: 'gameFlow', kind: 'placeRunner', runner: 9, base: '2B' }],
        placed.state
      )?.primary
    ).equals('Player 9. placed on 2B')
    for (const outs of [1, 2, 0]) {
      const original = outs === 0 ? placed.state : before
      const start =
        outs === 0
          ? applyAction(original, {
              type: 'gameFlow',
              kind: 'override',
              ...overrideOf(original),
              batter: overrideOf(original).batter ?? undefined,
              pitcher: overrideOf(original).pitcher ?? undefined,
              outs: 2
            }).state
          : original
      const action: ScoringAction = {
        type: 'gameFlow',
        kind: 'override',
        ...overrideOf(start),
        batter: overrideOf(start).batter ?? undefined,
        pitcher: overrideOf(start).pitcher ?? undefined,
        outs
      }
      const after = applyAction(start, action).state
      expect(describePlay(start, [action], after)?.primary).equals(
        `Set outs to ${outs}`
      )
    }
    const mixed: ScoringAction = {
      type: 'gameFlow',
      kind: 'override',
      ...overrideOf(before),
      batter: overrideOf(before).batter ?? undefined,
      pitcher: overrideOf(before).pitcher ?? undefined,
      outs: 2,
      balls: 1
    }
    expect(
      describePlay(before, [mixed], applyAction(before, mixed).state)?.primary
    ).equals('Game corrected')
  })
})

// Visitors 1-9 bat; the hosts field 10 P, 11 C, 12 1B, 13 2B, 14 SS, 15 3B,
// 16 LF, 17 CF, 18 RF.
const NAMES: Record<number, [string, string]> = {
  1: ['Chase', 'Lee'],
  2: ['Ann', 'Bell'],
  3: ['Cal', 'Diaz'],
  4: ['Eve', 'Fox'],
  12: ['Sam', 'Park'],
  13: ['Tia', 'Ross'],
  14: ['Noah', 'Dean'],
  15: ['Max', 'Holt'],
  16: ['Liv', 'Moss'],
  17: ['Ben', 'Cho'],
  11: ['Kai', 'Webb']
}

function game(
  bases: { first?: number; second?: number; third?: number } = {},
  count?: [number, number],
  animate = false
): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture), animate)
  for (const [id, [first, last]] of Object.entries(NAMES)) {
    const player = state.session.gameData.players[Number(id)]
    player.firstName = first
    player.lastName = last
    player.fullName = `${first} ${last}`
  }
  const offense = state.session.liveData.linescore.offense
  for (const key of ['first', 'second', 'third'] as const) {
    const id = bases[key]
    if (id != null) offense[key] = playerRef(state.session, id)
  }
  if (count != null) {
    state.session.liveData.linescore.balls = count[0]
    state.session.liveData.linescore.strikes = count[1]
  }
  return state
}
describe('a dictated correction of the outs with runners on', () => {
  it('says the outs alone changed when it keeps the runners, and that the game was corrected when it clears them', () => {
    const before = game({ first: 2, second: 3 }).session
    const unmarked: ScoringAction = {
      type: 'gameFlow',
      kind: 'override',
      outs: 2
    }
    const primary = (action: ScoringAction): string | undefined =>
      describePlay(before, [action], applyAction(before, action).state)?.primary
    expect(primary({ ...unmarked, keepBases: true })).equals('Set outs to 2')
    expect(primary(unmarked)).equals('Game corrected')
  })
})

/** Dictates the actions and describes what they did, as the Undo line would. */
function told(
  before: ScoringState,
  ...actions: ScoringAction[]
): PlayDescription | undefined {
  let after = scoringReducer(before, {
    type: 'DICTATED',
    transcript: 'said',
    actions
  })
  for (let step = 0; step < 40; step++) {
    const motion = after.motions.find(m => !m.complete && m.held !== true)
    if (motion == null) break
    after = scoringReducer(after, {
      type: 'MOTION_DONE',
      id: motion.id,
      generation: motion.generation
    })
  }
  expect(after.dictation?.problem, JSON.stringify(after.dictation)).equals(
    undefined
  )
  return describePlay(
    before.session,
    after.log.slice(before.log.length),
    after.session
  )
}
function inPlay(
  fielder: number,
  trajectory?: BallInPlayAction['trajectory'],
  contact: BallInPlayAction['contact'] = 'swing'
): BallInPlayAction {
  const action: BallInPlayAction = { type: 'ballInPlay', contact, fielder }
  if (trajectory != null) action.trajectory = trajectory
  return action
}
function result(
  eventType: ResultAction['eventType'],
  more: Partial<ResultAction> = {}
): ResultAction {
  return { type: 'result', eventType, ...more }
}

describe('a play in two lines', function () {
  it('names pitches, and the walk or strikeout they come to', function () {
    expect(told(game(), { type: 'pitch', call: 'B' })).deep.equals({
      primary: 'Ball'
    })
    expect(
      told(game(), { type: 'pitch', call: 'B' }, { type: 'pitch', call: 'C' })
    ).deep.equals({
      primary: 'Ball, called strike'
    })
    expect(told(game({}, [3, 1]), { type: 'pitch', call: 'B' })).deep.equals({
      primary: 'Chase L. walks'
    })
    expect(
      told(game({}, [1, 2]), { type: 'pitch', call: 'S' })?.primary
    ).equals('Chase L. strikes out swinging')
    expect(
      told(
        game({}, [0, 1]),
        { type: 'pitch', call: 'F' },
        { type: 'pitch', call: 'C' }
      )
    ).deep.equals({
      primary: 'Chase L. strikes out looking',
      secondary: 'On foul, called strike'
    })
    expect(
      told(game({}, [0, 2]), { type: 'pitch', call: 'L' })?.primary
    ).equals('Chase L. strikes out swinging')
    expect(
      told(game({ first: 2 }, [3, 0]), { type: 'pitch', call: 'B' })
    ).deep.equals({
      primary: 'Chase L. walks',
      secondary: 'Ann B. to second'
    })
  })

  it('names a hit by trajectory, kind and direction, and the runners it moved', function () {
    expect(
      told(game(), inPlay(16, 'line_drive'), result('double'))
    ).deep.equals({
      primary: 'Chase L. line drive double to left'
    })
    expect(told(game({ second: 2 }), inPlay(17), result('single'))).deep.equals(
      {
        // Said with no word for how it travelled, a hit has no trajectory.
        primary: 'Chase L. single to center',
        secondary: 'Ann B. to third'
      }
    )
    expect(
      told(
        game({ first: 2, third: 3 }),
        { type: 'pitch', call: 'B' },
        inPlay(16, 'fly_ball'),
        result('home_run')
      )
    ).deep.equals({
      primary: 'Chase L. fly ball home run to left',
      secondary: 'After ball; Cal D. scores; Ann B. scores'
    })
  })

  it('names the direction a ball was sent, and a caught foul as a foul out', function () {
    expect(
      told(
        game(),
        { type: 'ballInPlay', contact: 'swing', direction: 'left_center' },
        result('single')
      )?.primary
    ).equals('Chase L. single to left center')
    expect(
      told(
        game(),
        { type: 'ballInPlay', contact: 'swing', fielder: 12 },
        result('field_out', { foulCaught: true })
      )
    ).deep.equals({
      primary: 'Chase L. fouls out to first',
      secondary: 'Caught by Sam P. (1B)'
    })
  })

  it('names a batter thrown out stretching a hit', function () {
    expect(
      told(game(), inPlay(17), result('single'), {
        type: 'runnerMovement',
        runner: 1,
        to: '2B',
        out: true,
        fielders: [17, 13]
      })
    ).deep.equals({
      primary: 'Chase L. single to center',
      secondary: 'Out at second, Ben C. (CF) to Tia R. (2B)'
    })
  })

  it('names a ground out and the fielders who made it', function () {
    expect(
      told(
        game(),
        inPlay(14, 'ground_ball'),
        result('field_out', { outBy: 'throw' }),
        {
          type: 'runnerMovement',
          runner: 1,
          to: '1B',
          out: true,
          fielders: [14, 12]
        }
      )
    ).deep.equals({
      primary: 'Chase L. ground out',
      secondary: 'Noah D. (SS) to Sam P. (1B)'
    })
    // Thrown out with no throw said: the fielder the ball went to threw to
    // first.
    expect(
      told(
        game(),
        inPlay(14, 'ground_ball'),
        result('field_out', { outBy: 'throw' })
      )
    ).deep.equals({
      primary: 'Chase L. ground out',
      secondary: 'Noah D. (SS) to Sam P. (1B)'
    })
    // Nobody said who made it: no credit, no second line.
    expect(
      told(
        game(),
        { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
        result('field_out', { outBy: 'throw' })
      )
    ).deep.equals({
      primary: 'Chase L. ground out'
    })
    expect(
      told(
        game(),
        inPlay(15, undefined, 'bunt'),
        result('field_out', { outBy: 'throw' })
      )?.primary
    ).equals('Chase L. bunt out')
  })

  it('names a caught ball by its flight, and who caught it', function () {
    expect(
      told(
        game(),
        inPlay(17, 'fly_ball'),
        result('field_out', { outBy: 'catch' })
      )
    ).deep.equals({
      primary: 'Chase L. flies out to center',
      secondary: 'Caught by Ben C. (CF)'
    })
    expect(
      told(game(), inPlay(14, 'popup'), result('field_out', { outBy: 'catch' }))
        ?.primary
    ).equals('Chase L. pops out to short')
    expect(
      told(
        game(),
        inPlay(15, 'line_drive'),
        result('field_out', { outBy: 'catch' })
      )?.primary
    ).equals('Chase L. lines out to third')
    expect(
      told(
        game(),
        inPlay(12),
        result('field_out', { outBy: 'catch', foulCaught: true })
      )?.primary
    ).equals('Chase L. fouls out to first')
  })

  it('names an error and the fielder charged, and a fielder’s choice and its out', function () {
    expect(
      told(game(), inPlay(15, 'ground_ball'), result('field_error'))
    ).deep.equals({
      primary: 'Chase L. reaches on an error',
      secondary: 'Error by Max H. (3B)'
    })
    expect(
      told(
        game({ first: 2 }),
        inPlay(14, 'ground_ball'),
        result('fielders_choice')
      )
    ).deep.equals({
      primary: "Chase L. reaches on a fielder's choice",
      secondary: 'Ann B. out at second'
    })
  })

  it('names a steal, a caught stealing and its throw, and a wild pitch', function () {
    expect(
      told(game({ first: 2 }), {
        type: 'baseRunning',
        kind: 'steal',
        runner: 2,
        to: '2B'
      })
    ).deep.equals({
      primary: 'Ann B. steals second'
    })
    expect(
      told(game({ first: 2 }), {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 2,
        to: '2B',
        fielders: [11, 13]
      })
    ).deep.equals({
      primary: 'Ann B. caught stealing second',
      secondary: 'Kai W. (C) to Tia R. (2B)'
    })
    expect(
      told(
        game({ first: 2 }),
        { type: 'pitch', call: 'B' },
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 2, to: '2B' }]
        }
      )
    ).deep.equals({
      primary: 'Wild pitch',
      secondary: 'On ball; Ann B. to second'
    })
  })

  it('names what reaches the batter without a ball in play', function () {
    expect(told(game(), result('hit_by_pitch'))?.primary).equals(
      'Chase L. hit by pitch'
    )
    expect(told(game(), result('intent_walk'))?.primary).equals(
      'Chase L. intentionally walked'
    )
    expect(told(game(), result('catcher_interference'))?.primary).equals(
      "Chase L. reaches on catcher's interference"
    )
    const dropped = game({}, [0, 2])
    expect(
      told(dropped, result('strikeout'), {
        type: 'runnerMovement',
        runner: 1,
        to: '1B'
      })
    ).deep.equals({
      primary: 'Chase L. strikes out, dropped third strike',
      secondary: 'Safe at first'
    })
    expect(
      told(dropped, result('strikeout'), {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true
      })?.secondary
    ).equals('Out at first')
  })

  it('names lineup changes and a lone runner move', function () {
    const state = game()
    expect(
      describePlay(
        state.session,
        [{ type: 'lineup', kind: 'batterSide', batSide: 'L' }],
        state.session
      )?.primary
    ).equals('Chase L. bats left')
    expect(
      describePlay(
        state.session,
        [
          {
            type: 'lineup',
            kind: 'substitute',
            player: 4,
            replaces: 2,
            position: 'SS'
          }
        ],
        state.session
      )?.primary
    ).equals('Eve F. in for Ann B. at SS')
    expect(
      describePlay(
        state.session,
        [{ type: 'lineup', kind: 'pinchRunner', player: 4, replaces: 2 }],
        state.session
      )?.primary
    ).equals('Eve F. runs for Ann B.')
    // A pinch runner who keeps the order runs for the man on his base.
    expect(
      told(game({ second: 2 }), {
        type: 'lineup',
        kind: 'runner',
        side: 'away',
        base: '2B',
        player: 4
      })
    ).deep.equals({ primary: 'Eve F. runs for Ann B.' })
    // Saved with the rosters, in one step, the runner tells it.
    const onSecond = game({ second: 2 }).session
    expect(
      describePlay(
        onSecond,
        [
          { type: 'lineup', kind: 'roster', setup: setupOf(onSecond) },
          {
            type: 'lineup',
            kind: 'runner',
            side: 'away',
            base: '2B',
            player: 4
          }
        ],
        onSecond
      )?.primary
    ).equals('Eve F. runs for Ann B.')
    expect(
      describePlay(
        state.session,
        [{ type: 'lineup', kind: 'runner', player: 4 }],
        state.session
      )?.primary
    ).equals('Eve F. runs')
    expect(
      describePlay(
        state.session,
        [{ type: 'lineup', kind: 'battingOrder', order: [1] }],
        state.session
      )?.primary
    ).equals('Batting order changed')
    expect(
      describePlay(
        state.session,
        [{ type: 'runnerMovement', runner: 2, to: '3B' }],
        state.session
      )?.primary
    ).equals('Ann B. to third')
    expect(
      describePlay(
        state.session,
        [{ type: 'runnerMovement', runner: 2, to: 'home' }],
        state.session
      )?.primary
    ).equals('Ann B. scores')
    expect(
      describePlay(
        state.session,
        [{ type: 'runnerMovement', runner: 2, to: '2B', out: true }],
        state.session
      )
    ).deep.equals({ primary: 'Ann B. out at second' })
    expect(
      describePlay(
        state.session,
        [{ type: 'gameFlow', kind: 'endHalf' }],
        state.session
      )?.primary
    ).equals('End of the half')
    expect(
      describePlay(
        state.session,
        [{ type: 'fieldingPlay', fielders: [14], error: 14 }],
        state.session
      )?.primary
    ).equals('Error charged to Noah D. (SS)')
    expect(describePlay(state.session, [], state.session)).equals(undefined)
  })
})

/** The Undo control's lines, as the scoring screen reads them. */
function shown(
  state: ScoringState,
  opening: ScoringState
): PlayDescription | undefined {
  return describeLastPlay(state.log, state.past, state.session, logLength =>
    sessionAt(state, logLength, () => opening.session)
  )
}
function finish(state: ScoringState): ScoringState {
  const p = state.presentation!
  return scoringReducer(state, {
    type: 'PRESENTATION_DONE',
    id: p.id,
    generation: state.generation,
    stage: p.stage
  })
}
/** A ball in play tapped: the outcome, the fielder, the angle, the flight. */
function tapHit(
  state: ScoringState,
  outcome: Outcome,
  fielder: number,
  angle: number
): ScoringState {
  state = scoringReducer(state, { type: 'OUTCOME', outcome })
  state = scoringReducer(state, {
    type: 'FIELDER',
    id: fielder,
    point: { x: 0, z: -40 },
    generation: state.generation
  })
  state = scoringReducer(state, {
    type: 'TRAJECTORY',
    angle,
    generation: state.generation
  })
  state = scoringReducer(state, {
    type: 'PRESENTATION_CONTACT',
    id: state.presentation!.id,
    generation: state.generation
  })
  return finish(state)
}

describe('the last play, however it was tapped', function () {
  it('describes a play under its own row when an empty spot follows it', () => {
    const chain = {
      presetId: 'baseball' as const,
      rules: {
        ...PRESETS.baseball.rules,
        shortLineup: 'automaticOut' as const
      }
    }
    const opening = scoringGame()
    opening.gameData.rules = rulesForGame({
      homeRules: chain,
      awayRules: chain
    })
    const log: ScoringAction[] = [
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [1, EMPTY_SPOT, 3]
      },
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    const states = [opening]
    for (const action of log)
      states.push(applyAction(states.at(-1)!, action).state)
    expect(states.at(-1)!.liveData.plays.allPlays).to.have.length(2)
    const described = describeCompletedPlays(
      log,
      new Set([0, 1]),
      length => states[length]
    )
    expect([...described.keys()]).deep.equals([0])
  })

  it('looks no further back than the oldest play asked for', () => {
    const opening = scoringGame()
    const chain = {
      presetId: 'baseball' as const,
      rules: {
        ...PRESETS.baseball.rules,
        shortLineup: 'automaticOut' as const
      }
    }
    opening.gameData.rules = rulesForGame({
      homeRules: chain,
      awayRules: chain
    })
    const strikeout: ScoringAction[] = [
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    const log: ScoringAction[] = [
      {
        type: 'lineup',
        kind: 'battingOrder',
        side: 'away',
        order: [1, 2, EMPTY_SPOT]
      },
      ...strikeout,
      ...strikeout
    ]
    const states = [opening]
    for (const action of log)
      states.push(applyAction(states.at(-1)!, action).state)
    const asked: number[] = []
    // Play 2 is the empty spot's out, filed with play 1.
    const described = describeCompletedPlays(log, new Set([2]), length => {
      asked.push(length)
      return states[length]
    })
    expect(described.size).equals(0)
    expect(Math.min(...asked), 'the first play is left alone').greaterThan(5)
  })

  it('keeps the full description for an older completed play after another pitch', () => {
    const opening = game().session
    const batter = opening.gameData.players[1]
    batter.firstName = 'Mookie'
    batter.lastName = 'Betts'
    batter.fullName = 'Mookie Betts'
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const log: ScoringAction[] = [
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      { type: 'pitch', call: 'S' },
      close,
      { type: 'pitch', call: 'B' }
    ]
    const states = [opening]
    for (const action of log)
      states.push(applyAction(states.at(-1)!, action).state)
    const at = (length: number): typeof opening => states[length]
    const description = describeCompletedPlays(log, new Set([0]), at).get(0)
    expect(description?.primary).matches(/Mookie.*strikes out swinging/)
    expect(describeCompletedPlays(log, new Set(), at).size).equals(0)
    expect(describeCompletedPlays(log, new Set([99]), at).size).equals(0)
    expect(
      describeCompletedPlays([close], new Set([0]), () => states[4]).size
    ).equals(0)
  })
  it('describes an at-bat the half was ended in by the steal it holds', () => {
    const opening = game().session
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const walked: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      close
    ]
    const runner = opening.liveData.plays.currentPlay!.matchup.batter.id
    const log: ScoringAction[] = [
      ...walked,
      { type: 'pitch', call: 'B' },
      { type: 'baseRunning', kind: 'steal', runner, to: '2B' },
      { type: 'gameFlow', kind: 'endHalf', keepAtBat: true },
      { type: 'pitch', call: 'B' }
    ]
    const states = [opening]
    for (const action of log)
      states.push(applyAction(states.at(-1)!, action).state)
    const at = (length: number): typeof opening => states[length]
    const description = describeCompletedPlays(log, new Set([1]), at).get(1)
    expect(description?.primary).matches(/steals second/i)
    expect(description?.primary).not.matches(/End of the half/)
    // A pitch after the steal: the play is still the steal.
    const later: ScoringAction[] = [
      ...log.slice(0, 7),
      { type: 'pitch', call: 'B' },
      ...log.slice(7)
    ]
    const laterStates = [opening]
    for (const action of later)
      laterStates.push(applyAction(laterStates.at(-1)!, action).state)
    const pitched = describeCompletedPlays(
      later,
      new Set([1]),
      length => laterStates[length]
    ).get(1)
    expect(pitched?.primary).matches(/steals second/i)
    const empty: ScoringAction[] = [
      ...walked,
      { type: 'gameFlow', kind: 'endHalf', keepAtBat: true }
    ]
    const emptyStates = [opening]
    for (const action of empty)
      emptyStates.push(applyAction(emptyStates.at(-1)!, action).state)
    expect(
      describeCompletedPlays(
        empty,
        new Set([0]),
        length => emptyStates[length]
      ).get(0)?.primary
    ).matches(/walk/i)
  })

  it('leaves a runner the half stranded on base in a kept at-bat', () => {
    const opening = game().session
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const walked: ScoringAction[] = [
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      close
    ]
    const first = opening.liveData.plays.currentPlay!.matchup.batter.id
    const log: ScoringAction[] = [
      ...walked,
      { type: 'baseRunning', kind: 'steal', runner: first, to: '2B' },
      { type: 'baseRunning', kind: 'steal', runner: first, to: '3B' },
      ...walked,
      { type: 'baseRunning', kind: 'steal', runner: first, to: 'home' },
      { type: 'gameFlow', kind: 'endHalf', keepAtBat: true }
    ]
    const states = [opening]
    for (const action of log) {
      const applied = applyAction(states.at(-1)!, action)
      expect(applied.problems, JSON.stringify(action)).deep.equals([])
      states.push(applied.state)
    }
    const kept = states.at(-1)!.liveData.plays.allPlays.at(-1)!
    const description = describeCompletedPlays(
      log,
      new Set([kept.about.atBatIndex]),
      length => states[length]
    ).get(kept.about.atBatIndex)
    const words = `${description?.primary ?? ''}; ${description?.secondary ?? ''}`
    expect(description?.primary).matches(/steals home/i)
    expect(words).not.matches(/scores/i)
  })

  it('starts a kept at-bat in its own half, after a third out between pitches', () => {
    const opening = game({ first: 2 }).session
    opening.liveData.linescore.outs = 2
    const log: ScoringAction[] = [
      {
        type: 'baseRunning',
        kind: 'caught_stealing',
        runner: 2,
        to: '2B',
        fielders: [11, 13]
      },
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      { type: 'gameFlow', kind: 'endHalf', keepAtBat: true }
    ]
    const states = [opening]
    for (const action of log) {
      const applied = applyAction(states.at(-1)!, action)
      expect(applied.problems, JSON.stringify(action)).deep.equals([])
      states.push(applied.state)
    }
    expect(states[1].liveData.linescore.isTopInning).equals(false)
    const kept = states.at(-1)!.liveData.plays.allPlays.at(-1)!
    expect(kept.result.eventType).equals('ts_at_bat_ended')
    const description = describeCompletedPlays(
      log,
      new Set([kept.about.atBatIndex]),
      length => states[length]
    ).get(kept.about.atBatIndex)
    const words = `${description?.primary ?? ''}; ${description?.secondary ?? ''}`
    expect(words).not.matches(/caught stealing/i)
    expect(words).matches(/ball/i)
  })

  it('reads a tapped ground out, over its entries, as a ground out', function () {
    const opening = game({}, undefined, true)
    let state = tapHit(opening, 'Ground Out', 14, -8)
    state = scoringReducer(state, {
      type: 'DEFENDER',
      id: 12,
      point: { x: 19, z: -19 },
      generation: state.generation
    })
    state = finish(state)
    state = scoringReducer(state, {
      type: 'DEFENDER',
      generation: state.generation
    })
    if (state.presentation != null) state = finish(state)
    state = completeMotions(state)
    expect(state.log.at(-1)).deep.equals({
      type: 'gameFlow',
      kind: 'closePlay'
    })
    expect(state.past.length).greaterThan(1)
    expect(shown(state, opening)).deep.equals({
      primary: 'Chase L. ground out',
      secondary: 'Noah D. (SS) to Sam P. (1B)'
    })
  })

  it('reads a tapped hit and pop-up by the angle, as a sentence would', function () {
    const opening = game({}, undefined, true)
    const single = completeMotions(tapHit(opening, 'Single', 16, 15))
    expect(shown(single, opening)?.primary).equals(
      'Chase L. line drive single to left'
    )
    const popped = completeMotions(tapHit(opening, 'Ball Caught', 14, 65))
    expect(shown(popped, opening)).deep.equals({
      primary: 'Chase L. pops out to short',
      secondary: 'Caught by Noah D. (SS)'
    })
  })

  it('reads the saved play after a reload, not the step that closed it', function () {
    const opening = game()
    let state = scoringReducer(opening, {
      type: 'DICTATED',
      transcript: 'said',
      actions: [inPlay(17, 'fly_ball'), result('field_out', { outBy: 'catch' })]
    })
    state = completeMotions(state)
    // The screen as a reload opens it: the same game, no Undo entries.
    const reloaded = { ...state, past: [] }
    expect(reloaded.log.at(-1)).deep.equals({
      type: 'gameFlow',
      kind: 'closePlay'
    })
    expect(shown(reloaded, opening)).deep.equals({
      primary: 'Chase L. flies out to center',
      secondary: 'Caught by Ben C. (CF)'
    })
    expect(shown({ ...opening, past: [] }, opening)).equals(undefined)
  })

  it('names each batter of a sentence that scored two', function () {
    const opening = game({}, undefined, true)
    const state = completeMotions(
      scoringReducer(opening, {
        type: 'DICTATED',
        transcript: 'Hit by pitch. Next batter flies out to center.',
        actions: [
          result('hit_by_pitch'),
          inPlay(17, 'fly_ball'),
          result('field_out', { outBy: 'catch' })
        ]
      })
    )
    expect(shown(state, opening)?.primary).equals('Ann B. flies out to center')
    expect(
      describeEntryPlays(state.log, state.past, logLength =>
        sessionAt(state, logLength, () => opening.session)
      ).map(play => play.primary)
    ).deep.equals(['Chase L. hit by pitch', 'Ann B. flies out to center'])
    expect(
      describeEntryPlays(state.log, [], logLength =>
        sessionAt(state, logLength, () => opening.session)
      )
    ).deep.equals([])
  })

  it('names both runners of a double steal, and the one caught', function () {
    expect(
      told(
        game({ first: 2, second: 3 }),
        { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' },
        {
          type: 'baseRunning',
          kind: 'caught_stealing',
          runner: 2,
          to: '2B',
          fielders: [11, 13]
        }
      )
    ).deep.equals({
      primary: 'Cal D. steals third',
      secondary: 'Ann B. caught stealing second, Kai W. (C) to Tia R. (2B)'
    })
  })

  it('tells a walk from the next batter’s play in one sentence', function () {
    const opening = game({}, [3, 0], true)
    const state = completeMotions(
      scoringReducer(opening, {
        type: 'DICTATED',
        transcript: 'Ball four. Next batter flies out to left.',
        actions: [
          { type: 'pitch', call: 'B' },
          inPlay(16, 'fly_ball'),
          result('field_out', { outBy: 'catch' })
        ]
      })
    )
    expect(shown(state, opening)?.primary).equals('Ann B. flies out to left')
    expect(
      describeEntryPlays(state.log, state.past, logLength =>
        sessionAt(state, logLength, () => opening.session)
      ).map(play => play.primary)
    ).deep.equals(['Chase L. walks', 'Ann B. flies out to left'])
  })

  it('leads with the strikeout or walk a steal or wild pitch was said with', function () {
    expect(
      told(
        game({ first: 2 }, [0, 2]),
        { type: 'baseRunning', kind: 'steal', runner: 2, to: '2B' },
        { type: 'pitch', call: 'S' }
      )
    ).deep.equals({
      primary: 'Chase L. strikes out swinging',
      secondary: 'Ann B. steals second'
    })
    const ball: ScoringAction = { type: 'pitch', call: 'B' }
    const counted = completeMotions(
      scoringReducer(game({ second: 2 }), {
        type: 'DICTATED',
        transcript: 'Ball, ball, ball, strike.',
        actions: [ball, ball, ball, { type: 'pitch', call: 'S' }]
      })
    )
    expect(
      told(
        counted,
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 2, to: '3B' }]
        },
        { type: 'pitch', call: 'B' }
      )
    ).deep.equals({
      primary: 'Chase L. walks',
      secondary: 'Wild pitch; Ann B. to third'
    })
  })

  it('reads a reload’s last play by its last batter', function () {
    const opening = game({}, undefined, true)
    const state = completeMotions(
      scoringReducer(opening, {
        type: 'DICTATED',
        transcript: 'Single to left. Next batter is hit by a pitch.',
        actions: [inPlay(16), result('single'), result('hit_by_pitch')]
      })
    )
    expect(shown({ ...state, past: [] }, opening)?.primary).equals(
      'Ann B. hit by pitch'
    )
  })

  it('spans a play from its start to before its close', function () {
    const ball: ScoringAction = { type: 'pitch', call: 'B' }
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const hit = inPlay(16)
    const single = result('single')
    const move: ScoringAction = { type: 'runnerMovement', runner: 2, to: '3B' }
    const steal: ScoringAction = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 2,
      to: '2B'
    }
    // A ball in play and what followed it, not the pitch before.
    expect(lastPlaySpan([ball, hit, single, move, close], 3)).deep.equals({
      start: 1,
      end: 4
    })
    // A result with no ball in play stops at the pitch before it.
    expect(lastPlaySpan([ball, result('hit_by_pitch'), move], 2)).deep.equals({
      start: 1,
      end: 3
    })
    // A runner's move after a pitch is the pitch's.
    expect(lastPlaySpan([ball, ball, move], 2)).deep.equals({
      start: 1,
      end: 3
    })
    expect(lastPlaySpan([close, steal], 1)).deep.equals({ start: 1, end: 2 })
    // Nothing before the play ahead closed; all of the last entry.
    expect(lastPlaySpan([single, close, move], 2)).deep.equals({
      start: 2,
      end: 3
    })
    expect(lastPlaySpan([ball, ball], 0)).deep.equals({ start: 0, end: 2 })
    // One entry that scored two batters: the second batter's play.
    expect(
      lastPlaySpan([result('hit_by_pitch'), hit, result('field_out')], 0)
    ).deep.equals({ start: 1, end: 3 })
    expect(lastPlaySpan([], 0)).deep.equals({ start: 0, end: 0 })
  })
})

describe('a play a stand-in made (U48)', function () {
  it('names the empty position he played, and nobody', function () {
    const before = game().session
    const setup = setupOf(before)
    setup.sides.home.defense.SS = null
    setup.sides.home.defense['1B'] = null
    const shortHanded = applyAction(before, {
      type: 'lineup',
      kind: 'roster',
      setup
    }).state
    const actions: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      result('field_out', { outBy: 'throw' }),
      {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true,
        fielders: ['SS', '1B']
      }
    ]
    let after = shortHanded
    for (const action of actions) {
      const applied = applyAction(after, action)
      expect(applied.problems, JSON.stringify(action)).deep.equals([])
      after = applied.state
    }
    expect(describePlay(shortHanded, actions, after)).deep.equals({
      primary: 'Chase L. ground out',
      secondary: 'The shortstop to the first baseman'
    })
    const error: ScoringAction[] = [
      { type: 'ballInPlay', contact: 'swing', fielder: 'SS' },
      result('field_error'),
      { type: 'fieldingPlay', fielders: ['SS'], error: 'SS' }
    ]
    let charged = shortHanded
    for (const action of error) charged = applyAction(charged, action).state
    expect(describePlay(shortHanded, error, charged)).deep.equals({
      primary: 'Chase L. reaches on an error',
      secondary: 'Error by the shortstop'
    })
    expect(describePlay(shortHanded, [error[2]], charged)?.primary).equals(
      'Error charged to the shortstop'
    )
  })
})

/** A preset's rules on both sides, with `change` over its switches. */
function rulesFor(
  presetId: PresetId,
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}

/** The kit's game under iPride C's rules, at `count`. */
function iprideGame(
  count?: [number, number],
  change: Partial<GameRules> = {}
): ScoringState {
  const state = game({}, count)
  state.session.gameData.rules = rulesFor('ipride.C', change)
  return state
}

describe('the history counts by the game’s rules', function () {
  const pitch = (call: Extract<ScoringAction, { type: 'pitch' }>['call']) =>
    ({ type: 'pitch', call }) as const

  it('under iPride C, a foul after the courtesy foul: “Chase L. strikes out”', function () {
    expect(told(iprideGame([1, 2]), pitch('F'), pitch('F'))).deep.equals({
      primary: 'Chase L. strikes out',
      secondary: 'On foul, foul'
    })
    // The courtesy foul alone ends nothing.
    expect(told(iprideGame([1, 2]), pitch('F'))).deep.equals({
      primary: 'Foul'
    })
  })

  it('under iPride C, a two-strike foul under the foul-out rule: “Chase L. strikes out”', function () {
    expect(
      told(iprideGame([1, 2], { twoStrikeFoul: 'out' }), pitch('F'))?.primary
    ).equals('Chase L. strikes out')
  })

  it('under iPride C, the next batter starts 1-1, three balls: “Ann B. walks”', function () {
    // Ball four, then three balls from the next batter's 1-1 start.
    const opening = game({}, [3, 1], true)
    opening.session.gameData.rules = rulesFor('ipride.C')
    const state = completeMotions(
      scoringReducer(opening, {
        type: 'DICTATED',
        transcript: 'Ball four. Ball, ball, ball.',
        actions: [pitch('B'), pitch('B'), pitch('B'), pitch('B')]
      })
    )
    expect(
      describeEntryPlays(state.log, state.past, logLength =>
        sessionAt(state, logLength, () => opening.session)
      ).map(play => play.primary)
    ).deep.equals(['Chase L. walks', 'Ann B. walks'])
  })

  it('under iPride C, a walk at ballsForWalk: “Chase L. walks”', function () {
    expect(
      told(iprideGame([1, 1], { ballsForWalk: 3 }), pitch('B'), pitch('B'))
        ?.primary
    ).equals('Chase L. walks')
  })

  it('under iPride C, an own ball: “Hit by own ball”, and with two strikes “Chase L. strikes out”', function () {
    expect(told(iprideGame([1, 1]), pitch('U'))).deep.equals({
      primary: 'Hit by own ball'
    })
    expect(told(iprideGame([1, 2]), pitch('U'))?.primary).equals(
      'Chase L. strikes out'
    )
  })
  it('under iPride C, a hit batter is the ball or strike he stays at bat on, while the at-bat goes on', function () {
    const hit = result('hit_by_pitch')
    expect(told(iprideGame([1, 1]), hit)).deep.equals({
      primary: 'Hit by pitch, a ball'
    })
    expect(
      told(iprideGame([1, 1]), result('hit_by_pitch', { inZone: true }))
    ).deep.equals({ primary: 'Hit by pitch, a strike' })
    // The pitch that ends the at-bat says how it ended.
    expect(told(iprideGame([3, 1]), hit)).deep.equals({
      primary: 'Chase L. walks',
      secondary: 'On hit by pitch, a ball'
    })
    expect(
      told(iprideGame([1, 2]), result('hit_by_pitch', { inZone: true }))
    ).deep.equals({
      primary: 'Chase L. strikes out',
      secondary: 'On hit by pitch, a strike'
    })
    // Under 'award' he takes first, as before.
    expect(told(game(), hit)?.primary).equals('Chase L. hit by pitch')
  })

  it('under iPride C, each finished at-bat with a hit batter in it says how it ended', function () {
    const opening = iprideGame([1, 1]).session
    const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
    const groundOut = (batter: number): ScoringAction[] => [
      inPlay(14, 'ground_ball'),
      result('field_out', { outBy: 'throw' }),
      {
        type: 'runnerMovement',
        runner: batter,
        to: '1B',
        out: true,
        fielders: [14, 12]
      },
      close
    ]
    const log: ScoringAction[] = [
      result('hit_by_pitch'),
      ...groundOut(1),
      result('hit_by_pitch', { inZone: true }),
      ...groundOut(2),
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'B' },
      result('hit_by_pitch'),
      close,
      { type: 'pitch', call: 'S' },
      result('hit_by_pitch', { inZone: true }),
      close
    ]
    const states = [opening]
    for (const action of log) {
      const applied = applyAction(states.at(-1)!, action)
      expect(applied.problems, JSON.stringify(action)).deep.equals([])
      states.push(applied.state)
    }
    const described = describeCompletedPlays(
      log,
      new Set([0, 1, 2, 3]),
      length => states[length]
    )
    expect([0, 1, 2, 3].map(index => described.get(index))).deep.equals([
      {
        primary: 'Chase L. ground out',
        secondary: 'Noah D. (SS) to Sam P. (1B)'
      },
      {
        primary: 'Ann B. ground out',
        secondary: 'Noah D. (SS) to Sam P. (1B)'
      },
      { primary: 'Cal D. walks', secondary: 'On hit by pitch, a ball' },
      { primary: 'Eve F. strikes out', secondary: 'On hit by pitch, a strike' }
    ])
  })

  it('under iPride C, a home run past the limit: “Chase L. out, home run over the limit”, as the narration and the rule notice read it', function () {
    const overFence: BallInPlayAction = {
      ...inPlay(16, 'fly_ball'),
      homeRunKind: 'out-of-park'
    }
    expect(
      told(
        iprideGame(undefined, { homeRunLimit: 0 }),
        overFence,
        result('home_run')
      )?.primary
    ).equals('Chase L. out, home run over the limit')
    // Within the limit it is the home run it was.
    expect(
      told(
        iprideGame(undefined, { homeRunLimit: 1 }),
        overFence,
        result('home_run')
      )?.primary
    ).equals('Chase L. fly ball home run to left')
  })
})
