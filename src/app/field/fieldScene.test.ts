import { useThree } from '@react-three/fiber'
import { create } from '@react-three/test-renderer'
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { type Camera, PerspectiveCamera, Ray, Vector2, Vector3 } from 'three'

import type { BallArcState } from './ballArcModel'
import { projectBases } from './baseProjection'
import { SCORING_BOTTOM_EXTENSION, SCORING_CAMERA } from './cameraModel'
import { fieldingLocation } from './fieldingLocation'
import { BASES, createPlayers, TAG_RADIUS } from './fieldModel'
import { FieldScene, whenDrawn } from './FieldScene'
import type { BaseProjection, FieldPlacement } from './fieldTypes'
import {
  figureKeys,
  type NameplatePlacement,
  nameplateSize,
  projectPlayerLabel
} from './playerPresentation'
import { type ScoringFrame, scoringFrame } from './scoringFrame'
import { TERRAIN } from './terrain'

describe('where the field says the catcher is', function () {
  it('reports the catcher once, again when it moves or the view resizes, and not for an unchanged frame', async function () {
    const players = createPlayers()
    const reports: Array<{
      x: number
      y: number
      width: number
      height: number
    }> = []
    const props = {
      players,
      selected: '',
      onSelect: () => undefined,
      view: 'home' as const,
      zoom: 1,
      onCatcherBounds: (rect: {
        x: number
        y: number
        width: number
        height: number
      }) => reports.push(rect)
    }
    let resize: ((width: number, height: number) => void) | undefined
    const renderer = await create(React.createElement(FieldScene, props), {
      width: 390,
      height: 844,
      onCreated: state => {
        resize = (width, height) => {
          state.setSize(width, height)
        }
      }
    })
    try {
      await renderer.advanceFrames(1, 1 / 60)
      expect(reports).length(1)
      expect(reports[0].width).greaterThan(0)
      expect(reports[0].height).greaterThan(0)
      await renderer.advanceFrames(5, 1 / 60)
      expect(reports).length(1)
      // The catcher steps out from behind the plate.
      await renderer.update(
        React.createElement(FieldScene, {
          ...props,
          players: players.map(player =>
            player.team === 'defense' && player.label === 'C'
              ? {
                  ...player,
                  position: { ...player.position, x: player.position.x + 8 }
                }
              : player
          )
        })
      )
      await renderer.advanceFrames(1, 1 / 60)
      expect(reports).length(2)
      expect(reports[1].x).not.closeTo(reports[0].x, 1)
      resize?.(1200, 900)
      await renderer.advanceFrames(1, 1 / 60)
      expect(reports).length(3)
    } finally {
      await renderer.unmount()
    }
  })
})

