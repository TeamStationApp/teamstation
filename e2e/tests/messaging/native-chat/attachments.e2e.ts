import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from './nativeChatRun'

export default defineHarness({
  id: 'messaging/native-chat/attachments',
  title:
    'The phone’s attachments: pickers, size limits, media bounds and video playback',
  kind: 'e2e',
  covers: [
    'src/app/chat/AttachmentView.tsx',
    'src/app/chat/ChatVideo.native.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/chatFiles.native.ts',
    'src/app/chat/chatFileTypes.ts',
    'src/app/chat/MessageBubble.tsx'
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
  scenarios: {
    'picker-cancel-read-and-remove': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'picker'), [
          'retained account opened the M2 list',
          'actual native picker rejects a photo over100 MB without sending or discarding the draft',
          'native multiline Enter, file/photo cancellation, actual photo read and remove preserve draft without sending'
        ]),
        []
      )
    },
    'oversize-photo-rejected': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'picker-large'), [
          'retained account opened the M2 list',
          'actual native picker rejects a photo over100 MB without sending or discarding the draft'
        ]),
        []
      )
    },
    'oversize-document-rejected': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'picker-document-large'), [
          'retained account opened the M2 list',
          'actual native document picker rejects over100 MB and preserves the unsent draft'
        ]),
        []
      )
    },
    'photo-picker-captured': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'picker-inspect'), [
          'retained account opened the M2 list'
        ]),
        []
      )
    },
    'media-inside-bubble': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'media-bounds'), [
          'retained account opened the M2 list',
          'actual supplied readable attachment rectangles remain inside their message bubble and pane'
        ]),
        []
      )
    },
    'video-hold-and-play': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'video-record'), [
          'retained account opened the M2 list',
          'physical video thumbnail hold opens message actions without starting its player',
          'ordinary short video activation opens native player and decoded moving video content'
        ]),
        []
      )
    }
  }
})
