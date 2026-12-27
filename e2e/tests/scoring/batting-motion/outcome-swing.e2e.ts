import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { scriptLiteral } from '../../../rigs/pageScript'
import { pageTaskResult, startPageTask } from '../../../rigs/pageTask'
import {
  field,
  fieldReady,
  openScoringScreen,
  press,
  shot,
  shown,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The batter's motion the field draws once a ball in play is placed and
 * its trajectory accepted, read from the rendered athlete's bat: a full
 * swing sweeps the bat around (it points well out of the plane), a bunt
 * squares it level across the plate, pointing to the batter's side
 * (right-handed to +x, left-handed to −x), and either motion finishes.
 */

/** The bat's direction in the batter's rig, or null while the rig is not drawn. */
function batDirection(batter: string): string {
  return `(() => {
    ${THREE_STATE}
    if (three == null) return null
    const player = three.scene.getObjectByName(${scriptLiteral(`player-offense-${batter}`)})
    const rig = player == null ? undefined : player.getObjectByName('athlete-rig')
    const bat = rig == null ? undefined : rig.getObjectByName('animated-bat')
    if (rig == null || !rig.visible || bat == null) return null
    const d = bat.position.clone().set(0, 1, 0).applyQuaternion(bat.quaternion)
    return { x: d.x, y: d.y, z: d.z }
  })()`
}

interface Direction {
  x: number
  y: number
  z: number
}

async function swing(
  ctx: HarnessContext,
  bats: 'right' | 'left',
  bunt: boolean
): Promise<void> {
  const s = await openScoringScreen(ctx, {
    size: { width: 390, height: 844 },
    bats
  })
  const direction = batDirection(s.world.ids.away1)
  await tap(s, bunt ? 'Bunt in Play' : 'Swing in Play')
  await tap(s, 'Single')
  await fieldReady(s)
  await placeOffered(field(s))
  await shown(s, '[aria-label^="Ball trajectory:"]')
  // Every frame from the motion's start until the rig is put away, for
  // up to 12 s, read while the trajectory is accepted.
  // Sampled as the page's own task: Mason holds each step behind a running
  // page script, so the trajectory is set while the sampler runs.
  await startPageTask(
    s.page,
    'swing',
    `(async () => {
    const samples = []
    const start = performance.now()
    let started = false
    let completed = false
    while (performance.now() - start < 12000) {
      await new Promise(requestAnimationFrame)
      const d = ${direction}
      if (d != null) {
        started = true
        samples.push(d)
      } else if (started) {
        completed = true
        break
      }
    }
    return { samples, completed }
  })()`
  )
  await setTrajectory(field(s))
  if (bunt) {
    await s.page.waitForFunction(
      `(() => { const d = ${direction}; return d != null && Math.abs(d.x) > 0.98 })()`,
      { polling: 'raf' }
    )
    await shot(s, `bunt-contact-${bats}`)
  }
  const { samples, completed } = await pageTaskResult<{
    samples: Direction[]
    completed: boolean
  }>(s.page, 'swing', 20000)
  await ctx.checkpoint(
    'rendered-motion',
    {
      readBack: async () => {
        expect(completed, 'rendered batting motion must finish').equals(true)
        expect(samples.length, 'observe actual rendered motion').greaterThan(0)
        if (bunt) {
          expect(
            samples.every(d => d.y >= -0.00001 && Math.abs(d.z) < 0.00001)
          ).equals(true)
          expect(
            samples.some(d => (bats === 'right' ? d.x > 0.98 : d.x < -0.98))
          ).equals(true)
        } else expect(samples.some(d => Math.abs(d.z) > 0.4)).equals(true)
      }
    },
    s.m
  )
  await tap(s, 'Finish at-bat')
  await shown(s, '[aria-label*="Batter Player 2"]')
  await press(s, '[aria-label^="Undo "]', 'Undo')
}

export default defineHarness({
  id: 'scoring/batting-motion/outcome-swing',
  title:
    "A ball put in play draws a full swing or a ninety-degree bunt for the batter's side",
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
    'right-full-swing': async ctx => {
      await swing(ctx, 'right', false)
    },
    'right-ninety-degree-bunt': async ctx => {
      await swing(ctx, 'right', true)
    },
    'left-full-swing': async ctx => {
      await swing(ctx, 'left', false)
    },
    'left-ninety-degree-bunt': async ctx => {
      await swing(ctx, 'left', true)
    }
  }
})