describe('rendered field interaction', function () {
  it('reports runner head and foot anchors with the camera, only when projection changes', async function () {
    let camera: Camera | undefined
    const reports: BaseProjection[] = []
    const props = {
      players: createPlayers(),
      selected: '',
      onSelect: () => undefined,
      view: 'home' as const,
      zoom: 1,
      onBaseProjection: (value: BaseProjection) => reports.push(value)
    }
    const renderer = await create(React.createElement(FieldScene, props), {
      width: 402,
      height: 579,
      onCreated: state => {
        camera = state.camera
      }
    })
    try {
      await renderer.advanceFrames(3, 1 / 60)
      expect(camera).not.equals(undefined)
      expect(reports.at(-1)).deep.equals(projectBases(camera!, 402, 579))
      const count = reports.length
      await renderer.advanceFrames(3, 1 / 60)
      expect(reports).length(count)
      await renderer.update(
        React.createElement(FieldScene, { ...props, zoom: 1.25 })
      )
      await renderer.advanceFrames(3, 1 / 60)
      expect(reports.length).greaterThan(count)
      expect(reports.at(-1)).deep.equals(projectBases(camera!, 402, 579))
      expect(reports.at(-1)!.heads![2].y).lessThan(reports.at(-1)!.feet![2].y)
    } finally {
      await renderer.unmount()
    }
  })
  it('keeps each fielder’s figure for whoever fields that position next, as after a swap', async function () {
    const players = createPlayers()
    const props = {
      players,
      selected: '',
      onSelect: () => undefined,
      view: 'home' as const,
      zoom: 1,
      presentationPaused: true,
      movementRevision: 0
    }
    const renderer = await create(React.createElement(FieldScene, props))
    try {
      const fielders = players.filter(player => player.team === 'defense')
      expect(fielders.length).greaterThan(5)
      const before = fielders.map(
        player =>
          renderer.scene.findByProps({ name: `player-${player.id}` }).instance
      )
      // The other side takes the field: every fielder is someone else.
      const swapped = players.map(player =>
        player.team === 'defense'
          ? { ...player, id: `${player.id}-other`, jersey: '99' }
          : player
      )
      await renderer.update(
        React.createElement(FieldScene, { ...props, players: swapped })
      )
      await renderer.advanceFrames(1, 1 / 60)
      fielders.forEach((player, index) => {
        expect(
          renderer.scene.findByProps({ name: `player-${player.id}-other` })
            .instance,
          player.label
        ).equals(before[index])
      })
    } finally {
      await renderer.unmount()
    }
  })
  it('removes and restores defenders without a movement or pause change', async function () {
    const players = createPlayers()
    const props = {
      players,
      selected: '',
      onSelect: () => undefined,
      view: 'home' as const,
      zoom: 1,
      presentationPaused: true,
      movementRevision: 0
    }
    const renderer = await create(React.createElement(FieldScene, props))
    try {
      expect(renderer.scene.findAllByProps({ name: 'player-P' })).length(1)
      await renderer.update(
        React.createElement(FieldScene, {
          ...props,
          players: players.filter(player => player.team !== 'defense')
        })
      )
      await renderer.advanceFrames(1, 1 / 60)
      for (const player of players.filter(player => player.team === 'defense'))
        expect(
          renderer.scene.findAllByProps({ name: `player-${player.id}` })
        ).length(0)
      await renderer.update(React.createElement(FieldScene, props))
      await renderer.advanceFrames(1, 1 / 60)
      expect(renderer.scene.findAllByProps({ name: 'player-P' })).length(1)
    } finally {
      await renderer.unmount()
    }
  })
  it('opens setup on a completed square tap, renders no athlete, and cancels moved or interrupted taps', async function () {
    const players = createPlayers()
      .slice(0, 1)
      .map(player => ({
        ...player,
        id: 'empty-P',
        jersey: '',
        displayName: 'P',
        emptyPosition: true
      }))
    const tapped: string[] = []
    let camera: Camera | undefined
    const props = {
      players,
      selected: '',
      onSelect: () => undefined,
      view: 'home' as const,
      zoom: 1,
      tapIds: ['empty-P'],
      onPlayerTap: (id: string) => tapped.push(id)
    }
    const renderer = await create(React.createElement(FieldScene, props), {
      width: 390,
      height: 844,
      onCreated: state => {
        camera = state.camera
      }
    })
    try {
      await renderer.advanceFrames(1, 1 / 60)
      expect(
        renderer.scene.findAllByProps({ name: 'player-empty-P' })
      ).has.length(0)
      if (!(camera instanceof PerspectiveCamera))
        throw new Error('Missing camera')
      const plate = projectPlayerLabel(players[0], camera, 390, 844)
      const screen = new Vector3(
        (plate.x / 390) * 2 - 1,
        1 - (plate.y / 844) * 2,
        0.5
      )
      const world = screen.clone().unproject(camera)
      const event = {
        button: 0,
        pointerId: 9,
        pointer: new Vector2(screen.x, screen.y),
        ray: new Ray(
          camera.position.clone(),
          world.sub(camera.position).normalize()
        ),
        target: { setPointerCapture() {}, releasePointerCapture() {} }
      }
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      await renderer.fireEvent(surface, 'pointerDown', event)
      expect(tapped).deep.equals([])
      await renderer.fireEvent(surface, 'pointerUp', event)
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(tapped).deep.equals(['empty-P'])
      await renderer.fireEvent(surface, 'pointerDown', event)
      await renderer.fireEvent(surface, 'pointerCancel', event)
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(tapped).has.length(1)
      await renderer.fireEvent(surface, 'pointerDown', event)
      await renderer.fireEvent(surface, 'pointerMove', {
        ...event,
        pointer: new Vector2(screen.x + 0.2, screen.y)
      })
      await renderer.fireEvent(surface, 'pointerMove', event)
      await renderer.fireEvent(surface, 'pointerUp', event)
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(tapped).has.length(1)
      await renderer.fireEvent(surface, 'pointerDown', event)
      await renderer.fireEvent(surface, 'pointerUp', {
        ...event,
        pointer: new Vector2(screen.x + 0.1, screen.y)
      })
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(tapped).has.length(1)
    } finally {
      await renderer.unmount()
    }
  })
  it('previews movement without running, commits on release, and cancels cleanly', async function () {
    const players = createPlayers()
    let captured = false
    const renderer = await create(
      React.createElement(FieldScene, {
        players,
        selected: 'SS',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1
      })
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      const target = {
        setPointerCapture: () => {
          captured = true
        },
        releasePointerCapture: () => {
          captured = false
        }
      }
      const start = { ...players[4].position }
      const ray = new Ray(
        new Vector3(start.x, 100, start.z),
        new Vector3(0, -1, 0)
      )
      const event = {
        button: 0,
        pointerId: 7,
        pointer: new Vector2(2, 2),
        ray,
        target
      }
      await renderer.fireEvent(surface, 'pointerDown', event)
      expect(captured).equals(true)
      expect(players[4].target).deep.equals(start)
      await renderer.advanceFrames(30, 1 / 60)
      expect(players[4].position).deep.equals(start)
      expect(renderer.scene.findByProps({ name: 'move-preview' })).not.equals(
        undefined
      )
      ray.origin.set(20, 100, -60)
      await renderer.fireEvent(surface, 'pointerMove', event)
      expect(players[4].position).deep.equals(start)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(players[4].target).deep.equals({ x: 20, z: -60 })
      expect(captured).equals(false)
      await renderer.advanceFrames(600, 1 / 60)
      expect(players[4].position).deep.equals(players[4].target)
      ray.origin.set(players[4].position.x, 100, players[4].position.z)
      const before = { ...players[4].target }
      await renderer.fireEvent(surface, 'pointerDown', event)
      await renderer.fireEvent(surface, 'pointerCancel', event)
      expect(players[4].target).deep.equals(before)
      expect(players[4].dragging).equals(false)
    } finally {
      await renderer.unmount()
    }
  })
  it('selects a player by an actual body or nameplate ray hit', async function () {
    const players = createPlayers()
    let selection = ''
    let camera: Camera | undefined
    const renderer = await create(
      React.createElement(FieldScene, {
        players,
        selected: 'P',
        onSelect: id => {
          selection = id
        },
        view: 'home',
        zoom: 1
      }),
      {
        width: 900,
        height: 650,
        onCreated: state => {
          camera = state.camera
        }
      }
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      renderer.scene.instance.updateMatrixWorld(true)
      if (camera == null) throw new Error('Missing camera')
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      const target = {
        setPointerCapture: () => undefined,
        releasePointerCapture: () => undefined
      }
      if (!(camera instanceof PerspectiveCamera))
        throw new Error('Expected a perspective camera')
      for (const id of ['1B', '3B', 'C', 'SS']) {
        const player = players.find(item => item.id === id)
        if (player == null) throw new Error(`Missing ${id}`)
        const plate = projectPlayerLabel(player, camera, 900, 650)
        const box = nameplateSize(plate)
        const cx = plate.x + (0.5 - plate.anchorX) * box.width
        const cy = plate.y + (0.5 - plate.anchorY) * box.height
        const ndc = new Vector3((cx / 900) * 2 - 1, -((cy / 650) * 2 - 1), 0.5)
        const world = ndc.clone().unproject(camera)
        const event = {
          button: 0,
          pointerId: 8,
          pointer: new Vector2(ndc.x, ndc.y),
          ray: new Ray(
            camera.position.clone(),
            world.sub(camera.position).normalize()
          ),
          target
        }
        await renderer.fireEvent(surface, 'pointerDown', event)
        expect(selection).equals(id)
        await renderer.fireEvent(surface, 'pointerCancel', event)
      }
      const body = new Vector3(players[6].position.x, 6, players[6].position.z)
      const screen = body.clone().project(camera)
      const event = {
        button: 0,
        pointerId: 9,
        pointer: new Vector2(screen.x, screen.y),
        ray: new Ray(
          camera.position.clone(),
          body.sub(camera.position).normalize()
        ),
        target
      }
      await renderer.fireEvent(surface, 'pointerDown', event)
      expect(selection).equals('LF')
      await renderer.fireEvent(surface, 'pointerCancel', event)
    } finally {
      await renderer.unmount()
    }
  })
})

