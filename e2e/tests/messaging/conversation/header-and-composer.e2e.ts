import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  ['compact-header-and-glass-scroll', 'multiline-composer-and-keyboard'].every(
    name => name in CHECKS
  )
)

export default defineHarness({
  id: 'messaging/conversation/header-and-composer',
  title:
    'The conversation header is compact and the multiline composer stays clear of the keyboard',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatConversationIdentity.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/ChatComposerRow*',
    'src/app/chat/ChatViewport.tsx',
    'src/app/chat/chatLayoutModel.ts',
    'src/app/chat/useChatVisualViewport.ts'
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
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: checkScenarios([
    'compact-header-and-glass-scroll',
    'multiline-composer-and-keyboard'
  ])
})
