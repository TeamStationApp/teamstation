import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  countOf,
  labelHas,
  UNDO,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

/**
 * A foul ball, presented towards the camera for a right- or left-handed
 * batter in a phone-wide and a desktop-wide window, counts a strike; Undo
 * rewinds it to an empty count.
 */
async function foul(
  ctx: HarnessContext,
  bats: 'right' | 'left',
  width: number
): Promise<void> {
  await withFieldPlays(
    ctx,
    { bats, size: { width, height: width === 390 ? 844 : 900 } },
    async f => {
      await f.click('Foul Ball')
      await f.ready()
      const strike = labelHas(countOf(0, 1, 0))
      await f.shown(strike)
      await f.verify('foul-counts-a-strike', async () => {
        expect(await f.has(strike)).equals(true)
      })
      await f.shown(UNDO)
      await f.m.tapOn({ css: UNDO, timeout: 15000 })
      const empty = labelHas(countOf(0, 0, 0))
      await f.shown(empty)
      await f.verify('undo-rewinds-foul', async () => {
        expect(await f.has(empty)).equals(true)
      })
    }
  )
}

/** A foul ball presented towards the camera, for either side of the plate. */
export default defineHarness({
  id: 'scoring/foul-presentation/camera-facing-foul',
  title: 'A foul ball is presented towards the camera and Undo rewinds it',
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'right-390': async ctx => {
      await foul(ctx, 'right', 390)
    },
    'right-1200': async ctx => {
      await foul(ctx, 'right', 1200)
    },
    'left-390': async ctx => {
      await foul(ctx, 'left', 390)
    },
    'left-1200': async ctx => {
      await foul(ctx, 'left', 1200)
    }
  }
})
