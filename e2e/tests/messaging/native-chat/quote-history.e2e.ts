import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from './nativeChatRun'

export default defineHarness({
  id: 'messaging/native-chat/quote-history',
  title:
    'The phone’s quotes and history: paging to old originals, quoted files, nested holds and reading position',
  kind: 'e2e',
  covers: [
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/ChatHistoryList.native.tsx',
    'src/app/chat/ChatViewport.tsx',
    'src/app/chat/AttachmentView.tsx',
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/MessageBubble.tsx',
    'src/app/chat/chatFiles.native.ts'
  ],
  stack: 'isolated',
  fixtures: ['native-chat'],
  exclusive: true,
  // A reader near the chat's end comes back a line lower after another chat.
  quarantine: {
    reason:
      'A reader near the end of a chat is restored before the bottom clearance lands: TeamStationApp/teamstation#451',
    since: '2026-11-30',
    scenarios: ['position-and-draft-retained']
  },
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
  minutes: 14,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'quote-pages-to-original': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'deep'), [
          'retained account opened the M2 list',
          'physical native quote hold opens actions and does not perform its short jump',
          'native quote pages over100 envelopes and scrolls to its own original',
          'physical native hold on nested attachment label opens its message menu',
          'identified native current long quote clamps at200 code points with ellipsis after actual paging',
          'native long-current and attachment reply quote labels and jumps'
        ]),
        []
      )
    },
    'attachment-hold-opens-actions': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'attachment-probe'), [
          'retained account opened the M2 list',
          'physical native quote hold opens actions and does not perform its short jump',
          'native quote pages over100 envelopes and scrolls to its own original',
          'physical native hold on nested attachment label opens its message menu'
        ]),
        []
      )
    },
    'quote-hold-opens-actions': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'quote-hold-probe'), [
          'retained account opened the M2 list',
          'physical native hold on nested quote opens its message menu'
        ]),
        []
      )
    },
    'attachment-pin-and-open': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'attachment-short'), [
          'retained account opened the M2 list',
          'native attachment personal pin/list jump and ordinary short file-open survive nested hold handling'
        ]),
        []
      )
    },
    'attachment-quote-label-and-open': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'attachment-quote'), [
          'retained account opened the M2 list',
          'current attachment quote uses its safe file label, short-jumps to its original and opens the native system viewer'
        ]),
        []
      )
    },
    'older-original-jump-recorded': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'jump-record'), [
          'retained account opened the M2 list',
          'current native measured >100 older-original quote jump recorded on the fixed binary'
        ]),
        []
      )
    },
    'nested-holds-recorded': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'nested-record'), [
          'retained account opened the M2 list',
          'recorded physical quote/file holds and preserved short quote jump/system file activation'
        ]),
        []
      )
    },
    'position-and-draft-retained': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'retention'), [
          'retained account opened the M2 list',
          'native message position and independent draft restored after Back and conversation switch'
        ]),
        []
      )
    },
    'top-position-retained': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'top-retention'), [
          'retained account opened the M2 list',
          'native message position and independent draft restored after Back and conversation switch'
        ]),
        []
      )
    }
  }
})
