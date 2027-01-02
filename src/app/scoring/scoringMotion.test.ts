import { create } from '@react-three/test-renderer'
import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import React from 'react'

import { POSITIONS } from '../../common/scoring/state'
import { apart, DrawnField } from '../../test/drawnField'
import { completeMotions, singleCorrection } from '../../test/scoringHelpers'
import { PLAN_SWAPPED } from '../../test/scoringPlans'
import { scoringSession } from '../../test/scoringSession'
import {
  advancePlayer,
  BASES,
  type FieldPlayer,
  onHisWay,
  takeUp
} from '../field/fieldModel'
import { FieldScene } from '../field/FieldScene'
import { Player } from '../field/Player'
import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../practice/placeholderTeams'
import { PracticeClient } from '../practice/practiceClient'
import { PRACTICE_GAME_ID } from '../practice/practiceGame'
import { PracticeScoringSource } from '../practice/practiceSource'
import { gameFixture } from './isUnscoredGame.test'
import { overrideDraftOf } from './overrideModel'
import {
  copyState,
  initialScoringState,
  resumedScoringState,
  scoringReducer
} from './scoringMachine'
import {
  returnPlayers,
  scoringDefensiveRoute,
  scoringFieldPlayers
} from './scoringMotion'
import { playerRef } from './scoringSelectors'
import type { ScoringEvent, ScoringState } from './scoringTypes'
/** The field asks the browser for a frame once it is warm; Node has none. */
function standInFrames(): void {
  const saved = [
    globalThis.requestAnimationFrame,
    globalThis.cancelAnimationFrame
  ] as const
  before(function () {
    globalThis.requestAnimationFrame ??= () => 0
    globalThis.cancelAnimationFrame ??= () => undefined
  })
  after(function () {
    ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved
  })
}

describe('owned runner animations', function () {
  standInFrames()

  it('finishes a strikeout between sparse field frames before accepting strike one for the next batter', async function () {
    let state = initialScoringState(scoringSession(gameFixture), true)
    const nextPitch = { type: 'PITCH', kind: 'called' } as const
    for (const kind of ['called', 'called', 'swing'] as const) {
      state = scoringReducer(state, { type: 'PITCH', kind })
      const { id, generation, stage } = state.presentation!
      expect(scoringReducer(state, nextPitch)).equals(state)
      state = scoringReducer(state, {
        type: 'PRESENTATION_DONE',
        id,
        generation,
        stage
      })
    }
    expect(state.phase).equals('runnerMovement')
    expect(scoringReducer(state, nextPitch)).equals(state)
    const { id, generation } = state.motions[0]
    expect(
      scoringReducer(state, {
        type: 'MOTION_DONE',
        id,
        generation: generation + 1
      })
    ).equals(state)
    const completions: Array<[string, number]> = []
    let players = scoringFieldPlayers(state)
    const scene = (paused = false): React.ReactElement =>
      React.createElement(FieldScene, {
        players,
        selected: '',
        view: 'home',
        zoom: 1,
        onSelect: () => undefined,
        presentationPaused: paused,
        activeMotionTime: true,
        onMovementComplete: (id, generation) => {
          completions.push([id, generation])
          state = scoringReducer(state, { type: 'MOTION_DONE', id, generation })
        }
      })
    let requests = 0
    const renderer = await create(scene(), {
      onCreated: root => {
        root.set({
          invalidate: () => {
            requests++
          }
        })
      }
    })
    try {
      const first = players.find(player => player.motion?.id === id)!
      const start = { ...first.position }
      const before = requests
      await renderer.advanceFrames(1, 0)
      expect(first.position).deep.equals(start)
      expect(requests).greaterThan(before)
      players = scoringFieldPlayers(state, players)
      await renderer.update(scene())
      const runner = players.find(player => player.motion?.id === id)!
      await renderer.advanceFrames(1, 0.185)
      expect(
        Math.hypot(runner.position.x - start.x, runner.position.z - start.z)
      ).greaterThan(5)
      await renderer.update(scene(true))
      await renderer.update(scene())
      const resumed = { ...runner.position }
      await renderer.advanceFrames(1, 2.1)
      expect(
        Math.hypot(runner.position.x - resumed.x, runner.position.z - resumed.z)
      ).within(0.01, 4.77)
      expect(scoringReducer(state, nextPitch)).equals(state)
      await renderer.update(scene(true))
      const pausedAt = { ...runner.position }
      const pausedWaypoint = runner.motion!.index
      await renderer.advanceFrames(1, 2.1)
      expect(runner.position).deep.equals(pausedAt)
      expect(runner.motion!.index).equals(pausedWaypoint)
      expect(completions).deep.equals([])
      await renderer.update(scene())
      await renderer.advanceFrames(2, 2.1)
      expect(completions).deep.equals([[id, generation]])
      state = scoringReducer(state, { type: 'GESTURE', active: true })
      expect(scoringReducer(state, nextPitch)).equals(state)
      state = scoringReducer(state, { type: 'GESTURE', active: false })
      state = scoringReducer(state, nextPitch)
      expect(
        state.session.liveData.plays.currentPlay!.matchup.batter.id
      ).equals(2)
      expect(state.session.liveData.linescore.strikes).equals(1)
      expect(state.session.liveData.linescore.outs).equals(1)
    } finally {
      await renderer.unmount()
    }
  })
  it('bounds the first frame of a replacement generation with the same command id', async function () {
    const state = scoringReducer(
      initialScoringState(scoringSession(gameFixture)),
      { type: 'MORE', input: { action: 'Hit by Pitch' } }
    )
    const player = scoringFieldPlayers(state).find(
      player => player.motion != null
    )!
    const model = (): React.ReactElement =>
      React.createElement(Player, {
        player,
        selected: false,
        activeMotionTime: true
      })
    const renderer = await create(model())
    try {
      await renderer.advanceFrames(1, 30)
      expect(player.motion!.reported).equals(false)
      const before = { ...player.position }
      player.motion = {
        ...player.motion!,
        generation: player.motion!.generation + 1
      }
      await renderer.update(model())
      await renderer.advanceFrames(1, 30)
      expect(
        Math.hypot(player.position.x - before.x, player.position.z - before.z)
      ).within(0.01, 4.77)
      expect(player.motion.reported).equals(false)
      await renderer.advanceFrames(1, 2.1)
      expect(player.motion.reported).equals(true)
    } finally {
      await renderer.unmount()
    }
  })
  it('follows every base waypoint, reports once and survives model updates without restarting', async function () {
    let state = initialScoringState(scoringSession(gameFixture))
    state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Home Run' })
    state = scoringReducer(state, {
      type: 'LANDING',
      point: { x: 5, z: -50 },
      generation: 0
    })
    state = scoringReducer(state, {
      type: 'TRAJECTORY',
      angle: 45,
      generation: 0
    })
    const original = JSON.stringify(state)
    const players = scoringFieldPlayers(state)
    const batter = players.find(player => player.playerId === 1)!
    let completions = 0
    const renderer = await create(
      React.createElement(Player, {
        player: batter,
        selected: false,
        onMovementComplete: (id, generation) => {
          expect(id).equals(state.motions[0].id)
          expect(generation).equals(0)
          completions++
        }
      })
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      const expected = { ...batter, position: { ...batter.position } }
      advancePlayer(expected, 0.05)
      // The native canvas uses this default clock even on a continuing command.
      await renderer.advanceFrames(1, 2.1)
      expect(batter.position).deep.equals(expected.position)
      expect(completions).equals(0)
      await renderer.advanceFrames(60, 1 / 60)
      const rebuilt = scoringFieldPlayers(state, players).find(
        player => player.playerId === 1
      )!
      expect(rebuilt.position).deep.equals(batter.position)
      expect(rebuilt.motion).equals(batter.motion)
      await renderer.advanceFrames(2400, 1 / 60)
      expect(completions).equals(1)
      expect(batter.motion!.index).equals(5)
      await renderer.advanceFrames(120, 1 / 60)
      expect(completions).equals(1)
      expect(JSON.stringify(state)).equals(original)
      state = completeMotions(state)
      expect(
        scoringFieldPlayers(state).find(player => player.playerId === 1)
      ).equals(undefined)
      expect(
        state.session.liveData.plays.currentPlay!.matchup.batter.id
      ).equals(2)
    } finally {
      await renderer.unmount()
    }
  })
  it('names a runner named in full for this reader by his public label', function () {
    let state = initialScoringState(scoringSession(gameFixture))
    for (const id of [1, 3])
      Object.assign(state.session.gameData.players[id], {
        fullName: id === 1 ? 'Mookie Betts' : 'Freddie Freeman',
        nameFormat: 'full',
        compactName: id === 1 ? 'Mookie B' : 'Freddie F'
      })
    state.session.liveData.linescore.offense.second = playerRef(
      state.session,
      3
    )
    state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Home Run' })
    state = scoringReducer(state, {
      type: 'LANDING',
      point: { x: 5, z: -50 },
      generation: 0
    })
    state = scoringReducer(state, {
      type: 'TRAJECTORY',
      angle: 45,
      generation: 0
    })
    const players = scoringFieldPlayers(state)
    const batter = players.find(player => player.playerId === 1)!
    const runner = players.find(player => player.playerId === 3)!
    expect([batter.name, batter.displayName]).deep.equals([
      'Mookie B',
      'Mookie B'
    ])
    expect(runner.displayName).equals('Freddie F')
    expect(JSON.stringify(players)).not.include('Betts')
  })
  it('places home arrivals two feet apart, clears departed players and restores the correct dugout side', function () {
    let state = initialScoringState(scoringSession(gameFixture))
    state.session.liveData.linescore.offense.second = playerRef(
      state.session,
      3
    )
    state.session.liveData.linescore.offense.third = playerRef(state.session, 4)
    state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Triple' })
    state = scoringReducer(state, {
      type: 'FIELDER',
      id: 10,
      point: { x: 5, z: -50 },
      generation: 0
    })
    state = completeMotions(
      scoringReducer(state, { type: 'TRAJECTORY', angle: 45, generation: 0 })
    )
    const players = scoringFieldPlayers(state)
    const lead = players.find(player => player.playerId === 4)!
    const tail = players.find(player => player.playerId === 3)!
    expect(
      Math.hypot(
        lead.position.x - tail.position.x,
        lead.position.z - tail.position.z
      )
    ).closeTo(0.61, 0.00001)
    expect(lead.labelOrder!).greaterThan(tail.labelOrder!)
    state = scoringReducer(state, { type: 'HOME', decision: 'out' })
    state = scoringReducer(state, {
      type: 'THROWER',
      id: 10,
      point: { x: 5, z: -15 },
      generation: 0
    })
    state = scoringReducer(state, {
      type: 'DEFENDER',
      id: 11,
      point: { x: 1, z: 0 },
      generation: 0
    })
    state = scoringReducer(state, {
      type: 'DEFENDER',
      generation: state.generation
    })
    expect(
      state.motions.find(motion => motion.playerId === 4)!.waypoints.at(-1)!.x
    ).lessThan(0)
    const moving = scoringFieldPlayers(state)
    expect(moving.find(player => player.playerId === 11)!.position).deep.equals(
      { x: 0, z: 0 }
    )
    state = completeMotions(state)
    expect(
      scoringFieldPlayers(state).some(player => player.playerId === 4)
    ).equals(false)
  })
})

