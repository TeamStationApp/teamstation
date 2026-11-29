import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from '../native-chat/nativeChatRun'

export default defineHarness({
  id: 'messaging/native-recovery/locked-history',
  title:
    'After a chat reset, the phone keeps old history locked, pinned and only unpinnable',
  kind: 'e2e',
  covers: [
    'src/app/chat/MessageBubble.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/Composer.tsx',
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'locked-original-pinned-by-setup': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'locked-setup'), [
          'retained account opened the M2 list',
          'actual native locked original and pin list expose only Unpin without removing it'
        ]),
        []
      )
    },
    'locked-history-and-composer': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'locked-phase1'), [
          'retained account opened the M2 list',
          /^(?:native old history remains locked while the composer accepts a draft after reset and link|native composer remains blocked under the legacy or disabled fresh-start policy)$/,
          'actual native locked original and pin list expose only Unpin without removing it'
        ]),
        []
      )
    },
    'new-epoch-reply-quotes-locked-original': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'locked-phase2'), [
          'retained account opened the M2 list',
          'new-epoch native reply decrypts while its old original quote suppresses inaccessible plaintext',
          'actual native locked original and pin list expose only Unpin without removing it'
        ]),
        []
      )
    },
    'locked-unpin-removes-pin': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'locked-unpin'), [
          'retained account opened the M2 list',
          'normal locked-message Unpin removes the old personal pin'
        ]),
        []
      )
    },
    'locked-pin-removal-syncs': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'locked-sync'), [
          'retained account opened the M2 list',
          'same-user locked pin removal appears on the other native client'
        ]),
        []
      )
    }
  }
})
