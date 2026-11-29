import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'browser-without-webassembly',
    'former-member-adult-and-size-denials',
    'keyboard-file-drop-and-delivery',
    'read-only-and-locked-history'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/read-only-and-locked',
  title:
    'Read-only and locked conversations, dropped files and the denied actions behave as the person may',
  kind: 'e2e',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatDropTarget*',
    'src/app/chat/chatFiles*',
    'src/app/chat/ChatUnavailable.tsx',
    'src/app/chat/NativeChatCrypto.ts',
    'src/app/chat/engine/**'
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
    'read-only-and-locked-history',
    'keyboard-file-drop-and-delivery',
    'former-member-adult-and-size-denials',
    'browser-without-webassembly'
  ])
})
