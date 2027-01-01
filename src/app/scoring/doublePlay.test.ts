import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Position, SELF_PITCH } from '../../common/scoring/state'
import { completeMotions } from '../../test/scoringHelpers'
import { scoringSession } from '../../test/scoringSession'
import { fieldingLocation } from '../field/fieldingLocation'
import {
  advancePlayer,
  BASES,
  createPlayers,
  TAG_RADIUS
} from '../field/fieldModel'
import { fieldStageInstruction, tagBases } from './battedBallField'
import {
  continueDoublePlay,
  DOUBLE_PLAYS,
  doublePlayChoices,
  type DoublePlayKind,
  doublePlayPositions,
  doublePlayRows,
  startDoublePlay
} from './doublePlay'
import { gameFixture } from './isUnscoredGame.test'
import { MORE_GROUPS } from './moreActions'
import { chainBackError, chainOutError } from './runnerChain'
import { initialScoringState, scoringReducer } from './scoringMachine'
import { scoringFieldPlayers } from './scoringMotion'
import { playerRef } from './scoringSelectors'
import type { ScoringState } from './scoringTypes'

const GROUND = DOUBLE_PLAYS.filter(kind => kind !== 'caught')
/** The six that force the runner from 1st at 2nd and put the batter out. */
const AT_SECOND = GROUND.filter(kind => kind !== '1-2-3' && kind !== '5-4')
/** The fewest runners `kind` is offered with, as a mask. */
const needs = (kind: DoublePlayKind): number =>
  kind === '1-2-3' ? 7 : kind === '5-4' ? 3 : 1

/** A fresh game with runners on the bases `mask` names (1st = 1) and `outs`. */
function initial(mask = 0, outs = 0, presentations = false): ScoringState {
  const state = initialScoringState(scoringSession(gameFixture), presentations)
  for (const [i, key] of (['first', 'second', 'third'] as const).entries())
    if ((mask & (1 << i)) !== 0)
      state.session.liveData.linescore.offense[key] = playerRef(
        state.session,
        i + 2
      )
  state.session.liveData.linescore.outs = outs
  return state
}

/** Where `position`'s fielder stands at the start of a play. */
function standing(position: Position): { x: number; z: number } {
  return createPlayers().find(player => player.id === position)!.position
}

describe('Double Play in Swing in Play and Bunt in Play', function () {
  it('offers its rows for every base mask at 0, 1 and 2 outs', function () {
    for (const outs of [0, 1, 2])
      for (let mask = 0; mask < 8; mask++) {
        const choices = doublePlayChoices(initial(mask, outs))
        const expected =
          outs === 2 || mask === 0
            ? []
            : DOUBLE_PLAYS.filter(
                kind =>
                  kind === 'caught' || (mask & needs(kind)) === needs(kind)
              )
        expect(choices, `mask ${mask}, ${outs} out`).deep.equals(expected)
      }
    // More no longer offers it: a double play is a ball in play.
    expect(
      MORE_GROUPS.flatMap(group => [...group.actions] as string[])
    ).not.include('Double Play')
  })
  it('offers nothing while the play is not settled, the game is over or nobody bats', function () {
    const busy = { ...initial(1), phase: 'trajectory' as const }
    expect(doublePlayChoices(busy)).deep.equals([])
    const gesture = { ...initial(1), activeGesture: true }
    expect(doublePlayChoices(gesture)).deep.equals([])
    const final = initial(1)
    final.session.final = true
    expect(doublePlayChoices(final)).deep.equals([])
    const nobody = initial(1)
    nobody.session.liveData.linescore.offense.batter = null
    expect(doublePlayChoices(nobody)).deep.equals([])
  })
  it('lists the plays in order, 1-2-3 only with the bases loaded and 5-4 with 1st and 2nd', function () {
    const old = ['6-4-3', '4-6-3', '5-4-3', '3-6-3', '1-6-3', '1-4-3']
    expect(doublePlayChoices(initial(1))).deep.equals([...old, 'caught'])
    expect(doublePlayChoices(initial(5))).deep.equals([...old, 'caught'])
    expect(doublePlayChoices(initial(6))).deep.equals(['caught'])
    expect(doublePlayChoices(initial(3, 1))).deep.equals([
      ...old,
      '5-4',
      'caught'
    ])
    expect(doublePlayChoices(initial(7, 1))).deep.equals([
      ...old,
      '1-2-3',
      '5-4',
      'caught'
    ])
    expect(doublePlayChoices(initial(7, 2))).deep.equals([])
  })
  it('labels Caught out "Did not tag" and the ground rows by their numbers', function () {
    expect(doublePlayRows(initial(2))).deep.equals([
      { key: 'caught', label: 'Caught out', subtext: 'Did not tag' }
    ])
    expect(doublePlayRows(initial(1)).map(row => row.label)).deep.equals([
      ...AT_SECOND,
      'Caught out'
    ])
    // Each ground row shows the bases its outs are at; Caught out shows none.
    expect(doublePlayRows(initial(7)).map(row => row.bases)).deep.equals([
      ...AT_SECOND.map(() => [0, 1]),
      [0, 3],
      [1, 2],
      undefined
    ])
    expect(doublePlayPositions('6-4-3')).deep.equals(['SS', '2B', '1B'])
    expect(doublePlayPositions('1-4-3')).deep.equals(['P', '2B', '1B'])
    expect(doublePlayPositions('caught')).deep.equals([])
  })
  for (const kind of GROUND)
    it(`starts a ${kind} with its fielder at his position and the trajectory to drag`, function () {
      const before = initial(needs(kind))
      const position = doublePlayPositions(kind)[0]
      const outcome = kind === '5-4' ? "Fielder's Choice" : 'Ground Out'
      const fielder = before.session.liveData.linescore.defense[position]!.id
      const started = scoringReducer(before, {
        type: 'DOUBLE_PLAY',
        kind,
        contactKind: 'swing'
      })
      expect(started.phase).equals('trajectory')
      expect(started.pendingPlay).deep.equals({
        outcome,
        contactKind: 'swing',
        trajectoryAccepted: false,
        doublePlay: { kind },
        fielder,
        location: fieldingLocation(outcome, standing(position)),
        angle: 45
      })
      expect(started.log.slice(before.log.length)).deep.equals([
        { type: 'ballInPlay', contact: 'swing' }
      ])
      expect(started.past.at(-1)?.label).equals(`Double Play ${kind}`)
      // One Undo step takes the whole start back.
      const undone = scoringReducer(started, { type: 'UNDO' })
      expect(undone.phase).equals('ready')
      expect(undone.pendingPlay == null).equals(true)
      expect(undone.session).deep.equals(before.session)
    })
  it('records a double play from Bunt in Play as a bunt in play, in one Undo step', function () {
    for (const kind of ['4-6-3', 'caught'] as const) {
      const before = initial(1)
      const started = scoringReducer(before, {
        type: 'DOUBLE_PLAY',
        kind,
        contactKind: 'bunt'
      })
      expect(started.pendingPlay?.contactKind, kind).equals('bunt')
      expect(started.pendingPlay?.doublePlay).deep.equals({ kind })
      expect(started.log.slice(before.log.length)).deep.equals([
        { type: 'ballInPlay', contact: 'bunt' }
      ])
      expect(started.past.length).equals(before.past.length + 1)
      const undone = scoringReducer(started, { type: 'UNDO' })
      expect(undone.phase).equals('ready')
      expect(undone.session).deep.equals(before.session)
    }
  })
  it('assumes a stand-in at an empty position', function () {
    const state = initial(1)
    state.session.liveData.linescore.defense.SS = null
    const started = startDoublePlay(state, '6-4-3')
    expect(started.pendingPlay?.fielder).equals('SS')
    expect(started.pendingPlay?.location).deep.equals(
      fieldingLocation('Ground Out', standing('SS'))
    )
  })
  it('records the trajectory as a hand-scored Ground Out to the same fielder does', function () {
    const before = initial(1)
    const started = startDoublePlay(before, '6-4-3')
    const pending = started.pendingPlay!
    const viaMenu = scoringReducer(started, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: started.generation,
      dragged: true
    })
    let byHand = scoringReducer(before, {
      type: 'OUTCOME',
      outcome: 'Ground Out'
    })
    byHand = scoringReducer(byHand, {
      type: 'FIELDER',
      id: pending.fielder!,
      point: pending.location!,
      generation: byHand.generation
    })
    byHand = scoringReducer(byHand, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: byHand.generation,
      dragged: true
    })
    // The menu then plays the relay on; the trajectory's actions match.
    expect(viaMenu.log.slice(before.log.length, byHand.log.length)).deep.equals(
      byHand.log.slice(before.log.length)
    )
    // Undo from the trajectory returns to it, then to `ready`.
    const back = scoringReducer(viaMenu, { type: 'UNDO' })
    expect(back.phase).equals('trajectory')
    expect(scoringReducer(back, { type: 'UNDO' }).phase).equals('ready')
  })
  it('starts Caught out as a Ball Caught whose fielder the scorer places', function () {
    const before = initial(4)
    const started = scoringReducer(before, {
      type: 'DOUBLE_PLAY',
      kind: 'caught',
      contactKind: 'swing'
    })
    expect(started.phase).equals('locateFielder')
    expect(started.pendingPlay).deep.equals({
      outcome: 'Ball Caught',
      contactKind: 'swing',
      trajectoryAccepted: false,
      doublePlay: { kind: 'caught' }
    })
    expect(started.past.at(-1)?.label).equals('Double Play: caught out')
    expect(scoringReducer(started, { type: 'UNDO' }).phase).equals('ready')
  })
  it('refuses a kind the bases do not allow, or none at all', function () {
    const second = initial(2)
    expect(startDoublePlay(second, '6-4-3')).equals(second)
    expect(
      scoringReducer(second, {
        type: 'DOUBLE_PLAY',
        kind: '6-4-3',
        contactKind: 'bunt'
      })
    ).equals(second)
    const twoOuts = initial(1, 2)
    expect(startDoublePlay(twoOuts, 'caught')).equals(twoOuts)
  })
})

