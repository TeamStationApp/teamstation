import { create } from '@react-three/test-renderer'
import { expect } from 'chai'
import { describe, it } from 'mocha'
import React, { act } from 'react'
import {
  type Mesh,
  type MeshBasicMaterial,
  type MeshStandardMaterial,
  Texture,
  Vector3
} from 'three'

import { scoringSession } from '../../test/scoringSession'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { scoringAudio } from '../scoring/scoringAudio'
import { initialScoringState, scoringReducer } from '../scoring/scoringMachine'
import {
  pitchPresentation,
  type PresentationSequence
} from '../scoring/scoringPresentation'
import { playerRef } from '../scoring/scoringSelectors'
import { fielderKey, type FieldPlayer } from './fieldModel'
import { BallWarmup, PlayAnimation } from './PlayAnimation'
import { Player } from './Player'
describe('rendered pitch timeline', function () {
  it('moves a visible ball and player poses from one clock, pauses, and completes once', async function () {
    const sequence = pitchPresentation(
      initialScoringState(scoringSession(gameFixture), true),
      'foul'
    )
    const players = sequence.players
    const cues: string[] = []

    const oldCue = scoringAudio.cue
    scoringAudio.cue = cue => {
      cues.push(cue)
    }
    let completed = 0
    const view = (paused: boolean): React.ReactElement => (
      <>
        <PlayAnimation
          sequence={sequence}
          players={players}
          paused={paused}
          onComplete={() => {
            completed++
          }}
        />
        {players.map(player => (
          <Player key={player.id} player={player} selected={false} />
        ))}
      </>
    )
    const pitcher = players.find(p => p.playerId === sequence.pitcher)!
    // A pitch has no windup: the pitcher is never posed in a delivery.
    const standing = (): void => {
      expect(pitcher.pose?.windup ?? 0).equals(0)
      expect(pitcher.pose?.athlete).equals(undefined)
    }
    const renderer = await create(view(false))
    try {
      // The first frame starts the clock; three more are 150 ms of it.
      await renderer.advanceFrames(4, 0.05)
      const ball = renderer.scene.findByProps({ name: 'animated-baseball' })
        .instance as Mesh
      expect(ball.visible).equals(true)
      expect(ball.scale.toArray()).deep.equals([1, 1, 1])
      expect(cues).deep.equals(['swish'])
      standing()
      const before = ball.position.clone()
      await renderer.update(view(true))
      await renderer.advanceFrames(20, 0.05)
      expect(ball.position.toArray()).deep.equals(before.toArray())
      expect(cues).has.length(1)
      await renderer.update(view(false))
      await renderer.advanceFrames(5, 0.05)
      standing()
      expect(ball.position.z).greaterThan(0)
      expect(cues).deep.equals(['swish', 'pop', 'bat'])
      expect(
        players.find(player => player.playerId === sequence.batter)!.pose!.swing
      ).greaterThan(0)
      await renderer.advanceFrames(30, 0.05)
      expect(completed).equals(1)
      expect(ball.visible).equals(false)
      standing()
    } finally {
      await renderer.unmount()
      scoringAudio.cue = oldCue
    }
  })
})

