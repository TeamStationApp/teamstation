import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { LAST_ATTENTION_JUMP } from '../../../rigs/chat/knownAppBugs'
import { CHECKS, checkScenarios } from '../conversation/conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(['three-targets-and-badge-jumps'].every(name => name in CHECKS))

export default defineHarness({
  id: 'messaging/history-anchor/attention-jumps',
  title:
    'New mentions and replies below the reader are counted once and the badge jumps to each',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatAttentionControl.tsx',
    'src/app/chat/chatAttentionModel.ts',
    'src/app/chat/chatAttentionHistory.ts',
    'src/app/chat/ConversationScreen.tsx'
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
  // Switched off for app bug #627 (its phone-width-web -narrow/-touch rows
  // still run); delete the entry to run it again.
  disabled: { 'three-targets-and-badge-jumps': LAST_ATTENTION_JUMP },
  scenarios: checkScenarios(['three-targets-and-badge-jumps'])
})
