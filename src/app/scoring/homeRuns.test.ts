import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import type { GameRules } from '../../common/gameRules/types'
import type { GamePlay } from '../../common/scoring/state'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { sampleHit } from '../field/playAnimationModel'
import {
  homeRunKind,
  homeRunLanding,
  OUTFIELD_RADIUS
} from '../field/stadiumBoundary'
import { homeRunQuestion } from './battedBall'
import { gameFixture } from './isUnscoredGame.test'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { scoringFieldPlayers } from './scoringMotion'
import { presentationRuntime, stepPresentation } from './scoringPresentation'
import { playerRef } from './scoringSelectors'
import type { ScoringState } from './scoringTypes'
function initial(mask: number, animate = false): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture), animate)
  for (const [i, base] of (['first', 'second', 'third'] as const).entries())
    if ((mask & (1 << i)) !== 0)
      state.session.liveData.linescore.offense[base] = playerRef(
        state.session,
        i + 2
      )
  return state
}
function homer(state: ScoringState, outside: boolean): ScoringState {
  state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Home Run' })
  state = scoringReducer(state, {
    type: 'LANDING',
    point: { x: 0, z: outside ? -129 : -100 },
    landingHeight: outside ? 7.75 : undefined,
    generation: state.generation
  })
  // Under a home-run limit the scorer says the kind the landing gave, and
  // confirms the out of one past the limit.
  if (homeRunQuestion(state) === 'kind')
    state = scoringReducer(state, {
      type: 'HOME_RUN_KIND',
      kind: state.pendingPlay!.homeRunKind!,
      generation: state.generation
    })
  if (homeRunQuestion(state) === 'overLimit')
    state = scoringReducer(state, {
      type: 'HOME_RUN_OVER_LIMIT',
      generation: state.generation
    })
  return scoringReducer(state, {
    type: 'TRAJECTORY',
    angle: 45,
    generation: state.generation
  })
}
describe('home-run landing and automatic arrivals', function () {
  it('uses the visible fence, treats wall hits as in play and clamps landing to stadium bounds', function () {
    expect(homeRunKind({ x: 0, z: -110 })).equals('in-park')
    expect(homeRunKind({ x: 0, z: -OUTFIELD_RADIUS })).equals('in-park')
    expect(homeRunKind({ x: 0, z: -OUTFIELD_RADIUS - 0.1 })).equals(
      'out-of-park'
    )
    expect(homeRunKind({ x: 150, z: 0 })).equals('in-park')
    expect(
      Math.hypot(...Object.values(homeRunLanding({ x: 300, z: -500 })))
    ).closeTo(160, 0.00001)
  })
  for (const animate of [false, true])
    for (const outside of [false, true])
      for (let mask = 0; mask < 8; mask++)
        it(`${outside ? 'stands' : 'in-park'} occupancy ${mask} animation ${animate} scores automatically once`, function () {
          const before = initial(mask, animate)
          let state = homer(before, outside)
          const kind = outside ? 'out-of-park' : 'in-park'
          expect(state.pendingPlay!.homeRunKind).equals(kind)
          expect(state.session.homeQueue).length(0)
          expect(
            state.session.pending!.movements.every(
              m => m.automaticHome === true && m.decision === 'safe'
            )
          ).equals(true)
          const expected =
            1 + [0, 1, 2].filter(i => (mask & (1 << i)) !== 0).length
          if (animate) {
            const sequence = state.presentation!
            state = scoringReducer(state, {
              type: 'PRESENTATION_CONTACT',
              id: sequence.id,
              generation: state.generation
            })
            // Runner completion cannot end the play while the ball is still flying.
            state = completeMotions(state)
            expect(state.phase).not.equals('ready')
            state = scoringReducer(state, {
              type: 'PRESENTATION_DONE',
              id: sequence.id,
              generation: state.generation,
              stage: 'flight'
            })
          }
          state = completeMotions(state)
          expect(state.phase).equals('ready')
          expect(state.correctionWindow).equals(null)
          expect(state.session.homeQueue).length(0)
          expect(state.session.liveData.linescore.teams.away.runs).equals(
            expected
          )
          const play = state.session.liveData.plays.allPlays.at(-1)!
          expect(play.result.eventType).equals('home_run')
          expect(play.result.rbi).equals(expected)
          expect(play.source.teamstation.homeRunKind).equals(kind)
          expect(
            play.runners.filter(r => r.movement.runScored === true)
          ).length(expected)
          expect(
            new Set(play.runners.map(r => r.details.runner.id)).size
          ).equals(expected)
          expect(scoringReducer(state, { type: 'CLOSE_PLAY' })).equals(state)
          const undo = scoringReducer(state, { type: 'UNDO' })
          expect(undo.session.liveData.plays.allPlays).length(0)
          expect(undo.pendingPlay!.homeRunKind).equals(kind)
          expect(undo.session.liveData.linescore.teams.away.runs).equals(0)
        })
  for (const outside of [false, true])
    for (const mask of [0, 7])
      it(`walks every ${outside ? 'stands' : 'in-park'} home-run runner to the dugout with occupancy ${mask} (U23)`, function () {
        let state = completeMotions(homer(initial(mask), outside))
        const play = state.session.liveData.plays.allPlays.at(-1)!
        const scorers = play.runners.map(row => row.details.runner.id)
        expect(scorers).length(
          1 + [0, 1, 2].filter(i => (mask & (1 << i)) !== 0).length
        )
        const dugout = { x: -32, z: 6 }
        state = homer(initial(mask), outside)
        for (const runner of scorers) {
          const motion = state.motions.find(m => m.playerId === runner)!
          expect(motion, `runner ${runner}`).not.equals(undefined)
          expect(motion.waypoints.at(-1)).deep.equals(dugout)
        }
        state = completeMotions(state)
        expect(
          // The fixture's next batter can be one of the runners it placed.
          scoringFieldPlayers(state).filter(
            player =>
              player.batting !== true && scorers.includes(player.playerId!)
          )
        ).deep.equals([])
      })
  it('keeps a stands flight elevated and defenders in the field without a fictional catch', function () {
    let state = homer(initial(7, true), true)
    const seq = state.presentation!
    if (seq.kind !== 'hit') throw new Error('Expected hit')
    const before = scoringFieldPlayers(state)
    expect(before.every(p => p.motion == null)).equals(true)
    const sample = sampleHit(seq, seq.durationMs)
    expect(sample.ball.y).equals(7.75)
    expect(Math.hypot(sample.fielder.x, sample.fielder.z)).at.most(110.00001)
    expect(
      stepPresentation(presentationRuntime(), seq, seq.durationMs, false).cues
    ).deep.equals(['swish', 'bat'])
    state = scoringReducer(state, {
      type: 'PRESENTATION_CONTACT',
      id: seq.id,
      generation: 0
    })
    state = scoringReducer(state, {
      type: 'PRESENTATION_DONE',
      id: seq.id,
      generation: 0,
      stage: 'flight'
    })
    expect(
      Math.hypot(
        ...Object.values(
          scoringFieldPlayers(state).find(p => p.playerId === 10)!.position
        )
      )
    ).at.most(110.00001)
    state = completeMotions(state)
    expect(state.session.liveData.linescore.teams.away.runs).equals(4)
  })
})

