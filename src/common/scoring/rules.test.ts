import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  after,
  ball,
  close,
  endHalf,
  F,
  game,
  strike,
  TEAMS,
  walk
} from '../../test/scoringGames'
import { rulesForGame } from '../gameRules/forGame'
import { type PresetId, PRESETS } from '../gameRules/presets'
import type { GameRules } from '../gameRules/types'
import { userIdOfGumbo } from '../userId'
import type { PitchAction, ScoringAction } from './actions'
import { applyAction } from './apply'
import { BASEBALL_GAME_RULES, type GameRulesForGame } from './gameRules'
import { freshGame, newSetup } from './lineup'
import { homeRunKind, isFair, PARK } from './park'
import {
  ADVANCE_OUT_REASONS,
  ADVANCE_SAFE_REASONS,
  allowedAngle,
  awaitingResult,
  canField,
  canSwitchBatter,
  CAUGHT_BALL_RETURN_OUT_REASONS,
  closesAutomatically,
  currentSetupError,
  DID_NOT_TAG_UP,
  hasEligiblePitch,
  MAX_LAUNCH_ANGLE,
  type MoreAction,
  moreEligibility,
  nextDecision,
  outcomeAvailable,
  playEligibility,
  previousRunnerError,
  RULED_OUT,
  ruledOut,
  runnerOutReason,
  runnerReasons,
  STATIONARY_OUT_REASONS,
  trajectoryLabel
} from './rules'
import {
  copyState,
  type GameState,
  type Position,
  POSITIONS,
  positionsFor,
  setupOf
} from './state'

/** A preset's rules on both sides, with `change` over its switches. */
function rulesFor(
  presetId: PresetId,
  change: Partial<GameRules> = {}
): GameRulesForGame {
  const chain = { presetId, rules: { ...PRESETS[presetId].rules, ...change } }
  return rulesForGame({ homeRules: chain, awayRules: chain })
}
const IPRIDE_C = rulesFor('ipride.C')

/** The kit's nine a side (visitors 1-9, the home side 10-18) under `rules`. */
function gameUnder(rules: GameRulesForGame): GameState {
  const side = (
    start: number
  ): Array<{ userId: string; gumboId: number; shortName: string }> =>
    Array.from({ length: 9 }, (_, i) => ({
      userId: userIdOfGumbo(start + i),
      gumboId: start + i,
      shortName: `Player ${i + 1}`
    }))
  const rosters = { away: side(1), home: side(10) }
  return freshGame(
    'g1',
    TEAMS,
    newSetup(TEAMS, rosters, false, rules.rules),
    undefined,
    rules
  )
}

describe('the park', function () {
  it('calls a ball over the fence out of the park and one on it in play', function () {
    expect(homeRunKind({ x: 0, z: -(PARK.outfieldRadius + 1) })).equals(
      'out-of-park'
    )
    expect(homeRunKind({ x: 0, z: -PARK.outfieldRadius })).equals('in-park')
    expect(homeRunKind({ x: 200, z: -10 })).equals('in-park')
    expect(homeRunKind({ x: 0, z: 200 })).equals('in-park')
    expect(
      homeRunKind({ x: 0, z: -90 }, { ...PARK, outfieldRadius: 80 })
    ).equals('out-of-park')
  })

  it('knows fair from foul', function () {
    expect(isFair({ x: 0, z: -10 })).equals(true)
    expect(isFair({ x: 10, z: -10 })).equals(true)
    expect(isFair({ x: 11, z: -10 })).equals(false)
    expect(isFair({ x: 0, z: 1 })).equals(false)
  })
})