describe('rendered hit timeline', function () {
  for (const outcome of ['Single', 'Ball Caught'] as const)
    it(`samples ${outcome} while the fielder and batter run from their original positions`, async function () {
      let state = initialScoringState(scoringSession(gameFixture), true)
      state = scoringReducer(state, { type: 'OUTCOME', outcome })
      state = scoringReducer(state, {
        type: 'FIELDER',
        id: 10,
        point: { x: 25, z: -75 },
        generation: 0
      })
      state = scoringReducer(state, {
        type: 'TRAJECTORY',
        angle: -45,
        generation: 0
      })
      const sequence = state.presentation!
      if (sequence.kind !== 'hit') throw new Error('Expected hit')
      const players = sequence.players.map(p => ({
        ...p,
        position: { ...p.position },
        target: { ...p.target }
      }))
      let contacts = 0
      let completions = 0
      const renderer = await create(
        <PlayAnimation
          sequence={sequence}
          players={players}
          paused={false}
          onContact={() => {
            contacts++
            sequence.stage = 'flight'
          }}
          onComplete={() => {
            completions++
          }}
        />
      )
      try {
        const fielder = players.find(p => p.playerId === sequence.fielder)!
        await renderer.advanceFrames(5, 0.05)
        expect(fielder.position).deep.equals(sequence.fielderStart)
        // The ball in play was pitched, with no windup: the ball is on its
        // way and its pitcher stands.
        const pitcher = players.find(p => p.playerId === sequence.pitcher)!
        expect(pitcher.pose?.windup).equals(0)
        expect(pitcher.pose?.athlete).equals(undefined)
        expect(contacts).equals(0)
        await renderer.advanceFrames(20, 0.05)
        expect(contacts).equals(1)
        // The ball came to the pitcher: past contact he runs to it, out of
        // his delivery.
        expect(sequence.fielder).equals(sequence.pitcher)
        expect(pitcher.pose?.athlete).equals(undefined)
        if (outcome === 'Ball Caught') {
          const batter = players.find(p => p.playerId === sequence.batter)!
          expect(batter.position.x).greaterThan(
            sequence.players.find(p => p.playerId === sequence.batter)!.position
              .x
          )
          expect(batter.position.z).lessThan(0)
        }
        expect(completions).equals(0)
        if (outcome === 'Ball Caught') {
          expect(fielder.position).not.deep.equals(sequence.fielderStart)
        }
        // Advance to just after landing without crossing the delayed pickup.
        const frames = Math.max(
          1,
          Math.ceil((sequence.flightEndMs - 1200) / 50)
        )
        await renderer.advanceFrames(frames, 0.05)
        if (outcome === 'Single') {
          expect(fielder.position).not.deep.equals(sequence.arc.target)
          expect(completions).equals(0)
        }
        const ball = renderer.scene.findByProps({ name: 'animated-baseball' })
          .instance as Mesh
        expect(ball.visible).equals(outcome === 'Single')
        await renderer.advanceFrames(200, 0.05)
        expect(completions).equals(1)
        expect(fielder.position).deep.equals(sequence.arc.target)
        expect(ball.position.x).equals(sequence.arc.target.x)
        expect(ball.position.z).equals(sequence.arc.target.z)
      } finally {
        await renderer.unmount()
      }
    })
})

