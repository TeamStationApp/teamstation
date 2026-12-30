import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import {
  FIELD_READY,
  FIELDED_PROMPT,
  overrideBases,
  withField
} from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * With two out and runners on second and third, a triple scores the runner
 * from third (Safe at home) before the runner from second is tagged out at
 * home for the third out: the half ends and the run stands.
 */
export default defineHarness({
  id: 'scoring/third-out/earlier-runs-kept',
  title:
    'A runner tagged out at home for the third out keeps the runs scored before him',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'tagged-out-at-home': async ctx => {
      const size = { width: 390, height: 844 }
      const open = { size, touch: true, observeNetwork: true }
      await withField(ctx, open, async f => {
        await overrideBases(f, [
          ['Third base', 'Player 8'],
          ['Second base', 'Player 7']
        ])
        await f.click('Open scoring menu')
        await f.click('Overrides')
        await f.click('Outs 2')
        await f.click('Apply Override')
        await f.click('Swing in Play')
        await f.click('Triple')
        await f.shown(FIELD_READY)
        await f.shown(FIELDED_PROMPT)
        await placeOffered(f.field)
        await setTrajectory(f.field)
        await f.shown('[aria-label="Home plate decision for Player 8"]')
        await f.click('Safe')
        await f.shown('[aria-label="Home plate decision for Player 7"]')
        await f.shown('[aria-label*="Owls 1 · Hawks 0"]')
        await f.click('Out')
        await f.shown('[aria-label^="Tap or drag the next defender"]')
        await f.click('Finish defensive play')
        await f.shown('[aria-label*="Bottom 1st"]')
        await ctx.checkpoint(
          'bottom-first',
          {
            readBack: async () => {
              const summary = await f.read<string>(
                `document.querySelector('[aria-label*="Owls "]').getAttribute('aria-label')`
              )
              const stray = await f.unexpected()
              expect(stray, stray.join(', ')).deep.equals([])
              expect(summary).includes('Owls 1 · Hawks 0')
            }
          },
          f.session.m
        )
      })
    }
  }
})
