import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'full-width-account-key-rotation',
    'isolated-platform-persistence',
    'legacy-identity-and-history'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/device-identity',
  title:
    'The chat identity and its encrypted history survive the device’s own store',
  kind: 'e2e',
  covers: [
    'src/app/chat/keyStore*',
    'src/app/chat/keyRecord.ts',
    'src/app/chat/thisDevice*',
    'src/app/chat/engine/links.ts',
    'src/app/chat/ChatCoreGate.tsx'
  ],
  stack: 'isolated',
  // I2 runs as the identity-full-width world's people.
  fixtures: ['conversation', 'identity-full-width'],
  // I3 serves the bench web build on the stack (`stack-builds`).
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: ['stack-builds'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  // A cold stack build may take BUILD_TIMEOUT_MS (25 min); the sweep's ceiling, 3 × minutes, covers it and the scenario.
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: checkScenarios([
    'legacy-identity-and-history',
    'full-width-account-key-rotation',
    'isolated-platform-persistence'
  ])
})