describe('rendered defensive transfers', function () {
  for (const unassisted of [false, true])
    it(`animates ${unassisted ? 'a touch without a self-throw' : 'a visible throw to a receiver'}`, async function () {
      let state = initialScoringState(scoringSession(gameFixture), true)
      state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Ground Out' })
      state = scoringReducer(state, {
        type: 'FIELDER',
        id: 10,
        point: { x: 15, z: -40 },
        generation: 0
      })
      state = scoringReducer(state, {
        type: 'TRAJECTORY',
        angle: 25,
        generation: 0
      })
      const hit = state.presentation!
      state = scoringReducer(state, {
        type: 'PRESENTATION_DONE',
        id: hit.id,
        generation: 0,
        stage: hit.stage
      })
      state = scoringReducer(state, {
        type: 'DEFENDER',
        id: unassisted ? undefined : 12,
        generation: 0
      })
      const sequence = state.presentation!
      if (sequence.kind !== 'throw') throw new Error('Expected throw')
      const players = sequence.players.map(p => ({
        ...p,
        position: { ...p.position },
        target: { ...p.target }
      }))
      let complete = 0
      const renderer = await create(
        <PlayAnimation
          sequence={sequence}
          players={players}
          paused={false}
          onComplete={() => {
            complete++
          }}
        />
      )
      try {
        await renderer.advanceFrames(8, 0.05)
        const ball = renderer.scene.findByProps({ name: 'animated-baseball' })
          .instance as Mesh
        expect(ball.visible).equals(!unassisted)
        if (unassisted) {
          const runner = players.find(p => p.playerId === sequence.runner)!
          const defender = players.find(p => p.playerId === sequence.thrower)!
          const progress = Math.min(1, 350 / sequence.durationMs)
          const defenderProgress = Math.min(1, progress * 3)
          expect(defender.position.z).closeTo(
            sequence.holderOrigin.z +
              (sequence.to.z - sequence.holderOrigin.z) * defenderProgress,
            1e-8
          )
          expect(runner.position.x).closeTo(
            sequence.runnerFrom.x +
              (sequence.to.x - sequence.runnerFrom.x) * progress,
            0.00001
          )
          expect(runner.position.z).closeTo(
            sequence.runnerFrom.z +
              (sequence.to.z - sequence.runnerFrom.z) * progress,
            0.00001
          )
          expect(
            players.find(p => p.playerId === sequence.thrower)!.pose!.run
          ).equals(defenderProgress < 1 ? 1 : 0)
        }
        await renderer.advanceFrames(200, 0.05)
        expect(complete).equals(1)
        expect(ball.position.x).closeTo(sequence.to.x, 0.001)
        expect(ball.position.z).closeTo(sequence.to.z, 0.001)
      } finally {
        await renderer.unmount()
      }
    })
})