describe('mobile finger clearance', function () {
  it('picks the body under the finger but previews and commits player and arc destinations above it', async function () {
    const players = createPlayers()
    let selection = ''
    let camera: Camera | undefined
    let arc: BallArcState = { target: { x: 0, z: 0 }, angle: 30 }
    const props = {
      players,
      selected: 'P',
      view: 'home' as const,
      zoom: 1,
      onSelect: (id: string) => {
        selection = id
      },
      onArcChange: (value: BallArcState) => {
        arc = value
      }
    }
    const renderer = await create(React.createElement(FieldScene, props), {
      width: 390,
      height: 488,
      onCreated: state => {
        camera = state.camera
      }
    })
    try {
      await renderer.advanceFrames(1, 1 / 60)
      renderer.scene.instance.updateMatrixWorld(true)
      if (camera == null) throw new Error('Missing camera')
      const player = players[6]
      const start = { ...player.position }
      const body = new Vector3(start.x, 6, start.z)
      const screen = body.clone().project(camera)
      const event = {
        button: 0,
        pointerId: 19,
        pointerType: 'touch',
        pointer: new Vector2(screen.x, screen.y),
        ray: new Ray(
          camera.position.clone(),
          body.sub(camera.position).normalize()
        ),
        target: {
          setPointerCapture: () => undefined,
          releasePointerCapture: () => undefined
        }
      }
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      await renderer.fireEvent(surface, 'pointerDown', event)
      expect(selection).equals('LF')
      const landing = new Vector3(0, TERRAIN.players, -50)
      const finger = landing.clone().project(camera)
      event.pointer.set(finger.x, finger.y)
      event.ray.direction.copy(landing).sub(camera.position).normalize()
      await renderer.fireEvent(surface, 'pointerMove', event)
      expect(player.position).deep.equals(start)
      await renderer.fireEvent(surface, 'pointerUp', event)
      const projected = new Vector3(
        player.target.x,
        TERRAIN.players,
        player.target.z
      ).project(camera)
      expect(player.target.z).closeTo(-53.048, 0.001)
      expect(projected.x).closeTo(finger.x, 0.001)
      await renderer.update(
        React.createElement(FieldScene, { ...props, arcMode: 'aim' })
      )
      const arcSurface = renderer.scene.findByProps({
        name: 'arc-interaction-surface'
      })
      for (const pointerType of ['touch', 'mouse']) {
        event.pointerType = pointerType
        await renderer.fireEvent(arcSurface, 'pointerDown', event)
        await renderer.fireEvent(arcSurface, 'pointerUp', event)
        projected
          .set(arc.target.x, TERRAIN.players, arc.target.z)
          .project(camera)
        expect(arc.target.z).closeTo(
          pointerType === 'touch' ? -53.048 : -50,
          0.001
        )
      }
    } finally {
      await renderer.unmount()
    }
  })
})

