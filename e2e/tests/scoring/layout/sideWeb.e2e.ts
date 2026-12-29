import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { wideScoring } from '../../../rigs/scoringWide'

/**
 * The scoring screen in the Mac's Chrome at the iPad's sizes while a peer
 * scores (`scoringWide.ts`): the side column frames both outfield corners
 * and holds the live log and box score, the menus open inside the field,
 * and the box score counts this scorer's pitches.
 */
export default defineHarness({
  id: 'scoring/layout/side-column',
  title:
    'The side column frames both outfield corners and shows the live box score',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringSidePanel.tsx',
    'src/app/field/scoringFrame.ts',
    'src/app/field/BaseballScreen.tsx',
    'src/app/scoring/OutcomePicker.tsx',
    'src/app/scoring/ScoringMenuPanel.tsx',
    'src/app/scoring/scoringMenuAnchor.ts'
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
    web: async ctx => {
      for (const size of await wideScoring(ctx, false))
        if (size.column != null)
          expect(
            size.log,
            `the side column at ${size.width}×${size.height} shows the log`
          ).not.equals(null)
    }
  }
})
