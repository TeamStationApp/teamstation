import { defineHarness } from '../../../core/spec'
import { dropOfferedRunner, placeOffered } from '../../../rigs/fieldPointer'
import {
  labelHolding,
  openFieldScorer,
  overrideBases,
  showing,
  STEP_MS,
  visible,
  waitReady
} from '../../../rigs/scoring/port/runner-outs'

/**
 * A half ended from the scoring menu asks first: Cancel keeps the top of
 * the first, Confirm goes to the bottom, and Undo brings the top back. With
 * two out, a runner picked off is the third out and ends the half on its
 * own, and Undo brings back the top with two out.
 */
export default defineHarness({
  id: 'scoring/half-inning/end-and-undo',
  title:
    'A manual end of the half and a runner-only third out are confirmed and undone',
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'manual-half-and-runner-third-out': async ctx => {
      const s = await openFieldScorer(ctx, {
        size: { width: 1200, height: 900 }
      })
      const top = labelHolding('Top 1st')
      const bottom = labelHolding('Bottom 1st')
      await s.scorer.click('Open scoring menu')
      await s.scorer.click('End Half Inning')
      await s.scorer.click('Cancel')
      await visible(s.page, top)
      await ctx.checkpoint(
        'cancel-keeps-top',
        { readBack: showing(s.page, [{ css: top }]) },
        s.m
      )
      await s.scorer.click('Open scoring menu')
      await s.scorer.click('End Half Inning')
      await s.scorer.click('Confirm End Half Inning')
      await visible(s.page, bottom)
      await ctx.checkpoint(
        'confirm-ends-half',
        { readBack: showing(s.page, [{ css: bottom }]) },
        s.m
      )
      await s.scorer.press('[aria-label^="Undo "]', 'Undo')
      await visible(s.page, top)
      await ctx.checkpoint(
        'undo-restores-top',
        { readBack: showing(s.page, [{ css: top }]) },
        s.m
      )
      await overrideBases(s.scorer, [['First base', 'Player 6']])
      await s.scorer.click('Open scoring menu')
      await s.scorer.click('Overrides')
      await s.scorer.click('Outs 2')
      await s.scorer.click('Apply Override')
      // A pitch locks the switch hitter, leaving the base runner selectable.
      await s.scorer.click('Ball')
      await waitReady(s.page)
      await dropOfferedRunner(s.field, 'Out')
      await s.scorer.click('Picked Off')
      await placeOffered(s.field)
      await s.scorer.click('Finish defensive play')
      await visible(s.page, bottom, STEP_MS)
      await ctx.checkpoint(
        'third-out-ends-half',
        { readBack: showing(s.page, [{ css: bottom }]) },
        s.m
      )
      await s.scorer.press('[aria-label^="Undo "]', 'Undo')
      await visible(s.page, top)
      await visible(s.page, labelHolding('2 outs'))
      await ctx.checkpoint(
        'undo-restores-two-out',
        {
          readBack: showing(s.page, [
            { css: top },
            { css: labelHolding('2 outs') }
          ])
        },
        s.m
      )
    }
  }
})
