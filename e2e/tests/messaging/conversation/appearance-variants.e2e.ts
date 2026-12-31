import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { CHECKS, checkScenarios } from './conversationRun'

// Each scenario is one of the conversation checks, which hold its assertions.
assert(
  [
    'dark-sweep',
    'large-text-sweep',
    'light-sweep',
    'reduced-transparency-sweep'
  ].every(name => name in CHECKS)
)

export default defineHarness({
  id: 'messaging/conversation/appearance-variants',
  title:
    'Light, dark, large text and reduced transparency keep the conversation usable',
  kind: 'e2e',
  covers: [
    'src/app/chat/chatStyles.ts',
    'src/app/chat/chatTransparency*',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/MessageActionOverlay.tsx'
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
  minutes: 30,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // Each sweep sets an iPhone's appearance or text size through Mason and
  // puts it back; the appearance is read from the phone, the text size is
  // Mason's answer (conversationAppearance.ts).
  scenarioNeeds: {
    'light-sweep': ['appearance'],
    'dark-sweep': ['appearance'],
    'large-text-sweep': ['appearance'],
    'reduced-transparency-sweep': ['appearance']
  },
  scenarios: checkScenarios([
    'light-sweep',
    'dark-sweep',
    'large-text-sweep',
    'reduced-transparency-sweep'
  ])
})
