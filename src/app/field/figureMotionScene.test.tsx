import { create } from '@react-three/test-renderer'
import { expect } from 'chai'
import { describe, it } from 'mocha'
import React from 'react'
import {
  type Camera,
  type InstancedMesh,
  Matrix4,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  Ray,
  Vector2,
  Vector3
} from 'three'

import { BASES, createPlayers, type FieldPlayer } from './fieldModel'
import { FieldScene, type FieldSceneProps } from './FieldScene'
import type { NameplatePlacement } from './playerPresentation'
import { TERRAIN } from './terrain'

const WIDTH = 900
const HEIGHT = 650

function runnerAt(base: number, id = 'runner'): FieldPlayer {
  return {
    ...createPlayers().find(player => player.id === 'R1')!,
    id,
    label: `R${base}`,
    position: { ...BASES[base] },
    target: { ...BASES[base] },
    runnerBase: base
  }
}

type PointerEventName =
  'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel'

/** A mounted field, and what it has told its screen. */
interface Field {
  renderer: Awaited<ReturnType<typeof create>>
  selected: string[]
  cancelled: boolean[]
  finished: string[]
  plates: () => NameplatePlacement[]
  frames: (count: number) => Promise<void>
  update: (
    list: FieldPlayer[],
    changed?: Partial<FieldSceneProps>
  ) => Promise<void>
  fire: (
    name: PointerEventName,
    x: number,
    y: number,
    z: number
  ) => Promise<void>
  body: (name: string) => Object3D | undefined
}

async function field(
  players: FieldPlayer[],
  more: Partial<FieldSceneProps> = {}
): Promise<Field> {
  let camera!: Camera
  let plates: NameplatePlacement[] = []
  const selected: string[] = []
  const cancelled: boolean[] = []
  const finished: string[] = []
  const scene = (
    list: FieldPlayer[],
    changed: Partial<FieldSceneProps> = {}
  ): React.ReactElement => (
    <FieldScene
      players={list}
      selected=""
      onSelect={id => {
        if (id !== '') selected.push(id)
      }}
      view="home"
      zoom={1}
      interaction={{
        generation: 0,
        selectableIds: list.map(player => player.id),
        runnerIds: list
          .filter(player => player.team === 'runner')
          .map(player => player.id),
        retreatIds: ['runner'],
        gestures: ['place']
      }}
      onNameplates={next => {
        plates = next
      }}
      onRunnerCancel={() => {
        cancelled.push(true)
      }}
      onMovementComplete={id => {
        finished.push(id)
      }}
      {...more}
      {...changed}
    />
  )
  const renderer = await create(scene(players), {
    width: WIDTH,
    height: HEIGHT,
    onCreated: state => {
      camera = state.camera
    }
  })
  await renderer.advanceFrames(2, 1 / 60)
  const surface = renderer.scene.findByProps({ name: 'interaction-surface' })
  const at = (x: number, y: number, z: number): object => {
    const point = new Vector3(x, y, z).project(camera)
    const far = new Vector3(point.x, point.y, 0.5).unproject(camera)
    return {
      pointerId: 1,
      button: 0,
      pointerType: 'mouse',
      pointer: new Vector2(point.x, point.y),
      target: { setPointerCapture() {}, releasePointerCapture() {} },
      ray: new Ray(
        camera.position.clone(),
        far.sub(camera.position).normalize()
      )
    }
  }
  return {
    renderer,
    selected,
    cancelled,
    finished,
    plates: () => plates,
    frames: async (count: number) => {
      await renderer.advanceFrames(count, 1 / 60)
      // A figure that has faded out is dropped by a render the frame asked for.
      await new Promise(resolve => setTimeout(resolve, 20))
    },
    update: async (list: FieldPlayer[], changed?: Partial<FieldSceneProps>) => {
      await renderer.update(scene(list, changed))
    },
    fire: async (name: PointerEventName, x: number, y: number, z: number) => {
      await renderer.fireEvent(surface, name, at(x, y, z))
    },
    body: (name: string) => renderer.scene.findAllByProps({ name })[0]?.instance
  }
}
const opacity = (body: Object3D): number =>
  (
    (body.getObjectByName('jersey-torso') as Mesh)
      .material as MeshStandardMaterial
  ).opacity