describe('scoring home-run landing surface', function () {
  it('previews both sides of the visible fence and commits an elevated stands landing while the defender stays in bounds', async function () {
    const players = createPlayers()
    let placement: FieldPlacement | undefined
    const previews: number[] = []
    const renderer = await create(
      React.createElement(FieldScene, {
        players,
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1,
        homeRunPlacement: true,
        onLandingPreview: point => {
          if (point != null) previews.push(point.z)
        },
        onFieldPlacement: value => {
          placement = value
        }
      })
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      renderer.scene.instance.updateMatrixWorld(true)
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      const event = {
        button: 0,
        pointerId: 44,
        pointerType: 'mouse',
        pointer: new Vector2(0, 0),
        ray: new Ray(new Vector3(0, 100, -18.44), new Vector3(0, -1, 0)),
        target: {
          setPointerCapture: () => undefined,
          releasePointerCapture: () => undefined
        }
      }
      await renderer.fireEvent(surface, 'pointerDown', event)
      event.ray.origin.z = -116
      await renderer.fireEvent(surface, 'pointerMove', event)
      event.ray.origin.z = -127
      await renderer.fireEvent(surface, 'pointerMove', event)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(previews).includes(-116)
      expect(previews).includes(-127)
      expect(placement!.point.z).equals(-127)
      expect(placement!.landingHeight).greaterThan(1)
      expect(Math.hypot(players[0].target.x, players[0].target.z)).at.most(
        110.00001
      )
    } finally {
      await renderer.unmount()
    }
  })
})

