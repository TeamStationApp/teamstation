import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { LOAD_EARLIER_INERT } from '../../../rigs/chat/knownAppBugs'
import { CHECKS, phoneWidthScenarios } from '../conversation/conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'account-switch-clears-reader',
    'back-cancels-unresolved-verification',
    'cold-workspace-deferred-original',
    'edit-and-delete-reduce-count',
    'empty-older-page-keeps-reader',
    'middle-top-and-end-reader',
    'shared-chrome-returns-to-chat',
    'three-targets-and-badge-jumps'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/history-anchor/phone-width-web',
  title:
    'The history anchor checks in a phone-width browser window and on a touch screen',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatAttentionControl.tsx',
    'src/app/chat/ChatHistoryList*',
    'src/app/chat/ChatWorkspace.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/chatAttentionHistory.ts',
    'src/app/chat/chatAttentionModel.ts',
    'src/app/chat/chatHistoryListTypes.ts',
    'src/app/chat/historyStatus.ts'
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
  // Switched off for app bug #626; delete an entry to run that scenario again.
  disabled: {
    'cold-workspace-deferred-original-narrow': LOAD_EARLIER_INERT,
    'cold-workspace-deferred-original-touch': LOAD_EARLIER_INERT,
    'edit-and-delete-reduce-count-narrow': LOAD_EARLIER_INERT,
    'edit-and-delete-reduce-count-touch': LOAD_EARLIER_INERT,
    'back-cancels-unresolved-verification-narrow': LOAD_EARLIER_INERT,
    'back-cancels-unresolved-verification-touch': LOAD_EARLIER_INERT,
    'empty-older-page-keeps-reader-narrow': LOAD_EARLIER_INERT,
    'empty-older-page-keeps-reader-touch': LOAD_EARLIER_INERT,
    'account-switch-clears-reader-narrow': LOAD_EARLIER_INERT,
    'account-switch-clears-reader-touch': LOAD_EARLIER_INERT
  },
  scenarios: phoneWidthScenarios([
    'middle-top-and-end-reader',
    'shared-chrome-returns-to-chat',
    'three-targets-and-badge-jumps',
    'cold-workspace-deferred-original',
    'edit-and-delete-reduce-count',
    'back-cancels-unresolved-verification',
    'empty-older-page-keeps-reader',
    'account-switch-clears-reader'
  ])
})
