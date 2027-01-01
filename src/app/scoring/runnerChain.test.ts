import { expect } from 'chai'
import { describe, it } from 'mocha'

import { currentDocumentOf, documentOf } from '../../common/scoring/document'
import { recordOf } from '../../common/scoring/gumbo'
import { scoreboardOfGame } from '../../common/scoring/scoreboardOf'
import { applyAction } from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { apart, DrawnField } from '../../test/drawnField'
import { completeMotions, singleCorrection } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { BASES } from '../field/fieldModel'
import { gameFixture } from './isUnscoredGame.test'
import {
  chainAhead,
  chainAllowed,
  chainBackError,
  chainDropError,
  commitChain
} from './runnerChain'
import {
  closePlay,
  initialScoringState,
  scoringReducer
} from './scoringMachine'
import { scoringFieldPlayers } from './scoringMotion'
import { baseIds, playerRef } from './scoringSelectors'
import {
  CORRECTION_WINDOW_MS,
  type ScoringEvent,
  type ScoringState
} from './scoringTypes'

/** Runners 2, 3 and 4 on the bases `mask` names (1st, 2nd, 3rd), after a ball. */
function onBases(mask: readonly number[], outs = 0): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture))
  const offense = state.session.liveData.linescore.offense
  const keys = ['first', 'second', 'third'] as const
  for (const base of mask)
    offense[keys[base - 1]] = playerRef(state.session, base + 1)
  state.session.liveData.linescore.outs = outs
  return scoringReducer(state, { type: 'PITCH', kind: 'ball' })
}
function run(state: ScoringState, ...events: ScoringEvent[]): ScoringState {
  for (const event of events) state = scoringReducer(state, event)
  return state
}
function drop(
  state: ScoringState,
  id: number,
  to: number,
  decision: 'safe' | 'out'
): ScoringState {
  return scoringReducer(state, {
    type: 'RUNNER_DROP',
    id,
    to,
    decision,
    generation: state.generation
  })
}
function decide(
  state: ScoringState,
  id: number,
  decision: 'safe' | 'out' | 'back'
): ScoringState {
  return scoringReducer(state, {
    type: 'CHAIN_DECIDE',
    id,
    decision,
    generation: state.generation
  })
}
/** The Caught Stealing steps after Out: catcher to the fielder at the base. */
function caughtStealing(state: ScoringState, to: number): ScoringState {
  return completeMotions(walkingOff(state, to))
}
/** The same, the runner put out still on his walk to the dugout. */
function walkingOff(state: ScoringState, to: number): ScoringState {
  state = run(state, { type: 'RUNNER_REASON', reason: 'Caught Stealing' })
  state = run(state, {
    type: 'THROWER',
    id: state.session.liveData.linescore.defense.C!.id,
    point: { x: 0, z: 2 },
    generation: state.generation
  })
  const receiver =
    state.session.liveData.linescore.defense[
      (['1B', '2B', '3B', 'C'] as const)[(to - 1) % 4]
    ]!.id
  state = run(state, {
    type: 'DEFENDER',
    id: receiver,
    point: { x: 0, z: -38 },
    generation: state.generation
  })
  state = finishThrow(state)
  return finishThrow(
    run(state, { type: 'DEFENDER', generation: state.generation })
  )
}
function finishThrow(state: ScoringState): ScoringState {
  const sequence = state.presentation
  return sequence?.kind === 'throw'
    ? run(state, {
        type: 'PRESENTATION_DONE',
        id: sequence.id,
        stage: sequence.stage,
        generation: sequence.generation
      })
    : state
}
function steal(state: ScoringState): ScoringState {
  return completeMotions(run(state, { type: 'RUNNER_REASON', reason: 'Steal' }))
}
function charge(state: ScoringState, position: 'SS' | '3B'): ScoringState {
  return completeMotions(
    run(
      state,
      { type: 'RUNNER_REASON', reason: 'Throwing Error' },
      {
        type: 'RUNNER_ERROR',
        id: state.session.liveData.linescore.defense[position]!.id,
        generation: state.generation
      }
    )
  )
}
/** Add the deciding pitch while a runner's missed-pitch reason is open. */
function terminalMiss(
  state: ScoringState,
  pitch: 'ball' | 'swing'
): ScoringState {
  return completeMotions(
    pitch === 'ball'
      ? run(
          state,
          { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
          { type: 'RUNNER_PITCH', addBall: true }
        )
      : run(
          state,
          { type: 'RUNNER_REASON', reason: 'Passed Ball' },
          { type: 'RUNNER_PITCH_NEW' },
          { type: 'RUNNER_PITCH_KIND', kind: 'swing' }
        )
  )
}
const bases = (state: ScoringState): Array<number | null> =>
  baseIds(state.session)
const outs = (state: ScoringState): number =>
  state.session.liveData.linescore.outs

/** Compare what was saved to what a fresh reader rebuilds from JSON actions. */
function expectSavedReplay(before: ScoringState, after: ScoringState): void {
  let replay = before.session
  const stamp = {
    setupBefore: setupOf(replay),
    actions: after.log.slice(before.log.length)
  }
  const plays = after.session.liveData.plays
  const completed = plays.allPlays.at(-1)
  const document =
    completed == null
      ? currentDocumentOf(after.session, plays.currentPlay, stamp)
      : documentOf(after.session, completed, stamp)
  const record = recordOf(
    JSON.parse(JSON.stringify(document)),
    after.session.gameData.teams
  )!
  for (const action of record.actions) {
    const applied = applyAction(replay, action, { replay: true })
    expect(applied.problems).deep.equals([])
    replay = applied.state
  }
  expect(
    JSON.parse(JSON.stringify(replay.liveData.plays.allPlays))
  ).deep.equals(
    JSON.parse(JSON.stringify(after.session.liveData.plays.allPlays))
  )
  expect(
    JSON.parse(JSON.stringify(replay.liveData.plays.currentPlay))
  ).deep.equals(
    JSON.parse(JSON.stringify(after.session.liveData.plays.currentPlay))
  )
  expect(scoreboardOfGame(replay)).deep.equals(scoreboardOfGame(after.session))
}

/** The persisted event sequence and the indexes attached to its runner rows. */
interface SavedScorebook {
  events: Array<{
    details: { eventType?: string; description: string; awayScore?: number }
    count: { balls: number; strikes: number; outs: number }
  }>
  runners: Array<{ details: { eventType: string; playIndex: number } }>
}
function scorebook(state: ScoringState, completed = false): SavedScorebook {
  const plays = state.session.liveData.plays
  const stamp = { setupBefore: setupOf(state.session), actions: state.log }
  const doc = completed
    ? documentOf(state.session, plays.allPlays.at(-1)!, stamp)
    : currentDocumentOf(state.session, plays.currentPlay, stamp)
  return {
    events: doc.playEvents as SavedScorebook['events'],
    runners: doc.runners as SavedScorebook['runners']
  }
}

describe('runner chain', function () {
  it('lists the runners on the consecutive occupied bases ahead (U3)', function () {
    const masks: Array<[number[], number, number[]]> = [
      [[], 1, []],
      [[1], 1, []],
      [[1, 2], 1, [3]],
      [[1, 3], 1, []],
      [[2, 3], 2, [4]],
      [[1, 2, 3], 1, [3, 4]],
      [[1, 2, 3], 2, [4]],
      [[1, 2, 3], 3, []],
      [[2], 1, [3]],
      [[3], 2, [4]],
      [[2, 3], 1, [3, 4]]
    ]
    for (const [mask, from, ids] of masks) {
      const state = onBases(mask)
      const pushed = chainAhead(state.session, from)
      expect(pushed.map(runner => runner.playerId)).deep.equals(ids)
      for (const runner of pushed) expect(runner.to).equals(runner.from + 1)
    }
    expect(chainAhead(onBases([1, 2]).session, 0)).deep.equals([])
  })

  it('clears a base the chain empties and refuses everything else (U3)', function () {
    const state = onBases([1, 2])
    expect(chainDropError(state, 2, 2)).equals(undefined)
    // The tap path keeps the library's answer.
    expect(chainDropError({ ...state, phase: 'runnerReason' }, 2, 2)).match(
      /occupied/
    )
    // No pass: the drag still covers one base.
    expect(chainDropError(state, 2, 3)).match(/pass/)
    // A non-chain occupied base: runner on 1st and 3rd, 2nd to 3rd is not his.
    const corners = onBases([1, 3])
    expect(chainDropError(corners, 2, 2)).equals(undefined)
    const second = onBases([2, 3])
    expect(chainDropError(second, 3, 3)).equals(undefined)
    expect(chainDropError(second, 3, 4)).match(/pass/)
    expect(chainAllowed(state)).equals(true)
    expect(chainAllowed({ ...state, phase: 'resolveBatter' })).equals(false)
    expect(chainAllowed({ ...state, phase: 'fieldersChoice' })).equals(false)
    expect(chainAllowed({ ...state, phase: 'homeDecision' })).equals(false)
    expect(chainAllowed({ ...state, phase: 'correctionWindow' })).equals(true)
    expect(
      chainDropError(
        {
          ...state,
          runnerChain: {
            dragged: { playerId: 2, from: 1, to: 2 },
            pushed: [{ playerId: 3, from: 2, to: 3, decision: 'back' }]
          }
        },
        2,
        2
      )
    ).match(/occupied/)
    // A runner outside the open chain answers as the library does.
    expect(
      chainDropError(
        {
          ...state,
          runnerChain: {
            dragged: { playerId: 9, from: 1, to: 2 },
            pushed: [{ playerId: 3, from: 2, to: 3 }]
          }
        },
        2,
        2
      )
    ).match(/occupied/)
  })

  it('allows Back only once the runner behind is out (U3)', function () {
    const chain = (
      dragged: 'safe' | 'out' | 'back' | undefined,
      third?: 'safe' | 'out' | 'back'
    ): Pick<ScoringState, 'runnerChain'> => ({
      runnerChain: {
        dragged: { playerId: 2, from: 1, to: 2, decision: dragged },
        pushed: [
          { playerId: 3, from: 2, to: 3, decision: third },
          { playerId: 4, from: 3, to: 4 }
        ]
      }
    })
    expect(chainBackError(chain(undefined), 3)).match(/behind/)
    expect(chainBackError(chain('safe'), 3)).match(/behind/)
    expect(chainBackError(chain('out'), 3)).equals(undefined)
    expect(chainBackError(chain('out'), 4)).match(/behind/)
    expect(chainBackError(chain('out', 'safe'), 4)).match(/behind/)
    expect(chainBackError(chain('out', 'back'), 4)).match(/behind/)
    expect(chainBackError(chain('out', 'out'), 4)).equals(undefined)
    // Nobody headed to his base: a ground chain of only 3rd to home.
    expect(
      chainBackError(
        {
          runnerChain: {
            pushed: [
              { playerId: 2, from: 1, to: 2, decision: 'out' },
              { playerId: 4, from: 3, to: 4 }
            ]
          }
        },
        4
      )
    ).equals(undefined)
    expect(chainBackError({}, 4)).match(/unavailable/)
    // Nothing to commit without a chain.
    const state = onBases([1])
    commitChain(state)
    expect(bases(state)).deep.equals([2, null, null])
  })

  it('double steal: both safe, lead first, back to ready (U4)', function () {
    const before = onBases([1, 2])
    let state = drop(before, 2, 2, 'safe')
    expect(state.phase).equals('runnerReason')
    expect(state.runnerChain?.pushed.map(r => r.playerId)).deep.equals([3])
    state = steal(state)
    expect(state.phase).equals('chainDecision')
    expect(state.log).deep.equals(before.log)
    expect(bases(state)).deep.equals([2, 3, null])
    expect(state.past).has.length(before.past.length + 1)
    state = decide(state, 3, 'safe')
    expect(state.phase).equals('runnerReason')
    state = steal(state)
    expect(state.phase).equals('ready')
    expect(state.runnerChain).equals(undefined)
    expect(bases(state)).deep.equals([null, 2, 3])
    const moves = state.log.slice(before.log.length)
    expect(
      moves.map(action => (action as { runner?: number }).runner)
    ).deep.equals([3, 2])
    // Undo: the pop-up is back, then the drag is gone.
    const once = scoringReducer(state, { type: 'UNDO' })
    expect(once.phase).equals('chainDecision')
    expect(once.runnerChain?.pushed[0].decision).equals(undefined)
    expect(once.log).deep.equals(before.log)
    const twice = scoringReducer(once, { type: 'UNDO' })
    expect(twice.phase).equals('ready')
    expect(twice.runnerChain).equals(undefined)
    expect(bases(twice)).deep.equals([2, 3, null])
    expect(twice.log).deep.equals(before.log)
  })

  it('cancels the drag and a pushed runner’s reason with nothing logged (U4)', function () {
    const before = onBases([1, 2])
    const draft = drop(before, 2, 2, 'safe')
    const cancelled = scoringReducer(draft, { type: 'RUNNER_CANCEL' })
    expect(cancelled.phase).equals('ready')
    expect(cancelled.runnerChain).equals(undefined)
    let state = steal(drop(cancelled, 2, 2, 'safe'))
    const pops = state
    state = decide(state, 3, 'out')
    expect(state.phase).equals('runnerReason')
    state = scoringReducer(state, { type: 'RUNNER_CANCEL' })
    expect(state.phase).equals('chainDecision')
    expect(state.log).deep.equals(before.log)
    expect(state.runnerChain).deep.equals(pops.runnerChain)
    expect(state.past).deep.equals(pops.past)
    // Undo inside a pushed runner's steps cancels them too.
    state = scoringReducer(decide(state, 3, 'out'), { type: 'UNDO' })
    expect(state.phase).equals('chainDecision')
    // Back is refused while the runner behind is safe, and stale taps are ignored.
    expect(decide(state, 3, 'back')).equals(state)
    expect(
      scoringReducer(state, {
        type: 'CHAIN_DECIDE',
        id: 3,
        decision: 'safe',
        generation: state.generation - 1
      })
    ).equals(state)
    expect(decide(state, 4, 'safe')).equals(state)
    expect(decide(before, 3, 'safe')).equals(before)
    // Pitches and other drags wait for the pop-ups.
    expect(scoringReducer(state, { type: 'PITCH', kind: 'ball' })).equals(state)
    expect(drop(state, 3, 3, 'safe')).equals(state)
  })

  it('dragged runner out, pushed runner back: one out, runner still on 2nd (U4)', function () {
    const before = onBases([1, 2])
    let state = caughtStealing(drop(before, 2, 2, 'out'), 2)
    expect(state.phase).equals('chainDecision')
    expect(outs(state)).equals(0)
    expect(chainBackError(state, 3)).equals(undefined)
    state = decide(state, 3, 'back')
    state = completeMotions(state)
    expect(state.phase).equals('ready')
    expect(bases(state)).deep.equals([null, 3, null])
    expect(outs(state)).equals(1)
  })

  it('bases loaded: dragged out, 2nd pushed out, 3rd pushed back (U4)', function () {
    const before = onBases([1, 2, 3])
    let state = caughtStealing(drop(before, 2, 2, 'out'), 2)
    expect(state.runnerChain?.pushed.map(r => r.playerId)).deep.equals([3, 4])
    expect(chainBackError(state, 4)).match(/behind/)
    state = decide(state, 3, 'out')
    expect(state.phase).equals('runnerReason')
    state = caughtStealing(state, 3)
    expect(state.phase).equals('chainDecision')
    expect(chainBackError(state, 4)).equals(undefined)
    state = completeMotions(decide(state, 4, 'back'))
    expect(bases(state)).deep.equals([null, null, 4])
    expect(outs(state)).equals(2)
    expect(state.session.liveData.linescore.teams.away.runs ?? 0).equals(0)
  })

  it('answers in any order give the same game (U4)', function () {
    const before = onBases([1, 2, 3])
    const start = steal(drop(before, 2, 2, 'safe'))
    const leadFirst = steal(decide(steal(decide(start, 4, 'safe')), 3, 'safe'))
    const leadLast = steal(decide(steal(decide(start, 3, 'safe')), 4, 'safe'))
    expect(completeMotions(leadFirst).session.liveData.linescore).deep.equals(
      completeMotions(leadLast).session.liveData.linescore
    )
    expect(bases(completeMotions(leadFirst))).deep.equals([null, 2, 3])
    expect(leadFirst.log.slice(before.log.length)).deep.equals(
      leadLast.log.slice(before.log.length)
    )
  })

  it('the third out ends the chain at once (U4)', function () {
    // Two outs, runners on 1st and 2nd, dragged runner Caught Stealing.
    let state = caughtStealing(drop(onBases([1, 2], 2), 2, 2, 'out'), 2)
    expect(state.runnerChain).equals(undefined)
    expect(state.phase).not.equals('chainDecision')
    expect(state.session.liveData.linescore.isTopInning).equals(false)
    // One out, bases loaded: dragged out, then the runner pushed to 3rd out.
    state = caughtStealing(drop(onBases([1, 2, 3], 1), 2, 2, 'out'), 2)
    expect(state.phase).equals('chainDecision')
    state = caughtStealing(decide(state, 3, 'out'), 3)
    expect(state.runnerChain).equals(undefined)
    expect(state.phase).not.equals('chainDecision')
    expect(state.session.liveData.linescore.isTopInning).equals(false)
  })

  for (const presentationEnabled of [false, true])
    it(`stops at the lead runner's third out, presentations ${presentationEnabled}`, function () {
      const state = { ...onBases([1, 2], 2), presentationEnabled }
      const waiting = steal(drop(state, 2, 2, 'safe'))
      const done = caughtStealing(decide(waiting, 3, 'out'), 3)
      expect(done.runnerChain).equals(undefined)
      expect(done.session.liveData.linescore.isTopInning).equals(false)
      expect(bases(done)).deep.equals([null, null, null])
      expect(
        done.log
          .slice(state.log.length)
          .filter(a => a.type === 'runnerMovement')
      )
        .to.have.length(1)
        .and.have.nested.property('[0].runner', 3)
    })

  it('settles all chain advances awarded by ball four, in either answer order', function () {
    for (const awardOnDragged of [true, false]) {
      let state = run(
        onBases([1, 2]),
        { type: 'PITCH', kind: 'ball' },
        { type: 'PITCH', kind: 'ball' }
      )
      state = drop(state, 2, 2, 'safe')
      if (!awardOnDragged) state = decide(steal(state), 3, 'safe')
      state = completeMotions(
        run(
          state,
          { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
          { type: 'RUNNER_PITCH', addBall: true }
        )
      )
      expect(state.runnerChain).equals(undefined)
      expect(state.phase).not.equals('chainDecision')
      expect(bases(state)).deep.equals([1, 2, 3])
      expect(state.log.filter(a => a.type === 'runnerMovement')).length(0)
    }
  })

  it('keeps an answered caught stealing before a later fourth ball', function () {
    const before = run(
      onBases([1, 2]),
      { type: 'PITCH', kind: 'ball' },
      { type: 'PITCH', kind: 'ball' }
    )
    const waiting = caughtStealing(drop(before, 2, 2, 'out'), 2)
    const done = completeMotions(
      run(
        decide(waiting, 3, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    expect(done.runnerChain).equals(undefined)
    expect(outs(done)).equals(1)
    expect(bases(done)).deep.equals([1, null, 3])
    expect(
      done.log.slice(before.log.length).map(a => a.type)
    ).to.include.ordered.members(['runnerMovement', 'pitch', 'runnerMovement'])
    expect(
      done.session.liveData.plays.allPlays
        .at(-1)!
        .runners.map(r => r.details.movementReason)
    ).includes('Caught Stealing')
    expectSavedReplay(before, done)
  })

  it('keeps the pushed runner’s between-pitch reason on an unforced walk advance', function () {
    const before = run(
      onBases([2, 3]),
      { type: 'PITCH', kind: 'ball' },
      { type: 'PITCH', kind: 'ball' }
    )
    const waiting = completeMotions(
      run(
        drop(before, 3, 3, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Passed Ball' },
        { type: 'RUNNER_PITCH_NEW' },
        { type: 'RUNNER_PITCH_KIND', kind: 'ball' }
      )
    )
    const reason = decide(waiting, 4, 'safe')
    expect(reason.phase).equals('runnerReason')
    const done = completeMotions(
      run(
        reason,
        { type: 'RUNNER_REASON', reason: 'Passed Ball' },
        { type: 'RUNNER_PITCH', addBall: false }
      )
    )
    const play = done.session.liveData.plays.allPlays.at(-1)!
    const runHome = play.runners.find(r => r.details.runner.id === 4)!
    expect(runHome.details).includes({
      movementReason: 'Passed Ball',
      rbi: false
    })
    expect(play.result.rbi).equals(0)
    expect(play.playEvents[runHome.details.playIndex!].details.code).equals(
      'passed_ball'
    )
    const saved = scorebook(done, true)
    expect(saved.events.map(e => e.details.eventType ?? 'pitch')).deep.equals([
      'pitch',
      'pitch',
      'pitch',
      'pitch',
      'passed_ball'
    ])
    expect(
      saved.runners
        .filter(r => r.details.eventType === 'passed_ball')
        .map(r => r.details.playIndex)
    ).deep.equals([4, 4])
    const other = completeMotions(
      run(reason, { type: 'RUNNER_REASON', reason: 'Other' })
    )
    expect(other.session.liveData.plays.allPlays.at(-1)!.result.rbi).equals(0)
    expectSavedReplay(before, done)
  })

  for (const lastPitch of ['ball', 'swing'] as const)
    it(`keeps an earlier wild-pitch run when a later ${lastPitch} ends the at-bat`, function () {
      const before = run(
        onBases([1, 2, 3], 2),
        ...Array<ScoringEvent>(2).fill({
          type: 'PITCH',
          kind: lastPitch === 'ball' ? 'ball' : 'called'
        })
      )
      const first = steal(drop(before, 2, 2, 'safe'))
      const lead = completeMotions(
        run(
          decide(first, 4, 'safe'),
          { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
          { type: 'RUNNER_PITCH', addBall: false }
        )
      )
      const done = completeMotions(
        run(
          decide(lead, 3, 'safe'),
          { type: 'RUNNER_REASON', reason: 'Passed Ball' },
          { type: 'RUNNER_PITCH_NEW' },
          { type: 'RUNNER_PITCH_KIND', kind: lastPitch }
        )
      )
      expect(done.session.liveData.linescore.teams.away.runs).equals(1)
      const play = done.session.liveData.plays.allPlays.at(-1)!
      expect(play.result.rbi).equals(0)
      const scorer = play.runners.find(r => r.details.runner.id === 4)!
      expect(scorer.details).includes({
        movementReason: 'Wild Pitch',
        rbi: false
      })
      const saved = scorebook(done, true)
      expect(saved.events.map(e => e.details.eventType ?? 'pitch')).deep.equals(
        ['pitch', 'pitch', 'pitch', 'wild_pitch', 'pitch']
      )
      expect(
        saved.runners.find(r => r.details.eventType === 'wild_pitch')?.details
          .playIndex
      ).equals(3)
      expectSavedReplay(before, done)
    })

  it('exports a pre-walk error at its own event with the fielding credit', function () {
    const before = run(
      onBases([2, 3]),
      { type: 'PITCH', kind: 'ball' },
      { type: 'PITCH', kind: 'ball' }
    )
    const waiting = charge(drop(before, 3, 3, 'safe'), 'SS')
    const done = completeMotions(
      run(
        decide(waiting, 4, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    expect(done.session.liveData.linescore.teams.home.errors).equals(1)
    const saved = scorebook(done, true)
    expect(
      saved.events.map(e => [e.details.eventType ?? 'pitch', e.count.balls])
    ).deep.equals([
      ['pitch', 1],
      ['pitch', 2],
      ['pitch', 3],
      ['error', 3],
      ['pitch', 4],
      ['wild_pitch', 4]
    ])
    expect(
      saved.runners.find(r => r.details.eventType === 'error')?.details
        .playIndex
    ).equals(3)
    expectSavedReplay(before, done)
  })

  for (const lastPitch of ['ball', 'swing'] as const)
    for (const reason of ['Steal', 'Other', 'Caught Stealing'] as const)
      it(`files ${reason} independently of a terminal ${lastPitch}`, function () {
        const walk = lastPitch === 'ball'
        const before = run(
          onBases([2, 3]),
          { type: 'PITCH', kind: walk ? 'ball' : 'called' },
          { type: 'PITCH', kind: walk ? 'ball' : 'called' }
        )
        const waiting = terminalMiss(drop(before, 3, 3, 'safe'), lastPitch)
        const caught = reason === 'Caught Stealing'
        const done = closePlay(
          caught
            ? caughtStealing(decide(waiting, 4, 'out'), 4)
            : completeMotions(
                run(decide(waiting, 4, 'safe'), {
                  type: 'RUNNER_REASON',
                  reason
                })
              )
        )
        const play = done.session.liveData.plays.allPlays.at(-1)!
        expect(play.result).includes({
          eventType: walk ? 'walk' : 'strikeout',
          rbi: 0
        })
        expect(
          play.runners.find(r => r.details.runner.id === 4)!.details
        ).includes({
          movementReason: reason,
          rbi: false
        })
        expect(scoreboardOfGame(done.session)).includes({
          awayScore: caught ? 0 : 1,
          outs: Number(!walk) + Number(caught),
          base1: walk,
          base2: false,
          base3: true
        })
        const saved = scorebook(done, true)
        const type = {
          Steal: 'stolen_base_home',
          Other: 'other_advance',
          'Caught Stealing': 'caught_stealing_home'
        }[reason]
        const missedPitch = walk ? 'wild_pitch' : 'passed_ball'
        expect(
          saved.events.slice(4).map(e => e.details.eventType)
        ).to.have.members([type, missedPitch])
        expect(
          saved.events.find(e => e.details.eventType === missedPitch)!.count
            .outs
        ).equals(Number(!walk) + Number(caught))
        for (const eventType of [type, missedPitch]) {
          const row = saved.runners.find(
            r => r.details.eventType === eventType
          )!
          expect(saved.events[row.details.playIndex].details.eventType).equals(
            eventType
          )
        }
        expect(
          saved.events.find(e => e.details.eventType === type)!.details
            .awayScore
        ).equals(caught ? 0 : 1)
        expectSavedReplay(before, done)
      })

  it('records the batter out before both runners advance on passed strike three', function () {
    const before = run(
      onBases([2, 3]),
      { type: 'PITCH', kind: 'called' },
      { type: 'PITCH', kind: 'called' }
    )
    const waiting = terminalMiss(drop(before, 3, 3, 'safe'), 'swing')
    const done = closePlay(
      completeMotions(
        run(
          decide(waiting, 4, 'safe'),
          { type: 'RUNNER_REASON', reason: 'Passed Ball' },
          { type: 'RUNNER_PITCH', addBall: false }
        )
      )
    )
    const saved = scorebook(done, true)
    expect(
      saved.events
        .filter(e => e.details.eventType === 'passed_ball')
        .map(e => e.count)
    ).deep.equals([{ balls: 1, strikes: 3, outs: 1 }])
    expectSavedReplay(before, done)
  })

  for (const reuse of [true, false]) {
    it(`records ${reuse ? 'one shared error' : 'two separate errors'} after a passed third strike`, function () {
      const before = run(
        onBases([1, 2, 3]),
        { type: 'PITCH', kind: 'called' },
        { type: 'PITCH', kind: 'called' }
      )
      const waiting = terminalMiss(drop(before, 2, 2, 'safe'), 'swing')
      const middle = charge(decide(waiting, 3, 'safe'), 'SS')
      const lead = charge(decide(middle, 4, 'safe'), 'SS')
      expect(lead.phase).equals('runnerErrorReuse')
      const done = closePlay(
        completeMotions(run(lead, { type: 'RUNNER_ERROR_REUSE', reuse }))
      )
      expect(done.runnerChain).equals(undefined)
      const play = done.session.liveData.plays.allPlays.at(-1)!
      expect(play.result).includes({ eventType: 'strikeout', rbi: 0 })
      expect(done.session.liveData.linescore.teams.home.errors).equals(
        reuse ? 1 : 2
      )
      expect(scoreboardOfGame(done.session)).includes({
        awayScore: 1,
        outs: 1,
        base1: false,
        base2: true,
        base3: true
      })
      const saved = scorebook(done, true)
      const errorEvents = saved.events.filter(
        e => e.details.eventType === 'error'
      )
      expect(errorEvents).length(reuse ? 1 : 2)
      const rows = saved.runners.filter(r => r.details.eventType === 'error')
      expect(rows).length(2)
      expect(new Set(rows.map(r => r.details.playIndex)).size).equals(
        errorEvents.length
      )
      for (const row of rows)
        expect(saved.events[row.details.playIndex].details.eventType).equals(
          'error'
        )
      expectSavedReplay(before, done)
    })
  }

  it('files both steals at the previous count while moving the lead runners first', function () {
    const before = onBases([1, 2, 3])
    const first = steal(drop(before, 2, 2, 'safe'))
    const third = steal(decide(first, 4, 'safe'))
    const done = completeMotions(
      run(
        decide(third, 3, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    expect(bases(done)).deep.equals([null, 2, 3])
    const saved = scorebook(done)
    expect(
      saved.events.map(e => [e.details.eventType ?? 'pitch', e.count.balls])
    ).deep.equals([
      ['pitch', 1],
      ['stolen_base_2b', 1],
      ['stolen_base_home', 1],
      ['pitch', 2],
      ['wild_pitch', 2]
    ])
    expect(saved.runners.map(r => r.details.playIndex)).deep.equals([2, 4, 1])
    expectSavedReplay(before, done)
  })

  it('reuses the later charge when its movement row precedes the earlier charge', function () {
    const before = onBases([1, 2, 3])
    const first = charge(drop(before, 2, 2, 'safe'), 'SS')
    const middle = completeMotions(
      run(
        decide(first, 3, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    const third = charge(decide(middle, 4, 'safe'), '3B')
    const next = charge(drop(third, 3, 4, 'safe'), '3B')
    expect(next.phase).equals('runnerErrorReuse')
    const done = completeMotions(
      run(next, { type: 'RUNNER_ERROR_REUSE', reuse: true })
    )
    const rows = done.session.liveData.plays.currentPlay!.runners
    expect(rows.at(-1)!.details.playIndex).equals(rows[0].details.playIndex)
    expect(done.session.liveData.linescore.teams.home.errors).equals(2)
    expectSavedReplay(before, done)
  })

  it('marks an earlier error shared across an intervening third-base charge', function () {
    const before = onBases([1, 2, 3])
    const first = charge(drop(before, 2, 2, 'safe'), 'SS')
    const lead = completeMotions(
      run(charge(decide(first, 4, 'safe'), 'SS'), {
        type: 'RUNNER_ERROR_REUSE',
        reuse: true
      })
    )
    const done = charge(decide(lead, 3, 'safe'), '3B')
    expect(done.log.at(-1)).includes({
      type: 'runnerMovement',
      errorEvent: 1,
      earlierError: true
    })
    expect(done.session.liveData.linescore.teams.home.errors).equals(2)
    expectSavedReplay(before, done)
  })

  it('discards the entire chain when strike three ends the inning', function () {
    let state = run(
      onBases([1, 2], 2),
      { type: 'PITCH', kind: 'called' },
      { type: 'PITCH', kind: 'called' }
    )
    state = decide(steal(drop(state, 2, 2, 'safe')), 3, 'safe')
    state = completeMotions(
      run(
        state,
        { type: 'RUNNER_REASON', reason: 'Passed Ball' },
        { type: 'RUNNER_PITCH_NEW' },
        { type: 'RUNNER_PITCH_KIND', kind: 'swing' }
      )
    )
    expect(state.runnerChain).equals(undefined)
    expect(state.phase).not.equals('chainDecision')
    expect(state.log.filter(a => a.type === 'runnerMovement')).length(0)
    expect(state.session.liveData.linescore.isTopInning).equals(false)
  })

  for (const reason of ['Throwing Error', 'Fielding Error'] as const)
    for (const reuse of [true, false])
      it(`records the ${reason} as ${reuse ? 'one error' : 'two errors'} in lead-first order`, function () {
        const before = onBases([1, 2])
        const defender = before.session.liveData.linescore.defense.SS!.id
        const error = (state: ScoringState): ScoringState =>
          completeMotions(
            run(
              state,
              { type: 'RUNNER_REASON', reason },
              {
                type: 'RUNNER_ERROR',
                id: defender,
                generation: state.generation
              }
            )
          )
        const waiting = error(drop(before, 2, 2, 'safe'))
        const asked = error(decide(waiting, 3, 'safe'))
        expect(asked.phase).equals('runnerErrorReuse')
        const done = completeMotions(
          run(asked, { type: 'RUNNER_ERROR_REUSE', reuse })
        )
        expect(done.session.liveData.linescore.teams.home.errors).equals(
          reuse ? 1 : 2
        )
        const play = done.session.liveData.plays.currentPlay!
        expect(play.runners.map(r => r.details.runner.id)).deep.equals([3, 2])
        expect(play.runners[0].credits).length(1)
        expect(play.runners[1].credits).length(reuse ? 0 : 1)
        expect(
          play.runners[0].details.playIndex ===
            play.runners[1].details.playIndex
        ).equals(reuse)
        expectSavedReplay(before, done)
      })

  for (const reuse of [true, false]) {
    it(`keeps a ${reuse ? 'reused' : 'fresh'} throwing error before the next chain pitch`, function () {
      const before = onBases([1, 2, 3])
      const defender = before.session.liveData.linescore.defense.SS!.id
      const error = (state: ScoringState): ScoringState =>
        completeMotions(
          run(
            state,
            { type: 'RUNNER_REASON', reason: 'Throwing Error' },
            { type: 'RUNNER_ERROR', id: defender, generation: state.generation }
          )
        )
      const scored = error(drop(before, 4, 4, 'safe'))
      const asked = error(drop(scored, 2, 2, 'safe'))
      expect(asked.phase).equals('runnerErrorReuse')
      const waiting = completeMotions(
        run(asked, { type: 'RUNNER_ERROR_REUSE', reuse })
      )
      const done = completeMotions(
        run(
          decide(waiting, 3, 'safe'),
          { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
          { type: 'RUNNER_PITCH', addBall: true }
        )
      )
      expect(done.phase).equals('ready')
      const play = done.session.liveData.plays.currentPlay!
      const errors = play.playEvents.filter(
        event => event.details.description === 'Throwing Error'
      )
      const pitch = play.playEvents.findLast(event => event.isPitch)!
      expect(errors.map(event => event.index)).deep.equals(reuse ? [1] : [1, 2])
      expect(errors.at(-1)!.index).lessThan(pitch.index)
      expect(play.source.teamstation.chainErrors).equals(undefined)
      expect(play.runners.map(r => r.details.runner.id)).deep.equals([4, 3, 2])
      expect(play.runners.at(-1)!.details.playIndex).equals(
        errors.at(-1)!.index
      )
      expect(play.runners.flatMap(r => r.credits)).length(reuse ? 1 : 2)
      expect(done.session.liveData.linescore.teams.home.errors).equals(
        reuse ? 1 : 2
      )
      expectSavedReplay(before, done)
      expect(error(drop(done, 3, 4, 'safe')).phase).equals('ready')
    })
  }

  it('keeps two runners on one pre-pitch charge even though the lead moves first', function () {
    const before = onBases([1, 2, 3])
    const defender = before.session.liveData.linescore.defense.SS!.id
    const error = (state: ScoringState): ScoringState =>
      completeMotions(
        run(
          state,
          { type: 'RUNNER_REASON', reason: 'Fielding Error' },
          { type: 'RUNNER_ERROR', id: defender, generation: state.generation }
        )
      )
    const first = error(drop(before, 2, 2, 'safe'))
    const second = completeMotions(
      run(error(decide(first, 3, 'safe')), {
        type: 'RUNNER_ERROR_REUSE',
        reuse: true
      })
    )
    const done = completeMotions(
      run(
        decide(second, 4, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    const play = done.session.liveData.plays.currentPlay!
    expect(done.phase).equals('ready')
    expect(play.runners.map(r => r.details.runner.id)).deep.equals([4, 3, 2])
    const [lead, trail] = play.runners.slice(1)
    expect(lead.details.playIndex).equals(trail.details.playIndex)
    expect(lead.credits).length(1)
    expect(trail.credits).length(0)
    const event = play.playEvents[lead.details.playIndex!]
    expect(event.details.runnerEntry).equals(1)
    expect(event.player.id).equals(3)
    expect(done.session.liveData.linescore.teams.home.errors).equals(1)
    expect(
      scorebook(done)
        .events.filter(e => e.details.eventType != null)
        .map(e => [e.details.eventType, e.details.awayScore])
    ).deep.equals([
      ['error', 0],
      ['wild_pitch', 1]
    ])
    expectSavedReplay(before, done)
  })

  it('files the pitches without a provisional error when the scorer ends an unfinished chain', function () {
    const before = onBases([1, 2, 3])
    const first = completeMotions(
      run(
        drop(before, 2, 2, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Throwing Error' },
        {
          type: 'RUNNER_ERROR',
          id: before.session.liveData.linescore.defense.SS!.id,
          generation: before.generation
        }
      )
    )
    const open = completeMotions(
      run(
        decide(first, 3, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    expect(open.phase).equals('chainDecision')
    expect(scorebook(open).events.map(e => e.details.description)).deep.equals([
      'Ball',
      'Ball'
    ])
    const ended = run(open, { type: 'END_GAME' })
    const play = ended.session.liveData.plays.allPlays.at(-1)!
    expect(play.playEvents.map(e => [e.index, e.details.code])).deep.equals([
      [0, 'B'],
      [1, 'B']
    ])
    expect(play.source.teamstation.chainErrors).equals(undefined)
    expect(play.runners).deep.equals([])
    expect(ended.session.liveData.linescore.teams.home.errors).equals(0)
    expectSavedReplay(before, ended)
  })

  for (const reserveAgain of [false, true])
    it(`starts a fresh error after reopening an unfinished charge, another reservation ${reserveAgain}`, function () {
      const before = onBases([1, 2, 3])
      const error = (state: ScoringState): ScoringState =>
        completeMotions(
          run(
            drop(state, 2, 2, 'safe'),
            { type: 'RUNNER_REASON', reason: 'Throwing Error' },
            {
              type: 'RUNNER_ERROR',
              id: state.session.liveData.linescore.defense.SS!.id,
              generation: state.generation
            }
          )
        )
      const missed = (state: ScoringState, add: boolean): ScoringState =>
        completeMotions(
          run(
            decide(state, 3, 'safe'),
            { type: 'RUNNER_REASON', reason: 'Passed Ball' },
            ...(add
              ? ([
                  { type: 'RUNNER_PITCH_NEW' },
                  { type: 'RUNNER_PITCH_KIND', kind: 'called' }
                ] as const)
              : ([{ type: 'RUNNER_PITCH', addBall: false }] as const))
          )
        )
      const abandoned = missed(error(before), true)
      const reopened = run(
        abandoned,
        { type: 'RESET', session: abandoned.session, log: abandoned.log },
        { type: 'PITCH', kind: 'ball' }
      )
      const fresh = missed(error(reopened), reserveAgain)
      const done = steal(decide(fresh, 4, 'safe'))
      expect(done.phase).equals('ready')
      const errors = scorebook(done).events.filter(
        e => e.details.eventType === 'error'
      )
      expect(errors.map(e => e.count.balls)).deep.equals([2])
      expect(done.session.liveData.linescore.teams.home.errors).equals(1)
      expectSavedReplay(before, done)
    })

  it('holds the selected walk pitch while another runner adds the next batter’s first pitch', function () {
    const start = onBases([])
    start.session.liveData.linescore.offense.first = playerRef(start.session, 3)
    const before = completeMotions(
      run(
        start,
        ...Array<ScoringEvent>(3).fill({ type: 'PITCH', kind: 'ball' })
      )
    )
    expect(bases(before)).deep.equals([1, 3, null])
    const first = completeMotions(
      run(
        drop(before, 1, 2, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: false }
      )
    )
    const done = completeMotions(
      run(
        decide(first, 3, 'safe'),
        { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
        { type: 'RUNNER_PITCH', addBall: true }
      )
    )
    expect(bases(done)).deep.equals([null, 1, 3])
    expect(
      scorebook(done).events.map(e => [
        e.details.eventType ?? 'pitch',
        e.count.balls
      ])
    ).deep.equals([
      ['wild_pitch', 4],
      ['pitch', 1],
      ['wild_pitch', 1]
    ])
    const actions = done.log.slice(before.log.length)
    const saved = currentDocumentOf(
      done.session,
      done.session.liveData.plays.currentPlay,
      {
        setupBefore: setupOf(before.session),
        actions
      }
    )
    const record = recordOf(
      JSON.parse(JSON.stringify(saved)),
      done.session.gameData.teams
    )!
    let reopened = before.session
    for (const action of record.actions) {
      const applied = applyAction(reopened, action, { replay: true })
      expect(applied.problems).deep.equals([])
      reopened = applied.state
    }
    expect(JSON.parse(JSON.stringify(reopened.liveData.plays))).deep.equals(
      JSON.parse(JSON.stringify(done.session.liveData.plays))
    )
  })

  for (const addBall of [false, true])
    it(`preserves ${addBall ? 'different pitches' : 'the same pitch'} on saved and replayed wild pitches`, function () {
      const before = onBases([1, 2])
      const first = completeMotions(
        run(
          drop(before, 2, 2, 'safe'),
          { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
          { type: 'RUNNER_PITCH', addBall: false }
        )
      )
      const done = completeMotions(
        run(
          decide(first, 3, 'safe'),
          { type: 'RUNNER_REASON', reason: 'Wild Pitch' },
          { type: 'RUNNER_PITCH', addBall }
        )
      )
      expect(done.phase).equals('ready')
      const play = done.session.liveData.plays.currentPlay!
      expect(
        play.source.teamstation.runnerActions?.map(r => r.pitchReference)
      ).deep.equals([
        { atBatIndex: 0, index: addBall ? 1 : 0 },
        { atBatIndex: 0, index: 0 }
      ])
      expect(
        play.playEvents.filter(e => e.details.code === 'wild_pitch')
      ).length(addBall ? 2 : 1)
      const saved = scorebook(done)
      expect(
        saved.events.map(e => [e.details.eventType ?? 'pitch', e.count.balls])
      ).deep.equals(
        addBall
          ? [
              ['pitch', 1],
              ['wild_pitch', 1],
              ['pitch', 2],
              ['wild_pitch', 2]
            ]
          : [
              ['pitch', 1],
              ['wild_pitch', 1]
            ]
      )
      expect(saved.runners.map(r => r.details.playIndex)).deep.equals(
        addBall ? [3, 1] : [1, 1]
      )
      expectSavedReplay(before, done)
    })

  it('removes the retired runner after the tag, leaving second open for Back', function () {
    const tagged = caughtStealing(drop(onBases([1, 2, 3]), 2, 2, 'out'), 2)
    const waiting = decide(tagged, 3, 'back')
    expect(waiting.phase).equals('chainDecision')
    const field = scoringFieldPlayers(waiting).filter(p => p.team === 'runner')
    expect(field.some(p => p.playerId === 2)).equals(false)
    expect(
      field.filter(p => p.runnerBase === 2).map(p => p.playerId)
    ).deep.equals([3])
  })

  it('starts committed motions where both runners stood and keeps a tagged runner off the field', function () {
    const first = steal(drop(onBases([1, 2]), 2, 2, 'safe'))
    const start = scoringFieldPlayers(first)
    const done = run(decide(first, 3, 'safe'), {
      type: 'RUNNER_REASON',
      reason: 'Steal'
    })
    const after = scoringFieldPlayers(done, start)
    for (const id of [2, 3]) {
      const runner = (players: typeof start): (typeof start)[number] =>
        players.find(
          player => player.team === 'runner' && player.playerId === id
        )!
      expect(runner(after).position).deep.equals(runner(start).position)
    }
    const tagged = caughtStealing(drop(onBases([1, 2]), 2, 2, 'out'), 2)
    const advanced = run(decide(tagged, 3, 'safe'), {
      type: 'RUNNER_REASON',
      reason: 'Steal'
    })
    // His walk to the dugout goes on through the chain, and he is then gone.
    expect(
      scoringFieldPlayers(completeMotions(advanced)).some(
        p => p.team === 'runner' && p.playerId === 2
      )
    ).equals(false)
  })

  it('ends the game with the saved bases and restores the chain on Undo', function () {
    const waiting = steal(drop(onBases([1, 2]), 2, 2, 'safe'))
    const ended = run(waiting, { type: 'END_GAME' })
    expect(ended.session.final).equals(true)
    expect(ended.runnerChain).equals(undefined)
    const field = scoringFieldPlayers(ended).filter(p => p.team === 'runner')
    expect(field.find(p => p.playerId === 2)?.runnerBase).equals(1)
    expect(field.find(p => p.playerId === 3)?.runnerBase).equals(2)
    const restored = run(ended, { type: 'UNDO' })
    expect(restored.runnerChain).deep.equals(waiting.runnerChain)
    expect(restored.phase).equals('chainDecision')
  })

  it('pop-ups after a decided play pause the window until the last answer (U5)', function () {
    let state = initialScoringState(scoringSession(gameFixture))
    state.session.liveData.linescore.offense.first = playerRef(state.session, 3)
    state = singleCorrection(state)
    expect(state.phase).equals('correctionWindow')
    const batter = bases(state)[0]!
    expect(bases(state)[1]).equals(3)
    state = completeMotions(drop(state, batter, 2, 'safe'))
    expect(state.phase).equals('chainDecision')
    const paused = scoringReducer(state, {
      type: 'TIMER_TICK',
      elapsedMs: 1000,
      generation: state.generation,
      revision: state.correctionWindow!.revision
    })
    expect(paused).equals(state)
    state = completeMotions(decide(state, 3, 'safe'))
    expect(state.phase).equals('correctionWindow')
    expect(state.correctionWindow?.remainingMs).equals(CORRECTION_WINDOW_MS)
    expect(bases(state)).deep.equals([null, batter, 3])
    const undone = scoringReducer(state, { type: 'UNDO' })
    expect(undone.phase).equals('chainDecision')
    expect(bases(undone)).deep.equals([batter, 3, null])
  })

  const drafts: Array<{
    phase: ScoringState['phase']
    reason: string
    open?: (state: ScoringState) => ScoringEvent
    finish: (state: ScoringState) => ScoringEvent
  }> = [
    {
      phase: 'runnerError',
      reason: 'Throwing Error',
      finish: state => ({
        type: 'RUNNER_ERROR',
        id: state.session.liveData.linescore.defense['3B']!.id,
        generation: state.generation
      })
    },
    {
      phase: 'runnerErrorReuse',
      reason: 'Throwing Error',
      open: state => ({
        type: 'RUNNER_ERROR',
        id: state.session.liveData.linescore.defense.SS!.id,
        generation: state.generation
      }),
      finish: () => ({ type: 'RUNNER_ERROR_REUSE', reuse: true })
    },
    {
      phase: 'runnerPitch',
      reason: 'Wild Pitch',
      finish: () => ({ type: 'RUNNER_PITCH', addBall: true })
    },
    {
      phase: 'runnerPitchType',
      reason: 'Passed Ball',
      open: () => ({ type: 'RUNNER_PITCH_NEW' }),
      finish: () => ({ type: 'RUNNER_PITCH_KIND', kind: 'ball' })
    }
  ]
  for (const { phase, reason, open, finish } of drafts)
    it(`leaves the next runner’s ${phase} as it is when the first one’s walk off ends (U13)`, function () {
      // An error by the shortstop earlier in the at-bat, to be offered again.
      const before = charge(drop(onBases([1, 2, 3]), 4, 4, 'safe'), 'SS')
      const waiting = walkingOff(drop(before, 2, 2, 'out'), 2)
      expect(waiting.phase).equals('chainDecision')
      const walk = waiting.motions.find(motion => motion.playerId === 2)!
      expect(walk.complete).equals(false)
      let draft = run(decide(waiting, 3, 'safe'), {
        type: 'RUNNER_REASON',
        reason
      })
      // Only the passed ball's own pitch is asked for by its kind.
      if (open != null && draft.phase !== phase) draft = run(draft, open(draft))
      expect(draft.phase).equals(phase)
      const ended = run(draft, {
        type: 'MOTION_DONE',
        id: walk.id,
        generation: walk.generation
      })
      expect(
        ended.motions.find(motion => motion.playerId === 2)?.complete
      ).equals(true)
      const { motions: _was, ...was } = draft
      const { motions: _is, ...is } = ended
      expect(is).deep.equals(was)
      const cancelled = run(ended, { type: 'RUNNER_CANCEL' })
      expect(cancelled.phase).equals('chainDecision')
      expect(cancelled.log).deep.equals(waiting.log)
      expect(cancelled.past).deep.equals(waiting.past)
      expect(cancelled.motions.every(motion => motion.complete)).equals(true)
      const done = completeMotions(run(ended, finish(ended)))
      expect(done.phase).equals('ready')
      expect(outs(done)).equals(1)
      expect(bases(done)).deep.equals([null, null, 3])
    })

  it('runs each baseman home at his own runner’s answer, before the outs are recorded together (U11)', function () {
    const field = new DrawnField({
      ...onBases([1, 2, 3]),
      presentationEnabled: true
    })
    const {
      C,
      '2B': second,
      '3B': third
    } = field.state.session.liveData.linescore.defense
    const catcher = { id: C!.id, point: field.places.get(C!.id)! }
    const scored = field.state.log.length
    const leaves = (id: number, base: number): void => {
      expect(field.state.log).length(scored)
      expect(outs(field.state)).equals(0)
      expect(apart(field.fielder(id).position, BASES[base])).lessThan(0.05)
      expect(field.runsHome(id)).equals(true)
    }
    const answerOut = (to: number, receiver: number): void => {
      field.send({ type: 'RUNNER_REASON', reason: 'Caught Stealing' })
      field.send({ type: 'THROWER', ...catcher })
      field.send({ type: 'DEFENDER', id: receiver, point: BASES[to] })
      field.picture()
      field.send({ type: 'DEFENDER' }).picture()
    }
    field.send({ type: 'RUNNER_DROP', id: 2, to: 2, decision: 'out' })
    answerOut(2, second!.id)
    leaves(second!.id, 2)
    field.walk()
    field.send({ type: 'CHAIN_DECIDE', id: 3, decision: 'out' })
    expect(field.jumped).deep.equals([])
    answerOut(3, third!.id)
    leaves(third!.id, 3)
    field.walk()
    field.send({ type: 'CHAIN_DECIDE', id: 4, decision: 'back' })
    expect(field.jumped).deep.equals([])
    field.play(() => {
      expect(field.jumped).not.include.members([second!.id, third!.id])
    })
    expect(outs(field.state)).equals(2)
    expect(field.arrive().away()).deep.equals([])
  })

  it('starts no run for an out answered in the chain of an open play (U11)', function () {
    let state = initialScoringState(scoringSession(gameFixture))
    state.session.liveData.linescore.offense.first = playerRef(state.session, 3)
    state = singleCorrection(state)
    const batter = bases(state)[0]!
    state = walkingOff(drop(state, batter, 2, 'out'), 2)
    expect(state.phase).equals('chainDecision')
    expect(state.fieldersReturn).equals(undefined)
  })
})
