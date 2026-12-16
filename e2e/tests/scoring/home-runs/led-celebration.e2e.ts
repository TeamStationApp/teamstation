import { createHash } from 'node:crypto'

import { expect } from 'chai'

import { DEMO_SCOREBOARD } from '../../../../src/app/field/scoreboardModel'
import { makeScoreboardPixels } from '../../../../src/app/field/scoreboardTexture'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { groundPoint, setTrajectory } from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  count,
  gone,
  labelHolds,
  labelled,
  labelStarts,
  readGuide,
  sceneHas,
  shot,
  shown,
  tap,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

/** The celebration's fireworks and title as the page draws them at one frame. */
interface Sample {
  matrix: number[]
  opacity: number
  pixels: string
}

/**
 * Waits (a frame at a time, ten seconds at most) until the scoreboard's
 * title texture is `expected`, samples the fireworks and the title, and
 * samples them again 300 ms of drawing later.
 */
function celebrationSamples(expected: string): string {
  return `(async () => {
  ${THREE_STATE}
  if (three == null) throw new Error('No field scene')
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const sample = async () => {
    const lights = three.scene.getObjectByName('home-run-fireworks')
    const text = three.scene.getObjectByName('home-run-letters')
    if (text == null || lights == null)
      throw new Error('Home-run celebration ended before its title could be sampled')
    const digest = await crypto.subtle.digest('SHA-256', text.material.map.image.data)
    return {
      matrix: Array.from(lights.instanceMatrix.array),
      opacity: text.material.opacity,
      pixels: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    }
  }
  const started = performance.now()
  let before = await sample()
  while (before.pixels !== ${scriptLiteral(expected)}) {
    if (performance.now() - started > 10000)
      throw new Error('The scoreboard never drew the home-run title: ' + before.pixels)
    await frame()
    before = await sample()
  }
  const at = performance.now()
  while (performance.now() - at < 300) await frame()
  return { before, after: await sample() }
})()`
}

/**
 * A home run, its landing dragged 15 ft (into the stands, or short of
 * them, in the park), mounts the celebration on the LED scoreboard: its
 * title is the scoreboard's own home-run picture, its fireworks and title
 * fade move, and it ends by itself with the next batter up and no edit
 * window.
 */
async function celebrates(
  ctx: HarnessContext,
  outside: boolean
): Promise<void> {
  await withScoring(
    ctx,
    {
      bats: outside ? 'left' : 'right',
      size: outside ? { width: 844, height: 390 } : { width: 390, height: 844 }
    },
    async s => {
      await tap(s, 'Swing in Play')
      await tap(s, 'Home Run')
      await shown(s, 'canvas[data-field-ready="true"]')
      const target = await readGuide(s)
      await ctx.checkpoint('default-guidance', {
        readBack: async () => {
          expect(Math.hypot(target.x, target.z)).closeTo(113.5, 0.01)
          expect(target.bearing).closeTo(outside ? 15 : -15, 0.01)
        }
      })
      // The field moves the landing by the drag's displacement.
      await s.field.drag(
        await groundPoint(s.field, target.x, target.z, 0.7),
        await groundPoint(
          s.field,
          target.x,
          target.z + (outside ? -15 : 15),
          outside ? 8 : 0.7
        )
      )
      await setTrajectory(s.field)
      await sceneHas(s, 'home-run-celebration')
      // The instruction toast fades out (`FadeView`, FADE_OUT_MS) before it
      // leaves the page; one still there two seconds on is counted below.
      await gone(s, labelStarts('Ball trajectory:'), 2000).catch(
        () => undefined
      )
      const trajectoryLeft = await count(s, labelStarts('Ball trajectory:'))
      // The celebration mounts before the scoreboard redraws its texture.
      const title = createHash('sha256')
        .update(
          makeScoreboardPixels({
            ...DEMO_SCOREBOARD,
            celebration: {
              id: 'home-run',
              kind: outside ? 'out-of-park' : 'in-park',
              paused: false
            }
          })
        )
        .digest('hex')
      const samples = (await s.page.evaluate(celebrationSamples(title))) as {
        before: Sample
        after: Sample
      }
      await ctx.checkpoint('celebration', {
        readBack: async () => {
          expect(trajectoryLeft, 'The trajectory control is gone').equals(0)
          expect(samples.before.matrix).not.deep.equals(samples.after.matrix)
          expect(samples.before.opacity).not.equals(samples.after.opacity)
          expect(samples.after.pixels).equals(title)
        }
      })
      await shot(s, `celebration-${outside ? 'stands' : 'park'}`)
      await sceneHas(s, 'home-run-celebration', false, 10000)
      await shown(s, labelHolds('Batter Player 2'), 45000)
      await ctx.checkpoint('next-batter', {
        readBack: async () => {
          expect(await count(s, labelHolds('Batter Player 2'))).greaterThan(0)
          expect(await count(s, labelled('Time to edit play'))).equals(0)
        }
      })
    }
  )
}

/** A home run celebrates on the field's LED scoreboard, in the park and into the stands. */
export default defineHarness({
  id: 'scoring/home-runs/led-celebration',
  title: 'A home run celebrates on the LED scoreboard and ends by itself',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'in-park': async ctx => {
      await celebrates(ctx, false)
    },
    stands: async ctx => {
      await celebrates(ctx, true)
    }
  }
})
