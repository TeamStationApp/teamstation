import { expect } from 'chai'

import { defineHarness, type HarnessScenario } from '../../../core/spec'
import {
  batterOutRows,
  openGround,
  picture,
  shown,
  waitReady
} from '../../../rigs/scoring/port/ground-outs'

/**
 * Out at First is a Batter Out row of its own, after Ground Out, on a
 * swing in play and on a bunt, on the web scoring screen in a phone-sized
 * window.
 */

function listed(contact: 'Swing' | 'Bunt'): HarnessScenario {
  return async ctx => {
    const g = await openGround(ctx)
    await waitReady(g)
    await g.scorer.click(`${contact} in Play`)
    await g.scorer.click('Batter Out')
    await shown(g.page, '[aria-label="Ground Out"]')
    if (contact === 'Swing') await picture(g, 'batter-out-menu')
    await ctx.checkpoint(
      'batter-out-rows',
      {
        readBack: async () => {
          expect(await batterOutRows(g)).deep.equals([
            'Ground Out',
            'Out at First',
            'Ball Caught',
            'Batter Interference'
          ])
        }
      },
      g.m
    )
  }
}

export default defineHarness({
  id: 'scoring/batter-out-menu/out-at-first-row',
  title: 'Batter Out lists Out at First on a swing and a bunt',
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
  minutes: 16,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    swing: listed('Swing'),
    bunt: listed('Bunt')
  }
})