describe('a runner let go away from a base', function () {
  it('is on his base at once for the game, and travels there on screen', async function () {
    const runner = runnerAt(1)
    const f = await field([runner])
    try {
      const { x, z } = BASES[1]
      await f.fire('pointerDown', x, 5, z)
      await f.fire('pointerMove', x * 0.7, TERRAIN.players, -BASES[1].x * 1.3)
      await f.frames(2)
      const away = f.body('player-runner')!.position.x
      expect(away).lessThan(x - 1)
      await f.fire('pointerUp', x * 0.7, TERRAIN.players, -BASES[1].x * 1.3)
      expect(f.cancelled).has.length(1)
      expect(runner.position).deep.equals(BASES[1])
      await f.frames(1)
      expect(f.body('player-runner')!.position.x).closeTo(away, 1e-6)
      await f.frames(4)
      const between = f.body('player-runner')!.position.x
      expect(between).greaterThan(away).and.lessThan(x)
      expect(runner.position).deep.equals(BASES[1])
      await f.frames(20)
      expect(f.body('player-runner')!.position.x).equals(x)
    } finally {
      await f.renderer.unmount()
    }
  })

  it('is taken up again at his base, or where he is drawn, while he travels', async function () {
    for (const drawn of [false, true]) {
      const runner = runnerAt(1)
      const f = await field([runner])
      try {
        await f.update([runner])
        runner.position = { x: -20, z: -60 }
        runner.target = { ...runner.position }
        await f.frames(3)
        const body = f.body('player-runner')!
        const from = { x: body.position.x, z: body.position.z }
        expect(from.x).greaterThan(-18)
        const spot = drawn ? from : runner.position
        await f.fire('pointerDown', spot.x, 5, spot.z)
        expect(f.selected, drawn ? 'drawn' : 'logical').deep.equals(['runner'])
        await f.fire('pointerCancel', spot.x, 5, spot.z)
      } finally {
        await f.renderer.unmount()
      }
    }
  })

  it('does not change what a press finds while he travels', async function () {
    const runner = runnerAt(1)
    const fielder = createPlayers().find(player => player.id === 'SS')!
    const f = await field([fielder, runner])
    try {
      // The runner leaves the shortstop's place, where he is still drawn.
      runner.position = { ...fielder.position }
      runner.target = { ...fielder.position }
      await f.frames(20)
      runner.position = { ...BASES[1] }
      runner.target = { ...BASES[1] }
      await f.frames(1)
      expect(f.body('player-runner')!.position.x).closeTo(
        fielder.position.x,
        1e-6
      )
      await f.fire('pointerDown', fielder.position.x, 5, fielder.position.z)
      expect(f.selected).deep.equals(['SS'])
      await f.fire('pointerCancel', fielder.position.x, 5, fielder.position.z)
    } finally {
      await f.renderer.unmount()
    }
  })

  it('ends a run when the game’s runner arrives, whatever is still easing', async function () {
    const plain = async (jump: boolean): Promise<number> => {
      const runner = runnerAt(1)
      const f = await field([runner])
      try {
        const start = { x: 5, z: -30 }
        if (!jump) {
          runner.position = { ...start }
          runner.target = { ...start }
          await f.frames(30)
        }
        await f.update([
          {
            ...runner,
            position: { ...start },
            target: { ...BASES[2] },
            motion: {
              id: 'run',
              generation: 0,
              waypoints: [start, { ...BASES[2] }],
              index: 1,
              reported: false
            }
          }
        ])
        for (let count = 1; count < 600; count++) {
          await f.frames(1)
          if (f.finished.length > 0) return count
        }
        throw new Error('He never arrived')
      } finally {
        await f.renderer.unmount()
      }
    }
    expect(await plain(true)).equals(await plain(false))
  })
})

describe('a runner dragged back to the base behind him', function () {
  it('travels the half a retreat starts at, under the finger', async function () {
    const runner = runnerAt(2)
    const f = await field([runner])
    try {
      const { x, z } = BASES[2]
      await f.fire('pointerDown', x, 5, z)
      const goal = {
        x: BASES[1].x * 0.75,
        z: BASES[2].z + (BASES[1].z - BASES[2].z) * 0.75
      }
      await f.fire('pointerMove', goal.x, TERRAIN.players, goal.z)
      expect(runner.position.x).closeTo(goal.x, 0.01)
      await f.frames(1)
      expect(f.body('player-runner')!.position.x).closeTo(x, 1e-6)
      await f.frames(20)
      expect(f.body('player-runner')!.position.x).closeTo(goal.x, 0.01)
      await f.fire('pointerCancel', goal.x, TERRAIN.players, goal.z)
    } finally {
      await f.renderer.unmount()
    }
  })
})

