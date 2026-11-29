import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from '../conversation/conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  ['middle-top-and-end-reader', 'shared-chrome-returns-to-chat'].every(
    name => name in CHECKS
  )
)

export default defineHarness({
  id: 'messaging/history-anchor/reader-position',
  title:
    'The reader keeps its place in the middle, at the top and at the end, and shared chrome returns to the chat',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatHistoryList*',
    'src/app/chat/chatHistoryListTypes.ts',
    'src/app/chat/historyStatus.ts',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatWorkspace.tsx'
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
    'middle-top-and-end-reader',
    'shared-chrome-returns-to-chat'
  ])
})
