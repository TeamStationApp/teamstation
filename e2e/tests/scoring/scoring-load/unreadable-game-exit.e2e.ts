import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import { withField } from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * A game the scoring screen cannot read says so, offers Retry, and lets the
 * scorer leave for the game's page, writing nothing on the way.
 */
export default defineHarness({
  id: 'scoring/scoring-load/unreadable-game-exit',
  title: 'A game that cannot be read still lets the scorer exit scoring',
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
  // The unreadable game is the stack's fault server refusing its read.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    exit: async ctx => {
      await withField(
        ctx,
        {
          size: { width: 1200, height: 900 },
          refuse: 'game',
          observeNetwork: true
        },
        async f => {
          await f.until(
            `String(document.body.textContent).includes('Unable to load scoring.')`
          )
          await ctx.checkpoint(
            'unable-to-load',
            {
              readBack: async () => {
                expect(
                  await f.has('[aria-label="Retry loading scoring"]'),
                  'Retry loading scoring'
                ).equals(true)
              }
            },
            f.session.m
          )
          await f.click('Exit Current Game')
          const game = f.gamePath()
          await f.until(`location.pathname === ${scriptLiteral(game)}`)
          await ctx.checkpoint(
            'left-scoring',
            {
              readBack: async () => {
                expect(await f.read<string>('location.pathname')).equals(game)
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
