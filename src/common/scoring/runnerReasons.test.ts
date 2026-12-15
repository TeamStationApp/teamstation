import { expect } from 'chai'
import { describe, it } from 'mocha'

import { ball, close, game, outs, TEAMS } from '../../test/scoringGames'
import { gumboViolations } from '../gumbo/validate'
import type { GumboPlay } from '../gumboPlay'
import {
  asRunnerReason,
  cleanAction,
  RULE_REASONS,
  RUNNER_REASONS,
  type ScoringAction,
  SPOKEN_RUNNER_REASONS
} from './actions'
import { applyAction } from './apply'
import { BASEBALL_GAME_RULES } from './gameRules'
import {
  foldCurrentPlay,
  foldPlay,
  replayPlays,
  type Segment,
  segmentAfter,
  storedRecordOf
} from './gumbo'
import { baseIds } from './lineup'
import { runnerReasons } from './rules'
import { copyState, type GameState, setupOf } from './state'

const FOUR = [
  'Left Base Early',
  'Look-Back Violation',
  'Pitch Out of Play',
  'Passed Commitment Line'
]

const context = {
  gamePk: 'g1',
  teams: TEAMS,
  setup: setupOf(game()),
  rules: BASEBALL_GAME_RULES
}

const walked: ScoringAction[] = [ball, ball, ball, ball, close]

/**
 * Scores the actions as a session does, folding each completed play with the
 * setup before its first action and the actions that made it.
 */
function score(actions: ScoringAction[]): {
  state: GameState
  plays: GumboPlay[]
  current: ReturnType<typeof foldCurrentPlay>
} {
  let state = game()
  let segment: Segment = { setupBefore: setupOf(state), actions: [] }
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

/** The stored entry of a runner who began the play's movement at `start`. */
function entryOf(
  play: GumboPlay,
  id: number,
  start: string
): { movement: Record<string, unknown>; details: Record<string, unknown> } {
  const entry = (play.runners ?? []).find(
    runner =>
      (runner.details?.runner as { id?: number } | undefined)?.id === id &&
      (runner.movement as { start?: unknown } | undefined)?.start === start
  )
  expect(entry, `runner ${id} from ${start}`).not.equals(undefined)
  return entry as unknown as {
    movement: Record<string, unknown>
    details: Record<string, unknown>
  }
}

describe('the rule reasons', function () {
  it('cleans each of the four and leaves them out of dictation', function () {
    expect(RULE_REASONS).deep.equals(FOUR)
    for (const reason of FOUR) {
      expect(RUNNER_REASONS).includes(reason)
      expect(asRunnerReason(reason)).equals(reason)
      expect(SPOKEN_RUNNER_REASONS).not.includes(reason)
    }
  })

  it('puts out a runner who left base early, stores him thrown out and replays him', function () {
    const leftEarly: ScoringAction = {
      type: 'runnerMovement',
      runner: 1,
      to: '1B',
      out: true,
      reason: 'Left Base Early'
    }
    expect(cleanAction(copyState(leftEarly))).deep.equals({
      action: leftEarly
    })

    // The leadoff man walks, and is called out off first before a pitch.
    const before = score(walked).state
    expect(baseIds(before)[0]).equals(1)
    const applied = applyAction(before, leftEarly)
    expect(applied.problems).deep.equals([])
    expect(baseIds(applied.state)[0]).equals(null)
    expect(outs(applied.state)).equals(outs(before) + 1)

    // The next batter walks, so the out is stored with his plate appearance.
    const scored = score([...walked, leftEarly, ...walked])
    expect(scored.plays).length(2)
    const stored = scored.plays[1]
    const out = entryOf(stored, 1, '1B')
    expect(out.movement.isOut).equals(true)
    expect(out.details.movementReason).equals('r_thrown_out')
    expect(storedRecordOf(stored)!.actions).deep.includes(leftEarly)
    expect(gumboViolations(stored)).deep.equals([])

    const replayed = replayPlays(
      { plays: scored.plays, currentPlay: scored.current },
      context
    )
    expect(replayed.problems).deep.equals([])
    expect(replayed.state).deep.equals(scored.state)
    const again = replayed.state.liveData.plays.allPlays[1].runners.find(
      runner => runner.details.runner.id === 1
    )!
    const first = scored.state.liveData.plays.allPlays[1].runners.find(
      runner => runner.details.runner.id === 1
    )!
    expect(again.movement.isOut).equals(true)
    expect(again.details.movementReason).equals('Left Base Early')
    expect(again.credits).deep.equals(first.credits)
  })

  it('stores the other rule outs as a runner thrown out', function () {
    for (const reason of [
      'Look-Back Violation',
      'Passed Commitment Line'
    ] as const) {
      const out: ScoringAction = {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true,
        reason
      }
      const stored = score([...walked, out, ...walked]).plays[1]
      expect(entryOf(stored, 1, '1B').details.movementReason, reason).equals(
        'r_thrown_out'
      )
      expect(storedRecordOf(stored)!.actions, reason).deep.includes(out)
    }
  })

  it('stores a runner sent up on a pitch out of play as an advance on the play', function () {
    const outOfPlay: ScoringAction = {
      type: 'runnerMovement',
      runner: 1,
      to: '2B',
      reason: 'Pitch Out of Play'
    }
    const scored = score([...walked, outOfPlay, ...walked])
    expect(scored.plays).length(2)
    const stored = scored.plays[1]
    const advance = entryOf(stored, 1, '1B')
    expect(advance.movement.isOut).equals(false)
    expect(advance.details.movementReason).equals('r_adv_play')
    expect(gumboViolations(stored)).deep.equals([])
  })

  it('offers baseball’s reasons for every move in a baseball game', function () {
    const reasons = (move: Parameters<typeof runnerReasons>[0]): string[] => [
      ...runnerReasons(move, BASEBALL_GAME_RULES)
    ]
    expect(reasons({ decision: 'safe', from: 1, to: 2 })).deep.equals([
      'Steal',
      'Wild Pitch',
      'Passed Ball',
      'Throwing Error',
      'Fielding Error',
      'Defensive Indifference',
      'Other'
    ])
    expect(reasons({ decision: 'out', from: 1, to: 2 })).deep.equals([
      'Caught Stealing',
      'Offensive Interference',
      'Out on Appeal',
      'Other'
    ])
    expect(reasons({ decision: 'out', from: 1, to: 1 })).deep.equals([
      'Picked Off',
      'Offensive Interference',
      'Out on Appeal',
      'Other'
    ])
    expect(
      reasons({ decision: 'out', from: 1, to: 1, caughtBall: true })
    ).deep.equals([
      'Did Not Tag Up',
      'Offensive Interference',
      'Out on Appeal',
      'Other'
    ])
  })
})