describe('rendered defensive transfers of a double play', function () {
  /** The throw to second of a 5-4, its hit and the tag at third drawn. */
  function secondThrow(): Extract<PresentationSequence, { kind: 'throw' }> {
    let state = initialScoringState(scoringSession(gameFixture), true)
    const { offense } = state.session.liveData.linescore
    offense.first = playerRef(state.session, 2)
    offense.second = playerRef(state.session, 3)
    state = scoringReducer(state, {
      type: 'DOUBLE_PLAY',
      kind: '5-4',
      contactKind: 'swing'
    })
    state = scoringReducer(state, {
      type: 'TRAJECTORY',
      angle: 5,
      generation: state.generation,
      dragged: true
    })
    for (let count = 0; count < 5; count++) {
      const sequence = state.presentation!
      if (sequence.kind === 'throw' && !sequence.unassisted) return sequence
      state = scoringReducer(state, {
        type: 'PRESENTATION_DONE',
        id: sequence.id,
        generation: state.generation,
        stage: sequence.stage
      })
    }
    throw new Error('Expected the throw to second')
  }
  it('runs the forced runner and the receiver to the base as the ball comes', async function () {
    const sequence = secondThrow()
    const players = sequence.players.map(player => ({
      ...player,
      position: { ...player.position },
      target: { ...player.target }
    }))
    const runner = players.find(p => p.playerId === sequence.runner)!
    const receiver = players.find(p => fielderKey(p) === sequence.receiver)!
    let complete = 0
    const renderer = await create(
      <PlayAnimation
        sequence={sequence}
        players={players}
        paused={false}
        onComplete={() => {
          complete++
        }}
      />
    )
    const between = (
      from: { x: number; z: number },
      at: { x: number; z: number }
    ): number =>
      Math.hypot(at.x - from.x, at.z - from.z) /
      Math.hypot(sequence.to.x - from.x, sequence.to.z - from.z)
    try {
      await renderer.advanceFrames(1, 0)
      expect(receiver.position).deep.equals(sequence.receiverFrom)
      await renderer.advanceFrames(1, sequence.durationMs / 2000)
      expect(between(sequence.runnerFrom, runner.position)).within(0.05, 0.95)
      expect(between(sequence.receiverFrom!, receiver.position)).within(
        0.05,
        0.95
      )
      expect(receiver.pose!.run).equals(1)
      await renderer.advanceFrames(200, 0.05)
      expect(complete).equals(1)
      for (const player of [runner, receiver]) {
        expect(player.position.x).closeTo(sequence.to.x, 1e-6)
        expect(player.position.z).closeTo(sequence.to.z, 1e-6)
        expect(player.pose!.run).equals(0)
      }
    } finally {
      await renderer.unmount()
    }
  })
  it('holds a throw until its fielders are back, but never a dictated one', async function () {
    for (const dictated of [false, true]) {
      const sequence = secondThrow()
      if (dictated) sequence.dictated = true
      const players = sequence.players.map(player => ({
        ...player,
        position: { ...player.position },
        target: { ...player.target }
      }))
      const late = players.find(
        p =>
          p.team === 'defense' &&
          ![sequence.receiver, sequence.thrower].some(
            key => key === fielderKey(p)
          )
      )!
      late.position = { x: late.target.x + 5, z: late.target.z }
      const renderer = await create(
        <PlayAnimation
          sequence={sequence}
          players={players}
          paused={false}
          onComplete={() => undefined}
        />
      )
      try {
        // 200 ms in: thrown at 75 and caught at 450.
        await renderer.advanceFrames(5, 0.05)
        const ball = renderer.scene.findByProps({ name: 'animated-baseball' })
          .instance as Mesh
        expect(ball.visible).equals(dictated)
        if (dictated) continue
        await renderer.advanceFrames(20, 0.05)
        expect(ball.visible).equals(false)
        late.position = { ...late.target }
        await renderer.advanceFrames(5, 0.05)
        expect(ball.visible).equals(true)
      } finally {
        await renderer.unmount()
      }
    }
  })
  it('holds a pitch until whoever is still running is in place', async function () {
    const sequence = pitchPresentation(
      initialScoringState(scoringSession(gameFixture), true),
      'ball'
    )
    const { players } = sequence
    const fielder = players.find(p => p.team === 'defense')!
    fielder.position = { x: fielder.target.x + 2, z: fielder.target.z }
    let complete = 0
    const renderer = await create(
      <>
        <PlayAnimation
          sequence={sequence}
          players={players}
          paused={false}
          onComplete={() => {
            complete++
          }}
        />
        {players.map(player => (
          <Player key={player.id} player={player} selected={false} />
        ))}
      </>
    )
    try {
      const ball = renderer.scene.findByProps({ name: 'animated-baseball' })
        .instance as Mesh
      await renderer.advanceFrames(2, 0.016)
      expect(ball.visible).equals(false)
      expect(fielder.position).not.deep.equals(fielder.target)
      // Frame by frame: the renderer runs each part's frames in turn.
      for (let frame = 0; frame < 200; frame++)
        await renderer.advanceFrames(1, 0.05)
      expect(fielder.position).deep.equals(fielder.target)
      expect(complete).equals(1)
    } finally {
      await renderer.unmount()
    }
  })
  it('starts a pitch while a runner with no part in it walks off, drawn as he goes', async function () {
    const sequence = pitchPresentation(
      initialScoringState(scoringSession(gameFixture), true),
      'ball'
    )
    const off = { x: -32, z: 6 }
    const walker: FieldPlayer = {
      ...sequence.players.find(p => p.playerId === sequence.batter)!,
      id: 'offense-99',
      playerId: 99,
      team: 'runner',
      batting: false,
      position: { x: 20, z: -20 },
      target: { ...off },
      motion: {
        id: 'off',
        generation: 0,
        waypoints: [{ x: 20, z: -20 }, off],
        index: 1,
        reported: false,
        answer: true
      }
    }
    const players = [...sequence.players, walker]
    const renderer = await create(
      <>
        <PlayAnimation
          sequence={sequence}
          players={players}
          paused={false}
          onComplete={() => undefined}
        />
        {players.map(player => (
          <Player key={player.id} player={player} selected={false} />
        ))}
      </>
    )
    try {
      const ball = renderer.scene.findByProps({ name: 'animated-baseball' })
        .instance as Mesh
      await renderer.advanceFrames(3, 0.05)
      expect(ball.visible).equals(true)
      expect(walker.motion?.reported).equals(false)
      expect(walker.position.x).lessThan(20)
    } finally {
      await renderer.unmount()
    }
  })
})