describe('direct home-run landing authoring', function () {
  for (const pointerType of ['mouse', 'touch'])
    it(`moves the target relatively from an arbitrary ${pointerType} origin and cancels safely`, async function () {
      const players = createPlayers()
      const before = players.map(p => ({ ...p.position }))
      const initial: BallArcState = { target: { x: 0, z: -60 }, angle: 45 }
      let preview = initial
      let camera: Camera | undefined
      const accepted: BallArcState[] = []
      const props = {
        players,
        selected: '',
        onSelect: () => undefined,
        view: 'home' as const,
        zoom: 1,
        homeRunPlacement: true,
        arc: initial,
        arcMode: 'aim' as const,
        interaction: {
          generation: 17,
          selectableIds: [],
          gestures: ['trajectory' as const]
        },
        onArcChange: (arc: BallArcState) => {
          preview = arc
        },
        onLandingAccepted: (arc: BallArcState, generation: number) => {
          expect(generation).equals(17)
          accepted.push(arc)
        }
      }
      const renderer = await create(React.createElement(FieldScene, props), {
        width: 900,
        height: 650,
        onCreated: state => {
          camera = state.camera
        }
      })
      try {
        await renderer.advanceFrames(1, 1 / 60)
        renderer.scene.instance.updateMatrixWorld(true)
        const surface = renderer.scene.findByProps({
          name: 'arc-interaction-surface'
        })
        const event = {
          button: 0,
          pointerId: 45,
          pointerType,
          // Finger starts above the horizon; its own ray has no ground hit.
          pointer: new Vector2(-0.7, 0.8),
          ray: new Ray(new Vector3(0, 100, 0), new Vector3(0, 1, 0)),
          target: {
            setPointerCapture: () => undefined,
            releasePointerCapture: () => undefined
          }
        }
        await renderer.fireEvent(surface, 'pointerDown', event)
        expect(preview).deep.equals(initial)
        await renderer.fireEvent(surface, 'pointerUp', event)
        expect(accepted).length(0)
        const start = event.pointer.clone()
        const projectedInitial = new Vector3(0, TERRAIN.players, -60).project(
          camera!
        )
        const desired = new Vector3(0, 8, -133).project(camera!)
        const move = async (): Promise<void> => {
          event.pointer.copy(start)
          await renderer.fireEvent(surface, 'pointerDown', event)
          event.pointer.set(
            start.x + desired.x - projectedInitial.x,
            start.y + desired.y - projectedInitial.y
          )
          await renderer.fireEvent(surface, 'pointerMove', event)
          expect(preview.target.z).lessThan(-120)
          expect(preview.landingHeight).greaterThan(1)
        }
        await move()
        await renderer.fireEvent(surface, 'pointerCancel', event)
        expect(preview).deep.equals(initial)
        expect(accepted).length(0)
        await move()
        const last = preview
        const finalPointer = event.pointer.clone()
        event.pointer.set(100, 100)
        await renderer.fireEvent(surface, 'pointerMove', event)
        expect(preview).deep.equals(last)
        event.pointer.copy(finalPointer)
        await renderer.fireEvent(surface, 'pointerUp', event)
        expect(accepted).length(1)
        expect(players.map(p => p.position)).deep.equals(before)
        await move()
        await renderer.update(
          React.createElement(FieldScene, {
            ...props,
            interaction: { ...props.interaction, generation: 18 }
          })
        )
        expect(preview).deep.equals(initial)
        await renderer.fireEvent(surface, 'pointerUp', event)
        expect(accepted).length(1)
      } finally {
        await renderer.unmount()
      }
    })
})

describe('outcome-constrained defender gestures', function () {
  it('accepts a direct defender tap, restores its position and clamps the visible drag and released location to fair territory', async function () {
    const players = createPlayers()
    const placements: FieldPlacement[] = []
    const renderer = await create(
      React.createElement(FieldScene, {
        players,
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1,
        acceptDefenderTap: true,
        deferDefenderPlacement: true,
        constrainPlacement: point => fieldingLocation('Single', point),
        interaction: {
          generation: 4,
          selectableIds: [players[0].id],
          gestures: ['place']
        },
        onFieldPlacement: value => {
          placements.push(value)
        }
      })
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      const event = {
        button: 0,
        pointerId: 46,
        pointerType: 'mouse',
        pointer: new Vector2(0, 0),
        ray: new Ray(new Vector3(0, 100, -18.44), new Vector3(0, -1, 0)),
        target: {
          setPointerCapture: () => undefined,
          releasePointerCapture: () => undefined
        }
      }
      await renderer.fireEvent(surface, 'pointerDown', event)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(placements).length(1)
      expect(placements[0].point).deep.equals({ x: 0, z: -18.44 })
      await renderer.fireEvent(surface, 'pointerDown', event)
      event.ray.origin.set(80, 100, -20)
      await renderer.fireEvent(surface, 'pointerMove', event)
      const guide = renderer.scene.findByProps({ name: 'move-preview' })
      expect(guide).not.equals(undefined)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(placements).length(2)
      expect(placements[1].point).deep.equals({ x: 20, z: -20 })
      expect(placements[1].generation).equals(4)
      expect(players[0].position).deep.equals({ x: 0, z: -18.44 })
      expect(players[0].target).deep.equals(players[0].position)
      await renderer.advanceFrames(20, 1 / 60)
      expect(players[0].position).deep.equals({ x: 0, z: -18.44 })
    } finally {
      await renderer.unmount()
    }
  })
})