describe('the fielders while the bases are offered', function () {
  it('fade out unfindable, with their plates and shadows, and fade back in', async function () {
    const players = createPlayers()
    const runners = players.filter(player => player.team !== 'defense')
    const f = await field(players)
    const shadows = (): number[] => {
      const mesh = f.renderer.scene
        .findAll(node => (node.instance as InstancedMesh).isInstancedMesh)
        .find(node => (node.instance as InstancedMesh).renderOrder === 1)!
        .instance as InstancedMesh
      return Array.from({ length: mesh.count }, (_, index) => {
        const matrix = new Matrix4()
        mesh.getMatrixAt(index, matrix)
        return new Vector3().setFromMatrixScale(matrix).x
      })
    }
    try {
      const all = f.plates().length
      await f.update(runners)
      await f.frames(4)
      expect(f.body('player-SS')).equals(undefined)
      const leaving = f.body('leaving-SS')!
      expect(opacity(leaving)).greaterThan(0).and.lessThan(1)
      expect(f.plates()).has.length(all)
      expect(shadows().filter(size => size < 8.9)).has.length(9)
      await f.fire('pointerDown', leaving.position.x, 5, leaving.position.z)
      expect(f.selected).deep.equals([])
      await f.frames(20)
      expect(f.body('leaving-SS')).equals(undefined)
      expect(shadows()).has.length(3)
      expect(f.plates()).has.length(3)

      await f.update(players)
      await f.frames(4)
      expect(opacity(f.body('player-SS')!))
        .greaterThan(0)
        .and.lessThan(1)
      // Drawn faintly, he answers a press already.
      const { x, z } = players.find(player => player.id === 'SS')!.position
      await f.fire('pointerDown', x, 5, z)
      expect(f.selected).deep.equals(['SS'])
      await f.fire('pointerCancel', x, 5, z)
      await f.frames(20)
      const body = f.body('player-SS')!
      expect(opacity(body)).equals(1)
      expect(
        (
          (body.getObjectByName('jersey-torso') as Mesh)
            .material as MeshStandardMaterial
        ).transparent
      ).equals(false)
    } finally {
      await f.renderer.unmount()
    }
  })

  it('turn a runner translucent by degrees, without his number', async function () {
    const runner = runnerAt(1)
    const f = await field([runner])
    const number = (): number =>
      (
        (f.body('player-runner')!.getObjectByName('jersey-number') as Mesh)
          .material as MeshStandardMaterial
      ).opacity
    try {
      await f.update([{ ...runner, suppressed: true }])
      await f.frames(4)
      expect(opacity(f.body('player-runner')!))
        .greaterThan(0.5)
        .and.lessThan(1)
      expect(number()).lessThan(1)
      await f.frames(20)
      expect(opacity(f.body('player-runner')!)).equals(0.5)
      expect(number()).equals(0)
      // Dimmed and still, nothing of him is painted again.
      const shirt = (
        f.body('player-runner')!.getObjectByName('jersey-torso') as Mesh
      ).material as MeshStandardMaterial
      let painted = 0
      Object.defineProperty(shirt, 'opacity', {
        configurable: true,
        get: () => 0.5,
        set: () => {
          painted++
        }
      })
      await f.frames(10)
      expect(painted).equals(0)
      Object.defineProperty(shirt, 'opacity', {
        configurable: true,
        writable: true,
        value: 0.5
      })
      // A part he is given then is painted as the rest of him is.
      await f.update([{ ...runner, suppressed: true, hasBall: true }])
      await f.frames(2)
      const given = f
        .body('player-runner')!
        .getObjectByName('possession-ball') as Mesh
      expect((given.material as MeshStandardMaterial).opacity).equals(0.5)
      await f.update([{ ...runner, suppressed: false }])
      await f.frames(20)
      expect(opacity(f.body('player-runner')!)).equals(1)
      expect(number()).equals(1)
    } finally {
      await f.renderer.unmount()
    }
  })
})