/** Who plays `position` in the fixture's defense. */
function at(state: ScoringState, position: Position): number {
  return state.session.liveData.linescore.defense[position]!.id
}

/**
 * Plays every presentation through to its end, then every motion; `assumed`
 * when no step may stop for the scorer to pick a defender.
 */
function played(state: ScoringState, assumed = true): ScoringState {
  const drawn = new Set<string>()
  for (let count = 0; count < 20 && state.presentation != null; count++) {
    const sequence = state.presentation
    // The field draws each presentation once, by its id: none repeats one.
    if (sequence.stage !== 'flight') {
      expect(drawn.has(sequence.id), `${sequence.id} drawn again`).equals(false)
      drawn.add(sequence.id)
    }
    state =
      sequence.kind === 'hit' && sequence.stage === 'swing'
        ? scoringReducer(state, {
            type: 'PRESENTATION_CONTACT',
            id: sequence.id,
            generation: state.generation
          })
        : scoringReducer(state, {
            type: 'PRESENTATION_DONE',
            id: sequence.id,
            generation: state.generation,
            stage: sequence.stage
          })
    // The relay is assumed: it never waits on the scorer for a defender.
    if (assumed && state.presentation == null)
      expect(state.phase).not.equals('chooseDefender')
  }
  return completeMotions(state)
}

/** The menu's `kind` from `before`, its trajectory dragged to 5°. */
function menuPlay(
  before: ScoringState,
  kind: DoublePlayKind = '6-4-3'
): ScoringState {
  const started = scoringReducer(before, {
    type: 'DOUBLE_PLAY',
    kind,
    contactKind: 'swing'
  })
  return played(
    scoringReducer(started, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: started.generation,
      dragged: true
    })
  )
}

/** The same play scored by hand: Ground Out, fielder, trajectory, relay. */
function handPlay(before: ScoringState, kind: DoublePlayKind): ScoringState {
  const [fielded, pivot] = doublePlayPositions(kind)
  const started = startDoublePlay(before, kind)
  const step = (
    state: ScoringState,
    event: Parameters<typeof scoringReducer>[1]
  ): ScoringState => played(scoringReducer(state, event), false)
  let state = step(before, { type: 'OUTCOME', outcome: 'Ground Out' })
  state = step(state, {
    type: 'FIELDER',
    id: at(before, fielded),
    point: started.pendingPlay!.location!,
    generation: state.generation
  })
  state = step(state, {
    type: 'TRAJECTORY',
    angle: 5,
    generation: state.generation,
    dragged: true
  })
  state = step(state, {
    type: 'DEFENDER',
    id: at(before, pivot),
    point: { ...BASES[2] },
    generation: state.generation
  })
  state = step(state, {
    type: 'RUNNER_DROP',
    id: before.session.liveData.linescore.offense.first!.id,
    to: 2,
    decision: 'out',
    generation: state.generation
  })
  state = step(state, {
    type: 'DEFENDER',
    id: at(before, '1B'),
    point: { ...BASES[1] },
    generation: state.generation
  })
  return step(state, { type: 'DEFENDER', generation: state.generation })
}

/** Each scored runner of the last play: who, why, which out, credits. */
function credits(state: ScoringState): unknown[] {
  return state.session.liveData.plays.allPlays
    .at(-1)!
    .runners.map(runner => [
      runner.details.runner.id,
      runner.details.movementReason,
      runner.movement.outNumber,
      runner.credits.map(credit => `${credit.credit} ${credit.player?.id}`)
    ])
}

const decide = (
  state: ScoringState,
  id: number,
  decision: 'safe' | 'out' | 'back'
): ScoringState =>
  completeMotions(
    scoringReducer(state, {
      type: 'CHAIN_DECIDE',
      id,
      decision,
      generation: state.generation
    })
  )

const bases = (state: ScoringState): Array<number | undefined> => {
  const offense = state.session.liveData.linescore.offense
  return [offense.first?.id, offense.second?.id, offense.third?.id]
}