describe('a defender dragged to tag a base', function () {
  it('lights the bases he may tag, snaps onto one within TAG_RADIUS with diamonds there, and not beyond it', async function () {
    const players = createPlayers()
    const placements: FieldPlacement[] = []
    const renderer = await create(
      React.createElement(FieldScene, {
        players,
        selected: '',
        onSelect: () => undefined,
        view: 'home',
        zoom: 1,
        deferDefenderPlacement: true,
        tagBases: [1, 3],
        interaction: {
          generation: 2,
          selectableIds: [players[0].id],
          gestures: ['place']
        },
        onFieldPlacement: value => {
          placements.push(value)
        }
      })
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      // Only the occupied bases are lit, each with a dim diamond.
      for (const base of [1, 3]) {
        const lit = renderer.scene.findByProps({ name: `tag-base-${base}` })
        expect(lit.instance.position.x).closeTo(BASES[base].x, 1e-9)
        expect(lit.instance.position.z).closeTo(BASES[base].z, 1e-9)
        const ring = lit.instance.children[0] as unknown as {
          geometry: { parameters: { thetaSegments: number } }
          material: { opacity: number }
        }
        expect(ring.geometry.parameters.thetaSegments).equals(4)
        expect(ring.material.opacity).lessThan(1)
      }
      expect(renderer.scene.findAllByProps({ name: 'tag-base-2' })).deep.equals(
        []
      )
      const surface = renderer.scene.findByProps({
        name: 'interaction-surface'
      })
      const event = {
        button: 0,
        pointerId: 47,
        pointerType: 'mouse',
        pointer: new Vector2(0, 0),
        ray: new Ray(new Vector3(0, 100, -18.44), new Vector3(0, -1, 0)),
        target: {
          setPointerCapture: () => undefined,
          releasePointerCapture: () => undefined
        }
      }
      await renderer.fireEvent(surface, 'pointerDown', event)
      const marker = (): { visible: boolean; x: number; z: number } => {
        const guide = renderer.scene.findByProps({ name: 'move-preview' })
        const found = guide.instance.getObjectByName('destination-marker')!
        return {
          visible: found.visible,
          x: found.position.x,
          z: found.position.z
        }
      }
      // Within TAG_RADIUS of 1st: onto the bag, with the diamonds there.
      event.ray.origin.set(BASES[1].x - TAG_RADIUS + 0.5, 100, BASES[1].z)
      await renderer.fireEvent(surface, 'pointerMove', event)
      await renderer.advanceFrames(1, 1 / 60)
      expect(marker()).deep.include({ visible: true })
      expect(marker().x).closeTo(BASES[1].x, 1e-9)
      expect(marker().z).closeTo(BASES[1].z, 1e-9)
      const rings = renderer.scene
        .findByProps({ name: 'move-preview' })
        .instance.getObjectByName('destination-marker')!
        .children[0] as unknown as {
        geometry: { parameters: { thetaSegments: number } }
      }
      expect(rings.geometry.parameters.thetaSegments).equals(4)
      // Beyond it: no snap and no diamonds.
      event.ray.origin.set(BASES[1].x - TAG_RADIUS - 0.5, 100, BASES[1].z)
      await renderer.fireEvent(surface, 'pointerMove', event)
      await renderer.advanceFrames(1, 1 / 60)
      expect(marker().visible).equals(false)
      expect(marker().x).closeTo(BASES[1].x - TAG_RADIUS - 0.5, 1e-6)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(placements).length(1)
      expect(placements[0].point.x).closeTo(BASES[1].x - TAG_RADIUS - 0.5, 1e-6)
      // A release within it is placed on the base, and he goes back.
      event.ray.origin.set(0, 100, -18.44)
      await renderer.fireEvent(surface, 'pointerDown', event)
      event.ray.origin.set(BASES[3].x + 2, 100, BASES[3].z - 2)
      await renderer.fireEvent(surface, 'pointerMove', event)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(placements).length(2)
      expect(placements[1].point).deep.equals(BASES[3])
      expect(placements[1].generation).equals(2)
      expect(players[0].position).deep.equals({ x: 0, z: -18.44 })

      // A catch on the occupied bag: a tap leaves it alone, but deliberately
      // dragging the defender away and back tags it at his original position.
      players[0].position = { ...BASES[1] }
      players[0].target = { ...BASES[1] }
      await renderer.advanceFrames(1, 1 / 60)
      event.ray.origin.set(BASES[1].x, 100, BASES[1].z)
      await renderer.fireEvent(surface, 'pointerDown', event)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(placements).length(2)
      await renderer.fireEvent(surface, 'pointerDown', event)
      event.ray.origin.x -= TAG_RADIUS + 2
      await renderer.fireEvent(surface, 'pointerMove', event)
      event.ray.origin.x += TAG_RADIUS + 2
      await renderer.fireEvent(surface, 'pointerMove', event)
      await renderer.fireEvent(surface, 'pointerUp', event)
      expect(placements).length(3)
      expect(placements[2].point).deep.equals(BASES[1])
    } finally {
      await renderer.unmount()
    }
  })
})

