import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'failed-reply-retries-once',
    'reply-focuses-before-typing',
    'reply-gesture-focuses-target'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/explicit-reply',
  title:
    'An explicit reply focuses the composer before typing and a failed reply sends once on retry',
  kind: 'e2e',
  covers: [
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/SwipeToReply.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/chatComposeModel.ts'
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
    'reply-focuses-before-typing',
    'failed-reply-retries-once',
    'reply-gesture-focuses-target'
  ])
})
