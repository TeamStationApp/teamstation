import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { LOAD_EARLIER_INERT } from '../../../rigs/chat/knownAppBugs'
import { CHECKS, checkScenarios } from '../conversation/conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'account-switch-clears-reader',
    'back-cancels-unresolved-verification',
    'cold-workspace-deferred-original',
    'edit-and-delete-reduce-count',
    'empty-older-page-keeps-reader'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/history-anchor/cold-workspace',
  title:
    'A cold workspace verifies attention across pages, through edits, deletes, Back and an account switch',
  kind: 'e2e',
  covers: [
    'src/app/chat/chatAttentionHistory.ts',
    'src/app/chat/chatAttentionModel.ts',
    'src/app/chat/ChatHistoryList*',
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
  minutes: 30,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // Switched off for app bug #626; delete an entry to run that scenario again.
  disabled: {
    'cold-workspace-deferred-original': LOAD_EARLIER_INERT,
    'edit-and-delete-reduce-count': LOAD_EARLIER_INERT,
    'back-cancels-unresolved-verification': LOAD_EARLIER_INERT,
    'empty-older-page-keeps-reader': LOAD_EARLIER_INERT,
    'account-switch-clears-reader': LOAD_EARLIER_INERT
  },
  scenarios: checkScenarios([
    'cold-workspace-deferred-original',
    'edit-and-delete-reduce-count',
    'back-cancels-unresolved-verification',
    'empty-older-page-keeps-reader',
    'account-switch-clears-reader'
  ])
})
