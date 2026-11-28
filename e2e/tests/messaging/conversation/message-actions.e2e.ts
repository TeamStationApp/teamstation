import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'copy-pin-and-own-delete',
    'keyboard-open-controls-reachable',
    'spotlight-actions-and-dismissal',
    'tall-source-preview-bounded'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/message-actions',
  title:
    'A held or hovered message opens its actions: copy, pin, delete, with the reader left where it was',
  kind: 'e2e',
  covers: [
    'src/app/chat/MessageActionOverlay.tsx',
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/ChatActionOverlay.tsx',
    'src/app/chat/ChatAnchoredMenu.tsx',
    'src/app/chat/chatSpotlightModel.ts',
    'src/app/chat/chatInteractionModel.ts',
    'src/app/chat/chatClipboard*'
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
    'spotlight-actions-and-dismissal',
    'tall-source-preview-bounded',
    'copy-pin-and-own-delete',
    'keyboard-open-controls-reachable'
  ])
})
