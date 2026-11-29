import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from './nativeChatRun'

export default defineHarness({
  id: 'messaging/native-chat/message-actions',
  title:
    'The phone’s message actions: holds, menu, Copy, pins, reactions, replies and restricted chats',
  kind: 'e2e',
  covers: [
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/MessageActions.tsx',
    'src/app/chat/MessageActionOverlay.tsx',
    'src/app/chat/MessageBubble.tsx',
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/PinnedMessageSummary.tsx',
    'src/app/chat/EmojiPicker.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/chatClipboard.native.ts'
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
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'menu-copy-pin-reply-and-reactions': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'messages'), [
          'retained account opened the M2 list',
          'recognized native message menu, exact reactions and permission-filtered actions over blur',
          'native Copy round trip equals only the selected message body',
          'personal native pin badge/header/count and readable compact list jump',
          'original encrypted reply inset and native quote jump',
          'physical nested reaction hold selects the message without toggling its reaction',
          'all six native quick reaction toggles and More emoji picker',
          'native reply Cancel keeps draft; successful encrypted reply send clears context exactly once'
        ]),
        []
      )
    },
    'stationary-hold-opens-actions': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'hold-probe'), [
          'retained account opened the M2 list',
          'bounded stationary 550 ms holds open message actions on the exact readable body'
        ]),
        []
      )
    },
    'row-reply-cancel-keeps-draft': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'reply-probe'), [
          'retained account opened the M2 list',
          'exact original native row Reply opens composer preview/Cancel and Cancel preserves the draft'
        ]),
        []
      )
    },
    'row-reply-captured': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'reply-capture'), [
          'retained account opened the M2 list',
          'exact original native row Reply opens composer preview/Cancel and Cancel preserves the draft'
        ]),
        []
      )
    },
    'reply-send-clears-draft': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'reply-send'), [
          'retained account opened the M2 list',
          'one unique encrypted native reply clears its submitted draft and exposes the allowed own-message actions'
        ]),
        []
      )
    },
    'return-key-inserts-newline': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'return-key'), [
          'retained account opened the M2 list',
          'documented native Enter inserts a newline, creates no encrypted post and restores the prior draft'
        ]),
        []
      )
    },
    'scoped-post-readable': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'read-fixture'), [
          'retained account opened the M2 list',
          'normal scoped fixture encrypted post is readable by retained native actor'
        ]),
        []
      )
    },
    'closed-chat-actions': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'restricted', { restricted: 'closed' }),
          [
            'retained account opened the M2 list',
            'actual native closed message action restrictions, personal pin and Copy'
          ]
        ),
        []
      )
    },
    'read-only-chat-actions': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'restricted', { restricted: 'readOnly' }),
          [
            'retained account opened the M2 list',
            'actual native Announcements reader toggles an encrypted reaction without posting a message',
            'actual native readOnly message action restrictions, personal pin and Copy'
          ]
        ),
        []
      )
    },
    'author-delete-purges-pin-and-quote': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'owned-delete-live'), [
          'retained account opened the M2 list',
          'normal author Delete purges live native pin preview and replaces decoded self quote without old snapshot content'
        ]),
        []
      )
    }
  }
})
