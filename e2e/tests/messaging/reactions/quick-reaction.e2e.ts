import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from '../conversation/conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  ['held-movement-cancels-reaction-and-pin-usable'].every(
    name => name in CHECKS
  )
)

export default defineHarness({
  id: 'messaging/reactions/quick-reaction',
  title:
    'A movement before the hold cancels it, and the quick reaction and personal pin still work',
  kind: 'e2e',
  covers: [
    'src/app/chat/MessageActionOverlay.tsx',
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/EmojiPicker.tsx',
    'src/app/chat/engine/apply.ts'
  ],
  stack: 'isolated',
  fixtures: ['conversation'],
  exclusive: false,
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
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: checkScenarios(['held-movement-cancels-reaction-and-pin-usable'])
})
