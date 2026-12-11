import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { aimLandingAt, placeOffered } from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import {
  field,
  fieldReady,
  hold,
  moveTo,
  openScoringScreen,
  readGuide,
  release,
  scene,
  shot,
  shown,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The trajectory step's polish, once a single or a home run is placed: the
 * angle grip stands midway between home and the landing, a white ring of
 * radius 5.5 marks the landing (a home run's guide ring is 11 before it is
 * placed), the grip wears three grab rings and six pulsing arrows, and the
 * grass apron runs 15.24 back. Dragging the grip sets the trajectory and
 * leaves the camera where it was.
 */

interface Polish {
  x: number
  y: number
  midpointError: number
  radius: number
  color: string
  rings: number
  arrows: number
  grassBack: number
  camera: number[]
}

const POLISH = `const box = document.querySelector('canvas').getBoundingClientRect()
  const handle = three.scene.getObjectByName('arc-angle-handle')
  const target = three.scene.getObjectByName('destination-marker')
  const ring = three.scene.getObjectByName('destination-ring')
  const screen = handle.position.clone().project(three.camera)
  const home = handle.position.clone().set(0, 0.7, 0).project(three.camera)
  const landing = target.position.clone().setY(target.position.y - 0.1).project(three.camera)
  const footprint = three.scene.getObjectByName('grass-apron').geometry
  footprint.computeBoundingBox()
  return {
    x: box.x + ((screen.x + 1) * box.width) / 2,
    y: box.y + ((1 - screen.y) * box.height) / 2,
    midpointError: (Math.abs(screen.y - (home.y + landing.y) / 2) * box.height) / 2,
    radius: ring.geometry.parameters.outerRadius,
    color: ring.material.color.getHexString(),
    rings: handle.children.filter(c => c.name === 'arc-grab-ring').length,
    arrows: handle.children.filter(c => c.name === 'arc-pulse-arrow').length,
    grassBack: -footprint.boundingBox.min.y,
    camera: three.camera.matrixWorld.toArray()
  }`

const CAMERA = 'return three.camera.matrixWorld.toArray()'

async function polish(
  ctx: HarnessContext,
  width: number,
  height: number,
  direction: 1 | -1,
  outcome: 'Single' | 'Home Run'
): Promise<void> {
  const s = await openScoringScreen(ctx, {
    size: { width, height },
    bats: 'right'
  })
  await tap(s, 'Swing in Play')
  await tap(s, outcome)
  await fieldReady(s)
  if (outcome === 'Single')
    // The pitcher takes it out and to the side.
    await placeOffered(field(s), 0, 60, direction * 50)
  else {
    const guideRing = await scene<number>(
      s,
      `return three.scene.getObjectByName('destination-ring').geometry.parameters.outerRadius`
    )
    await ctx.checkpoint(
      'guide-ring',
      {
        readBack: async () => {
          expect(guideRing).equals(11)
        }
      },
      s.m
    )
    const guide = await readGuide(s)
    await aimLandingAt(field(s), guide.x, guide.z - (direction > 0 ? 15 : 0))
  }
  await shown(s, '[aria-label^="Drag up and down for ball trajectory."]')
  await s.page.waitForFunction(
    `(() => { ${THREE_STATE}; return three != null && three.scene.getObjectByName('arc-angle-handle').scale.x !== 1 })()`
  )
  const data = await scene<Polish>(s, POLISH)
  await ctx.checkpoint(
    'grip-ring-and-apron',
    {
      readBack: async () => {
        expect(data.midpointError).lessThan(1)
        expect(data.radius).equals(5.5)
        expect(data.color).equals('ffffff')
        expect(data.rings).equals(3)
        expect(data.arrows).equals(6)
        expect(data.grassBack).closeTo(15.24, 0.01)
      }
    },
    s.m
  )
  await shot(s, `trajectory-polish-${outcome}-${width}`)
  await hold(s, { x: data.x, y: data.y })
  await moveTo(s, { x: data.x, y: data.y - 30 }, 8)
  await release(s)
  await shown(s, '[aria-label^="Undo "]')
  await ctx.checkpoint(
    'camera-kept',
    {
      readBack: async () => {
        expect(await scene<number[]>(s, CAMERA)).deep.equals(data.camera)
      }
    },
    s.m
  )
}

export default defineHarness({
  id: 'scoring/trajectory-guidance/grip-ring-apron',
  title:
    'The trajectory step shows its polished grip, landing ring and grass apron, and keeps the camera',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'single-at-390px': async ctx => {
      await polish(ctx, 390, 844, -1, 'Single')
    },
    'single-at-844px': async ctx => {
      await polish(ctx, 844, 390, 1, 'Single')
    },
    'home-run-at-390px': async ctx => {
      await polish(ctx, 390, 844, -1, 'Home Run')
    },
    'home-run-at-844px': async ctx => {
      await polish(ctx, 844, 390, 1, 'Home Run')
    }
  }
})