describe('batted-ball rules', function () {
  it('names a trajectory from its angle', function () {
    expect([60, 40, 20, 0, -40].map(trajectoryLabel)).deep.equals([
      'Pop Fly',
      'Fly Ball',
      'Line Drive',
      'Ground Ball',
      'Chopper'
    ])
  })

  it("offers a fielder's choice only with runners on", function () {
    expect(outcomeAvailable("Fielder's Choice", false)).equals(false)
    expect(outcomeAvailable("Fielder's Choice", true)).equals(true)
    expect(outcomeAvailable('Single', false)).equals(true)
  })

  it('keeps a caught ball and a ball over the fence off the ground', function () {
    expect(allowedAngle(-20, 'Ground Ball')).equals(-20)
    expect(allowedAngle(-20, 'Ball Caught')).equals(10)
    expect(allowedAngle(-20, 'Home Run', 'out-of-park')).equals(10)
    expect(allowedAngle(-20, 'Home Run', 'in-park')).equals(-20)
    expect(allowedAngle(99, 'Single')).equals(MAX_LAUNCH_ANGLE)
    expect(MAX_LAUNCH_ANGLE).equals(85)
    expect(allowedAngle(-99, 'Single')).equals(-45)
  })
})

describe('what the game allows between pitches', function () {
  it('offers reasons by what the runner did', function () {
    expect(
      runnerReasons({ decision: 'safe', from: 1, to: 2 }, BASEBALL_GAME_RULES)
    ).equals(ADVANCE_SAFE_REASONS)
    expect(
      runnerReasons({ decision: 'out', from: 1, to: 2 }, BASEBALL_GAME_RULES)
    ).equals(ADVANCE_OUT_REASONS)
    expect(runnerReasons({ from: 1, to: 1 }, BASEBALL_GAME_RULES)).equals(
      STATIONARY_OUT_REASONS
    )
  })

  it('offers Did Not Tag Up for a runner put out back at his base on a catch', function () {
    expect(
      runnerReasons(
        { decision: 'out', from: 1, to: 1, caughtBall: true },
        BASEBALL_GAME_RULES
      )
    ).equals(CAUGHT_BALL_RETURN_OUT_REASONS)
    expect(CAUGHT_BALL_RETURN_OUT_REASONS[0]).equals(DID_NOT_TAG_UP)
    expect(
      runnerReasons(
        { decision: 'out', from: 1, to: 2, caughtBall: true },
        BASEBALL_GAME_RULES
      )
    ).equals(ADVANCE_OUT_REASONS)
    expect(
      runnerReasons({ decision: 'out', from: 1, to: 1 }, BASEBALL_GAME_RULES)
    ).equals(STATIONARY_OUT_REASONS)
  })

  it('records Did Not Tag Up as the catch that doubled the runner off', function () {
    expect(runnerOutReason(DID_NOT_TAG_UP)).equals('Ball Caught')
    expect(runnerOutReason('Picked Off')).equals('Picked Off')
    expect(runnerOutReason('Other')).equals('Other')
  })

  it('needs a ball or a missed strike before a wild pitch', function () {
    expect(hasEligiblePitch(game())).equals(false)
    expect(hasEligiblePitch(after(game(), ball))).equals(true)
    expect(
      hasEligiblePitch(after(game(), { type: 'pitch', call: 'F' }))
    ).equals(false)
    const stale = after(game(), ball)
    stale.recentPitch = { atBatIndex: 9, index: 0 }
    expect(hasEligiblePitch(stale)).equals(false)
  })

  it('accepts the retained last pitch of a closed appearance only until another pitch or half', function () {
    const walked = walk(game())
    const ref = walked.recentPitch!
    const movement = {
      type: 'runnerMovement',
      runner: 1,
      to: '2B',
      reason: 'Wild Pitch',
      pitchReference: ref
    } as const
    for (const replay of [false, true]) {
      expect(applyAction(walked, movement, { replay }).problems).deep.equals([])
      expect(
        applyAction(after(walked, ball), movement, { replay }).problems
      ).length(1)
      const opposite = after(walked, endHalf)
      expect(hasEligiblePitch({ ...opposite, recentPitch: ref }, ref)).equals(
        false
      )
      expect(
        applyAction(opposite, movement, { replay }).problems[0].message
      ).match(/pitch/)
    }
  })

  it('keeps an earlier appearance’s pitch only for the runner who selected it and only until he moves', function () {
    const walked = walk(game())
    const ref = walked.recentPitch!
    const reserve: PitchAction = {
      type: 'pitch',
      call: 'B',
      retainPitchFor: [1]
    }
    for (const invalid of [game(), after(game(), ball), walked]) {
      expect(
        applyAction(invalid, { ...reserve, retainPitchFor: [999] }).problems
      ).length(1)
    }
    const selected = after(walked, reserve)
    expect(hasEligiblePitch(selected, ref, 2)).equals(false)
    const advanced = after(selected, {
      type: 'runnerMovement',
      runner: 1,
      to: '2B',
      reason: 'Wild Pitch',
      pitchReference: ref
    })
    expect(hasEligiblePitch(advanced, ref, 1)).equals(false)
  })

  it('refuses pre-pitch error claims with an invalid defender, runner or event', function () {
    const state = walk(game())
    const group = {
      runners: [1],
      reason: 'Throwing Error',
      error: F.SS
    } as const
    const pitch = (
      runners: number[],
      error: number,
      event?: number
    ): PitchAction => ({
      type: 'pitch',
      call: 'B',
      beforeErrors: [{ ...group, runners, error, event }]
    })
    for (const action of [
      pitch([1], 999),
      pitch([888], F.SS),
      pitch([1, 1], F.SS),
      pitch([1], F.SS, 42)
    ])
      expect(applyAction(state, action).problems).length(1)
    const reserved = after(state, pitch([1], F.SS))
    expect(applyAction(reserved, pitch([1], F.SS)).problems).length(1)
    const forced = after(state, ball, ball, ball, pitch([1], F.SS))
    expect(
      forced.liveData.plays.currentPlay!.source.teamstation.chainErrors
    ).equals(undefined)
    const twoOuts = after(
      state,
      { type: 'gameFlow', kind: 'override', outs: 2 },
      strike,
      strike
    )
    const ended = after(twoOuts, {
      ...pitch([1], F.SS),
      call: 'C'
    })
    expect(
      ended.liveData.plays.currentPlay?.source.teamstation.chainErrors
    ).equals(undefined)
  })

  it('refuses a new pitch that would silently drop error reservations', function () {
    const start = after(game(), {
      type: 'gameFlow',
      kind: 'override',
      bases: [2, 3, 4]
    })
    const error = {
      reason: 'Fielding Error' as const,
      error: F.SS,
      runners: [3]
    }
    const advance = { reason: 'Steal' as const, runners: [2] }
    for (const beforeAdvances of [[], [advance]]) {
      const refused = applyAction(
        start,
        { type: 'pitch', call: 'B', beforeAdvances, beforeErrors: [error] },
        { inPlace: true }
      )
      expect(refused.state).equals(start)
      expect(refused.problems.map(p => p.code)).deep.equals(['malformed'])
    }
    // A dual writer that merely mirrors a reservation still records one event.
    const mirrored = after(start, {
      type: 'pitch',
      call: 'B',
      beforeErrors: [error],
      beforeAdvances: [advance, error]
    })
    expect(
      mirrored.liveData.plays.currentPlay!.playEvents.map(
        e => e.details.description
      )
    ).deep.equals(['Steal', 'Fielding Error', 'Ball'])
  })

  it('preserves original event indexes when replaying a stored mixed pitch', function () {
    const start = after(game(), {
      type: 'gameFlow',
      kind: 'override',
      bases: [2, 3, 4]
    })
    const pitch: PitchAction = {
      type: 'pitch',
      call: 'B',
      beforeAdvances: [{ reason: 'Steal', runners: [2] }],
      beforeErrors: [{ reason: 'Fielding Error', error: F.SS, runners: [3] }]
    }
    const actions: ScoringAction[] = [
      pitch,
      {
        type: 'runnerMovement',
        runner: 4,
        to: 'home',
        reason: 'Throwing Error',
        error: F.SS
      },
      {
        type: 'runnerMovement',
        runner: 3,
        to: '3B',
        reason: 'Throwing Error',
        error: F.SS,
        errorEvent: 2
      }
    ]
    let state = start
    for (const action of actions) {
      const applied = applyAction(state, action, { replay: true })
      expect(applied.problems).deep.equals([])
      state = applied.state
    }
    const play = state.liveData.plays.currentPlay!
    expect(play.playEvents.map(e => e.details.description)).deep.equals([
      'Steal',
      'Ball',
      'Throwing Error'
    ])
    expect(play.runners.map(r => r.details.playIndex)).deep.equals([2, 2])
    expect(state.liveData.linescore.teams.home.errors).equals(1)
  })

  it('reports original event indexes after End Game omits pitches and an unused advance', function () {
    const placed = after(
      game(),
      { type: 'gameFlow', kind: 'override', bases: [2, 3, 4] },
      ball
    )
    for (const scored of [true, false]) {
      const state = scored
        ? after(placed, {
            type: 'runnerMovement',
            runner: 4,
            to: 'home',
            reason: 'Fielding Error',
            error: F.SS
          })
        : placed
      const unresolved = after(
        state,
        {
          type: 'pitch',
          call: 'B',
          beforeAdvances: [{ reason: 'Other', runners: [2] }]
        },
        { type: 'ballInPlay', contact: 'swing', fielder: F.CF }
      )
      const ended = applyAction(unresolved, {
        type: 'gameFlow',
        kind: 'endGame'
      })
      expect(ended.problems).deep.equals([])
      expect(ended.state.final).equals(true)
      if (scored) {
        expect(Array.from(ended.filedEventIndexes!.indexes)).deep.equals([
          [1, 0]
        ])
        expect(
          ended.state.liveData.plays.allPlays.at(-1)!.playEvents[0].details
            .description
        ).equals('Fielding Error')
      } else {
        expect(ended.filedEventIndexes).equals(undefined)
      }
    }
  })

  it('only claims a reserved ordinary advance for its runner and reason', function () {
    const start = walk(game())
    const pitch: PitchAction = {
      type: 'pitch',
      call: 'B',
      beforeAdvances: [{ reason: 'Steal', runners: [1] }]
    }
    expect(
      applyAction(start, {
        ...pitch,
        beforeAdvances: [{ reason: 'Steal', runners: [1], error: 'SS' }]
      }).problems
    ).length(1)
    const reserved = after(start, pitch)
    const movement = {
      type: 'runnerMovement',
      runner: 1,
      to: '2B',
      reason: 'Other',
      advanceEvent: 0
    } as const
    expect(applyAction(reserved, movement).problems).length(1)
    const scored = after(reserved, { ...movement, reason: 'Steal' })
    expect(
      scored.liveData.plays.currentPlay!.playEvents[0].details.runnerEntry
    ).equals(0)
  })

  it('keeps genuine credits and pitch links when an unfinished error group closes', function () {
    const placed = after(
      game(),
      { type: 'gameFlow', kind: 'override', bases: [2, 3, 4] },
      ball,
      {
        type: 'runnerMovement',
        runner: 4,
        to: 'home',
        reason: 'Fielding Error',
        error: F.SS
      }
    )
    for (const reuse of [true, false]) {
      const start = after(placed, {
        type: 'pitch',
        call: 'B',
        beforeErrors: [
          {
            runners: [2],
            error: F.SS,
            reason: 'Fielding Error',
            event: reuse ? 1 : undefined
          }
        ]
      })
      const advanced = after(start, {
        type: 'runnerMovement',
        runner: 3,
        to: '3B',
        reason: 'Wild Pitch',
        pitchReference: start.recentPitch!
      })
      const ended = after(advanced, { type: 'gameFlow', kind: 'endGame' })
      const play = ended.liveData.plays.allPlays.at(-1)!
      expect(play.playEvents.map(e => e.details.description)).deep.equals([
        'Ball',
        'Fielding Error',
        'Ball',
        'Wild Pitch'
      ])
      expect(play.runners.map(r => r.details.playIndex)).deep.equals([1, 3])
      expect(
        play.source.teamstation.runnerActions?.at(-1)?.pitchReference
      ).deep.equals({ atBatIndex: 0, index: 2 })
      expect(ended.liveData.linescore.teams.home.errors).equals(1)
      expect(play.source.teamstation.chainErrors).equals(undefined)
    }
  })

  it('says why a more action cannot happen', function () {
    const empty = game()
    expect(moreEligibility(empty, 'Balk')).equals('No runners on base')
    expect(moreEligibility(empty, 'Wild Pitch')).equals(
      'Record an eligible pitch first'
    )
    expect(moreEligibility(empty, 'Dropped Third Strike')).equals(
      'Requires two strikes and first empty or two outs'
    )
    expect(
      moreEligibility(after(empty, strike, strike), 'Dropped Third Strike')
    ).equals(undefined)
    const onFirst = walk(game())
    expect(moreEligibility(onFirst, 'Put Batter on Base')).equals(
      'Requires empty bases'
    )
    expect(
      moreEligibility(after(onFirst, strike, strike), 'Dropped Third Strike')
    ).equals('Requires two strikes and first empty or two outs')
    expect(moreEligibility(onFirst, 'Balk')).equals(undefined)
    const nobody = game()
    nobody.liveData.plays.currentPlay = null
    expect(moreEligibility(nobody, 'Hit by Pitch')).equals(
      'Choose the next batter first'
    )
  })

  it('rules out the More actions a game’s rules turn off', function () {
    const twoStrikes = after(gameUnder(IPRIDE_C), strike)
    expect(twoStrikes.liveData.linescore.strikes).equals(2)
    expect(playEligibility(twoStrikes, 'Dropped Third Strike')).equals(
      undefined
    )
    expect(moreEligibility(twoStrikes, 'Dropped Third Strike')).equals(
      RULED_OUT
    )
    const onFirst = after(gameUnder(IPRIDE_C), ball, ball, ball, close, ball)
    expect(playEligibility(onFirst, 'Wild Pitch')).equals(undefined)
    for (const action of ['Wild Pitch', 'Passed Ball', 'Balk'] as const)
      expect(moreEligibility(onFirst, action), action).equals(RULED_OUT)
    expect(RULED_OUT).equals("Not used under this game's rules")
    const empty = gameUnder(IPRIDE_C)
    expect(moreEligibility(empty, 'Illegal Pitch')).equals(undefined)
    expect(moreEligibility(onFirst, 'Illegal Pitch')).equals(undefined)
    expect(moreEligibility(empty, 'Hit by Pitch')).equals(undefined)
    const nobody = gameUnder(IPRIDE_C)
    nobody.liveData.plays.currentPlay = null
    expect(moreEligibility(nobody, 'Illegal Pitch')).equals(
      'Choose the next batter first'
    )
  })

  it('answers as it did for baseball, and rules out the illegal pitch', function () {
    const states = [
      game(),
      after(game(), strike, strike),
      walk(game()),
      after(walk(game()), ball)
    ]
    const actions: MoreAction[] = [
      'Wild Pitch',
      'Passed Ball',
      'Balk',
      'Put Batter on Base',
      'Batter Out — Other',
      'Place a Runner (Tiebreaker)',
      'Hit by Pitch',
      'Intentional Walk',
      "Catcher's Interference",
      'Dropped Third Strike'
    ]
    for (const state of states) {
      for (const action of actions)
        expect(moreEligibility(state, action), action).equals(
          playEligibility(state, action)
        )
      expect(moreEligibility(state, 'Illegal Pitch')).equals(RULED_OUT)
    }
  })

  it('says why the state allows no play, under any rules', function () {
    const empty = gameUnder(IPRIDE_C)
    expect(playEligibility(empty, 'Balk')).equals('No runners on base')
    expect(playEligibility(empty, 'Wild Pitch')).equals(
      'Record an eligible pitch first'
    )
    expect(playEligibility(empty, 'Dropped Third Strike')).equals(
      'Requires two strikes and first empty or two outs'
    )
    expect(playEligibility(empty, 'Illegal Pitch')).equals(undefined)
    expect(playEligibility(game(), 'Illegal Pitch')).equals(undefined)
  })

  it('lists the baseball plays a game’s rules turn off', function () {
    expect(ruledOut(BASEBALL_GAME_RULES.rules)).deep.equals([])
    expect(ruledOut(IPRIDE_C.rules)).deep.equals([
      'Steal',
      'Caught Stealing',
      'Defensive Indifference',
      'Picked Off',
      'Safe from Pickoff',
      'Wild Pitch',
      'Passed Ball',
      'Balk',
      'Dropped Third Strike'
    ])
    expect(
      ruledOut({ ...BASEBALL_GAME_RULES.rules, stealing: false })
    ).deep.equals(['Steal', 'Caught Stealing', 'Defensive Indifference'])
  })

  it('offers the runner reasons a game’s rules allow', function () {
    const reasons = (
      move: Parameters<typeof runnerReasons>[0],
      rules: GameRulesForGame
    ): string[] => [...runnerReasons(move, rules)]
    expect(reasons({ decision: 'safe', from: 1, to: 2 }, IPRIDE_C)).deep.equals(
      ['Throwing Error', 'Fielding Error', 'Other']
    )
    for (const move of [
      { decision: 'out', from: 1, to: 2 },
      { decision: 'out', from: 1, to: 1 },
      { from: 1, to: 1 }
    ] as const)
      expect(reasons(move, IPRIDE_C), JSON.stringify(move)).deep.equals([
        'Offensive Interference',
        'Out on Appeal',
        'Left Base Early',
        'Other'
      ])
    expect(
      runnerReasons(
        { decision: 'out', from: 1, to: 1, caughtBall: true },
        IPRIDE_C
      )
    ).equals(CAUGHT_BALL_RETURN_OUT_REASONS)
    // Baseball's lists are the lists themselves.
    expect(
      runnerReasons({ decision: 'safe', from: 1, to: 2 }, BASEBALL_GAME_RULES)
    ).equals(ADVANCE_SAFE_REASONS)
    expect(
      runnerReasons({ decision: 'out', from: 1, to: 2 }, BASEBALL_GAME_RULES)
    ).equals(ADVANCE_OUT_REASONS)
    expect(
      runnerReasons({ decision: 'out', from: 1, to: 1 }, BASEBALL_GAME_RULES)
    ).equals(STATIONARY_OUT_REASONS)
    const noEarlyNoPickoff = rulesFor('baseball', {
      outReasons: [],
      pickoffs: false
    })
    expect(
      reasons({ decision: 'out', from: 1, to: 1 }, noEarlyNoPickoff)
    ).deep.equals(['Offensive Interference', 'Out on Appeal', 'Other'])
    expect(
      reasons({ decision: 'out', from: 1, to: 2 }, noEarlyNoPickoff)
    ).deep.equals([...ADVANCE_OUT_REASONS])
  })

  it('lets the batter change sides only before the first pitch', function () {
    expect(canSwitchBatter(game())).equals(true)
    expect(canSwitchBatter(after(game(), ball))).equals(false)
  })
})

