import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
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