describe('a ground double play from the menu', function () {
  for (const kind of AT_SECOND)
    for (const presentations of [false, true])
      it(`plays out ${kind} after the trajectory, presentations ${presentations ? 'on' : 'off'}`, function () {
        const before = initial(1, 0, presentations)
        const played = menuPlay(before, kind)
        // Both outs, the bases empty and the play closed with no window.
        expect(played.session.liveData.linescore.outs).equals(2)
        expect(bases(played)).deep.equals([undefined, undefined, undefined])
        expect(played.phase).equals('ready')
        expect(played.correctionWindow).equals(null)
        expect(played.session.pending).equals(null)
        // The same actions and credits as the scorer's hand relay.
        const byHand = handPlay(initial(1, 0, presentations), kind)
        expect(played.log.slice(before.log.length)).deep.equals(
          byHand.log.slice(before.log.length)
        )
        expect(credits(played)).deep.equals(credits(byHand))
        const [fielded, pivot] = doublePlayPositions(kind).map(position =>
          at(before, position)
        )
        const runner = before.session.liveData.linescore.offense.first!.id
        const batter =
          before.session.liveData.plays.currentPlay!.matchup.batter.id
        expect(credits(played)).deep.equals([
          [
            runner,
            'Force Out',
            1,
            [`f_assist ${fielded}`, `f_putout ${pivot}`]
          ],
          [
            batter,
            'Ground Out',
            2,
            [`f_assist ${pivot}`, `f_putout ${at(before, '1B')}`]
          ]
        ])
        expect(
          played.session.liveData.plays.allPlays.at(-1)!.result.eventType
        ).equals('grounded_into_double_play')
      })
  it('throws to 2nd only once the hit has been drawn', function () {
    const before = initial(1, 0, true)
    const started = startDoublePlay(before, '6-4-3')
    let state = scoringReducer(started, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: started.generation,
      dragged: true
    })
    expect(state.presentation?.kind).equals('hit')
    expect(state.session.liveData.linescore.outs).equals(0)
    const hit = state.presentation!
    state = scoringReducer(state, {
      type: 'PRESENTATION_CONTACT',
      id: hit.id,
      generation: state.generation
    })
    state = scoringReducer(state, {
      type: 'PRESENTATION_DONE',
      id: hit.id,
      generation: state.generation,
      stage: 'flight'
    })
    expect(state.presentation).includes({
      kind: 'throw',
      thrower: at(before, 'SS'),
      receiver: at(before, '2B')
    })
    // Nothing more happens until that throw has been drawn.
    expect(state.session.liveData.linescore.outs).equals(0)
    expect(state.past.at(-1)?.label).equals('5° Ground Ball')
  })
  it('draws the stand-in catching the first throw at an empty pivot', function () {
    const before = initial(1, 0, true)
    before.session.liveData.linescore.defense['2B'] = null
    let state = startDoublePlay(before, '6-4-3')
    state = scoringReducer(state, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: state.generation,
      dragged: true
    })
    const hit = state.presentation!
    state = scoringReducer(state, {
      type: 'PRESENTATION_CONTACT',
      id: hit.id,
      generation: state.generation
    })
    state = scoringReducer(state, {
      type: 'PRESENTATION_DONE',
      id: hit.id,
      generation: state.generation,
      stage: 'flight'
    })
    expect(state.presentation).includes({ kind: 'throw', receiver: '2B' })
    const receiver = scoringFieldPlayers(state).find(p => p.standIn === '2B')
    expect(receiver?.receivingBall).equals(true)
    expect(receiver?.position).deep.equals(BASES[2])
    expect(played(state).session.liveData.linescore.outs).equals(2)
  })

  it('routes 3-6-3 and 1-6-3 through the first baseman and the pitcher', function () {
    const before = initial(1)
    for (const [kind, route] of [
      ['3-6-3', ['1B', 'SS', '1B']],
      ['1-6-3', ['P', 'SS', '1B']]
    ] as const) {
      const outs = menuPlay(before, kind)
        .log.slice(before.log.length)
        .filter(action => action.type === 'runnerMovement')
      expect(
        outs.map(action => action.type === 'runnerMovement' && action.fielders)
      ).deep.equals([
        [at(before, route[0]), at(before, route[1])],
        [at(before, route[1]), at(before, route[2])]
      ])
    }
  })
  it('offers no row the pitcher starts while the self-pitch stand-in pitches, and plays the others', function () {
    const before = initial(1)
    before.session.liveData.linescore.defense.P = SELF_PITCH
    before.session.liveData.plays.currentPlay!.matchup.pitcher = SELF_PITCH
    // With a runner on 1st only: the six at second and Caught out, less the
    // pitcher's.
    expect(doublePlayChoices(before)).deep.equals([
      ...AT_SECOND.filter(kind => !kind.startsWith('1-')),
      'caught'
    ])
    expect(doublePlayRows(before).map(row => row.key)).not.includes('1-6-3')
    for (const kind of ['1-6-3', '1-4-3'] as const)
      expect(startDoublePlay(before, kind)).equals(before)
    for (const kind of ['6-4-3', '3-6-3'] as const)
      expect(menuPlay(before, kind).session.liveData.linescore.outs).equals(2)
  })
  it('ends the inning at the force with one out, asking about nobody', function () {
    const before = initial(5, 1)
    const played = menuPlay(before)
    expect(played.runnerChain).equals(undefined)
    expect(played.session.liveData.linescore.outs).equals(0)
    expect(played.session.liveData.linescore.isTopInning).equals(false)
    expect(played.session.liveData.linescore.teams.away.runs).equals(0)
    expect(played.phase).not.equals('chainDecision')
  })
  it('takes the whole relay back with the trajectory, then the menu choice', function () {
    const before = initial(1)
    const played = menuPlay(before)
    expect(played.past.map(step => step.label)).deep.equals([
      'Double Play 6-4-3',
      '5° Ground Ball'
    ])
    const once = scoringReducer(played, { type: 'UNDO' })
    expect(once.phase).equals('trajectory')
    expect(once.session.liveData.linescore.outs).equals(0)
    const twice = scoringReducer(once, { type: 'UNDO' })
    expect(twice.phase).equals('ready')
    expect(twice.session).deep.equals(before.session)
  })
  it('does nothing for a play the menu did not start, or a caught out', function () {
    const state = initial(1)
    continueDoublePlay(state)
    expect(state).deep.equals(initial(1))
    const caught = startDoublePlay(initial(1), 'caught')
    const copy = structuredClone(caught)
    continueDoublePlay(caught)
    expect(caught).deep.equals(copy)
  })
})

