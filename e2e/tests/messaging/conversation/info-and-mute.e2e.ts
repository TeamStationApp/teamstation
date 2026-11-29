import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  ['hero-membership-and-mute', 'preference-failure-keeps-state'].every(
    name => name in CHECKS
  )
)

export default defineHarness({
  id: 'messaging/conversation/info-and-mute',
  title:
    'Conversation info shows its members and the person’s mute, and keeps state when a preference fails',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ConversationMenu.tsx',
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
    'hero-membership-and-mute',
    'preference-failure-keeps-state'
  ])
})
