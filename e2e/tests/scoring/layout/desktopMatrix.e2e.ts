import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { wideScoring } from '../../../rigs/scoringWide'

/**
 * The scoring screen in the Mac's Chrome, resized through every desktop
 * breakpoint and back while a peer scores (`scoringWide.ts`): the field,
 * the deck, the strip and the side column at each size, the log collapsed,
 * emptied, restored and dismissed, and each side swap's report in the strip.
 */
export default defineHarness({
  id: 'scoring/layout/device-matrix',
  title:
    'The scoring layout follows a continuous desktop resize across its breakpoints',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringSidePanel.tsx',
    'src/app/field/scoringFrame.ts',
    'src/app/field/BaseballScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: the Mac's Chrome, with its GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'desktop-widths': async ctx => {
      for (const size of await wideScoring(ctx, true))
        if (size.column != null)
          expect(
            size.log,
            `the side column at ${size.width}×${size.height} shows the log`
          ).not.equals(null)
    }
  }
})