describe('the runners a ground double play leaves', function () {
  it('asks the runner from 2nd, now on 3rd, with Back open at once', function () {
    const played = menuPlay(initial(3))
    expect(played.phase).equals('chainDecision')
    expect(played.correctionWindow).equals(null)
    expect(played.runnerChain).deep.equals({
      pushed: [{ playerId: 3, from: 2, to: 3 }]
    })
    expect(chainBackError(played, 3)).equals(undefined)
    // No timer while he is asked.
    const ticked = scoringReducer(played, {
      type: 'TIMER_TICK',
      elapsedMs: 1000,
      generation: played.generation,
      revision: played.session.meta.sequence
    })
    expect(ticked).equals(played)
    const back = decide(played, 3, 'back')
    expect(bases(back)).deep.equals([undefined, 3, undefined])
    expect(back.session.liveData.linescore.outs).equals(2)
    expect(back.phase).equals('correctionWindow')
    expect(back.correctionWindow?.remainingMs).equals(5000)
    const safe = decide(played, 3, 'safe')
    expect(bases(safe)).deep.equals([undefined, undefined, 3])
    expect(safe.phase).equals('correctionWindow')
  })
  it('puts him out at 3rd with the hand drag’s Out, from the ball’s holder', function () {
    const played = menuPlay(initial(3))
    let out = decide(played, 3, 'out')
    expect(out.phase).equals('chooseDefender')
    expect(out.runnerAction).includes({ thrower: at(played, '1B'), to: 3 })
    out = completeMotions(
      scoringReducer(out, {
        type: 'DEFENDER',
        id: at(played, '3B'),
        point: { ...BASES[3] },
        generation: out.generation
      })
    )
    out = completeMotions(
      scoringReducer(out, { type: 'DEFENDER', generation: out.generation })
    )
    // The third out ends the half.
    expect(out.session.liveData.linescore.isTopInning).equals(false)
    expect(out.runnerChain).equals(undefined)
  })
  it('lets the runner from 3rd, with nobody behind him, score or go back', function () {
    const played = menuPlay(initial(5))
    expect(played.phase).equals('chainDecision')
    expect(played.runnerChain?.pushed).deep.equals([
      { playerId: 4, from: 3, to: 4 }
    ])
    expect(chainBackError(played, 4)).equals(undefined)
    const back = decide(played, 4, 'back')
    expect(bases(back)).deep.equals([undefined, undefined, 4])
    expect(back.session.liveData.linescore.teams.away.runs).equals(0)
    expect(back.phase).equals('correctionWindow')
    const safe = decide(played, 4, 'safe')
    expect(safe.session.liveData.linescore.teams.away.runs).equals(1)
    // The bases are empty: the play closes with no window.
    expect(safe.phase).equals('ready')
  })
  it('asks both runners with the bases loaded; home goes Back only once 3rd is Out', function () {
    const played = menuPlay(initial(7))
    expect(played.runnerChain?.pushed).deep.equals([
      { playerId: 3, from: 2, to: 3 },
      { playerId: 4, from: 3, to: 4 }
    ])
    expect(chainBackError(played, 3)).equals(undefined)
    expect(chainBackError(played, 4)).equals(
      'He can go back only once the runner behind him is out.'
    )
    expect(decide(played, 4, 'back')).equals(completeMotions(played))
    // A Back behind him does not open it.
    const third = decide(played, 3, 'back')
    expect(third.phase).equals('chainDecision')
    expect(chainBackError(third, 4)).not.equals(undefined)
    const scored = decide(third, 4, 'safe')
    expect(bases(scored)).deep.equals([undefined, 3, undefined])
    expect(scored.session.liveData.linescore.teams.away.runs).equals(1)
    expect(scored.phase).equals('correctionWindow')
    expect(scored.correctionWindow?.remainingMs).equals(5000)
    // Undo: the last answer, the one before, then the relay, then the menu.
    expect(scored.past.map(step => step.label)).deep.equals([
      'Double Play 6-4-3',
      '5° Ground Ball',
      'Back Player 3',
      'Safe Player 4'
    ])
    const one = scoringReducer(scored, { type: 'UNDO' })
    expect(one.phase).equals('chainDecision')
    expect(one.runnerChain?.pushed[0].decision).equals('back')
    expect(one.runnerChain?.pushed[1].decision).equals(undefined)
    const two = scoringReducer(one, { type: 'UNDO' })
    expect(
      two.runnerChain?.pushed.every(runner => runner.decision == null)
    ).equals(true)
    const three = scoringReducer(two, { type: 'UNDO' })
    expect(three.phase).equals('trajectory')
    expect(three.runnerChain).equals(undefined)
    expect(scoringReducer(three, { type: 'UNDO' }).phase).equals('ready')
  })
  it('calls the runner from 2nd out only once the runner headed home has answered', function () {
    const played = menuPlay(initial(7))
    expect(chainOutError(played, 3)).equals(
      'Decide the runner headed home first'
    )
    expect(chainOutError(played, 4)).equals(undefined)
    expect(decide(played, 3, 'out')).equals(completeMotions(played))
    const scored = decide(played, 4, 'safe')
    expect(chainOutError(scored, 3)).equals(undefined)
    let out = decide(scored, 3, 'out')
    expect(out.runnerAction).includes({ thrower: at(played, '1B'), to: 3 })
    out = completeMotions(
      scoringReducer(out, {
        type: 'DEFENDER',
        id: at(played, '3B'),
        point: { ...BASES[3] },
        generation: out.generation
      })
    )
    out = completeMotions(
      scoringReducer(out, { type: 'DEFENDER', generation: out.generation })
    )
    // That Out is the third: the half ends.
    expect(out.session.liveData.linescore.isTopInning).equals(false)
    expect(out.runnerChain).equals(undefined)
  })
})

/** A Caught out from `before`, caught by `position` at `point`, angle 20°. */
function caughtPlay(
  before: ScoringState,
  position: Position,
  point: { x: number; z: number },
  angle = 20
): ScoringState {
  let state = scoringReducer(before, {
    type: 'DOUBLE_PLAY',
    kind: 'caught',
    contactKind: 'swing'
  })
  state = scoringReducer(state, {
    type: 'FIELDER',
    id: at(before, position),
    point,
    generation: state.generation
  })
  return played(
    scoringReducer(state, {
      type: 'TRAJECTORY',
      angle,
      generation: state.generation,
      dragged: true
    }),
    false
  )
}

/** The runner movements logged since `before`. */
function movements(before: ScoringState, after: ScoringState): unknown[] {
  return after.log
    .slice(before.log.length)
    .filter(action => action.type === 'runnerMovement')
}

/** The same catch scored by hand, the runner on `base` put back out there. */
function handCaught(
  before: ScoringState,
  position: Position,
  point: { x: number; z: number },
  base: number,
  receiver?: Position
): ScoringState {
  const step = (
    state: ScoringState,
    event: Parameters<typeof scoringReducer>[1]
  ): ScoringState => played(scoringReducer(state, event), false)
  let state = step(before, { type: 'OUTCOME', outcome: 'Ball Caught' })
  state = step(state, {
    type: 'FIELDER',
    id: at(before, position),
    point,
    generation: state.generation
  })
  state = step(state, {
    type: 'TRAJECTORY',
    angle: 20,
    generation: state.generation,
    dragged: true
  })
  state = step(state, {
    type: 'RUNNER_PROPOSE',
    id: bases(before)[base - 1]!,
    to: base
  })
  state = step(state, { type: 'RUNNER_DECIDE', decision: 'out' })
  state = step(state, { type: 'RUNNER_REASON', reason: 'Did Not Tag Up' })
  if (receiver != null)
    state = step(state, {
      type: 'DEFENDER',
      id: at(before, receiver),
      point: { ...BASES[base] },
      generation: state.generation
    })
  return step(state, { type: 'DEFENDER', generation: state.generation })
}

