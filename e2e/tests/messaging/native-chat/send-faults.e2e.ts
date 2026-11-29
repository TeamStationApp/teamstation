import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from './nativeChatRun'

export default defineHarness({
  id: 'messaging/native-chat/send-faults',
  title:
    'The phone’s sends and paging when the API holds, fails or empties a request',
  kind: 'e2e',
  covers: [
    'src/app/chat/Composer.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/ChatHistoryList.native.tsx',
    'src/app/chat/chatComposeModel.ts'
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
    'draft-reply-file-retained': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'fault-send', { untilFault: true }),
          [
            'retained account opened the M2 list',
            'native Back/switch/reopen preserves multiline text, reply context and prepared file'
          ]
        ),
        []
      )
    },
    'failed-send-retains-and-retries': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'fault-send'), [
          'retained account opened the M2 list',
          'native Back/switch/reopen preserves multiline text, reply context and prepared file',
          'native controlled failed send retains the exact text, reply and file',
          'native Back/switch/reopen preserves text/reply/file; failed send retains all; one encrypted retry clears all'
        ]),
        []
      )
    },
    'pending-send-blocks-duplicate': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'fault-pending-send'), [
          'retained account opened the M2 list',
          'native pending success blocks a remount duplicate and preserves a newer draft',
          'native pending failure blocks a remount duplicate and preserves a newer draft',
          'selected native delayed success/failure outcomes block remount duplicates and preserve a newer draft'
        ]),
        []
      )
    },
    'paging-unavailable-then-retry': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'fault-page'), [
          'retained account opened the M2 list',
          'native controlled paging503 shows unavailable feedback and normal quote retry reaches its original'
        ]),
        []
      )
    },
    'empty-page-feedback': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'fault-empty'), [
          'retained account opened the M2 list',
          'native controlled empty history page leaves clear unavailable feedback without a false original jump'
        ]),
        []
      )
    },
    'scroll-cancels-delayed-jump': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'fault-cancel'), [
          'retained account opened the M2 list',
          'native user scrolling cancels delayed old-original jump and preserves the visible anchor'
        ]),
        []
      )
    }
  }
})
