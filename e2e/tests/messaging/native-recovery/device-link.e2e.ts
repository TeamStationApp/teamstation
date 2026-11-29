import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from '../native-chat/nativeChatRun'

export default defineHarness({
  id: 'messaging/native-recovery/device-link',
  title:
    'A new phone links to its person’s chat identity through the app’s own screens',
  kind: 'e2e',
  covers: [
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatGate.tsx',
    'src/app/chat/ChatCoreGate.tsx',
    'src/app/chat/engine/links.ts'
  ],
  stack: 'isolated',
  fixtures: ['native-chat'],
  exclusive: true,
  surfaces: {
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'link-through-provider-approval': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'locked-link'), [
          'owned disposable native identity linked through normal provider approval'
        ]),
        []
      )
    }
  }
})