describe('a Caught out with one runner on', function () {
  for (const presentations of [false, true])
    for (const [base, position, point, receiver] of [
      [1, 'CF', { x: 0, z: -90 }, '1B'],
      [1, '1B', { x: 24, z: -30 }, undefined],
      [3, 'LF', { x: -50, z: -70 }, '3B'],
      [3, '3B', { x: -24, z: -28 }, undefined]
    ] as const)
      it(`doubles off the runner on ${base === 1 ? '1st' : '3rd'} caught by ${position}, presentations ${presentations ? 'on' : 'off'}`, function () {
        const before = initial(base === 1 ? 1 : 4, 0, presentations)
        const runner = bases(before)[base - 1]!
        const done = caughtPlay(before, position, point)
        // Two outs, the bases empty, and the play closed with no window.
        expect(done.session.liveData.linescore.outs).equals(2)
        expect(bases(done)).deep.equals([undefined, undefined, undefined])
        expect(done.phase).equals('ready')
        expect(done.correctionWindow).equals(null)
        const moved = movements(before, done)
        expect(moved).deep.equals(
          movements(
            before,
            handCaught(
              initial(base === 1 ? 1 : 4, 0, presentations),
              position,
              point,
              base,
              receiver
            )
          )
        )
        expect(moved).length(1)
        expect(moved[0]).includes({
          runner,
          to: base === 1 ? '1B' : '3B',
          out: true,
          reason: 'Ball Caught'
        })
        // A throw from the catcher to the baseman, or the baseman's own tag.
        expect((moved[0] as { fielders: number[] }).fielders).deep.equals(
          receiver == null
            ? [at(before, position)]
            : [at(before, position), at(before, receiver)]
        )
        // The whole double off comes back with the trajectory.
        expect(done.past.map(entry => entry.label)).deep.equals([
          'Double Play: caught out',
          `Fielded by ${done.session.gameData.players[at(before, position)].fullName}`,
          '20° Line Drive'
        ])
        const undone = scoringReducer(done, { type: 'UNDO' })
        expect(undone.phase).equals('trajectory')
        expect(undone.session.liveData.linescore.outs).equals(0)
      })
  it('refuses a grounder: the trajectory is raised to 10°', function () {
    const before = initial(1)
    const done = caughtPlay(before, 'CF', { x: 0, z: -90 }, -20)
    expect(done.past.at(-1)?.label).equals('10° Line Drive')
    expect(
      done.log.find(
        action => action.type === 'ballInPlay' && action.launchAngle != null
      )
    ).includes({ launchAngle: 10 })
    expect(done.session.liveData.linescore.outs).equals(2)
  })
  it('asks once who took the throw at 2nd, with the standard prompt and no timer', function () {
    for (const presentations of [false, true]) {
      const before = initial(2, 0, presentations)
      const asked = caughtPlay(before, 'LF', { x: -50, z: -70 })
      expect(asked.phase).equals('chooseDefender')
      expect(asked.correctionWindow).equals(null)
      expect(fieldStageInstruction(asked)).equals(
        'Tap or drag the next defender, or hit Done to finish the out.'
      )
      expect(asked.runnerAction).includes({
        playerId: 3,
        from: 2,
        to: 2,
        decision: 'out',
        thrower: at(before, 'LF')
      })
      // Done: the catcher's own tag.
      const tagged = played(
        scoringReducer(asked, {
          type: 'DEFENDER',
          generation: asked.generation
        }),
        false
      )
      expect(movements(before, tagged)).deep.equals([
        {
          type: 'runnerMovement',
          runner: 3,
          to: '2B',
          out: true,
          reason: 'Ball Caught',
          fielders: [at(before, 'LF')],
          locations: [{ ...BASES[2] }],
          runnerLocation: { ...BASES[2] }
        }
      ])
      expect(tagged.phase).equals('ready')
      expect(tagged.session.liveData.linescore.outs).equals(2)
      // A defender tapped: the throw to him at 2nd is the out, nobody else asked.
      const transfer = scoringReducer(asked, {
        type: 'DEFENDER',
        id: at(before, 'SS'),
        point: standing('SS'),
        generation: asked.generation
      })
      if (presentations) {
        const sequence = transfer.presentation
        if (sequence?.kind !== 'throw')
          throw new Error('Expected a transfer to second')
        expect(sequence.to).includes(BASES[2])
        const receiver = sequence.players.find(
          p => p.playerId === at(before, 'SS')
        )
        expect(receiver?.position).deep.equals(BASES[2])
      }
      const thrown = played(transfer, false)
      expect(thrown.phase).equals('ready')
      const [out] = movements(before, thrown) as Array<{ fielders: number[] }>
      expect(out.fielders).deep.equals([at(before, 'LF'), at(before, 'SS')])
      expect(out).includes({ runner: 3, to: '2B', reason: 'Ball Caught' })
      expect(out).has.deep.property('locations', [{ x: -50, z: -70 }, BASES[2]])
      expect(out).has.deep.property('runnerLocation', BASES[2])
      expect(thrown.session.liveData.linescore.outs).equals(2)
      expect(thrown.past.at(-1)?.label).equals(
        `Throw to ${thrown.session.gameData.players[at(before, 'SS')].fullName}`
      )
      // Undo returns to the question.
      expect(scoringReducer(thrown, { type: 'UNDO' }).phase).equals(
        'chooseDefender'
      )
    }
  })
  it('doubles off nobody before the catch is in the game', function () {
    const state = initial(1)
    const started = startDoublePlay(state, 'caught')
    started.pendingPlay!.trajectoryAccepted = true
    const copy = structuredClone(started)
    continueDoublePlay(started)
    expect(started).deep.equals(copy)
  })
})