describe('presentation mounted over an existing field', () => {
  it('updates persistent player meshes in the same frame as the ball landing', async () => {
    let state = initialScoringState(scoringSession(gameFixture), true)
    state = scoringReducer(state, { type: 'OUTCOME', outcome: 'Single' })
    state = scoringReducer(state, {
      type: 'FIELDER',
      id: 10,
      point: { x: 25, z: -75 },
      generation: 0
    })
    state = scoringReducer(state, {
      type: 'TRAJECTORY',
      angle: 45,
      generation: 0
    })
    const sequence = state.presentation!
    if (sequence.kind !== 'hit') throw new Error('Expected hit')
    const players = sequence.players.map(p => ({
      ...p,
      position: { ...p.position },
      target: { ...p.target }
    }))
    const view = (active: boolean): React.ReactElement => (
      <>
        {players.map(player => (
          <Player key={player.id} player={player} selected={false} />
        ))}
        {active && (
          <PlayAnimation
            sequence={sequence}
            players={players}
            paused={false}
            onComplete={() => undefined}
          />
        )}
      </>
    )
    const renderer = await create(view(false))
    try {
      await renderer.update(view(true))
      await renderer.advanceFrames(1, 0.01) // mounted timeline begins at zero
      await renderer.advanceFrames(1, sequence.flightEndMs / 1000)
      const fielder = players.find(p => p.playerId === 10)!
      const mesh = renderer.scene.findByProps({
        name: `player-${fielder.id}`
      }).instance
      const ball = renderer.scene.findByProps({
        name: 'animated-baseball'
      }).instance
      expect(ball.position.z).closeTo(sequence.arc.target.z, 1e-8)
      expect(
        (fielder.position.z - sequence.fielderStart.z) /
          (sequence.arc.target.z - sequence.fielderStart.z)
      ).closeTo(0.8, 1e-8)
      expect(mesh.position.z).closeTo(fielder.position.z, 1e-8)
    } finally {
      await renderer.unmount()
    }
  })
})

describe('rendered bunt timeline', () => {
  for (const side of ['R', 'L'] as const) {
    it(`selects and pauses the ${side} bunt pose from scoring contact identity`, async () => {
      let state = initialScoringState(scoringSession(gameFixture), true)
      state.session.liveData.plays.currentPlay!.matchup.batSide.code = side
      state = scoringReducer(state, {
        type: 'OUTCOME',
        outcome: 'Single',
        contactKind: 'bunt'
      })
      state = scoringReducer(state, {
        type: 'FIELDER',
        id: 10,
        point: { x: 20, z: -40 },
        generation: 0
      })
      state = scoringReducer(state, {
        type: 'TRAJECTORY',
        angle: -5,
        generation: 0
      })
      const sequence = state.presentation!
      expect(sequence.kind).equals('hit')
      if (sequence.kind !== 'hit') throw new Error('Expected hit')
      expect(sequence.contactKind).equals('bunt')
      const player = sequence.players.find(p => p.playerId === sequence.batter)!
      const view = (paused: boolean): React.ReactElement => (
        <>
          <PlayAnimation
            sequence={sequence}
            players={sequence.players}
            paused={paused}
            onComplete={() => {}}
          />
          <Player player={player} selected={false} />
        </>
      )
      const renderer = await create(view(false))
      try {
        await renderer.advanceFrames(1, 0)
        await renderer.advanceFrames(1, sequence.contactMs / 1000)
        const bat = renderer.scene.findByProps({
          name: 'animated-bat'
        }).instance
        const direction = new Vector3(0, 1, 0).applyQuaternion(bat.quaternion)
        expect(direction.x).closeTo(side === 'R' ? 1 : -1, 1e-6)
        expect(direction.y).closeTo(0, 1e-6)
        const held = bat.quaternion.clone()
        await renderer.update(view(true))
        await renderer.advanceFrames(5, 0.1)
        expect(bat.quaternion.equals(held)).equals(true)
        await renderer.update(view(false))
        await renderer.advanceFrames(1, 0)
        await renderer.advanceFrames(1, 0.1)
        expect(bat.quaternion.angleTo(held)).lessThan(1e-6)
      } finally {
        await renderer.unmount()
      }
      expect(player.pose).equals(undefined)
    })
  }
})

