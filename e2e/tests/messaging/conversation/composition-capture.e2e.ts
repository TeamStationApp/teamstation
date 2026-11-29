import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(['composition-capture'].every(name => name in CHECKS))

export default defineHarness({
  id: 'messaging/conversation/composition-capture',
  title:
    'The list, conversation, pins, actions, info, mentions and attention as they are drawn',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/MentionPicker.tsx',
    'src/app/chat/ChatAttentionControl.tsx'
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
  scenarios: checkScenarios(['composition-capture'])
})
