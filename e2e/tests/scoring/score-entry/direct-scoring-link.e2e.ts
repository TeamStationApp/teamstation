import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { withScoring } from '../../../rigs/scoring/port/offline'

/**
 * A link straight to a game's scoring screen opens it, and Exit Current
 * Game from its menu lands on the game's own page, which offers Score.
 */
export default defineHarness({
  id: 'scoring/score-entry/direct-scoring-link',
  title: 'A direct scoring link opens scoring, and exits to the game page',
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
  minutes: 2,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'exit-to-game-page': async ctx => {
      await withScoring(
        ctx,
        { path: game => `/games/${game}/score`, observeNetwork: true },
        async s => {
          await s.tap('Open scoring menu')
          await s.tap('Exit Current Game')
          await s.shown('[aria-label="Score"]')
          await ctx.checkpoint('game-page', {
            expect: [{ text: '^Score$' }],
            readBack: async () => {
              expect(await s.pathname()).equals(s.path())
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
