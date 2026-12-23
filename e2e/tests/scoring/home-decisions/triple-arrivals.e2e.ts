import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  check,
  chooseHit,
  overrideBases,
  present,
  press,
  shown,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * A triple with the bases loaded: each runner reaching home must be called
 * Safe or Out, with no way back. Player 8 is safe, Player 7 is out (the
 * scorer credits a defender, then finishes the defensive play), Player 6 is
 * safe: two runs, and the correction window opens.
 */

export default defineHarness({
  id: 'scoring/home-decisions/triple-arrivals',
  title:
    'Every home arrival on a triple is called Safe or Out, and an out credits a defender',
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
    'bases-loaded-triple': async ctx => {
      await withGame(ctx, { observeNetwork: true }, async desk => {
        await overrideBases(desk, [
          ['First base', 'Player 6'],
          ['Second base', 'Player 7'],
          ['Third base', 'Player 8']
        ])
        await chooseHit(desk, 'Triple')
        await shown(
          desk,
          '[aria-label="Home plate decision for Player 8"]',
          30000
        )
        await check(desk, 'first-arrival-has-no-back', async () => {
          expect(await present(desk, '[aria-label="Back"]')).equals(false)
        })
        await press(desk, 'Safe')
        await shown(
          desk,
          '[aria-label="Home plate decision for Player 7"]',
          30000
        )
        await press(desk, 'Out')
        await shown(desk, '[aria-label^="Tap or drag the next defender"]')
        await press(desk, 'Finish defensive play')
        await shown(
          desk,
          '[aria-label="Home plate decision for Player 6"]',
          30000
        )
        await press(desk, 'Safe')
        await check(desk, 'two-runs-scored', async () => {
          await shown(desk, '[aria-label="Time to edit play"]', 30000)
          await shown(desk, '[aria-label*="Owls 2 · Hawks 0"]')
          expect(desk.unexpected, desk.unexpected.join(', ')).deep.equals([])
        })
      })
    }
  }
})
