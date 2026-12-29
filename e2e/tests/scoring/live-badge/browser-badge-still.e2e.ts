import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { defineHarness } from '../../../core/spec'
import { withField } from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * The live pill the browser draws over a game's live camera holds still,
 * with or without the viewer's reduced-motion preference: movement over a
 * live picture costs the browser frames.
 */
export default defineHarness({
  id: 'scoring/live-badge/browser-badge-still',
  title: "The browser's live pill holds still, with or without reduced motion",
  kind: 'e2e',
  covers: [
    'src/app/components/LivePill.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/livePillPolicy.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The Mac's Chrome, as the rest of the scoring screen's specs.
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
    'reduced-motion': async ctx => {
      await withField(
        ctx,
        {
          size: { width: 1200, height: 900 },
          path: '',
          liveVideo: makeId('video'),
          observeNetwork: true
        },
        async f => {
          // The camera is under the game's Videos.
          const videos = '[aria-label="Game sections"] [aria-label="Videos"]'
          await f.shown(videos)
          await f.press(videos, 'Videos')
          await f.shown('[aria-label="Live now"]')
          const opacity = `Number(getComputedStyle(document.querySelector('[aria-label="Live now"]')).opacity)`
          const still = await f.sample<number>(opacity, 3500)
          await f.reducedMotion(true)
          const reduced = await f.sample<number>(opacity, 3500)
          await f.shot('live-pill')
          await ctx.checkpoint(
            'live-pill',
            {
              readBack: async () => {
                expect(
                  still.every(value => value === 1),
                  'still with motion'
                ).equals(true)
                expect(
                  reduced.every(value => value === 1),
                  'still with reduced motion'
                ).equals(true)
                const stray = await f.unexpected()
                expect(stray, stray.join(', ')).deep.equals([])
              }
            },
            f.session.m
          )
        }
      )
    }
  }
})
