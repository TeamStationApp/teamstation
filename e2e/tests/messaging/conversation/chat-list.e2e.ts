import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'avatar-photo-and-initials',
    'list-identity-and-reachability',
    'list-pin-and-preview-keep-unread'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/chat-list',
  title:
    'The chat list shows each conversation, keeps it unread on preview, and names who is pictured',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/ConversationMenu.tsx',
    'src/app/chat/ChatAvatar.tsx',
    'src/app/chat/chatModel.ts'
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
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: checkScenarios([
    'list-identity-and-reachability',
    'list-pin-and-preview-keep-unread',
    'avatar-photo-and-initials'
  ])
})
