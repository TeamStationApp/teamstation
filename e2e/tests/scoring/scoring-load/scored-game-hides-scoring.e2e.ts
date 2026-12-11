import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { withField } from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * A game already scored (a nonzero score, its start long past) shows its box
 * score on the game's page and offers no Score.
 */
export default defineHarness({
  id: 'scoring/scoring-load/scored-game-hides-scoring',
  title: 'A game with a nonzero score shows its box score and no Score',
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
    'nonzero-score': async ctx => {
      await withField(
        ctx,
        { size: { width: 1200, height: 900 }, awayScore: 7, path: '' },
        async f => {
          await f.shown('[aria-label="Box score"]')
          await ctx.checkpoint(
            'box-score',
            {
              readBack: async () => {
                expect(await f.has('[aria-label="Score"]'), 'Score').equals(
                  false
                )
              }
            },
            f.session.m
          )
        }
      )
    }
  }
})