describe('what the game waits for next', function () {
  it('names each decision', function () {
    expect(nextDecision(game())).equals('ready')
    const throwOut = after(game(), { type: 'result', eventType: 'field_out' })
    expect(nextDecision(throwOut)).equals('batterOut')
    const choice = after(walk(game()), {
      type: 'result',
      eventType: 'fielders_choice'
    })
    expect(nextDecision(choice)).equals('resolveBatter')
    const error = after(
      game(),
      {
        type: 'ballInPlay',
        contact: 'swing',
        fielder: F.SS
      },
      { type: 'result', eventType: 'field_error' }
    )
    expect(nextDecision(error)).equals('errorAttribution')
    const triple = after(walk(game()), { type: 'result', eventType: 'triple' })
    expect(nextDecision(triple)).equals('homeDecision')
    const single = after(walk(game()), { type: 'result', eventType: 'single' })
    expect(nextDecision(single)).equals('close')
    expect(closesAutomatically(single)).equals(false)
    expect(nextDecision({ ...game(), final: true })).equals('final')
  })

  it('knows a ball in play is waiting for its result', function () {
    const swung = after(game(), ball, { type: 'ballInPlay', contact: 'swing' })
    expect(awaitingResult(game())).equals(false)
    expect(awaitingResult(after(game(), ball))).equals(false)
    expect(awaitingResult(swung)).equals(true)
    expect(
      awaitingResult(after(swung, { type: 'result', eventType: 'single' }))
    ).equals(false)
  })
})

