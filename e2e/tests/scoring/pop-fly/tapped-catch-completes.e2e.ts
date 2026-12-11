import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import {
  FIELD_READY,
  TRAJECTORY_PROMPT,
  withField
} from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * A caught pop fly completes on its own once its trajectory is set: the
 * next batter comes up with no time left to edit the play, and Undo takes
 * it back to the trajectory.
 */
export default defineHarness({
  id: 'scoring/pop-fly/tapped-catch-completes',
  title:
    'A caught pop fly completes by itself and undoes back to its trajectory',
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
    'undo-after-completion': async ctx => {
      await withField(ctx, { size: { width: 1200, height: 900 } }, async f => {
        await f.click('Swing in Play')
        await f.click('Batter Out')
        await f.click('Ball Caught')
        await f.shown(FIELD_READY)
        await placeOffered(f.field)
        await f.shown(TRAJECTORY_PROMPT)
        await setTrajectory(f.field, 50)
        await f.shown('[aria-label*="50° Pop Fly"]')
        await f.shown('[aria-label*="Batter Player 2"]')
        await ctx.checkpoint(
          'completed',
          {
            readBack: async () => {
              expect(
                await f.has('[aria-label="Time to edit play"]'),
                'Time to edit play'
              ).equals(false)
            }
          },
          f.session.m
        )
        await f.click('Undo 50° Pop Fly')
        await f.shown(TRAJECTORY_PROMPT)
      })
    }
  }
})