describe('running back after a double play', function () {
  standInFrames()
  /** A game with runners on, and `kind` chosen from Swing in Play. */
  function doublePlay(
    kind: '6-4-3' | '1-2-3' | '5-4',
    loaded = true,
    presentations = false
  ): ScoringState {
    const state = initialScoringState(
      scoringSession(gameFixture),
      presentations
    )
    const { offense } = state.session.liveData.linescore
    offense.first = playerRef(state.session, 2)
    if (loaded) {
      offense.second = playerRef(state.session, 3)
      offense.third = playerRef(state.session, 4)
    }
    return scoringReducer(state, {
      type: 'DOUBLE_PLAY',
      kind,
      contactKind: 'swing'
    })
  }
  const release = (state: ScoringState): ScoringState =>
    scoringReducer(state, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: state.generation,
      dragged: true
    })
  /** Every picture and motion of `state` played to its end. */
  function shown(state: ScoringState): ScoringState {
    for (let count = 0; count < 12 && state.presentation != null; count++) {
      const { id, stage, generation } = state.presentation
      state = scoringReducer(state, {
        type: 'PRESENTATION_DONE',
        id,
        generation,
        stage
      })
    }
    return completeMotions(state)
  }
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
  /** Everyone run on to where he is going. */
  function arrive(players: FieldPlayer[]): FieldPlayer[] {
    for (const player of players)
      for (let count = 0; count < 2000; count++) advancePlayer(player, 0.05)
    return players
  }
  const of = (players: FieldPlayer[], id: number): FieldPlayer =>
    players.find(player => player.playerId === id && player.team === 'runner')!
  const near = (player: FieldPlayer, point: { x: number; z: number }): number =>
    Math.hypot(player.position.x - point.x, player.position.z - point.z)

  it('walks a runner put out off the field once, through the throws after it', function () {
    for (const [kind, id, base] of [
      ['5-4', 3, 3],
      ['1-2-3', 4, 0]
    ] as const) {
      let state = release(doublePlay(kind, true, true))
      let players = scoringFieldPlayers(state)
      let walking = false
      let pictures = 0
      for (let count = 0; count < 12 && state.presentation != null; count++) {
        const { id: picture, stage, generation } = state.presentation
        state = scoringReducer(state, {
          type: 'PRESENTATION_DONE',
          id: picture,
          generation,
          stage
        })
        const drawn = players
        players = scoringFieldPlayers(state, drawn)
        const out = state.session.pending?.movements.some(
          move => move.playerId === id && move.decision === 'out'
        )
        if (out !== true) continue
        const runner = of(players, id)
        if (walking) {
          expect(runner.position, `${kind} goes on`).deep.equals(
            of(drawn, id).position
          )
          pictures++
        } else expect(near(runner, BASES[base]), kind).lessThan(0.01)
        walking = true
        for (let step = 0; step < 3; step++) advancePlayer(runner, 0.05)
        expect(near(runner, BASES[base]), kind).greaterThan(1)
      }
      expect(pictures, kind).at.least(1)
      const command = state.motions.find(motion => motion.playerId === id)!
      const last = of(players, id)
      expect(last.motion?.id, kind).equals(command.id)
      expect(last.target, kind).deep.equals(command.waypoints.at(-1))
    }
  })

  it('stands the runner from 3rd on the plate until he is answered', function () {
    for (const kind of ['5-4', '6-4-3'] as const) {
      const asked = completeMotions(release(doublePlay(kind)))
      expect(asked.phase).equals('chainDecision')
      expect(near(of(scoringFieldPlayers(asked), 4), BASES[0]), kind).equals(0)
    }
  })

  it('runs a runner answered Back from where he was drawn, and an Undo turns him round there', function () {
    const asked = completeMotions(release(doublePlay('1-2-3')))
    const before = scoringFieldPlayers(asked)
    const back = answer(asked, 2, 'back')
    const running = scoringFieldPlayers(back, before)
    expect(near(of(running, 2), BASES[2])).equals(0)
    for (let count = 0; count < 5; count++) advancePlayer(of(running, 2), 0.05)
    const midway = { ...of(running, 2).position }
    expect(near(of(running, 2), BASES[2])).greaterThan(0.5)
    const undone = scoringReducer(back, { type: 'UNDO' })
    const turned = of(scoringFieldPlayers(undone, running), 2)
    expect(turned.position).deep.equals(midway)
    expect(turned.motion?.answer).equals(true)
    expect(turned.target).deep.equals(BASES[2])
    // Another render of the same state goes on with the same run.
    const again = scoringFieldPlayers(undone, [turned])
    expect(of(again, 2).position).deep.equals(midway)
  })

  it('brings a scored runner back from the dugout after an Undo', function () {
    const asked = completeMotions(release(doublePlay('5-4')))
    const scored = completeMotions(answer(asked, 4, 'safe'))
    expect(of(scoringFieldPlayers(scored), 4)).equals(undefined)
    const undone = scoringReducer(scored, { type: 'UNDO' })
    expect(undone.phase).equals('chainDecision')
    const runner = of(
      scoringFieldPlayers(undone, scoringFieldPlayers(scored)),
      4
    )
    expect(Math.abs(runner.position.x)).greaterThan(20)
    expect(runner.target).deep.equals(BASES[0])
  })

  it('takes everyone back from the relay to the trajectory without a jump', function () {
    for (const kind of ['1-2-3', '5-4', '6-4-3'] as const) {
      const asked = completeMotions(release(doublePlay(kind)))
      const drawn = scoringFieldPlayers(asked)
      const undone = scoringReducer(asked, { type: 'UNDO' })
      expect(undone.phase).equals('trajectory')
      const first = scoringFieldPlayers(undone, drawn)
      for (const player of first) {
        const old = drawn.find(item => item.id === player.id)
        if (old != null && player.team === 'defense')
          expect(near(player, old.position), `${kind} ${player.id}`).lessThan(
            0.01
          )
      }
      const settled = scoringFieldPlayers(completeMotions(undone))
      const there = arrive(first)
      for (const player of settled) {
        const now = there.find(item => item.id === player.id)!
        expect(near(now, player.position), `${kind} ${player.id}`).lessThan(
          0.05
        )
      }
    }
  })

  it('runs the fielders back to their positions once the play has closed, and to the play on Undo', function () {
    const open = completeMotions(release(doublePlay('1-2-3')))
    const waiting = completeMotions(
      answer(completeMotions(answer(open, 3, 'safe')), 2, 'safe')
    )
    const drawn = scoringFieldPlayers(waiting)
    const closed = scoringReducer(waiting, { type: 'CLOSE_PLAY' })
    expect(closed.fieldersReturn).equals(true)
    const first = scoringFieldPlayers(closed, drawn)
    const moved = first.filter(
      player =>
        player.team === 'defense' &&
        Math.hypot(
          player.target.x - player.position.x,
          player.target.z - player.position.z
        ) > 0.5
    )
    expect(moved).length.greaterThan(1)
    for (const player of moved) {
      const old = drawn.find(item => item.id === player.id)!
      expect(near(player, old.position)).equals(0)
      advancePlayer(player, 0.05)
      expect(near(player, old.position)).greaterThan(0)
    }
    // Reopened mid-run, each turns back from where he is.
    const reopened = scoringReducer(closed, { type: 'UNDO' })
    const back = scoringFieldPlayers(reopened, first)
    for (const player of moved) {
      const now = back.find(item => item.id === player.id)!
      expect(near(now, player.position)).equals(0)
      expect(now.target).deep.equals(
        drawn.find(item => item.id === player.id)!.position
      )
    }
  })

  it('stores a pitch thrown at the close at once, with its picture taking up the fielders where they are', function () {
    const state = shown(release(doublePlay('6-4-3', false, true)))
    expect(state.phase).equals('ready')
    expect(state.fieldersReturn).equals(true)
    const shifted = scoringFieldPlayers(state).map(player =>
      player.team === 'defense'
        ? {
            ...player,
            position: { x: player.position.x + 3, z: player.position.z }
          }
        : player
    )
    const pitched = scoringReducer(state, { type: 'PITCH', kind: 'called' })
    expect(pitched.presentation?.kind).equals('pitch')
    const players = scoringFieldPlayers(pitched, shifted)
    for (const player of players.filter(item => item.team === 'defense')) {
      const old = shifted.find(item => item.id === player.id)!
      expect(player.position).deep.equals(old.position)
      expect(onHisWay(player)).equals(true)
    }
  })

  it('starts what is pressed mid-run from where everyone is drawn when the field takes it up', async function () {
    const asked = shown(release(doublePlay('1-2-3', true, true)))
    const undone = scoringReducer(asked, { type: 'UNDO' })
    const chosen = scoringReducer(undone, { type: 'UNDO' })
    expect(chosen.phase).equals('ready')
    const pitched = scoringReducer(chosen, { type: 'PITCH', kind: 'called' })
    expect(pitched.presentation?.kind).equals('pitch')
    let players = scoringFieldPlayers(asked)
    const scene = (state: ScoringState): React.ReactElement =>
      React.createElement(FieldScene, {
        players,
        presentation: state.presentation ?? undefined,
        selected: '',
        view: 'home',
        zoom: 1,
        onSelect: () => undefined,
        activeMotionTime: true
      })
    const renderer = await create(scene(asked))
    const drawn = (): Map<string, { x: number; z: number }> =>
      new Map(
        players.map(player => {
          const { x, z } = renderer.scene.findByProps({
            name: `player-${player.id}`
          }).instance.position
          return [player.id, { x, z }]
        })
      )
    try {
      await renderer.advanceFrames(1, 0.016)
      players = scoringFieldPlayers(chosen, players)
      await renderer.update(scene(chosen))
      await renderer.advanceFrames(4, 0.016)
      const running = players
      const late = running.filter(onHisWay).map(player => player.id)
      // The runners it had sent to second and third run back to first and second.
      expect(late).length(2)
      const pressed = drawn()
      // The press is handled now, and rendered twice before the field has it.
      players = scoringFieldPlayers(pitched, running)
      players = scoringFieldPlayers(pitched, players)
      const next = players
      players = running
      await renderer.advanceFrames(12, 0.016)
      const before = drawn()
      const moved = late.filter(id => {
        const [a, b] = [pressed.get(id)!, before.get(id)!]
        return Math.hypot(a.x - b.x, a.z - b.z) > 1
      })
      expect(moved).deep.equals(late)
      players = next
      await renderer.update(scene(pitched))
      for (const id of moved) {
        const player = next.find(item => item.id === id)!
        expect(player.position, id).deep.equals(before.get(id))
      }
      await renderer.advanceFrames(1, 0.001)
      const after = drawn()
      for (const id of moved) {
        const [a, b] = [before.get(id)!, after.get(id)!]
        expect(Math.hypot(a.x - b.x, a.z - b.z), id).lessThan(0.1)
      }
    } finally {
      await renderer.unmount()
    }
  })

  it('takes up only a player who goes on from where he was drawn', function () {
    const at = (x: number, more: Partial<FieldPlayer> = {}): FieldPlayer => ({
      ...scoringFieldPlayers(doublePlay('1-2-3'))[0],
      position: { x, z: 0 },
      target: { x: 50, z: 0 },
      ...more
    })
    const last = at(20)
    takeUp(last)
    expect(last.drawn).equals(true)
    const placed = at(3)
    takeUp(placed, last)
    expect(placed.position.x).equals(3)
    const other = at(3, { goesOn: true, id: 'someone-else' })
    takeUp(other, last)
    expect(other.position.x).equals(3)
    // On the same run, he is headed where that run is by now.
    const motion = {
      id: 'm',
      generation: 0,
      waypoints: [
        { x: 0, z: 0 },
        { x: 50, z: 0 },
        { x: 90, z: 0 }
      ],
      index: 2,
      reported: false
    }
    const runner = at(60, { motion, target: { x: 90, z: 0 } })
    takeUp(runner)
    const again = at(40, { motion, goesOn: true })
    takeUp(again, runner)
    expect(again.position.x).equals(60)
    expect(again.target.x).equals(90)
    expect(again.goesOn).equals(undefined)
  })

  it('goes on with an answered runner’s run through the throw for the next one', function () {
    const asked = shown(release(doublePlay('1-2-3', true, true)))
    const back = answer(asked, 2, 'back')
    const running = scoringFieldPlayers(back, scoringFieldPlayers(asked))
    for (let count = 0; count < 5; count++) advancePlayer(of(running, 2), 0.05)
    const midway = { ...of(running, 2).position }
    let out = answer(back, 3, 'out')
    if (out.phase === 'chooseDefender')
      out = scoringReducer(out, {
        type: 'DEFENDER',
        id: out.session.liveData.linescore.defense['3B']!.id,
        point: { ...BASES[3] },
        generation: out.generation
      })
    expect(out.presentation?.kind).equals('throw')
    const during = of(scoringFieldPlayers(out, running), 2)
    expect(during.position).deep.equals(midway)
    expect(during.motion?.answer).equals(true)
    const done = scoringReducer(out, {
      type: 'MOTION_DONE',
      id: during.motion!.id,
      generation: during.motion!.generation
    })
    expect(done.presentation?.id).equals(out.presentation?.id)
    expect(
      done.motions.some(motion => motion.playerId === 2 && !motion.complete)
    ).equals(false)
  })

  it('stores a trajectory released while everyone still runs back, and goes on from where they are', function () {
    for (const kind of ['1-2-3', '5-4'] as const) {
      const undone = scoringReducer(
        shown(release(doublePlay(kind, true, true))),
        {
          type: 'UNDO'
        }
      )
      expect(undone.phase, kind).equals('trajectory')
      const running = scoringFieldPlayers(
        undone,
        scoringFieldPlayers(shown(release(doublePlay(kind, true, true))))
      )
      for (const player of running) advancePlayer(player, 0.05)
      const hit = release(undone)
      expect(hit.presentation?.kind, kind).equals('hit')
      const players = scoringFieldPlayers(hit, running)
      const late = players.filter(onHisWay)
      expect(
        late.some(player => player.team === 'runner'),
        kind
      ).equals(true)
      expect(
        late.some(player => player.team === 'defense'),
        kind
      ).equals(true)
      for (const player of late)
        expect(player.position, `${kind} ${player.id}`).deep.equals(
          running.find(item => item.id === player.id)!.position
        )
    }
  })

  /** A 1-2-3 undone to before it was chosen, its runners still on the way back. */
  function runningBack(): ScoringState {
    const asked = completeMotions(release(doublePlay('1-2-3')))
    const ready = scoringReducer(scoringReducer(asked, { type: 'UNDO' }), {
      type: 'UNDO'
    })
    expect(ready.phase).equals('ready')
    expect(ready.motions.filter(motion => !motion.complete)).not.length(0)
    return ready
  }
  const edits: Record<string, (state: ScoringState) => ScoringEvent> = {
    'a roster save': state => ({
      type: 'ROSTER',
      draft: structuredClone(state.session)
    }),
    'an override that moves nobody': state => ({
      type: 'OVERRIDE',
      draft: { ...overrideDraftOf(state.session), awayScore: 3 }
    }),
    'Set Outs': () => ({ type: 'TIEBREAKER_OUTS', outs: 1 }),
    'a said override without bases': () => ({
      type: 'DICTATED',
      transcript: 'There should be one out.',
      actions: [
        { type: 'gameFlow', kind: 'override', outs: 1, keepBases: true }
      ]
    }),
    'an inning plan': state => ({
      type: 'PLAN_INNING',
      side: 'home',
      inning: 1,
      column: PLAN_SWAPPED.map((cell, at) => {
        const { fullName, jersey } = state.session.gameData.players[10 + at]
        return { player: { gumboId: null, fullName, jersey }, cell }
      })
    })
  }
  for (const [name, edit] of Object.entries(edits))
    it(`scores the next pitch after ${name} while the runners run back`, function () {
      const before = runningBack()
      const drawn = scoringFieldPlayers(before)
      for (const player of drawn) advancePlayer(player, 0.1)
      const edited = scoringReducer(before, edit(before))
      expect(edited.generation).equals(before.generation + 1)
      // They go on from where they were drawn to the same places.
      const going = scoringFieldPlayers(edited, drawn)
      for (const { playerId, complete } of before.motions) {
        if (complete) continue
        const old = of(drawn, playerId)
        expect(of(going, playerId).position).deep.equals(old.position)
        expect(of(going, playerId).target).deep.equals(old.target)
      }
      const arrived = completeMotions(edited)
      expect(arrived.motions.every(motion => motion.complete)).equals(true)
      const pitched = completeMotions(
        scoringReducer(arrived, { type: 'PITCH', kind: 'ball' })
      )
      expect(pitched.phase).equals('ready')
      expect(pitched.session.liveData.linescore.balls).equals(1)
    })

  it('sends a runner an override moves on to his new place, and one it takes off to the dugout', function () {
    const before = runningBack()
    const drawn = scoringFieldPlayers(before)
    for (const player of drawn) advancePlayer(player, 0.1)
    const edited = scoringReducer(before, {
      type: 'OVERRIDE',
      draft: { ...overrideDraftOf(before.session), bases: [null, null, 3] }
    })
    const going = scoringFieldPlayers(edited, drawn)
    for (const id of [2, 3, 4])
      expect(of(going, id).position).deep.equals(of(drawn, id).position)
    expect(of(going, 3).target).deep.equals(BASES[3])
    expect(of(going, 2).target).deep.equals({ x: -32, z: 6 })
    const settled = scoringFieldPlayers(completeMotions(edited))
    expect(of(settled, 2)).equals(undefined)
    expect(near(of(settled, 3), BASES[3])).equals(0)
  })

  it('keeps the runners on base and on their way through a said override without bases, and its Undo', function () {
    const before = runningBack()
    const { offense } = before.session.liveData.linescore
    const drawn = scoringFieldPlayers(before)
    for (const player of drawn) advancePlayer(player, 0.1)
    const said = scoringReducer(before, {
      type: 'DICTATED',
      transcript: 'There should be one out.',
      actions: [
        { type: 'gameFlow', kind: 'override', outs: 1, keepBases: true }
      ]
    })
    expect(said.dictation?.problem).equals(undefined)
    expect(said.phase).equals('ready')
    expect(said.log).deep.equals([
      { type: 'gameFlow', kind: 'override', outs: 1, keepBases: true }
    ])
    const undone = scoringReducer(said, { type: 'UNDO' })
    for (const [state, outs] of [
      [said, 1],
      [undone, 0]
    ] as const) {
      const { linescore } = state.session.liveData
      expect(linescore.outs).equals(outs)
      for (const base of ['first', 'second', 'third'] as const)
        expect(linescore.offense[base]?.id, base).equals(offense[base]!.id)
      expect(
        state.motions.filter(motion => !motion.complete).map(m => m.playerId)
      ).have.members(
        before.motions.filter(motion => !motion.complete).map(m => m.playerId)
      )
      const going = scoringFieldPlayers(state, drawn)
      for (const [index, id] of [2, 3, 4].entries()) {
        expect(of(going, id).position).deep.equals(of(drawn, id).position)
        expect(of(going, id).target).deep.equals(BASES[index + 1])
      }
    }
  })
  it('sends a runner a said override moves on to his new place, and one it takes off to the dugout', function () {
    const before = runningBack()
    const drawn = scoringFieldPlayers(before)
    for (const player of drawn) advancePlayer(player, 0.1)
    const said = scoringReducer(before, {
      type: 'DICTATED',
      transcript: 'There should only be a runner on third.',
      actions: [{ type: 'gameFlow', kind: 'override', bases: [null, null, 3] }]
    })
    expect(said.dictation?.problem).equals(undefined)
    expect(said.phase).equals('ready')
    const going = scoringFieldPlayers(said, drawn)
    expect(of(going, 3).position).deep.equals(of(drawn, 3).position)
    expect(of(going, 3).target).deep.equals(BASES[3])
    expect(of(going, 2).target).deep.equals({ x: -32, z: 6 })
  })
  it('still waits for nobody once a play is said', function () {
    const said = scoringReducer(runningBack(), {
      type: 'DICTATED',
      transcript: 'There should be one out. Ball.',
      actions: [
        { type: 'gameFlow', kind: 'override', outs: 1, keepBases: true },
        { type: 'pitch', call: 'B' }
      ]
    })
    expect(said.dictation?.problem).equals(undefined)
    expect(said.motions.every(motion => motion.complete)).equals(true)
    expect(said.session.liveData.linescore.balls).equals(1)
  })

  /** The override that takes 2 and 4 off and moves 3 to third, mid-run. */
  function overridden(): { state: ScoringState; drawn: FieldPlayer[] } {
    const before = scoringReducer(runningBack(), {
      type: 'PRESENTATION',
      enabled: true
    })
    const drawn = scoringFieldPlayers(before)
    for (const player of drawn) advancePlayer(player, 0.1)
    const state = scoringReducer(before, {
      type: 'OVERRIDE',
      draft: { ...overrideDraftOf(before.session), bases: [null, null, 3] }
    })
    return { state, drawn }
  }
  const plays: Record<string, (state: ScoringState) => ScoringState> = {
    'a pitch': state => scoringReducer(state, { type: 'PITCH', kind: 'ball' }),
    'a swing': state => {
      const chosen = scoringReducer(state, {
        type: 'OUTCOME',
        outcome: 'Single'
      })
      return scoringReducer(
        scoringReducer(chosen, {
          type: 'FIELDER',
          id: chosen.session.liveData.linescore.defense.P!.id,
          point: { x: 0, z: -25 },
          generation: chosen.generation
        }),
        { type: 'TRAJECTORY', angle: 25, generation: chosen.generation }
      )
    }
  }
  const GONE = [2, 4]
  for (const [name, play] of Object.entries(plays)) {
    it(`waits for nobody an override took off once ${name} is drawn`, function () {
      let state = play(overridden().state)
      const picture = state.presentation!
      expect(picture.kind).equals(name === 'a pitch' ? 'pitch' : 'hit')
      const { id, generation } = picture
      if (picture.kind === 'hit')
        state = scoringReducer(state, {
          type: 'PRESENTATION_CONTACT',
          id,
          generation
        })
      const arrive = (): void => {
        for (const motion of state.motions)
          if (!motion.complete && !GONE.includes(motion.playerId))
            state = scoringReducer(state, {
              type: 'MOTION_DONE',
              id: motion.id,
              generation: motion.generation
            })
      }
      arrive()
      state = scoringReducer(state, {
        type: 'PRESENTATION_DONE',
        id,
        generation,
        stage: state.presentation!.stage
      })
      arrive()
      expect(
        state.motions.filter(motion => !motion.complete).map(m => m.playerId)
      ).have.members(GONE)
      expect(state.phase).equals(completeMotions(state).phase)
      expect(state.phase).not.equals('runnerMovement')
      if (name === 'a pitch') {
        expect(state.phase).equals('ready')
        const again = scoringReducer(state, { type: 'PITCH', kind: 'ball' })
        expect(again.session.liveData.linescore.balls).equals(2)
      }
    })
    for (const redrawn of [true, false])
      it(`draws everyone an override moved on through ${name}, pressed ${redrawn ? 'after' : 'before'} the field was drawn again`, async function () {
        const start = overridden()
        let players = start.drawn
        if (redrawn) players = scoringFieldPlayers(start.state, players)
        let state = play(start.state)
        const update = (event: ScoringEvent): void => {
          state = scoringReducer(state, event)
        }
        const scene = (): React.ReactElement =>
          React.createElement(FieldScene, {
            players,
            presentation: state.presentation ?? undefined,
            selected: '',
            view: 'home',
            zoom: 1,
            onSelect: () => undefined,
            activeMotionTime: true,
            onMovementComplete: (id, generation) => {
              update({ type: 'MOTION_DONE', id, generation })
            },
            onPresentationContact: (id, generation) => {
              update({ type: 'PRESENTATION_CONTACT', id, generation })
            },
            onPresentationDone: (id, generation, stage) => {
              update({ type: 'PRESENTATION_DONE', id, generation, stage })
            }
          })
        const places = new Map(
          [2, 3, 4].map(id => [id, { ...of(players, id).position }])
        )
        players = scoringFieldPlayers(state, players)
        const renderer = await create(scene())
        try {
          let shown = state
          for (let frame = 0; frame < 400; frame++) {
            await renderer.advanceFrames(1, 0.016)
            for (const [id, last] of places) {
              const player = players.find(
                item => item.playerId === id && item.team === 'runner'
              )
              const going = shown.motions.some(
                motion => motion.playerId === id && !motion.complete
              )
              if (player == null) {
                expect(going, `${id} is drawn at ${frame}`).equals(false)
                places.delete(id)
                continue
              }
              expect(near(player, last), `${id} at ${frame}`).lessThan(3)
              places.set(id, { ...player.position })
            }
            if (state !== shown) {
              shown = state
              players = scoringFieldPlayers(state, players)
              await renderer.update(scene())
            }
            if (state.presentation == null) break
          }
          expect(state.presentation).equals(null)
          if (name === 'a pitch') expect(state.phase).equals('ready')
        } finally {
          await renderer.unmount()
        }
      })
  }

  it('turns a runner round for an answer given again while an Undo still brings him back', function () {
    const asked = completeMotions(release(doublePlay('1-2-3')))
    let state = answer(asked, 2, 'back')
    let players = scoringFieldPlayers(state, scoringFieldPlayers(asked))
    for (let count = 0; count < 5; count++) advancePlayer(of(players, 2), 0.05)
    state = scoringReducer(state, { type: 'UNDO' })
    players = scoringFieldPlayers(state, players)
    expect(of(players, 2).target).deep.equals(BASES[2])
    advancePlayer(of(players, 2), 0.05)
    const midway = { ...of(players, 2).position }
    state = answer(state, 2, 'back')
    players = scoringFieldPlayers(state, players)
    expect(of(players, 2).position).deep.equals(midway)
    expect(of(players, 2).target).deep.equals(BASES[1])
    arrive([of(players, 2)])
    const { id, generation } = of(players, 2).motion!
    state = scoringReducer(state, { type: 'MOTION_DONE', id, generation })
    const there = of(scoringFieldPlayers(state, players), 2)
    expect(near(there, of(players, 2).position)).lessThan(0.05)
  })

  it('keeps the game as it is when a runner arrives and no step waits for him', function () {
    const undone = scoringReducer(
      completeMotions(release(doublePlay('1-2-3'))),
      { type: 'UNDO' }
    )
    const left = undone.motions.filter(motion => !motion.complete)
    expect(left.length).greaterThan(1)
    const [{ id, generation }] = left
    const arrived = scoringReducer(undone, {
      type: 'MOTION_DONE',
      id,
      generation
    })
    expect(arrived.session).equals(undone.session)
    expect(arrived.pendingPlay).equals(undone.pendingPlay)
    expect(arrived.motions.filter(motion => !motion.complete)).length(
      left.length - 1
    )
    // The state he arrived in is left as it was.
    expect(undone.motions.filter(motion => !motion.complete)).deep.equals(left)
  })

  it('builds no field for an Undo that brings nobody back', function () {
    const start = initialScoringState(scoringSession(gameFixture))
    const pitched = scoringReducer(start, { type: 'PITCH', kind: 'ball' })
    let reads = 0
    const watched = (state: ScoringState): ScoringState =>
      Object.defineProperty({ ...state }, 'session', {
        enumerable: true,
        get: () => {
          reads++
          return state.session
        }
      })
    returnPlayers(watched(pitched), watched(start))
    expect(reads).equals(0)
    const asked = completeMotions(release(doublePlay('1-2-3')))
    returnPlayers(
      watched(asked),
      watched(scoringReducer(asked, { type: 'UNDO' }))
    )
    expect(reads).greaterThan(0)
  })

  /** A runner called Out in the correction window, undone while he walks off. */
  function reopened(): { state: ScoringState; batter: number } {
    const start = initialScoringState(scoringSession(gameFixture))
    start.session.liveData.linescore.offense.first = playerRef(start.session, 3)
    let state = singleCorrection(start)
    expect(state.phase).equals('correctionWindow')
    const batter = state.session.liveData.linescore.offense.first!.id
    state = scoringReducer(state, {
      type: 'RUNNER_DROP',
      id: batter,
      to: 2,
      decision: 'out',
      generation: state.generation
    })
    if (state.phase === 'runnerReason')
      state = scoringReducer(state, {
        type: 'RUNNER_REASON',
        reason: 'Advance'
      })
    for (let count = 0; count < 2 && state.phase !== 'chainDecision'; count++)
      state = scoringReducer(state, {
        type: 'DEFENDER',
        ...(count === 0
          ? {
              id: state.session.liveData.linescore.defense['2B']!.id,
              point: { ...BASES[2] }
            }
          : {}),
        generation: state.generation
      })
    expect(state.phase).equals('chainDecision')
    expect(state.motions.some(motion => !motion.complete)).equals(true)
    state = scoringReducer(state, { type: 'UNDO' })
    expect(state.phase).equals('correctionWindow')
    expect(state.motions.some(motion => !motion.complete)).equals(true)
    return { state, batter }
  }
  for (const by of ['Finish at-bat', 'the timer'] as const)
    it(`closes a play by ${by} while an Undo still brings a runner back, and he goes on`, function () {
      const { state, batter } = reopened()
      const drawn = scoringFieldPlayers(state)
      advancePlayer(of(drawn, batter), 0.05)
      const closed = scoringReducer(
        state,
        by === 'the timer'
          ? {
              type: 'TIMER_TICK',
              elapsedMs: 9000,
              generation: state.generation,
              revision: state.correctionWindow!.revision
            }
          : { type: 'CLOSE_PLAY', generation: state.generation }
      )
      expect(closed.phase).equals('ready')
      const going = of(scoringFieldPlayers(closed, drawn), batter)
      expect(going.position).deep.equals(of(drawn, batter).position)
      expect(going.target).deep.equals(BASES[1])
      expect(completeMotions(closed).phase).equals('ready')
    })

  it('lets a returning runner go on when an override is said in the correction window, which closes the play', function () {
    const { state, batter } = reopened()
    const drawn = scoringFieldPlayers(state)
    advancePlayer(of(drawn, batter), 0.05)
    const override = {
      type: 'gameFlow',
      kind: 'override',
      outs: 1,
      keepBases: true
    } as const
    const said = scoringReducer(state, {
      type: 'DICTATED',
      transcript: 'There should be one out.',
      actions: [override]
    })
    expect(said.dictation?.problem).equals(undefined)
    expect(said.log.slice(state.log.length)).deep.equals([override])
    expect(said.phase).equals('ready')
    expect(said.correctionWindow).equals(null)
    expect(said.session.liveData.linescore.outs).equals(1)
    const going = of(scoringFieldPlayers(said, drawn), batter)
    expect(going.motion).not.equals(undefined)
    expect(near(of(drawn, batter), BASES[1])).greaterThan(0.5)
    expect(going.position).deep.equals(of(drawn, batter).position)
    expect(going.target).deep.equals(BASES[1])
    expect(completeMotions(said).phase).equals('ready')
  })

  it('waits to close a play while a runner is still on the play’s own run', function () {
    const { state } = reopened()
    const running = {
      ...state,
      motions: state.motions.map(({ purpose: _purpose, ...rest }) => rest)
    }
    expect(scoringReducer(running, { type: 'CLOSE_PLAY' })).equals(running)
  })

  it('goes on with an answered runner’s run when the next one’s Out is cancelled', function () {
    for (const arrived of [false, true]) {
      const asked = completeMotions(release(doublePlay('1-2-3')))
      const back = answer(asked, 2, 'back')
      let players = scoringFieldPlayers(back, scoringFieldPlayers(asked))
      let state = answer(back, 3, 'out')
      expect(state.runnerDraft).not.equals(undefined)
      players = scoringFieldPlayers(state, players)
      for (let count = 0; count < 5; count++)
        advancePlayer(of(players, 2), 0.05)
      if (arrived) {
        arrive([of(players, 2)])
        state = completeMotions(state)
      }
      const at = { ...of(players, 2).position }
      const cancelled = scoringReducer(state, { type: 'RUNNER_CANCEL' })
      expect(cancelled.phase).equals('chainDecision')
      expect(cancelled.runnerDraft).equals(undefined)
      const next = of(scoringFieldPlayers(cancelled, players), 2)
      expect(near(next, at)).lessThan(0.05)
      expect(near(next, BASES[1]) < 0.05).equals(arrived)
      expect(next.target).deep.equals(BASES[1])
      expect(next.motion == null).equals(arrived)
      // The runner whose Out was cancelled can be answered again.
      expect(completeMotions(answer(cancelled, 3, 'safe')).phase).equals(
        'correctionWindow'
      )
    }
  })
})

