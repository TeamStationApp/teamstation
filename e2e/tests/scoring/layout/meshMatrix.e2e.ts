import { expect } from 'chai'

import { defineHarness, type DeviceNeed } from '../../../core/spec'
import { mobileScoring } from '../../../rigs/scoringMobile'

/**
 * The scoring screen on a physical phone, in the develop app or the
 * phone's own browser (`scoringMobile.ts`): a scorer's own Ball and a
 * peer's, the side column or stacked log as the window allows, the network
 * cut at the stack (the offline notice, a Called Strike kept on the phone
 * and nothing saved), and the reconnect's Saving… over a held write until
 * the strike reaches the server, with nothing on screen moving.
 */

/** The scoring screen draws in 3D, which only a physical phone's GPU draws. */
const phone = (deviceClass: string): DeviceNeed => ({
  role: 'phone',
  needs: [deviceClass, 'gpu'],
  simulator: 'never'
})

export default defineHarness({
  id: 'scoring/layout/device-matrix',
  title: 'Score from a leased device online, offline and during reconnect',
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
    'ios-app': { devices: [phone('ios-phone')] },
    'android-app': { devices: [phone('android-phone')] },
    'web-safari-ios': { devices: [phone('ios-phone')] },
    'web-chrome-android': { devices: [phone('android-phone')] }
  },
  services: ['viewport-probe'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'mesh-devices': async ctx => {
      const measured = await mobileScoring(ctx, false)
      expect(
        measured.map(row => row.orientation),
        'the phone scored upright, online, offline and through the reconnect'
      ).deep.equals(['PORTRAIT'])
    }
  }
})
