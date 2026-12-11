import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  chooseHit,
  count,
  labelHolds,
  labelled,
  overrideBases,
  resize,
  shot,
  shown,
  tap,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

/**
 * Runners on second and third, a single: the runner from third comes home
 * and the screen asks for his plate call. Back from it returns to the play's
 * edit window, with no run scored.
 */
export default defineHarness({
  id: 'scoring/home-plate/back-up-arrival',
  title: 'A legal arrival at home plate can be backed up to the edit window',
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
    'legal-arrival': async ctx => {
      await withScoring(ctx, {}, async s => {
        await overrideBases(s, [
          ['Second base', 'Player 7'],
          ['Third base', 'Player 8']
        ])
        await chooseHit(s, 'Single')
        await shown(s, labelled('Home plate decision for Player 8'), 30000)
        await resize(s, { width: 402, height: 579 })
        await shot(s, 'home-after')
        await tap(s, 'Back')
        await shown(s, labelled('Time to edit play'), 30000)
        await shown(s, labelHolds('Owls 0 · Hawks 0'))
        await ctx.checkpoint('backed-up', {
          readBack: async () => {
            expect(await count(s, labelled('Time to edit play'))).greaterThan(0)
            expect(await count(s, labelHolds('Owls 0 · Hawks 0'))).greaterThan(
              0
            )
          }
        })
      })
    }
  }
})
