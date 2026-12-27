import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { scriptLiteral } from '../../../rigs/pageScript'
import { pageTaskResult, startPageTask } from '../../../rigs/pageTask'
import {
  readGuide,
  tap,
  undo,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

/** One drawn frame of the ball's flight: where it and the fielder chasing it are. */
interface Sample {
  t: number
  z: number
  fz: number
  gap: number
}

/**
 * Samples, one a frame, the ball in flight and the fielder `fielder`
 * chasing it, until the ball is gone (or a minute has passed).
 */
function flightSamples(fielder: string): string {
  return `new Promise(resolve => {
  ${THREE_STATE}
  if (three == null) return resolve({ samples: [], ended: false, why: 'no field scene' })
  const out = []
  let seen = false
  const started = performance.now()
  const run = () => {
    const ball = three.scene.getObjectByName('animated-baseball')
    const fielder = three.scene.getObjectByName(${scriptLiteral(fielder)})
    if (ball != null && ball.visible && fielder != null) {
      seen = true
      out.push({
        t: performance.now(),
        z: ball.position.z,
        fz: fielder.position.z,
        gap: Math.hypot(ball.position.x - fielder.position.x, ball.position.z - fielder.position.z)
      })
    }
    if (seen && ball == null) resolve({ samples: out, ended: true })
    else if (performance.now() - started > 60000) resolve({ samples: out, ended: false, why: 'the ball never landed' })
    else requestAnimationFrame(run)
  }
  run()
})`
}

/**
 * A ball put in play to the pitcher, who takes it some thirty feet out:
 * he starts while the ball is still early in its flight, and on a single
 * reaches it after it lands (it closes the gap after landing), while on a
 * catch he is under it before it would land.
 */
async function arrives(ctx: HarnessContext, caught: boolean): Promise<void> {
  await withScoring(ctx, { bats: 'right' }, async s => {
    await tap(s, 'Swing in Play')
    if (caught) {
      await tap(s, 'Batter Out')
      await tap(s, 'Ball Caught')
    } else await tap(s, 'Single')
    await placeOffered(s.field, 0, 60)
    const target = await readGuide(s)
    // Sampled as the page's own task: Mason holds each step behind a running
    // page script, so the trajectory is set while the flight is sampled.
    await startPageTask(
      s.page,
      'flight',
      flightSamples(`player-defense-${s.world.ids.home1}`)
    )
    await setTrajectory(s.field)
    const { samples, ended, why } = await pageTaskResult<{
      samples: Sample[]
      ended: boolean
      why?: string
    }>(s.page, 'flight', 65000)
    // How often the page drew: these checks read one sample a frame.
    const gaps = samples
      .slice(1)
      .map((one, i) => one.t - samples[i].t)
      .sort((a, b) => a - b)
    writeFileSync(
      ctx.artifact('flight.json'),
      JSON.stringify(
        {
          target,
          frames: samples.length,
          medianGapMs: gaps[gaps.length >> 1] ?? null,
          longestGapMs: gaps.at(-1) ?? null,
          samples
        },
        null,
        1
      )
    )
    await ctx.checkpoint(
      caught ? 'caught-on-the-fly' : 'reached-after-landing',
      {
        readBack: async () => {
          expect(
            ended,
            `The flight was sampled to its end (${why ?? ''})`
          ).equals(true)
          const moving = samples
            .filter(p => p.z < -3 && p.z > target.z / 2)
            .at(-1)
          expect(moving, 'defender starts during early ball flight').not.equals(
            undefined
          )
          expect(moving!.fz).lessThan(-18.44)
          const landing = samples.filter(p => Math.abs(p.z - target.z) < 0.01)
          if (caught) {
            expect(landing.length).equals(0)
            expect(samples.at(-1)!.gap).lessThan(3)
          } else {
            expect(landing.length).greaterThan(1)
            expect(landing[0].gap).greaterThan(0.1)
            expect((landing[0].fz + 18.44) / (target.z + 18.44)).closeTo(
              0.8,
              0.08
            )
            expect(landing.at(-1)!.gap).lessThan(landing[0].gap)
          }
        }
      }
    )
    await undo(s)
  })
}

/**
 * The fielder chasing a ball in play on the live 3D field: he sets off
 * during the ball's early flight, arrives after a single lands and before
 * a caught ball would.
 */
export default defineHarness({
  id: 'scoring/fielder-pursuit/arrival-timing',
  title:
    'A fielder chasing a ball in play arrives after it lands, or before it is caught',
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
    'after-landing': async ctx => {
      await arrives(ctx, false)
    },
    'before-catch': async ctx => {
      await arrives(ctx, true)
    }
  }
})
