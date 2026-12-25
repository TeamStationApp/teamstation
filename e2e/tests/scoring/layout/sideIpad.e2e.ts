import { expect } from 'chai'

import { defineHarness, type DeviceNeed } from '../../../core/spec'
import { mobileScoring } from '../../../rigs/scoringMobile'

/**
 * The scoring screen on a physical iPad, in the develop app or Safari
 * (`scoringMobile.ts`), upright and turned: the side column's live log
 * survives each rotation, collapsed, expanded and dismissed; the scoring
 * menu opens inside the field; and offline, the reconnect's Saving… and the
 * held write behave as on a phone.
 */

/** The scoring screen draws in 3D, which only a physical iPad's GPU draws. */
const IPAD: DeviceNeed = {
  role: 'phone',
  needs: ['ipad', 'gpu'],
  simulator: 'never'
}

export default defineHarness({
  id: 'scoring/layout/side-column',
  title: 'Rotate the iPad scoring field and retain its live log',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringSidePanel.tsx',
    'src/app/field/scoringFrame.ts',
    'src/app/scoring/ScoringNoticeBar.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: true,
  surfaces: {
    'ios-app': { devices: [IPAD] },
    'web-safari-ios': { devices: [IPAD] }
  },
  services: ['viewport-probe'],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    ipad: async ctx => {
      const measured = await mobileScoring(ctx, true)
      expect(
        measured.map(row => row.orientation),
        'the iPad scored upright and turned'
      ).deep.equals(['PORTRAIT', 'LANDSCAPE_LEFT'])
    }
  }
})