/** A lineup change as its own event, which M7's substitutions write. */
function substitution(state: GameState): GameState {
  const play = state.liveData.plays.currentPlay!
  play.playEvents.push({
    index: play.playEvents.length,
    isPitch: false,
    type: 'action',
    isSubstitution: true,
    details: {
      code: 'offensive_substitution',
      description: 'Offensive Substitution'
    },
    count: { balls: 0, strikes: 0, outs: 0 },
    player: play.matchup.batter
  })
  return state
}
const endGame: ScoringAction = { type: 'gameFlow', kind: 'endGame' }
const steal: ScoringAction = { type: 'baseRunning', kind: 'steal', runner: 1 }

describe('the ball in play and the play begun (U13)', function () {
  it('reads the last pitch, so an action after the ball in play leaves it in play', function () {
    const inPlay = after(game(), { type: 'ballInPlay', contact: 'swing' })
    const subbed = substitution(copyState(inPlay))
    expect(awaitingResult(subbed)).equals(true)
    expect(applyAction(subbed, ball).problems[0].message).equals(
      'A ball in play needs its result'
    )
    // A runner who went while the ball was in play does not end it either.
    const running = after(
      walk(game()),
      { type: 'ballInPlay', contact: 'swing' },
      steal
    )
    expect(awaitingResult(running)).equals(true)
    expect(applyAction(running, ball).problems[0].message).equals(
      'A ball in play needs its result'
    )
    expect(
      applyAction(running, { type: 'result', eventType: 'hit_by_pitch' })
        .problems[0].message
    ).equals('A ball in play needs a batted-ball result')
    const hit = after(running, { type: 'result', eventType: 'single' })
    expect(
      hit.liveData.plays.currentPlay!.playEvents.filter(e => e.isPitch)
    ).length(1)
  })

  it('files a pitch or a steal on End Game and skips administrative changes', function () {
    const untouched = walk(game())
    const filed = (state: GameState): string[] =>
      after(state, endGame).liveData.plays.allPlays.map(
        play => play.result.eventType
      )
    expect(filed(untouched)).deep.equals(['walk'])
    expect(filed(after(untouched, ball))).deep.equals([
      'walk',
      'ts_at_bat_ended'
    ])
    expect(filed(after(untouched, steal))).deep.equals([
      'walk',
      'stolen_base_2b'
    ])
    expect(
      filed(
        after(untouched, { type: 'lineup', kind: 'batterSide', batSide: 'L' })
      )
    ).deep.equals(['walk'])
    expect(filed(substitution(copyState(untouched)))).deep.equals(['walk'])
  })
})

