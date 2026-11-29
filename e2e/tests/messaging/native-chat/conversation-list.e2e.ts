import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from './nativeChatRun'

export default defineHarness({
  id: 'messaging/native-chat/conversation-list',
  title:
    'The phone’s chat list: readable rows, holds, dismissal, personal preferences, drafts, ordering and offsets',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/ConversationMenu.tsx',
    'src/app/chat/ChatWorkspace.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/NewDmScreen.tsx',
    'src/app/chat/chatComposeModel.ts',
    'src/app/chat/chatInteractionModel.ts'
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
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  // Back, Back from a conversation's info brings the list back at its top.
  quarantine: {
    reason:
      'The chat list loses its place after a conversation and its info: TeamStationApp/teamstation#450',
    since: '2026-11-30',
    scenarios: ['list-offset-survives-return']
  },
  scenarios: {
    'messages-readable': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'core', { core: 'messages-readable' }),
          [
            'retained account opened the M2 list',
            'original messages and reply remain readable with preserved IDs'
          ]
        ),
        []
      )
    },
    'short-hold-opens-no-menu': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'core', { core: 'short-hold' }),
          [
            'retained account opened the M2 list',
            'short hold did not open the menu'
          ]
        ),
        []
      )
    },
    'moving-hold-opens-no-menu': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'core', { core: 'moving-hold' }),
          [
            'retained account opened the M2 list',
            'moving hold did not open the menu'
          ]
        ),
        []
      )
    },
    'outside-tap-dismisses-menu': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'core', { core: 'outside-dismiss' }),
          ['retained account opened the M2 list', 'outside dismissal']
        ),
        []
      )
    },
    'back-dismisses-menu': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'core', { core: 'back-dismiss' }),
          [
            'retained account opened the M2 list',
            'conversation menu gesture and dismissal'
          ]
        ),
        []
      )
    },
    'preferences-persist': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'core', { core: 'preferences' }),
          [
            'retained account opened the M2 list',
            'personal preferences, unread and monotonic receipts'
          ]
        ),
        []
      )
    },
    'draft-retained': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'core', { core: 'draft' }), [
          'retained account opened the M2 list',
          'draft retention and cleanup'
        ]),
        []
      )
    },
    'list-opens': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'inspect'), [
          'retained account opened the M2 list'
        ]),
        []
      )
    },
    'list-before-ready': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'inspect-unready'), []),
        []
      )
    },
    'list-conversation-menu-frames': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'captures'), [
          'retained account opened the M2 list',
          'final native list/conversation/menu frames captured with preserved original fixture'
        ]),
        []
      )
    },
    'dm-order-and-four-bands': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'bands'), [
          'retained account opened the M2 list',
          /^(?:empty DM stable identifier tie order|existing DM post order)$/,
          'four ordering bands observed in native UI and normal post/reaction preserve post recency'
        ]),
        []
      )
    },
    'list-offset-survives-return': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'list-terminal'), [
          'retained account opened the M2 list',
          'physical final zero list offset survives new-message workspace unmount and return',
          'physical final zero list offset survives members workspace unmount and return',
          'physical final nonzero list offset survives new-message workspace unmount and return',
          'physical final nonzero list offset survives members workspace unmount and return'
        ]),
        []
      )
    }
  }
})