// The home team fields 10 P, 11 C, 12 1B, 13 2B, 14 SS, 15 3B, 16 LF; the
// visitors bat, and runners 5, 6 and 7 are put straight on the bases.
describe('the fielders after an out between pitches', function () {
  const [C, B1, B2, SS, B3, LF] = [11, 12, 13, 14, 15, 16]
  interface Bases {
    first?: number
    second?: number
    third?: number
  }
  function onField(bases: Bases, animate = true, outs = 0): DrawnField {
    const state = initialScoringState(scoringSession(gameFixture), animate)
    const { linescore } = state.session.liveData
    for (const key of ['first', 'second', 'third'] as const)
      if (bases[key] != null)
        linescore.offense[key] = playerRef(state.session, bases[key])
    linescore.outs = outs
    const field = new DrawnField(state)
    return field.send({ type: 'PITCH', kind: 'ball' }).play()
  }
  const place = (field: DrawnField, id: number): { x: number; z: number } => ({
    ...field.places.get(id)!
  })
  /** Runner 5 caught stealing second, catcher to the second baseman. */
  const stealingSecond = (field: DrawnField, each?: () => void): DrawnField =>
    field.tapOut(
      5,
      2,
      'Caught Stealing',
      [
        { id: C, point: place(field, C) },
        { id: B2, point: BASES[2] }
      ],
      each
    )
  const outsOf = (field: DrawnField): number =>
    field.state.session.liveData.linescore.outs
  const records = (
    field: DrawnField
  ): NonNullable<
    NonNullable<
      ScoringState['session']['liveData']['plays']['currentPlay']
    >['source']['teamstation']['runnerActions']
  > =>
    field.state.session.liveData.plays.currentPlay!.source.teamstation
      .runnerActions!

  it('brings everyone home after a runner is caught stealing, and keeps them there through the next pitches (U1)', function () {
    const field = stealingSecond(onField({ first: 5 }, false))
    expect(outsOf(field)).equals(1)
    expect(field.play().arrive().away()).deep.equals([])
    for (const kind of ['ball', 'called'] as const) {
      field.send({ type: 'PITCH', kind }).play().arrive()
      expect(field.away(), kind).deep.equals([])
      // Drawn afresh too, with nothing to go on from.
      expect(
        scoringFieldPlayers(field.state)
          .filter(player => player.team === 'defense')
          .filter(
            player =>
              apart(player.position, field.places.get(player.playerId!)!) > 0.05
          )
      ).deep.equals([])
    }
  })

  it('runs the second baseman home from the bag once the last throw was shown, easing to a stop (U2)', function () {
    const field = onField({ first: 5 })
    let pictures = 0
    stealingSecond(field, () => {
      const shown = field.state.presentation
      if (shown == null) return
      pictures++
      for (const player of shown.players)
        if (player.team === 'defense' && player.playerId != null)
          expect(field.fielder(player.playerId).position).deep.equals(
            player.position
          )
    })
    expect(pictures).equals(2)
    expect(field.state.fieldersReturn).equals(true)
    const runner = field.fielder(B2)
    expect(apart(runner.position, BASES[2])).lessThan(0.01)
    expect(runner.target).deep.equals(field.places.get(B2))
    const home = place(field, B2)
    const way = apart(runner.position, home)
    const steps: number[] = []
    for (let count = 0; count < 400 && onHisWay(runner); count++) {
      const left = apart(runner.position, home)
      const from = { ...runner.position }
      advancePlayer(runner, 0.016)
      const now = apart(runner.position, home)
      expect(now).lessThan(left)
      // Straight home, and never past it.
      expect(apart(runner.position, BASES[2]) + now).closeTo(way, 0.01)
      steps.push(apart(from, runner.position))
    }
    expect(onHisWay(runner)).equals(false)
    expect(runner.position).deep.equals(home)
    expect(steps.length).greaterThan(20)
    expect(steps.at(-2)!).lessThan(Math.max(...steps) / 2)
  })

  const outs: Array<{ reason: string; to: number; receiver: number }> = [
    { reason: 'Picked Off', to: 1, receiver: B1 },
    { reason: 'Out on Appeal', to: 2, receiver: B2 },
    { reason: 'Offensive Interference', to: 2, receiver: B2 },
    { reason: 'Other', to: 2, receiver: B2 }
  ]
  for (const { reason, to, receiver } of outs)
    for (const alone of [false, true])
      it(`brings everyone home after ${reason}, ${alone ? 'one fielder alone' : 'with a throw'} (U3)`, function () {
        for (const animate of [false, true]) {
          const field = onField({ first: 5 }, animate)
          field.tapOut(5, to, reason, [
            ...(alone ? [] : [{ id: C, point: place(field, C) }]),
            { id: receiver, point: BASES[to] }
          ])
          expect(outsOf(field)).equals(1)
          expect(field.runsHome(receiver)).equals(true)
          expect(field.play().arrive().away()).deep.equals([])
        }
      })

  it('goes on home through a pitch thrown mid-run (U4)', function () {
    const field = stealingSecond(onField({ first: 5 }))
    // The runner has walked off; the second baseman is still on his way.
    while (field.next());
    field.walk(2)
    const midway = { ...field.fielder(B2).position }
    expect(field.runsHome(B2)).equals(true)
    field.send({ type: 'PITCH', kind: 'ball' })
    expect(field.state.presentation?.kind).equals('pitch')
    expect(field.fielder(B2).position).deep.equals(midway)
    expect(onHisWay(field.fielder(B2))).equals(true)
    expect(field.runsHome(B2)).equals(true)
    expect(field.play().arrive().away()).deep.equals([])
  })

  it('keeps everyone going home, or at home, through Undo and a reopened game (U5)', function () {
    const field = stealingSecond(onField({ first: 5 })).walk(2)
    field.send({ type: 'UNDO' })
    expect(outsOf(field)).equals(0)
    expect(field.jumped).deep.equals([])
    expect(field.runsHome(B2)).equals(true)
    expect(field.arrive().away()).deep.equals([])

    const later = stealingSecond(onField({ first: 5 }))
      .play()
      .arrive()
    later.send({ type: 'PITCH', kind: 'ball' }).play().arrive()
    later.send({ type: 'UNDO' })
    expect(outsOf(later)).equals(1)
    expect(later.jumped).deep.equals([])
    expect(later.away()).deep.equals([])

    const reopened = new DrawnField(
      resumedScoringState(
        JSON.parse(JSON.stringify(later.state.session)),
        later.state.log,
        true
      )
    )
    expect(records(reopened)[0].defensiveRoute).length(2)
    expect(reopened.away()).deep.equals([])
  })

  it('leaves the first out’s fielders home while a second is made, which starts from where its thrower stands (U6)', function () {
    const field = stealingSecond(onField({ first: 5, third: 7 }))
    field.play().arrive()
    const first = copyState(records(field)[0])
    const home = place(field, B2)
    field.send({ type: 'RUNNER_DROP', id: 7, to: 3, decision: 'out' })
    expect(field.away()).deep.equals([])
    field.send({ type: 'RUNNER_REASON', reason: 'Picked Off' })
    expect(field.away()).deep.equals([])
    // Placed away from home, he is drawn where he was put.
    const placed = field.state
    field.send({ type: 'THROWER', id: B2, point: { x: 3, z: -30 } })
    expect(field.fielder(B2).position).deep.equals({ x: 3, z: -30 })
    expect(field.away()).deep.equals([B2])
    // Tapped where he stands, he throws from there.
    field.redraw(placed)
    field.send({
      type: 'THROWER',
      id: B2,
      point: { ...field.fielder(B2).position }
    })
    expect(field.away()).deep.equals([])
    field.send({ type: 'DEFENDER', id: B3, point: BASES[3] })
    const shown = field.state.presentation
    if (shown?.kind !== 'throw') throw new Error('no throw')
    expect(shown.holderOrigin).deep.equals(home)
    field.picture()
    expect(field.state.phase).equals('chooseDefender')
    expect(field.fielder(B3).position).deep.equals(BASES[3])
    expect(field.away()).deep.equals([B3])
    field.send({ type: 'DEFENDER' }).play().arrive()
    expect(outsOf(field)).equals(2)
    expect(field.away()).deep.equals([])
    const [kept, second] = records(field)
    expect(kept).deep.equals(first)
    expect(second.throwerLocation).deep.equals(home)
    expect(second.defensiveRoute!.map(hop => hop.location)).deep.equals([
      home,
      BASES[3]
    ])
  })

  /** A ball in play from the prompt for its fielder to the play's close. */
  const batted = (
    field: DrawnField,
    outcome: 'Single' | 'Ground Out',
    fielder: number,
    point: { x: number; z: number },
    relay: Array<{ id: number; point: { x: number; z: number } }>,
    each: () => void
  ): DrawnField => {
    field.send({ type: 'OUTCOME', outcome })
    each()
    field.send({ type: 'FIELDER', id: fielder, point })
    each()
    field.send({ type: 'TRAJECTORY', angle: 5 })
    each()
    field.play(each)
    for (const receiver of relay) {
      field.send({ type: 'DEFENDER', ...receiver })
      each()
      field.play(each)
    }
    if (relay.length > 0 && field.state.phase === 'chooseDefender') {
      field.send({ type: 'DEFENDER' })
      each()
      field.play(each)
    }
    if (field.state.phase === 'correctionWindow') {
      field.send({
        type: 'CLOSE_PLAY',
        revision: field.state.correctionWindow!.revision
      })
      each()
      field.play(each)
    }
    return field
  }

  it('never draws the earlier out’s fielders back on the base once a ball is in play (U7)', function () {
    const plays = [
      {
        outcome: 'Single',
        fielder: LF,
        point: { x: -40, z: -70 },
        relay: [],
        still: [C, B2]
      },
      {
        outcome: 'Ground Out',
        fielder: SS,
        point: { x: -12, z: -32 },
        relay: [{ id: B1, point: BASES[1] }],
        still: [C, B2]
      },
      {
        outcome: 'Ground Out',
        fielder: SS,
        point: { x: -12, z: -32 },
        relay: [
          { id: B3, point: { x: -14, z: -20 } },
          { id: B1, point: BASES[1] }
        ],
        still: [C, B2]
      }
    ] as const
    for (const { outcome, fielder, point, relay, still } of plays) {
      const field = stealingSecond(onField({ first: 5 }))
        .play()
        .arrive()
      const before = field.state.log.length
      batted(field, outcome, fielder, point, [...relay], () => {
        for (const id of still) {
          expect(field.away(), field.state.phase).not.includes(id)
          expect(field.jumped, field.state.phase).not.includes(id)
        }
      })
      expect(field.state.log.length).greaterThan(before)
      while (field.state.log.length > before) {
        field.send({ type: 'UNDO' })
        for (const id of still) expect(field.jumped).not.includes(id)
        field.play()
      }
      expect(outsOf(field)).equals(1)
      expect(field.arrive().away()).deep.equals([])
    }
  })

  it('draws an open play’s own throws the same with and without an earlier out (U7)', function () {
    const drawings = (
      earlier: boolean,
      score: (field: DrawnField, each: () => void) => void,
      strikes = false
    ): unknown[] => {
      const field = earlier
        ? stealingSecond(onField({ first: 5, third: 7 }))
        : onField({ third: 7 }, true, 1)
      field.play().arrive()
      if (strikes)
        for (let count = 0; count < 2; count++)
          field.send({ type: 'PITCH', kind: 'called' }).play().arrive()
      const seen: unknown[] = []
      score(field, () => {
        // In words: a place reached from either side may differ in the sign of 0.
        seen.push(
          JSON.stringify(
            field.defenders.map(player => [player.id, player.position])
          )
        )
      })
      return seen
    }
    const relay = (field: DrawnField, each: () => void): void => {
      batted(
        field,
        'Ground Out',
        SS,
        { x: -12, z: -32 },
        [
          { id: B3, point: { x: -14, z: -20 } },
          { id: B1, point: BASES[1] }
        ],
        each
      )
    }
    const choice = (field: DrawnField, each: () => void): void => {
      field.send({ type: 'OUTCOME', outcome: "Fielder's Choice" })
      each()
      field.send({ type: 'FIELDER', id: SS, point: { x: -12, z: -32 } })
      each()
      field.send({ type: 'TRAJECTORY', angle: -5 })
      each()
      field.play(each)
      field.send({ type: 'DEFENDER', id: C, point: BASES[0] })
      each()
      field.play(each)
    }
    const dropped = (field: DrawnField, each: () => void): void => {
      field.send({ type: 'MORE', input: { action: 'Dropped Third Strike' } })
      each()
      field.play(each)
      field.send({ type: 'RUNNER_DECIDE', decision: 'out' })
      each()
      field.send({ type: 'THROWER', id: C, point: place(field, C) })
      each()
      field.send({ type: 'DEFENDER', id: B1, point: BASES[1] })
      each()
      field.play(each)
      field.send({ type: 'DEFENDER' })
      each()
      field.play(each)
    }
    for (const [name, play, strikes] of [
      ['relay', relay, false],
      ['choice', choice, false],
      ['dropped third strike', dropped, true]
    ] as const) {
      const after = drawings(true, play, strikes)
      expect(after.length, name).greaterThan(3)
      expect(new Set(after).size, name).greaterThan(1)
      expect(after, name).deep.equals(drawings(false, play, strikes))
    }
  })

  it('keeps the third baseman home through a choice said over two sentences, whose route starts with his hop (U7)', function () {
    const field = onField({ first: 5, second: 6 })
    field.tapOut(6, 3, 'Caught Stealing', [
      { id: C, point: place(field, C) },
      { id: B3, point: BASES[3] }
    ])
    field.play().arrive()
    const home = (): void => {
      expect(field.away()).not.includes(B3)
      expect(field.jumped).not.includes(B3)
    }
    field.send({
      type: 'DICTATED',
      transcript: 'said',
      actions: [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'ground_ball',
          fielder: SS
        },
        { type: 'result', eventType: 'fielders_choice' },
        {
          type: 'runnerMovement',
          runner: 5,
          to: '2B',
          out: true,
          fielders: [SS, B2]
        }
      ]
    })
    field.play(home)
    field.send({
      type: 'DICTATED',
      transcript: 'said',
      actions: [
        { type: 'runnerMovement', runner: 1, to: '1B', fielders: [SS, B1] }
      ]
    })
    expect(field.state.dictation?.problem).equals(undefined)
    field.play(home)
    const detail =
      field.state.session.liveData.plays.currentPlay!.source.teamstation
    expect(
      detail.fieldingRoute!.slice(0, 2).map(hop => hop.player?.id)
    ).deep.equals([C, B3])
    // What dictation reads is every stored hop, in order.
    const through =
      detail.fieldingRouteRecordCount ?? detail.runnerActions!.length
    const hops = detail.runnerActions!.map(
      record => record.defensiveRoute ?? []
    )
    expect(scoringDefensiveRoute(field.state.session)).deep.equals([
      ...hops.slice(0, through).flat(),
      ...detail.fieldingRoute!,
      ...hops.slice(through).flat()
    ])
  })

  it('slides a fielder any later change moves, as in an at-bat with no out (U12)', function () {
    const after = (): DrawnField =>
      stealingSecond(onField({ first: 5, third: 7 }))
        .play()
        .arrive()

    const pickoff = after()
    pickoff.send({ type: 'RUNNER_DROP', id: 7, to: 3, decision: 'safe' })
    expect(pickoff.state.presentation?.kind).equals('throw')
    expect(pickoff.away()).includes(B3)
    pickoff.picture()
    expect(pickoff.jumped).includes(B3)
    expect(pickoff.away()).deep.equals([])
    expect(pickoff.defenders.filter(onHisWay)).deep.equals([])

    const cancelled = after()
    cancelled.send({ type: 'RUNNER_DROP', id: 7, to: 3, decision: 'out' })
    cancelled.send({ type: 'RUNNER_REASON', reason: 'Picked Off' })
    cancelled.send({ type: 'THROWER', id: B2, point: { x: 0, z: -20 } })
    expect(cancelled.away()).deep.equals([B2])
    cancelled.send({ type: 'CANCEL_RUNNER' })
    expect(cancelled.away()).deep.equals([])
    expect(cancelled.defenders.filter(onHisWay)).deep.equals([])

    const traded = after()
    const draft = copyState(traded.state.session)
    const defense = draft.liveData.boxscore.teams.home.defense
    ;[defense['2B'], defense.LF] = [defense.LF, defense['2B']]
    traded.send({ type: 'ROSTER', draft })
    expect(traded.fielder(B2).position).deep.equals(traded.places.get(LF))
    expect(traded.fielder(LF).position).deep.equals(traded.places.get(B2))
    expect(traded.defenders.filter(onHisWay)).deep.equals([])
  })

  /** A ball and a called strike, with everyone home after each. */
  const pitches = (field: DrawnField, name: string): void => {
    for (const kind of ['ball', 'called'] as const) {
      const before = field.state.log.length
      field.send({ type: 'PITCH', kind }).play().arrive()
      expect(field.state.log.length, `${name}, ${kind}`).greaterThan(before)
      expect(field.away(), `${name}, ${kind}`).deep.equals([])
    }
  }

  it('leaves the receiver on the base while his play can still be edited, and home once it closes', function () {
    for (const reopened of [false, true]) {
      const field = onField({ first: 5 })
      field.send({ type: 'OUTCOME', outcome: "Fielder's Choice" })
      field.send({ type: 'FIELDER', id: SS, point: { x: -12, z: -32 } })
      field.send({ type: 'TRAJECTORY', angle: -5 }).play()
      field.send({ type: 'DEFENDER', id: B2, point: BASES[2] }).play()
      field.send({ type: 'DEFENDER' }).play()
      field.send({ type: 'CHOICE_DECIDE', id: 5, decision: 'out', putout: 1 })
      field.play().arrive()
      expect(field.state.phase).equals('correctionWindow')
      expect(outsOf(field)).equals(1)
      if (reopened)
        field.send({
          type: 'RESET',
          session: copyState(field.state.session),
          log: field.state.log
        })
      expect(field.state.session.pending).not.equals(null)
      expect(field.fielder(B2).position).deep.equals(BASES[2])
      // No pitch can be thrown past him: the play is still open.
      const open = field.state
      field.send({ type: 'PITCH', kind: 'ball' })
      expect(field.state).equals(open)
      field.send({ type: 'CLOSE_PLAY' }).play().arrive()
      expect(field.state.phase).equals('ready')
      const name = reopened ? 'reopened' : 'left open'
      expect(field.away(), name).deep.equals([])
      pitches(field, name)
    }
  })

  it('leaves everyone home after a runner who was not put out', function () {
    const advance = (field: DrawnField, reason: string): DrawnField =>
      field
        .send({ type: 'RUNNER_DROP', id: 5, to: 2, decision: 'safe' })
        .send({ type: 'RUNNER_REASON', reason })
    const moves: Array<[string, (field: DrawnField) => void, Bases?]> = [
      ['a steal', field => advance(field, 'Steal')],
      [
        'a safe pickoff',
        field => {
          field.send({ type: 'RUNNER_DROP', id: 5, to: 2, decision: 'safe' })
          expect(field.state.presentation?.kind).equals('throw')
          expect(field.away()).includes(B2)
        },
        { second: 5 }
      ],
      [
        'a wild pitch',
        field =>
          advance(field, 'Wild Pitch').send({
            type: 'RUNNER_PITCH',
            addBall: false
          })
      ],
      [
        'a passed ball',
        field =>
          advance(field, 'Passed Ball').send({
            type: 'RUNNER_PITCH',
            addBall: false
          })
      ],
      [
        'a balk',
        field => field.send({ type: 'MORE', input: { action: 'Balk' } })
      ],
      [
        'a throwing error',
        field =>
          advance(field, 'Throwing Error').send({
            type: 'RUNNER_ERROR',
            id: B2
          })
      ]
    ]
    for (const [name, move, bases = { first: 5 }] of moves) {
      const field = onField(bases)
      const before = field.state.log.length
      move(field)
      field.play().arrive()
      expect(field.state.log.length, name).greaterThan(before)
      expect(field.state.phase, name).equals('ready')
      expect(outsOf(field), name).equals(0)
      expect(field.away(), name).deep.equals([])
      pitches(field, name)
    }
  })

  const changes: Array<[string, (field: DrawnField) => ScoringEvent]> = [
    [
      'an override',
      ({ state }) => {
        const draft = overrideDraftOf(state.session)
        return {
          type: 'OVERRIDE',
          draft: { ...draft, batter: 3, batterIndex: 2 }
        }
      }
    ],
    [
      'a pinch hitter',
      ({ state }) => {
        const draft = copyState(state.session)
        const { away } = draft.liveData.boxscore.teams
        away.battingOrder = [3, 2, 1, ...away.battingOrder.slice(3)]
        return { type: 'ROSTER', draft }
      }
    ]
  ]
  for (const [name, change] of changes)
    it(`leaves everyone home when ${name} puts another batter up with the out on his record`, function () {
      const field = stealingSecond(onField({ first: 5 }))
        .play()
        .arrive()
      const out = copyState(records(field))
      field.send(change(field))
      const play = field.state.session.liveData.plays.currentPlay!
      expect(play.matchup.batter.id).equals(3)
      expect(records(field)).deep.equals(out)
      expect(field.away()).deep.equals([])
      pitches(field, name)
    })

  it('leaves everyone home when the game is taken up again during the run', function () {
    const field = stealingSecond(onField({ first: 5 }))
    while (field.next());
    field.walk(2)
    expect(field.runsHome(B2)).equals(true)
    field.send({
      type: 'RESET',
      session: copyState(field.state.session),
      log: field.state.log
    })
    expect(records(field)[0].defensiveRoute).length(2)
    field.arrive()
    expect(field.away()).deep.equals([])
    pitches(field, 'taken up again')
  })

  it('fields the other team at its places when the half is ended after an out', function () {
    const field = stealingSecond(onField({ first: 5 }))
    while (field.next());
    field.walk(2).send({ type: 'END_HALF' })
    expect(field.state.session.liveData.linescore.isTopInning).equals(false)
    const own = new DrawnField(field.state)
    expect(field.defenders.map(player => player.position)).deep.equals(
      own.defenders.map(player => player.position)
    )
    expect(field.defenders.filter(onHisWay)).deep.equals([])
  })

  it('takes the stand-in at an empty position off the base once his out is made', function () {
    const state = initialScoringState(scoringSession(gameFixture), true)
    const { linescore, boxscore } = state.session.liveData
    linescore.offense.first = playerRef(state.session, 5)
    linescore.defense['2B'] = null
    boxscore.teams.home.defense['2B'] = null
    const field = new DrawnField(state)
    const standIns = (): FieldPlayer[] =>
      field.defenders.filter(player => player.standIn != null)
    field.send({ type: 'PITCH', kind: 'ball' }).play()
    field.tapOut(5, 2, 'Caught Stealing', [
      { id: C, point: place(field, C) },
      { id: '2B', point: BASES[2] }
    ])
    expect(records(field)[0].defensiveRoute![1].location).deep.equals(BASES[2])
    field.play().arrive()
    expect(outsOf(field)).equals(1)
    expect(standIns()).deep.equals([])
    pitches(field, 'a stand-in')
    expect(standIns()).deep.equals([])
  })

  it('brings everyone home in a practice game', async function () {
    const client = new PracticeClient(
      { baseUrl: 'https://api.example.test/api/v1', token: 'session' },
      PLACEHOLDER_AWAY,
      PLACEHOLDER_HOME
    )
    const { state } = await new PracticeScoringSource().open(
      await client.game(PRACTICE_GAME_ID),
      await client.roster(PLACEHOLDER_AWAY.id),
      await client.roster(PLACEHOLDER_HOME.id)
    )
    const draft = copyState(state)
    for (const side of ['away', 'home'] as const) {
      const team = draft.liveData.boxscore.teams[side]
      team.battingOrder = team.players.slice(0, 9)
      POSITIONS.forEach((position, index) => {
        team.defense[position] = team.players[index]
      })
    }
    const field = new DrawnField(
      scoringReducer(initialScoringState(state, true), {
        type: 'ROSTER',
        draft
      })
    )
    for (let count = 0; count < 4; count++)
      field.send({ type: 'PITCH', kind: 'ball' }).play()
    if (field.state.phase === 'correctionWindow')
      field.send({ type: 'CLOSE_PLAY' }).play()
    const { offense, defense } = field.state.session.liveData.linescore
    const [catcher, second] = [defense.C!.id, defense['2B']!.id]
    field.tapOut(offense.first!.id, 2, 'Caught Stealing', [
      { id: catcher, point: place(field, catcher) },
      { id: second, point: BASES[2] }
    ])
    expect(outsOf(field)).equals(1)
    expect(field.runsHome(second)).equals(true)
    expect(field.play().arrive().away()).deep.equals([])
    pitches(field, 'practice')
  })
})