describe('the ball in play and the play begun, with the lineup changes the engine writes (U13)', function () {
  /** A reliever, 19, on the home bench, after a walk. */
  const relief = (): GameState =>
    after(walk(game()), {
      type: 'lineup',
      kind: 'addPlayer',
      player: 19,
      side: 'home',
      name: 'Reliever'
    })
  const change: ScoringAction = {
    type: 'lineup',
    kind: 'substitute',
    side: 'home',
    player: 19,
    replaces: F.P
  }
  const events = (state: GameState): string[] =>
    state.liveData.plays.currentPlay!.playEvents.map(
      event =>
        `${event.details.code}${event.isSubstitution === true ? ' sub' : ''}`
    )

  it('leaves the ball in play after a pitching change made while it is', function () {
    const changed = after(
      relief(),
      { type: 'ballInPlay', contact: 'swing' },
      change
    )
    expect(events(changed)).deep.equals(['X', 'pitching_substitution sub'])
    expect(awaitingResult(changed)).equals(true)
    expect(applyAction(changed, ball).problems[0].message).equals(
      'A ball in play needs its result'
    )
    // The batted result takes the ball in play, and throws no pitch.
    const hit = after(changed, { type: 'result', eventType: 'single' })
    expect(hit.liveData.plays.currentPlay!.result.eventType).equals('single')
    expect(events(hit)).deep.equals(['X', 'pitching_substitution sub'])
  })

  it('keeps the pitching change and files an appearance only after a pitch', function () {
    const changed = after(relief(), change)
    expect(events(changed)).deep.equals(['pitching_substitution sub'])
    const empty = after(changed, endGame)
    expect(empty.liveData.plays.allPlays).length(1)
    expect(empty.liveData.boxscore.teams.home.defense.P).equals(19)
    const filed = after(changed, ball, endGame).liveData.plays.allPlays
    expect(filed).length(2)
    expect(filed[1].playEvents.map(event => event.details.code)).deep.equals([
      'pitching_substitution',
      'B'
    ])
  })
})

