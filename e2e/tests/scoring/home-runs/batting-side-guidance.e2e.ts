import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  groundPoint,
  setTrajectory,
  tapOffered
} from '../../../rigs/fieldPointer'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { pageTaskResult, startPageTask } from '../../../rigs/pageTask'
import {
  afterFrames,
  type Guide,
  labelHolds,
  labelled,
  labelStarts,
  moveTo,
  pressAt,
  readGuide,
  release,
  type Scoring,
  shown,
  tap,
  undo,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

/** The guide's bearing, read on each of the next 35 frames the page draws. */
const BEARINGS = `new Promise(resolve => {
  ${THREE_STATE}
  const out = []
  const sample = () => {
    out.push(Number(three.scene.getObjectByName('ball-arc').userData.bearing))
    if (out.length < 35) requestAnimationFrame(sample)
    else resolve(out)
  }
  requestAnimationFrame(sample)
})`

/** The guide's bearing has eased to the edge of the center gap, 5° either side. */
const AT_GAP_EDGE = `(() => {
  ${THREE_STATE}
  if (three == null) return false
  const arc = three.scene.getObjectByName('ball-arc')
  return arc != null && Math.abs(Math.abs(Number(arc.userData.bearing)) - 5) < 0.01
})()`

/**
 * One side: the home-run guide defaults 15° to the batter's pull side;
 * the landing, held and moved towards the middle in three-foot steps,
 * stops the bearing at the center gap's edge (5°), and a step across the
 * gap eases the bearing through it frame by frame, landing back at 5°
 * with the landing where it was. A single's guide, by contrast, points
 * straight up the middle.
 */
async function side(s: Scoring, bats: 'right' | 'left'): Promise<void> {
  await tap(s, 'Swing in Play')
  await tap(s, 'Home Run')
  await shown(s, 'canvas[data-field-ready="true"]')
  const guide = await readGuide(s)
  const toward = bats === 'right' ? 3 : -3
  let x = guide.x
  const step = async (to: number): Promise<void> => {
    x = to
    await moveTo(s, await groundPoint(s.field, x, guide.z), 3)
  }
  await pressAt(s, await groundPoint(s.field, x, guide.z))
  await step(x + toward / 3)
  await step(guide.x)
  for (let i = 0; i < 9; i++) {
    await step(x + toward)
    // Each step is drawn before the next.
    await afterFrames(s, 4)
  }
  await s.page.waitForFunction(AT_GAP_EDGE, { timeout: 15000 })
  const start = await readGuide(s)
  const eased: number[][] = []
  for (const across of [toward, -toward]) {
    // Sampled as the page's own task: Mason holds each step behind a running
    // page script, so the step is taken while the bearings are sampled. Its
    // point is read first: the 35 frames are not spent on that read.
    x += across
    const point = await groundPoint(s.field, x, guide.z)
    await startPageTask(s.page, 'bearings', BEARINGS)
    await moveTo(s, point, 3)
    eased.push(await pageTaskResult<number[]>(s.page, 'bearings', 10000))
  }
  const final = await readGuide(s)
  await release(s)
  await setTrajectory(s.field)
  await shown(s, labelHolds('Batter Player 2'), 45000)
  // Back to a fresh at-bat: Undo until Swing in Play can be pressed.
  for (let n = 0; n < 4; n++) {
    const ready = (await s.page.evaluate(
      `(() => { const n = document.querySelector('[aria-label="Swing in Play"]'); return n != null && n.getAttribute('aria-disabled') !== 'true' })()`
    )) as boolean
    if (ready) break
    await undo(s)
  }
  await tap(s, 'Swing in Play')
  await tap(s, 'Single')
  await tapOffered(s.field)
  await shown(s, labelStarts('Ball trajectory:'))
  const central: Guide = await readGuide(s)
  await s.ctx.checkpoint(`guidance-bats-${bats}`, {
    readBack: async () => {
      expect(guide.bearing).closeTo(bats === 'right' ? -15 : 15, 0.01)
      expect(start.bearing).closeTo(bats === 'right' ? -5 : 5, 0.01)
      for (const values of eased) {
        expect(
          values.some(
            value => Math.abs(value) > 0.05 && Math.abs(value) < 4.95
          ),
          `eases through the gap: ${values.join(', ')}`
        ).equals(true)
        expect(Math.abs(values.at(-1)!)).closeTo(5, 0.01)
      }
      expect(final.x).closeTo(start.x, 0.01)
      expect(final.z).closeTo(start.z, 0.01)
      expect(central.x).equals(0)
      expect(Math.abs(central.bearing)).equals(5)
    }
  })
  await setTrajectory(s.field)
  await shown(s, labelled('Finish at-bat'), 45000)
  await tap(s, 'Finish at-bat')
}

async function bothSides(ctx: HarnessContext): Promise<void> {
  for (const bats of ['right', 'left'] as const)
    await withScoring(ctx, { bats }, async s => {
      await side(s, bats)
    })
}

/** The home-run guide by batting side, and its ease through the center gap. */
export default defineHarness({
  id: 'scoring/home-runs/batting-side-guidance',
  title:
    "A home run's guide defaults to the batter's pull side and eases through the center gap",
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
    'eases-through-the-center-gap': async ctx => {
      await bothSides(ctx)
    }
  }
})
