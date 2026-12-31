import { expect } from 'chai'
import { describe, it } from 'mocha'

import { completeMotions, singleCorrection } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { BASES } from '../field/fieldModel'
import { gameFixture } from './isUnscoredGame.test'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { bottomActionsAllowed, playerRef } from './scoringSelectors'
import { CORRECTION_WINDOW_MS, type ScoringState } from './scoringTypes'
function initial(): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture))
  state.session.liveData.linescore.offense.first = playerRef(state.session, 2)
  return scoringReducer(state, { type: 'PITCH', kind: 'ball' })
}
function drop(state: ScoringState, decision: 'safe' | 'out'): ScoringState {
  return scoringReducer(state, {
    type: 'RUNNER_DROP',
    id: 2,
    to: 2,
    decision,
    generation: state.generation
  })
}
describe('atomic runner drafts', function () {
  for (const decision of ['safe', 'out'] as const)
    it(`cancels ${decision} without canonical changes, then commits one undo action`, function () {
      const before = initial()
      let draft = drop(before, decision)
      expect(draft.phase).equals('runnerReason')
      expect(draft.session).deep.equals(before.session)
      expect(draft.past).deep.equals(before.past)
      const cancel = scoringReducer(draft, { type: 'RUNNER_CANCEL' })
      expect(cancel.phase).equals('ready')
      expect(cancel.runnerAction).equals(null)
      expect(cancel.session).deep.equals(before.session)
      expect(cancel.past).deep.equals(before.past)
      expect(scoringReducer(cancel, { type: 'RUNNER_CANCEL' })).equals(cancel)
      expect(scoringReducer(draft, { type: 'UNDO' })).deep.equals(cancel)
      expect(
        scoringReducer(cancel, { type: 'UNDO' }).session.liveData.linescore
          .balls
      ).equals(0)
      draft = scoringReducer(drop(cancel, decision), {
        type: 'RUNNER_REASON',
        reason: decision === 'safe' ? 'Steal' : 'Caught Stealing'
      })
      if (decision === 'out') {
        expect(draft.session).deep.equals(before.session)
        draft = scoringReducer(draft, {
          type: 'THROWER',
          id: 10,
          point: { x: 0, z: -18 },
          generation: draft.generation
        })
        expect(draft.past).has.length(before.past.length)
        draft = scoringReducer(draft, {
          type: 'DEFENDER',
          id: 11,
          point: { x: 0, z: -38 },
          generation: draft.generation
        })
        draft = scoringReducer(draft, {
          type: 'DEFENDER',
          generation: draft.generation
        })
      }
      expect(draft.past).has.length(before.past.length + 1)
      draft = completeMotions(draft)
      const restored = scoringReducer(draft, { type: 'UNDO' })
      expect(restored.phase).equals('ready')
      expect(restored.runnerAction).equals(null)
      expect(restored.session).deep.equals(before.session)
    })
  it('restores paused timer on cancellation, guards Done during a grab, and resets only accepted edits', function () {
    let state = initialScoringState(scoringSession(gameFixture))
    state = singleCorrection(state)
    state = scoringReducer(state, {
      type: 'TIMER_TICK',
      generation: state.generation,
      revision: state.correctionWindow!.revision,
      elapsedMs: 3850
    })
    const grabbed = scoringReducer(state, { type: 'GESTURE', active: true })
    expect(scoringReducer(grabbed, { type: 'CLOSE_PLAY' })).equals(grabbed)
    expect(
      scoringReducer(grabbed, {
        type: 'TIMER_TICK',
        generation: grabbed.generation,
        revision: grabbed.correctionWindow!.revision,
        elapsedMs: CORRECTION_WINDOW_MS
      })
    ).equals(grabbed)
    const draft = scoringReducer(grabbed, {
      type: 'RUNNER_DROP',
      id: 1,
      to: 2,
      decision: 'out',
      generation: state.generation
    })
    // The finger lifts after its drop, and the sheet is cancelled after that.
    const lifted = scoringReducer(draft, { type: 'GESTURE', active: false })
    const restored = scoringReducer(lifted, { type: 'RUNNER_CANCEL' })
    expect(restored.phase).equals('correctionWindow')
    expect(restored.correctionWindow!.remainingMs).equals(
      CORRECTION_WINDOW_MS - 3850
    )
    expect(restored.activeGesture).equals(false)
    expect(restored.past).deep.equals(state.past)
    const moved = completeMotions(
      scoringReducer(restored, {
        type: 'RUNNER_DROP',
        id: 1,
        to: 2,
        decision: 'safe',
        generation: restored.generation
      })
    )
    expect(moved.correctionWindow!.remainingMs).equals(CORRECTION_WINDOW_MS)
  })

  /** A ground out with runners on first and second, its window open. */
  function groundOut(): ScoringState {
    let state = initialScoringState(scoringSession(gameFixture))
    const { offense, defense } = state.session.liveData.linescore
    offense.first = playerRef(state.session, 2)
    offense.second = playerRef(state.session, 3)
    state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Ground Out' })
    state = scoringReducer(state, {
      type: 'FIELDER',
      id: defense.SS!.id,
      point: { x: -20, z: -40 },
      generation: state.generation
    })
    state = completeMotions(
      scoringReducer(state, {
        type: 'TRAJECTORY',
        angle: -10,
        generation: state.generation
      })
    )
    state = completeMotions(
      scoringReducer(state, {
        type: 'DEFENDER',
        id: defense['1B']!.id,
        point: { ...BASES[1] },
        generation: state.generation
      })
    )
    state = completeMotions(
      scoringReducer(state, { type: 'DEFENDER', generation: state.generation })
    )
    expect(state.phase).equals('correctionWindow')
    return state
  }
  /** The runner on second dragged back to first, the finger still down. */
  function sentBack(state: ScoringState): ScoringState {
    const held = scoringReducer(state, { type: 'GESTURE', active: true })
    const back = scoringReducer(held, {
      type: 'RUNNER_DROP',
      id: 2,
      to: 1,
      decision: 'safe',
      generation: held.generation
    })
    expect(back.past).has.length(state.past.length + 1)
    return back
  }
  const lift = (state: ScoringState): ScoringState =>
    scoringReducer(state, { type: 'GESTURE', active: false })
  const tick = (state: ScoringState, elapsedMs: number): ScoringState =>
    scoringReducer(state, {
      type: 'TIMER_TICK',
      generation: state.generation,
      revision: state.correctionWindow!.revision,
      elapsedMs
    })

  it('counts the window down and closes it after Back is undone', function () {
    const undone = scoringReducer(
      completeMotions(lift(sentBack(groundOut()))),
      {
        type: 'UNDO'
      }
    )
    expect(undone.phase).equals('correctionWindow')
    expect(tick(undone, 1000).correctionWindow!.remainingMs).equals(
      CORRECTION_WINDOW_MS - 1000
    )
    const ranOut = tick(undone, CORRECTION_WINDOW_MS)
    const done = scoringReducer(undone, { type: 'CLOSE_PLAY' })
    for (const closed of [ranOut, done]) {
      expect(closed.correctionWindow).equals(null)
      expect(closed.session.liveData.linescore.outs).equals(1)
      // This game's lineup has no next batter: with one, pitches are allowed.
      expect(closed.phase).equals('awaitingBatter')
      expect(bottomActionsAllowed({ ...closed, phase: 'ready' })).equals(true)
    }
  })

  it('keeps a finger that is down through an Undo, until it lifts', function () {
    const undone = scoringReducer(sentBack(groundOut()), { type: 'UNDO' })
    expect(undone.phase).equals('correctionWindow')
    expect(tick(undone, 1000)).equals(undone)
    expect(scoringReducer(undone, { type: 'CLOSE_PLAY' })).equals(undone)
    const lifted = lift(undone)
    expect(tick(lifted, 1000).correctionWindow!.remainingMs).equals(
      CORRECTION_WINDOW_MS - 1000
    )
    expect(
      scoringReducer(lifted, { type: 'CLOSE_PLAY' }).correctionWindow
    ).equals(null)
  })

  it('keeps no finger in an Undo step or a draft', function () {
    const back = sentBack(groundOut())
    for (const { screen } of back.past)
      expect(screen).not.have.property('activeGesture')
    const held = scoringReducer(initial(), { type: 'GESTURE', active: true })
    const runner = drop(held, 'safe').runnerDraft!
    expect(runner.screen).not.have.property('activeGesture')
    const more = scoringReducer(initial(), {
      type: 'MORE',
      input: { action: 'Wild Pitch', base: 1 }
    })
    for (const draft of [more.moreDraft, more.runnerDraft])
      if (draft != null) expect(draft.screen).not.have.property('activeGesture')
  })
})