describe('a pitch a wild pitch can follow (U14)', function () {
  it('is a B, C or S by its call code, and never an F, L, T or H', function () {
    const pointed = (state: GameState): GameState => {
      state.recentPitch = { atBatIndex: 0, index: 0 }
      return state
    }
    for (const call of ['B', 'C', 'S', 'F', 'L', 'T'] as const)
      expect(
        hasEligiblePitch(pointed(after(game(), { type: 'pitch', call }))),
        call
      ).equals(['B', 'C', 'S'].includes(call))
    const hitBatsman = after(game(), {
      type: 'result',
      eventType: 'hit_by_pitch'
    })
    expect(
      hitBatsman.liveData.plays.currentPlay!.playEvents[0].details.call
    ).deep.equals({ code: 'H', description: 'Hit by Pitch' })
    expect(hasEligiblePitch(pointed(hitBatsman))).equals(false)
    // The call decides, not the event's own code.
    const recoded = after(game(), ball)
    recoded.liveData.plays.currentPlay!.playEvents[0].details.code = 'F'
    expect(hasEligiblePitch(recoded)).equals(true)
    recoded.liveData.plays.currentPlay!.playEvents[0].details.call!.code = 'F'
    expect(hasEligiblePitch(recoded)).equals(false)
  })
})

