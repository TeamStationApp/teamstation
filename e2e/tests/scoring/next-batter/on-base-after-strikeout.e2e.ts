import { defineHarness } from '../../../core/spec'
import {
  labelHolding,
  openFieldScorer,
  overrideBases,
  showing,
  visible
} from '../../../rigs/scoring/port/runner-outs'

/**
 * When the next batter in the lineup is on base after a strikeout, scoring
 * waits: the screen says so and takes no pitch. The scorer repairs it
 * through Overrides, where the runner cannot be chosen to bat and the batter
 * after him can.
 */
export default defineHarness({
  id: 'scoring/next-batter/on-base-after-strikeout',
  title:
    'Scoring waits when the next lineup batter is on base, and Overrides repairs it',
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
    'waits-then-repairs-through-overrides': async ctx => {
      const s = await openFieldScorer(ctx, {
        size: { width: 1200, height: 900 }
      })
      await overrideBases(s.scorer, [['First base', 'Player 2']])
      for (let i = 0; i < 3; i++) await s.scorer.click('Called Strike')
      await visible(s.page, '[aria-label^="Next batter is on base."]')
      await ctx.checkpoint(
        'scoring-waits',
        {
          readBack: showing(s.page, [
            { css: '[aria-label^="Next batter is on base."]' },
            { css: '[aria-label="Ball"][aria-disabled="true"]' }
          ])
        },
        s.m
      )
      await s.scorer.click('Open scoring menu')
      await s.scorer.click('Overrides')
      await s.scorer.click('Batter')
      await visible(s.page, '[aria-label="2. Player 2 #2"]')
      await ctx.checkpoint(
        'runner-cannot-bat',
        {
          readBack: showing(s.page, [
            { css: '[aria-label="2. Player 2 #2"][aria-disabled="true"]' }
          ])
        },
        s.m
      )
      await s.scorer.click('3. Player 3 #3')
      await s.scorer.click('Apply Override')
      await visible(s.page, labelHolding('Batter Player 3'))
      await ctx.checkpoint(
        'next-batter-up',
        {
          readBack: showing(s.page, [{ css: labelHolding('Batter Player 3') }])
        },
        s.m
      )
    }
  }
})
