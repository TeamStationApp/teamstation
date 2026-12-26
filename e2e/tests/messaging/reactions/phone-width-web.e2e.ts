import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, phoneWidthScenarios } from '../conversation/conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  ['held-movement-cancels-reaction-and-pin-usable'].every(
    name => name in CHECKS
  )
)

export default defineHarness({
  id: 'messaging/reactions/phone-width-web',
  title:
    'The reactions checks in a phone-width browser window and on a touch screen',
  kind: 'e2e',
  covers: [
    'src/app/chat/EmojiPicker.tsx',
    'src/app/chat/MessageActionOverlay.tsx',
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/engine/apply.ts'
  ],
  stack: 'isolated',
  fixtures: ['conversation'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 60,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // The reaction picker opens under the floating tab bar at phone width,
  // covering its results.
  quarantine: {
    reason:
      'The reaction picker sits under the floating tab bar at phone width: TeamStationApp/teamstation#449',
    since: '2026-11-30',
    scenarios: ['held-movement-cancels-reaction-and-pin-usable-narrow']
  },
  scenarios: phoneWidthScenarios([
    'held-movement-cancels-reaction-and-pin-usable'
  ])
})