describe('home-run limits through the scoring screen', function () {
  /** ipride.C's rules on both chains, with `change` over its switches. */
  function limited(change: Partial<GameRules> = {}): ScoringState {
    const state = initial(0)
    const rules = { ...PRESETS['ipride.C'].rules, ...change }
    const chain = { presetId: 'ipride.C' as const, rules }
    state.session.gameData.rules = rulesForGame({
      homeRules: chain,
      awayRules: chain
    })
    return state
  }
  /** The bases loaded as `initial(7)` loads them, with the batters after the one up. */
  function loaded(state: ScoringState): ScoringState {
    const up = state.session.liveData.linescore.offense.batter!.id
    for (const [i, base] of (['first', 'second', 'third'] as const).entries())
      state.session.liveData.linescore.offense[base] = playerRef(
        state.session,
        up + i + 1
      )
    return state
  }
  const lastPlay = (state: ScoringState): GamePlay =>
    state.session.liveData.plays.allPlays.at(-1)!

  it('scores the first over the fence as before', function () {
    const state = completeMotions(homer(limited(), true))
    expect(state.phase).equals('ready')
    expect(lastPlay(state).result.eventType).equals('home_run')
    expect(lastPlay(state).source.teamstation.homeRunKind).equals('out-of-park')
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
  })

  it('puts the batter out on the second, and ends the half under inningEndingOut', function () {
    const first = completeMotions(homer(limited(), true))
    const state = completeMotions(homer(first, true))
    const play = lastPlay(state)
    expect(play.result.eventType).equals('ts_hr_over_limit')
    expect(play.source.teamstation.halfEndedBy).equals('homeRunLimit')
    expect(state.session.liveData.linescore.teams.away.runs).equals(1)
    expect(state.session.liveData.linescore.isTopInning).equals(false)
    expect(state.session.liveData.linescore.outs).equals(0)
  })

  it('holds the runners under out', function () {
    const first = completeMotions(homer(limited({ overLimit: 'out' }), true))
    const state = completeMotions(homer(loaded(first), true))
    const line = state.session.liveData.linescore
    expect(lastPlay(state).result.eventType).equals('ts_hr_over_limit')
    expect(line.teams.away.runs).equals(1)
    expect(line.outs).equals(1)
    expect(line.isTopInning).equals(true)
    expect(
      [line.offense.first, line.offense.second, line.offense.third].map(
        runner => runner?.id
      )
    ).deep.equals([3, 4, 5])
  })

  it('still scores one in the park at the limit, with every runner home', function () {
    const first = completeMotions(homer(limited(), true))
    const state = completeMotions(homer(loaded(first), false))
    const play = lastPlay(state)
    expect(play.result.eventType).equals('home_run')
    expect(play.source.teamstation.homeRunKind).equals('in-park')
    expect(play.result.rbi).equals(4)
    expect(state.session.liveData.linescore.teams.away.runs).equals(5)
  })
})