describe('when the field has been drawn', function () {
  const global = globalThis as { WebGL2RenderingContext?: unknown }
  const saved = global.WebGL2RenderingContext
  /** A WebGL 2 context whose fence the GPU signals after `busy` polls. */
  class FakeGl2 {
    readonly SYNC_GPU_COMMANDS_COMPLETE = 0x9117
    readonly TIMEOUT_EXPIRED = 0x911b
    readonly CONDITION_SATISFIED = 0x911c
    calls: string[] = []
    constructor(
      private busy: number,
      private readonly fences = true
    ) {}

    fenceSync(): object | null {
      this.calls.push('fenceSync')
      return this.fences ? {} : null
    }

    flush(): void {
      this.calls.push('flush')
    }

    clientWaitSync(_fence: object, _flags: number, timeout: number): number {
      this.calls.push(`clientWaitSync ${timeout}`)
      if (this.busy-- > 0) return this.TIMEOUT_EXPIRED
      return this.CONDITION_SATISFIED
    }

    deleteSync(): void {
      this.calls.push('deleteSync')
    }
  }
  afterEach(function () {
    global.WebGL2RenderingContext = saved
  })

  it('waits, without blocking, for the GPU to finish the frames it was given', async function () {
    global.WebGL2RenderingContext = FakeGl2
    const gl = new FakeGl2(2)
    let drawn = 0
    whenDrawn(gl, () => {
      drawn++
    })
    expect(drawn).equals(0)
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(drawn).equals(1)
    expect(gl.calls).deep.equals([
      'fenceSync',
      'flush',
      'clientWaitSync 0',
      'clientWaitSync 0',
      'clientWaitSync 0',
      'deleteSync'
    ])
  })

  it('says so at once with no fence to wait on', function () {
    let drawn = 0
    global.WebGL2RenderingContext = undefined
    whenDrawn({}, () => {
      drawn++
    })
    global.WebGL2RenderingContext = FakeGl2
    whenDrawn({}, () => {
      drawn++
    })
    const fenceless = new FakeGl2(0, false)
    whenDrawn(fenceless, () => {
      drawn++
    })
    expect(drawn).equals(3)
    expect(fenceless.calls).deep.equals(['fenceSync'])
  })

  it('says so at once on a phone, whose context throws from fenceSync', function () {
    global.WebGL2RenderingContext = FakeGl2
    const phone = new FakeGl2(0)
    phone.fenceSync = () => {
      throw new Error("EXGL: fenceSync() isn't implemented yet!")
    }
    let drawn = 0
    whenDrawn(phone, () => {
      drawn++
    })
    expect(drawn).equals(1)
    expect(phone.calls).deep.equals([])
  })

  it('marks the canvas drawn after the ball warmup has left the field', async function () {
    const attributes: Record<string, string> = {}
    const renderer = await create(
      React.createElement(FieldScene, {
        players: createPlayers(),
        selected: '',
        onSelect: () => undefined,
        view: 'home' as const,
        zoom: 1
      }),
      {
        width: 390,
        height: 844,
        onCreated: state => {
          state.gl.domElement.setAttribute = (name: string, value: string) => {
            attributes[name] = value
          }
        }
      }
    )
    try {
      await renderer.advanceFrames(1, 1 / 60)
      expect(attributes['data-field-ready']).equals('true')
      expect(attributes['data-field-drawn']).equals(undefined)
      await act(async () => {
        await renderer.advanceFrames(3, 1 / 60)
      })
      await act(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve))
        await new Promise(resolve => setTimeout(resolve, 20))
      })
      expect(attributes['data-field-drawn']).equals('true')
    } finally {
      await renderer.unmount()
    }
  })
})

describe('the key a player’s figure is drawn under', function () {
  it('is a fielder’s position, the first time it is taken, and anyone else’s id', function () {
    const base = createPlayers()[0]
    const as = (
      id: string,
      team: 'defense' | 'runner',
      label: string
    ): typeof base => ({ ...base, id, team, label })
    expect(
      figureKeys([
        as('a', 'defense', 'P'),
        as('b', 'defense', 'C'),
        as('c', 'defense', 'P'),
        as('d', 'defense', ''),
        as('e', 'runner', '1B')
      ])
    ).deep.equals(['defense:P', 'defense:C', 'c', 'd', 'e'])
  })
})

