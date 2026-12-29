import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { withScoring } from '../../../rigs/scoring/port/offline'

/**
 * A game whose score is recorded, even 0–0, and whose start is long past
 * shows its box score and offers no Score.
 */
export default defineHarness({
  id: 'scoring/score-entry/recorded-zero-score',
  title: 'A game with a recorded zero score shows its box score, not Score',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The scoring screens draw in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'box-score-not-score': async ctx => {
      await withScoring(
        ctx,
        {
          path: game => `/games/${game}`,
          scored: true,
          observeNetwork: true
        },
        async s => {
          await s.shown('[aria-label="Box score"]')
          await ctx.checkpoint('box-score', {
            expect: [{ text: '^Box score$' }],
            readBack: async () => {
              expect(await s.has('[aria-label="Score"]'), 'Score').equals(false)
              expect(
                await s.unexpected(),
                'writes that are not saves'
              ).deep.equals([])
            }
          })
        }
      )
    }
  }
})