describe('ball warmup', function () {
  it('draws a fading player’s plain and cloth looks with the ball, and leaves with it', async function () {
    const cloth = new Texture()
    const looks = (): MeshStandardMaterial[] =>
      renderer.scene
        .findAll(node => String(node.props.name).startsWith('player-warmup'))
        .map(node => (node.instance as Mesh).material as MeshStandardMaterial)
    const renderer = await create(<BallWarmup cloth={cloth} />)
    try {
      expect(
        looks().map(({ type, map, transparent, opacity }) => ({
          type,
          map,
          transparent,
          opacity
        }))
      ).deep.equals(
        [null, cloth].map(map => ({
          type: 'MeshStandardMaterial',
          map,
          transparent: true,
          opacity: 0
        }))
      )
      await act(async () => {
        await renderer.advanceFrames(3, 0.016)
      })
      expect(looks()).length(0)
    } finally {
      await renderer.unmount()
    }
  })

  it("draws the pitched ball's shape and shader, see-through, on the field's first frames, then leaves and says so once", async function () {
    let drawn = 0
    const renderer = await create(
      <BallWarmup
        onDrawn={() => {
          drawn++
        }}
      />
    )
    try {
      const warm = renderer.scene.findByProps({ name: 'ball-warmup' })
        .instance as Mesh
      const look = warm.material as MeshBasicMaterial
      expect(warm.visible).equals(true)
      expect(warm.frustumCulled).equals(false)
      expect(look.opacity).equals(0)
      expect(look.transparent).equals(true)
      await renderer.advanceFrames(1, 0.016)
      expect(drawn).equals(0)
      await act(async () => {
        await renderer.advanceFrames(2, 0.016)
      })
      expect(
        renderer.scene.findAll(node => node.props.name === 'ball-warmup')
      ).length(0)
      await act(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve))
      })
      expect(drawn).equals(1)
      await renderer.advanceFrames(3, 0.016)
      expect(drawn).equals(1)
    } finally {
      await renderer.unmount()
    }
    // The pitch draws the same shape, and a look its shader shares.
    const sequence = pitchPresentation(
      initialScoringState(scoringSession(gameFixture), true),
      'ball'
    )
    const pitch = await create(<BallWarmup />)
    try {
      const warm = pitch.scene.findByProps({ name: 'ball-warmup' })
        .instance as Mesh
      await pitch.update(
        <>
          <BallWarmup />
          <PlayAnimation
            sequence={sequence}
            players={sequence.players}
            paused={false}
            onComplete={() => undefined}
          />
        </>
      )
      const ball = pitch.scene.findByProps({ name: 'animated-baseball' })
        .instance as Mesh
      const look = ball.material as MeshBasicMaterial
      const seeThrough = warm.material as MeshBasicMaterial
      expect(warm.geometry).equals(ball.geometry)
      expect(seeThrough).not.equals(look)
      expect(seeThrough.customProgramCacheKey()).equals(
        look.customProgramCacheKey()
      )
      expect([
        seeThrough.type,
        seeThrough.transparent,
        seeThrough.toneMapped
      ]).deep.equals([look.type, look.transparent, look.toneMapped])
      expect(seeThrough.color.getHex()).equals(look.color.getHex())
    } finally {
      await pitch.unmount()
    }
  })
})
