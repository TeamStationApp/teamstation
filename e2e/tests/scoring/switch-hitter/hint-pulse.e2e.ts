import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import {
  frames,
  gone,
  opacityOf,
  openScoringScreen,
  reducedMotion,
  shown,
  tap
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * The switch hitter's hint, "Drag to the other batter box", on a scorer's
 * first look at a switch hitter at bat: it pulses (Reanimated), holds still
 * at full opacity while the browser asks for reduced motion, pulses again
 * once it no longer does, and goes for good once dismissed.
 */

const HINT = '[aria-label="Drag to the other batter box"]'

export default defineHarness({
  id: 'scoring/switch-hitter/hint-pulse',
  title:
    "The switch hitter's hint pulses, holds still for reduced motion and goes once dismissed",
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
    // A fresh browser has never dismissed the hint; the world's first
    // batter, Jordan K., switch-hits.
    'pulses-until-reduced-motion-or-dismissed': async ctx => {
      const s = await openScoringScreen(ctx)
      await shown(s, HINT)
      const values = await frames<number>(s, opacityOf(HINT), 3000)
      await ctx.checkpoint(
        'pulsing',
        {
          readBack: async () => {
            expect(Math.min(...values)).within(0.29, 0.4)
            expect(Math.max(...values)).greaterThan(0.9)
          }
        },
        s.m
      )
      await reducedMotion(s, true)
      await ctx.checkpoint(
        'still-for-reduced-motion',
        {
          readBack: async () => {
            await s.page.waitForFunction(
              (selector: string) =>
                getComputedStyle(document.querySelector(selector)!).opacity ===
                '1',
              {},
              HINT
            )
          }
        },
        s.m
      )
      await reducedMotion(s, false)
      await ctx.checkpoint(
        'pulsing-again',
        {
          readBack: async () => {
            await s.page.waitForFunction(
              (selector: string) =>
                Number(
                  getComputedStyle(document.querySelector(selector)!).opacity
                ) < 0.5,
              {},
              HINT
            )
          }
        },
        s.m
      )
      await tap(s, 'OK')
      await ctx.checkpoint(
        'dismissed',
        {
          readBack: async () => {
            await gone(s, HINT)
            await eventually(async () => {
              expect(await s.page.$(HINT)).equals(null)
            })
          }
        },
        s.m
      )
    }
  }
})