describe('a Caught out with several runners on', function () {
  const drop = (
    state: ScoringState,
    position: Position,
    point: { x: number; z: number }
  ): ScoringState =>
    played(
      scoringReducer(state, {
        type: 'TAG_BASE',
        id: at(state, position),
        point,
        generation: state.generation
      }),
      false
    )
  for (const presentations of [false, true])
    it(`waits for the tagging defender's drop on an occupied base, presentations ${presentations ? 'on' : 'off'}`, function () {
      const before = initial(5, 0, presentations)
      const asked = caughtPlay(before, 'RF', { x: 50, z: -70 })
      expect(asked.phase).equals('tagBase')
      expect(asked.correctionWindow).equals(null)
      expect(tagBases(asked)).deep.equals([1, 3])
      expect(fieldStageInstruction(asked)).equals(
        'Drag the defender who tagged a base to that base.'
      )
      // No timer and nothing else moves it on.
      expect(
        scoringReducer(asked, {
          type: 'TIMER_TICK',
          elapsedMs: 9000,
          generation: asked.generation,
          revision: asked.session.meta.sequence
        })
      ).equals(asked)
      // Far from any base, or on the empty 2nd: refused.
      expect(drop(asked, '1B', { x: 10, z: -30 })).equals(asked)
      expect(drop(asked, '2B', { ...BASES[2] })).equals(asked)
      expect(
        scoringReducer(asked, {
          type: 'TAG_BASE',
          id: at(asked, '1B'),
          point: { ...BASES[1] },
          generation: asked.generation + 1
        })
      ).equals(asked)
      // Within TAG_RADIUS of 1st: the catcher's throw to 1B there.
      const near = { x: BASES[1].x + TAG_RADIUS - 0.5, z: BASES[1].z }
      expect(
        drop(asked, '1B', { x: BASES[1].x + TAG_RADIUS + 0.5, z: BASES[1].z })
      ).equals(asked)
      const tagged = drop(asked, '1B', near)
      const [out] = movements(before, tagged) as Array<{ fielders: number[] }>
      expect(out).includes({
        runner: 2,
        to: '1B',
        out: true,
        reason: 'Ball Caught'
      })
      expect(out.fielders).deep.equals([at(before, 'RF'), at(before, '1B')])
      expect(bases(tagged)).deep.equals([undefined, undefined, 4])
      expect(tagged.session.liveData.linescore.outs).equals(2)
      // The runner left gets the five-second window.
      expect(tagged.phase).equals('correctionWindow')
      expect(tagged.correctionWindow?.remainingMs).equals(5000)
      expect(tagged.past.at(-1)?.label).equals(
        `Tag 1st ${tagged.session.gameData.players[at(before, '1B')].fullName}`
      )
      // Undo returns to the drop.
      const undone = scoringReducer(tagged, { type: 'UNDO' })
      expect(undone.phase).equals('tagBase')
      expect(bases(undone)).deep.equals([2, undefined, 4])
      // The catcher dragged to 3rd: his own tag there.
      const own = drop(asked, 'RF', { ...BASES[3] })
      expect(movements(before, own)).deep.equals([
        {
          type: 'runnerMovement',
          runner: 4,
          to: '3B',
          out: true,
          reason: 'Ball Caught',
          fielders: [at(before, 'RF')],
          locations: [{ ...BASES[3] }],
          runnerLocation: { ...BASES[3] }
        }
      ])
      expect(bases(own)).deep.equals([2, undefined, undefined])
    })
  it('lights only the occupied bases, and sends a stand-in where nobody plays', function () {
    const before = initial(6)
    before.session.liveData.linescore.defense.SS = null
    const asked = caughtPlay(before, 'CF', { x: 0, z: -90 })
    expect(tagBases(asked)).deep.equals([2, 3])
    const tagged = played(
      scoringReducer(asked, {
        type: 'TAG_BASE',
        id: 'SS',
        point: { ...BASES[2] },
        generation: asked.generation
      }),
      false
    )
    const [out] = movements(before, tagged) as Array<{ fielders: unknown[] }>
    expect(out.fielders).deep.equals([at(before, 'CF'), 'SS'])
    expect(bases(tagged)).deep.equals([undefined, undefined, 4])
    // Who is not in the field is refused.
    expect(
      scoringReducer(asked, {
        type: 'TAG_BASE',
        id: '2B',
        point: { x: Number.NaN, z: 0 },
        generation: asked.generation
      })
    ).equals(asked)
  })
})

/** The menu's `kind` with its trajectory in and nothing drawn yet. */
function released(
  before: ScoringState,
  kind: DoublePlayKind,
  contactKind: 'swing' | 'bunt' = 'swing'
): ScoringState {
  const started = scoringReducer(before, {
    type: 'DOUBLE_PLAY',
    kind,
    contactKind
  })
  return scoringReducer(started, {
    type: 'TRAJECTORY',
    angle: 5,
    generation: started.generation,
    dragged: true
  })
}

const undo = (state: ScoringState): ScoringState =>
  scoringReducer(state, { type: 'UNDO' })
const runs = (state: ScoringState): number | undefined =>
  state.session.liveData.linescore.teams.away.runs
const outs = (state: ScoringState): number =>
  state.session.liveData.linescore.outs

/** Closes the play and hands back what was stored of it. */
function closed(
  state: ScoringState
): ScoringState['session']['liveData']['plays']['allPlays'][number] {
  const done = scoringReducer(state, { type: 'CLOSE_PLAY' })
  // The next batter may still be on base in the fixture's short order.
  expect(done.phase).to.be.oneOf(['ready', 'awaitingBatter'])
  return done.session.liveData.plays.allPlays.at(-1)!
}

/** The out at `base` of the runner being asked, thrown to `position`. */
function thrownOut(
  state: ScoringState,
  position: Position,
  base: number
): ScoringState {
  const out = played(
    scoringReducer(state, {
      type: 'DEFENDER',
      id: at(state, position),
      point: { ...BASES[base] },
      generation: state.generation
    }),
    false
  )
  return out.phase === 'chooseDefender'
    ? played(
        scoringReducer(out, { type: 'DEFENDER', generation: out.generation }),
        false
      )
    : out
}

describe('a 1-2-3 from the menu', function () {
  for (const presentations of [false, true])
    for (const contact of ['swing', 'bunt'] as const)
      it(`forces the runner from 3rd at home, then the batter, ${contact}, presentations ${presentations ? 'on' : 'off'}`, function () {
        const before = initial(7, 0, presentations)
        const batter =
          before.session.liveData.plays.currentPlay!.matchup.batter.id
        const asked = played(released(before, '1-2-3', contact))
        expect(outs(asked)).equals(2)
        expect(runs(asked)).equals(0)
        expect(asked.phase).equals('chainDecision')
        expect(asked.correctionWindow).equals(null)
        expect(asked.runnerChain?.pushed).deep.equals([
          { playerId: 2, from: 1, to: 2 },
          { playerId: 3, from: 2, to: 3 }
        ])
        const done = decide(decide(asked, 3, 'safe'), 2, 'safe')
        expect(done.phase).equals('correctionWindow')
        expect(done.correctionWindow?.remainingMs).equals(5000)
        expect(bases(done)).deep.equals([undefined, 2, 3])
        const play = closed(done)
        expect(play.result.rbi ?? 0).equals(0)
        const stored = play.runners
          .filter(runner => runner.movement.isOut)
          .map(runner => [
            runner.details.runner.id,
            runner.movement.outNumber,
            runner.credits.map(
              credit => `${credit.credit} ${credit.player?.id}`
            )
          ])
        expect(stored).deep.equals([
          [
            4,
            1,
            [`f_assist ${at(before, 'P')}`, `f_putout ${at(before, 'C')}`]
          ],
          [
            batter,
            2,
            [`f_assist ${at(before, 'C')}`, `f_putout ${at(before, '1B')}`]
          ]
        ])
      })
  it('lets the runner from 1st go back, and never the one from 2nd ahead of him', function () {
    const asked = menuPlay(initial(7), '1-2-3')
    expect(chainBackError(asked, 2)).equals(undefined)
    const hint = 'He can go back only once the runner behind him is out.'
    expect(chainBackError(asked, 3)).equals(hint)
    const back = decide(asked, 2, 'back')
    expect(back.phase).equals('chainDecision')
    expect(chainBackError(back, 3)).equals(hint)
    const done = decide(back, 3, 'safe')
    expect(bases(done)).deep.equals([2, undefined, 3])
    expect(outs(done)).equals(2)
  })
  it('ends the half at home with one out, no run and nobody asked', function () {
    const done = menuPlay(initial(7, 1), '1-2-3')
    expect(done.runnerChain).equals(undefined)
    expect(done.session.liveData.linescore.isTopInning).equals(false)
    expect(runs(done)).equals(0)
    expect(done.fieldersReturn).equals(undefined)
  })
  it('plays through a stand-in catcher', function () {
    const before = initial(7, 0, true)
    before.session.liveData.linescore.defense.C = null
    const asked = played(released(before, '1-2-3'))
    expect(outs(asked)).equals(2)
    expect(asked.phase).equals('chainDecision')
  })
  it('takes back the answers, the relay, then the menu choice', function () {
    const before = initial(7)
    const asked = menuPlay(before, '1-2-3')
    const done = decide(decide(asked, 3, 'safe'), 2, 'safe')
    const again = undo(undo(done))
    expect(again.phase).equals('chainDecision')
    expect(outs(again)).equals(2)
    const relay = undo(again)
    expect(relay.phase).equals('trajectory')
    expect(outs(relay)).equals(0)
    const start = undo(relay)
    expect(start.phase).equals('ready')
    expect(start.session).deep.equals(before.session)
  })
})