describe('the first frame drawn after the scene changes', function () {
  const markers = createPlayers()
    .filter(player => player.team === 'defense')
    .map(player => ({
      ...player,
      id: `empty-${player.id}`,
      displayName: player.id,
      name: `Assign ${player.id}`,
      jersey: '',
      emptyPosition: true
    }))
  const framed = (width: number, height: number): ScoringFrame =>
    scoringFrame({
      width,
      height,
      insets: { top: 0, bottom: 0, left: 0, right: 0 },
      platform: 'web'
    })
  const phone = framed(402, 874).camera

  /** What a marker's place is judged by. */
  const placed = (plates: NameplatePlacement[]): object[] =>
    plates.map(({ id, x, y, fitted, opacity, leaving }) => ({
      id,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      fitted,
      opacity: opacity ?? 1,
      leaving: leaving === true
    }))

  /**
   * Draws a frame from its own layout effect, in the commit that mounted the
   * scene or brought it a new size or zoom: after the scene's layout effects
   * and before its passive ones, as a browser may.
   */
  function FrameInCommit(props: {
    zoom: number
    frame: ScoringFrame['camera']
    onPlates: (plates: NameplatePlacement[]) => void
  }): React.ReactElement {
    const advance = useThree(state => state.advance)
    const size = useThree(state => state.size)
    useLayoutEffect(() => {
      advance(0)
    }, [advance, size.width, size.height, props.zoom])
    return React.createElement(FieldScene, {
      ...SCORING_CAMERA,
      players: markers,
      selected: '',
      onSelect: () => undefined,
      view: 'home',
      zoom: props.zoom,
      bottomExtension: SCORING_BOTTOM_EXTENSION,
      frame: props.frame,
      onNameplates: props.onPlates
    })
  }

  for (const [window, frame, width, height] of [
    ['phone', phone, 402, 874],
    ['desktop', framed(1280, 860).camera, 920, 860]
  ] as const)
    it(`is drawn through the fitted camera in a ${window} window`, async function () {
      const reports: NameplatePlacement[][] = []
      const renderer = await create(
        React.createElement(FrameInCommit, {
          zoom: SCORING_CAMERA.zoom,
          frame,
          onPlates: plates => reports.push(plates)
        }),
        { width, height }
      )
      try {
        expect(reports).length(1)
        await renderer.advanceFrames(3, 1 / 60)
        const first = placed(reports[0])
        expect(first).length(9)
        expect(first).deep.equals(placed(reports.at(-1)!))
        for (const plate of first)
          expect(plate).deep.include({ opacity: 1, leaving: false })
      } finally {
        await renderer.unmount()
      }
    })

  it('is drawn with a new zoom’s fit', async function () {
    const reports: NameplatePlacement[][] = []
    const at = (zoom: number): React.ReactElement =>
      React.createElement(FrameInCommit, {
        zoom,
        frame: phone,
        onPlates: plates => reports.push(plates)
      })
    const renderer = await create(at(1.25), { width: 402, height: 874 })
    try {
      await renderer.advanceFrames(3, 1 / 60)
      const before = placed(reports.at(-1)!)
      reports.length = 0
      await renderer.update(at(0.9))
      expect(reports).length(1)
      await renderer.advanceFrames(3, 1 / 60)
      expect(placed(reports[0])).deep.equals(placed(reports.at(-1)!))
      expect(placed(reports[0])).not.deep.equals(before)
    } finally {
      await renderer.unmount()
    }
  })

  it('is drawn with a new size’s fit', async function () {
    const reports: NameplatePlacement[][] = []
    let resize: ((width: number, height: number) => void) | undefined
    const renderer = await create(
      React.createElement(FrameInCommit, {
        zoom: SCORING_CAMERA.zoom,
        frame: phone,
        onPlates: plates => reports.push(plates)
      }),
      {
        width: 402,
        height: 874,
        onCreated: state => {
          resize = (width, height) => {
            state.setSize(width, height)
          }
        }
      }
    )
    try {
      await renderer.advanceFrames(3, 1 / 60)
      const before = placed(reports.at(-1)!)
      reports.length = 0
      await act(async () => {
        resize?.(440, 956)
      })
      expect(reports.length).greaterThan(0)
      const first = placed(reports[0])
      await renderer.advanceFrames(3, 1 / 60)
      expect(first).deep.equals(placed(reports.at(-1)!))
      expect(first).not.deep.equals(before)
    } finally {
      await renderer.unmount()
    }
  })
})
