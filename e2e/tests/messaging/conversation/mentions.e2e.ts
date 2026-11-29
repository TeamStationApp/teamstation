import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  ['chooser-cancel-and-failed-send', 'duplicate-name-member-choice'].every(
    name => name in CHECKS
  )
)

export default defineHarness({
  id: 'messaging/conversation/mentions',
  title:
    'The mention picker tells same-named members apart and a failed send keeps the mention',
  kind: 'e2e',
  covers: [
    'src/app/chat/MentionPicker.tsx',
    'src/app/chat/chatMentionsModel.ts',
    'src/app/chat/Composer.tsx'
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
    'duplicate-name-member-choice',
    'chooser-cancel-and-failed-send'
  ])
})