describe('a 5-4 from the menu', function () {
  for (const presentations of [false, true])
    for (const contact of ['swing', 'bunt'] as const)
      it(`forces the runners at 3rd and 2nd and leaves the batter on 1st, ${contact}, presentations ${presentations ? 'on' : 'off'}`, function () {
        const before = initial(3, 0, presentations)
        const batter =
          before.session.liveData.plays.currentPlay!.matchup.batter.id
        const done = played(released(before, '5-4', contact))
        expect(outs(done)).equals(2)
        expect(bases(done)).deep.equals([batter, undefined, undefined])
        expect(done.runnerChain).equals(undefined)
        expect(done.phase).equals('correctionWindow')
        const play = closed(done)
        expect(play.result.eventType).equals('grounded_into_double_play')
        expect(play.result.rbi ?? 0).equals(0)
        const third = at(before, '3B')
        expect(
          play.runners
            .filter(runner => runner.movement.isOut)
            .map(runner => [
              runner.details.runner.id,
              runner.movement.outNumber,
              runner.credits.map(
                credit => `${credit.credit} ${credit.player?.id}`
              )
            ])
        ).deep.equals([
          [3, 1, [`f_putout ${third}`]],
          [2, 2, [`f_assist ${third}`, `f_putout ${at(before, '2B')}`]]
        ])
      })
  it('asks the runner from 3rd with the bases loaded: Safe scores, Back returns, Out ends the half', function () {
    const asked = menuPlay(initial(7), '5-4')
    expect(asked.phase).equals('chainDecision')
    expect(asked.runnerChain?.pushed).deep.equals([
      { playerId: 4, from: 3, to: 4 }
    ])
    const safe = decide(asked, 4, 'safe')
    expect(runs(safe)).equals(1)
    expect(safe.correctionWindow?.remainingMs).equals(5000)
    expect(closed(safe).result.rbi ?? 0).equals(0)
    const back = decide(asked, 4, 'back')
    expect(runs(back)).equals(0)
    expect(bases(back)[2]).equals(4)
    expect(outs(back)).equals(2)
    const out = thrownOut(decide(asked, 4, 'out'), 'C', 0)
    expect(out.session.liveData.linescore.isTopInning).equals(false)
    expect(runs(out)).equals(0)
  })
  it('ends the half at 2nd with one out and no run', function () {
    const done = menuPlay(initial(7, 1), '5-4')
    expect(done.runnerChain).equals(undefined)
    expect(done.session.liveData.linescore.isTopInning).equals(false)
    expect(runs(done)).equals(0)
  })
  for (const position of ['3B', '2B'] as const)
    it(`plays through a stand-in at ${position}`, function () {
      const before = initial(3, 0, true)
      before.session.liveData.linescore.defense[position] = null
      const done = played(released(before, '5-4'))
      expect(outs(done)).equals(2)
      expect(done.phase).equals('correctionWindow')
    })
  it('takes the relay back with the trajectory, then the menu choice', function () {
    const before = initial(7)
    const asked = menuPlay(before, '5-4')
    const relay = undo(asked)
    expect(relay.phase).equals('trajectory')
    expect(outs(relay)).equals(0)
    expect(undo(relay).session).deep.equals(before.session)
  })
})

/** Every throw drawn while `state` plays out. */
function throwsOf(
  state: ScoringState
): Array<
  Extract<NonNullable<ScoringState['presentation']>, { kind: 'throw' }>
> {
  const thrown = []
  for (let count = 0; count < 20 && state.presentation != null; count++) {
    const sequence = state.presentation
    if (sequence.kind === 'throw') thrown.push(sequence)
    state = scoringReducer(
      state,
      sequence.kind === 'hit' && sequence.stage === 'swing'
        ? {
            type: 'PRESENTATION_CONTACT',
            id: sequence.id,
            generation: state.generation
          }
        : {
            type: 'PRESENTATION_DONE',
            id: sequence.id,
            generation: state.generation,
            stage: sequence.stage
          }
    )
  }
  return thrown
}

describe('the relay’s runs on the field', function () {
  it('has the receivers of a 1-2-3 run to their bases from where they were drawn', function () {
    const before = initial(7, 0, true)
    const thrown = throwsOf(released(before, '1-2-3')).filter(
      sequence => !sequence.unassisted
    )
    expect(thrown.map(sequence => sequence.receiver)).deep.equals([
      at(before, 'C'),
      at(before, '1B')
    ])
    for (const [index, base] of [0, 1].entries()) {
      expect(thrown[index].receiverFrom).not.equals(undefined)
      expect(thrown[index].receiverFrom).not.deep.equals(BASES[base])
      expect(thrown[index].runs).equals(undefined)
    }
  })
  it('has the runner from 1st and the second baseman run during a 5-4’s throw', function () {
    const before = initial(3, 0, true)
    const [thrown] = throwsOf(released(before, '5-4')).filter(
      sequence => !sequence.unassisted
    )
    expect(thrown.receiver).equals(at(before, '2B'))
    expect(thrown.runs).equals(true)
    expect(thrown.receiverFrom).not.equals(undefined)
  })
  it('leaves the six other plays’ throws as they are', function () {
    for (const kind of AT_SECOND)
      for (const thrown of throwsOf(released(initial(1, 0, true), kind))) {
        expect(thrown.runs, kind).equals(undefined)
        expect(thrown.receiverFrom, kind).equals(undefined)
      }
  })
})