describe('what scoring waits for (U12)', function () {
  const without = (...positions: Position[]): GameState => {
    const state = copyState(game())
    for (const position of positions)
      state.liveData.boxscore.teams.home.defense[position] = null
    return state
  }

  it('waits only for a pitcher: every other position may be empty', function () {
    expect(currentSetupError(game())).equals(undefined)
    const others = POSITIONS.filter(position => position !== 'P')
    expect(currentSetupError(without(...others))).equals(undefined)
    expect(currentSetupError(without('P'))).equals('Missing pitcher')
    expect(currentSetupError(without(...POSITIONS))).equals('Missing pitcher')
  })

  it('still asks for a batting order once a pitcher is there', function () {
    const state = without('SS')
    state.liveData.boxscore.teams.away.battingOrder = []
    expect(currentSetupError(state)).equals('No players in lineup')
  })

  it('finds an error charged to a stand-in by his position', function () {
    const start = game()
    const setup = setupOf(start)
    setup.sides.home.defense.SS = null
    const state = after(
      start,
      { type: 'lineup', kind: 'roster', setup },
      { type: 'gameFlow', kind: 'placeRunner', runner: 5, base: '3B' }
    )
    const charged = applyAction(state, {
      type: 'runnerMovement',
      runner: 5,
      to: 'home',
      reason: 'Throwing Error',
      error: 'SS'
    })
    expect(charged.problems).deep.equals([])
    expect(
      previousRunnerError(charged.state, 'Throwing Error', 'SS')
    ).not.equals(undefined)
    expect(
      previousRunnerError(charged.state, 'Throwing Error', F['2B'])
    ).equals(undefined)
  })
})

describe('who can field a ball', function () {
  it('is a player on defense, or a stand-in at a position nobody plays', function () {
    const defense = copyState(game().liveData.linescore.defense)
    expect(canField(defense, F.SS, POSITIONS)).equals(true)
    expect(canField(defense, 1, POSITIONS)).equals(false)
    expect(canField(defense, 'SS', POSITIONS)).equals(false)
    defense.SS = null
    expect(canField(defense, 'SS', POSITIONS)).equals(true)
    expect(canField(defense, F.SS, POSITIONS)).equals(false)
  })
  it('is a stand-in only at a position the game fields', function () {
    const defense = copyState(game().liveData.linescore.defense)
    expect(defense.SF).equals(undefined)
    expect(canField(defense, 'SF', POSITIONS)).equals(false)
    expect(canField(defense, 'SF', positionsFor({ fielders: 10 }))).equals(true)
    expect(canField(defense, 'EF', positionsFor({ fielders: 10 }))).equals(
      false
    )
    defense.SF = { id: F.SS, fullName: 'Short' }
    expect(canField(defense, 'SF', positionsFor({ fielders: 10 }))).equals(
      false
    )
  })
})
