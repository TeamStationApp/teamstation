import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  chooseHit,
  literal,
  openFieldGame,
  overrideBases,
  present
} from '../../../rigs/scoring/port/scoring-port-home-runs-b'

/**
 * A home run with the bases loaded, on a touch phone's screen (390 by 844):
 * all four arrive and score by themselves, Owls 4 · Hawks 0, and Player 2
 * comes up with nothing left to answer: no Safe to press, no play to edit.
 */

export default defineHarness({
  id: 'scoring/home-run-arrivals/loaded-phone',
  title: 'A loaded home run scores all four by itself on a phone',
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'scores-all-four-automatically': async ctx => {
      const game = await openFieldGame(ctx, { width: 390, height: 844 }, true)
      const { page } = game
      await overrideBases(game, [
        ['First base', 'Player 6'],
        ['Second base', 'Player 7'],
        ['Third base', 'Player 8']
      ])
      await chooseHit(game, 'Home Run')
      await page.waitForSelector('[aria-label*="Owls 4 · Hawks 0"]', {
        timeout: 30000
      })
      await page.waitForSelector('[aria-label*="Batter Player 2"]', {
        timeout: 30000
      })
      await ctx.checkpoint(
        'all-four-scored',
        {
          expect: [
            { text: literal('Owls 4 · Hawks 0') },
            { text: 'Batter Player 2' },
            { text: '^Time to edit play$', absent: true },
            { text: '^Safe$', absent: true }
          ],
          readBack: async () => {
            expect(
              await present(page, '[aria-label="Time to edit play"]'),
              'a play left to edit'
            ).equals(false)
            expect(
              await present(page, '[aria-label="Safe"]'),
              'a Safe left to press'
            ).equals(false)
          }
        },
        game.m
      )
    }
  }
})