describe('answers and Undo on the field', function () {
  /** The one motion of `id` still to be drawn. */
  const moving = (
    state: ScoringState,
    id: number
  ): ScoringState['motions'][number] | undefined =>
    state.motions.find(motion => !motion.complete && motion.playerId === id)
  const answer = (
    state: ScoringState,
    id: number,
    decision: 'safe' | 'out' | 'back'
  ): ScoringState =>
    scoringReducer(state, {
      type: 'CHAIN_DECIDE',
      id,
      decision,
      generation: state.generation
    })
  it('runs a runner answered Back from the new base to his old one', function () {
    for (const [mask, kind, id, from, to] of [
      [7, '1-2-3', 2, 2, 1],
      [7, '5-4', 4, 0, 3],
      [3, '6-4-3', 3, 3, 2]
    ] as const) {
      const asked = menuPlay(initial(mask), kind)
      const motion = moving(answer(asked, id, 'back'), id)
      expect(motion?.waypoints[0], kind).deep.equals(BASES[from])
      expect(motion?.waypoints.at(-1), kind).deep.equals(BASES[to])
    }
  })
  it('lets the other runner answer while the first still runs back', function () {
    const running = answer(menuPlay(initial(7), '1-2-3'), 2, 'back')
    expect(running.phase).equals('chainDecision')
    const both = answer(running, 3, 'safe')
    expect(both.motions.filter(motion => motion.playerId === 2)).length(1)
    const done = completeMotions(both)
    expect(done.phase).equals('correctionWindow')
    expect(bases(done)).deep.equals([2, undefined, 3])
  })
  it('keeps the runner put out on his way to the dugout, then off the field', function () {
    const asked = menuPlay(initial(7), '1-2-3')
    let state = decide(asked, 3, 'safe')
    state = answer(state, 2, 'back')
    expect(
      scoringFieldPlayers(state).some(player => player.playerId === 2)
    ).equals(true)
    const undone = undo(state)
    expect(undone.phase).equals('chainDecision')
    expect(
      undone.runnerChain?.pushed.find(runner => runner.playerId === 2)?.decision
    ).equals(undefined)
    // He turns round from where he was, and can be answered on the way.
    expect(moving(undone, 2)?.waypoints.at(-1)).deep.equals(BASES[2])
    expect(completeMotions(answer(undone, 2, 'safe')).phase).equals(
      'correctionWindow'
    )
  })
  it('stays on the trajectory while the players run back after an Undo of the relay', function () {
    for (const [mask, kind] of [
      [7, '1-2-3'],
      [3, '5-4'],
      [1, '6-4-3']
    ] as const) {
      const undone = undo(menuPlay(initial(mask), kind))
      expect(undone.phase, kind).equals('trajectory')
      expect(
        undone.motions.some(motion => !motion.complete),
        kind
      ).equals(true)
      const still = completeMotions(undone)
      expect(still.phase, kind).equals('trajectory')
      expect(still.pendingPlay).deep.equals(undone.pendingPlay)
      // A second Undo, with nobody arrived, is ready to score at once.
      const start = undo(undone)
      expect(start.phase, kind).equals('ready')
      expect(doublePlayChoices(start), kind).include(kind)
      expect(completeMotions(start).phase, kind).equals('ready')
    }
  })
  it('sends the fielders back once a double play closes, and not after any other close', function () {
    expect(menuPlay(initial(1)).fieldersReturn).equals(true)
    expect(
      caughtPlay(initial(1), '1B', { x: 24, z: -30 }).fieldersReturn
    ).equals(true)
    const waiting = menuPlay(initial(3), '5-4')
    expect(waiting.fieldersReturn).equals(undefined)
    const byHand = scoringReducer(waiting, { type: 'CLOSE_PLAY' })
    expect(byHand.fieldersReturn).equals(true)
    const byTimer = scoringReducer(waiting, {
      type: 'TIMER_TICK',
      elapsedMs: 9000,
      generation: waiting.generation,
      revision: waiting.session.meta.sequence
    })
    expect(byTimer.phase).equals('ready')
    expect(byTimer.fieldersReturn).equals(true)
    // So does one closed by the next pitch, said in the correction window.
    const said = scoringReducer(waiting, {
      type: 'DICTATED',
      transcript: 'ball one',
      actions: [{ type: 'pitch', call: 'B' }]
    })
    expect(said.session.liveData.linescore.balls).equals(1)
    expect(said.pendingPlay).equals(null)
    expect(said.fieldersReturn).equals(true)
    // An ordinary ground out, scored by hand, closes as it did.
    expect(handPlay(initial(1), '6-4-3').fieldersReturn).equals(undefined)
    // The next step of the game ends it.
    const next = scoringReducer(byHand, { type: 'OUTCOME', outcome: 'Single' })
    expect(next.fieldersReturn).equals(undefined)
  })

  it('brings everyone back through two and three Undos of a Caught out, and scores it again', function () {
    const point = { x: 24, z: -30 }
    const before = initial(1)
    const done = caughtPlay(before, '1B', point)
    const steps = ['trajectory', 'locateFielder', 'ready'] as const
    let state = done
    let drawn = scoringFieldPlayers(done)
    for (const phase of steps) {
      state = undo(state)
      expect(state.phase).equals(phase)
      const first = scoringFieldPlayers(state, drawn)
      for (const player of first) {
        const old = drawn.find(item => item.id === player.id)
        const from = old?.position ?? { x: -32, z: 6 }
        // Whoever was off the field comes from the dugout.
        if (old != null || player.playerId === 2)
          expect(
            Math.hypot(player.position.x - from.x, player.position.z - from.z),
            `${phase} ${player.id}`
          ).lessThan(0.01)
      }
      expect(moving(state, 2)?.waypoints.at(-1), phase).deep.equals(BASES[1])
      // His walk ends in this state, and changes nothing else in it.
      const still = completeMotions(state)
      expect(still.phase).equals(phase)
      expect(still.pendingPlay).deep.equals(state.pendingPlay)
      expect(still.session).equals(state.session)
      const there = scoringFieldPlayers(still).find(
        player => player.playerId === 2
      )
      expect(there?.position, phase).deep.equals(BASES[1])
      for (const player of first) advancePlayer(player, 0.05)
      drawn = first
    }
    // From the second Undo, mid-run, the play is scored again.
    const twice = undo(undo(done))
    const placed = scoringReducer(twice, {
      type: 'FIELDER',
      id: at(before, '1B'),
      point,
      generation: twice.generation
    })
    expect(placed.phase).equals('trajectory')
    const again = played(
      scoringReducer(placed, {
        type: 'TRAJECTORY',
        angle: 20,
        generation: placed.generation,
        dragged: true
      }),
      false
    )
    expect(again.phase).equals('ready')
    expect(again.session.liveData.linescore.outs).equals(2)
    expect(movements(before, again)).deep.equals(movements(before, done))
  })
})
