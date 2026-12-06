import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'floating-pins-clear-target',
    'one-then-zero-pins-restore-preferences',
    'outside-page-pin-retry-keeps-draft',
    'pin-deletion-hides-removed-text'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/personal-pins',
  title:
    'Personal pins float over the history, jump to their message and restore exactly',
  kind: 'e2e',
  covers: [
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/PinnedMessageSummary.tsx',
    'src/app/chat/chatPinsModel.ts',
    'src/app/chat/ConversationScreen.tsx'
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
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: checkScenarios([
    'floating-pins-clear-target',
    'pin-deletion-hides-removed-text',
    'outside-page-pin-retry-keeps-draft',
    'one-then-zero-pins-restore-preferences'
  ])
})
