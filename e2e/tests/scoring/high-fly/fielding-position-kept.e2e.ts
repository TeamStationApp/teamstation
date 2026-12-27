import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered } from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { pageTaskResult, startPageTask } from '../../../rigs/pageTask'
import {
  FIELD_READY,
  TRAJECTORY_PROMPT,
  withField
} from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * While the trajectory is dragged up to an 85° pop fly, the pitcher who
 * fielded it and the camera hold where they were and the arc climbs high;
 * once the scorer lets go, the pitcher runs in to take it in front of home.
 */

interface Scene {
  player: number[]
  camera: number[]
  apex?: number
}

async function highFly(
  ctx: HarnessContext,
  outcome: 'Single' | 'Ball Caught'
): Promise<void> {
  await withField(
    ctx,
    { size: { width: 390, height: 844 }, bats: 'right' },
    async f => {
      const pitcher = JSON.stringify(`player-defense-${f.world.ids.home1}`)
      await f.click('Swing in Play')
      if (outcome === 'Ball Caught') await f.click('Batter Out')
      await f.click(outcome)
      await f.shown(FIELD_READY)
      // The first read finds the scene by nudging the canvas a pixel; read past it.
      await f.scene('return 0')
      const before = await f.scene<Scene>(
        `return { player: three.scene.getObjectByName(${pitcher}).position.toArray(), camera: three.camera.position.toArray() }`
      )
      // The pitcher takes it on his way in, a short landing in front of home.
      await placeOffered(f.field, 0, -40)
      await f.shown(TRAJECTORY_PROMPT)
      // Held while the angle is dragged up to its limit: what the screen
      // shows before the scorer lets go.
      const canvas = await f.rect('canvas')
      const grip = {
        x: canvas.x + canvas.width / 2,
        y: canvas.y + canvas.height / 2
      }
      const pointer = f.pointer('mouse')
      await pointer.down(grip)
      let held = true
      let positions: number[][]
      try {
        await pointer.move({ x: grip.x, y: grip.y - 120 }, 20)
        await f.shown('[aria-label="Ball trajectory: 85° Pop Fly"]')
        const selected = await f.scene<Scene>(
          `const curve = three.scene.getObjectByName('ball-trajectory')
          curve.geometry.computeBoundingBox()
          return { player: three.scene.getObjectByName(${pitcher}).position.toArray(), camera: three.camera.position.toArray(), apex: curve.geometry.boundingBox.max.y }`
        )
        await ctx.checkpoint(
          'held-at-85',
          {
            readBack: async () => {
              expect(selected.player).deep.equals(before.player)
              expect(selected.camera).deep.equals(before.camera)
              expect(selected.apex).greaterThan(15)
            }
          },
          f.session.m
        )
        await f.shot(`high-fly-${outcome.replace(' ', '-')}`)
        // The pitcher's place, every frame from the release on.
        // Sampled as the page's own task: Mason holds each step behind a
        // running page script, so the release comes while it samples.
        await startPageTask(
          f.page,
          'pitcher',
          `(async () => {
            ${THREE_STATE}
            const samples = []
            const start = performance.now()
            while (performance.now() - start < 2300) {
              await new Promise(requestAnimationFrame)
              samples.push(three.scene.getObjectByName(${pitcher}).position.toArray())
            }
            return samples
          })()`
        )
        held = false
        await pointer.up()
        positions = await pageTaskResult<number[][]>(f.page, 'pitcher', 10000)
      } finally {
        if (held) await pointer.up()
      }
      await ctx.checkpoint(
        'released',
        {
          readBack: async () => {
            expect(
              positions.some(p => Math.abs(p[2] - before.player[2]) > 1),
              'the pitcher moves'
            ).equals(true)
            expect(
              positions.some(p => p[2] > before.player[2] + 1 && p[2] < -4),
              'the pitcher runs in towards home'
            ).equals(true)
          }
        },
        f.session.m
      )
    }
  )
}

export default defineHarness({
  id: 'scoring/high-fly/fielding-position-kept',
  title:
    'An 85° high fly keeps the fielder and camera still until the scorer lets go',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    single: async ctx => {
      await highFly(ctx, 'Single')
    },
    'ball-caught': async ctx => {
      await highFly(ctx, 'Ball Caught')
    }
  }
})
