import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { PREVIEW_HOST } from '../../../rigs/chat/messageLinkFixture'
import { runLinkPreviews } from './linkPreviewRun'

/**
 * On a phone, the sender's preview of https://edge.app appears, is dismissed
 * once, reaches the other member, and the member's own preview of it is shown,
 * reported and covered. A message sent while its preview loads is in
 * link-previews-web; a phone's version needs a held page the app will preview.
 */
export default defineHarness({
  id: 'messaging/chat/link-previews',
  title: 'Chat members receive the sender’s private link preview',
  kind: 'e2e',
  covers: [
    'src/app/chat/*Preview*',
    'src/app/chat/preview*',
    'src/app/chat/linkPreview*',
    'src/common/chatLinkPreview.ts',
    'src/app/chat/engine/send.ts',
    'src/app/chat/engine/decrypt.ts',
    'src/app/chat/engine/apply.ts',
    'crates/chat-link-preview/**',
    'crates/chat-crypto/src/preview.rs',
    'native/linkPreview/**',
    'ios/TeamStation/ChatPreview/**'
  ],
  stack: 'isolated',
  fixtures: ['messaging'],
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'ready-and-received': async (ctx: HarnessContext) => {
      const { received } = await runLinkPreviews(ctx, 'ready-and-received')
      // The page's copy can change: a title and its host are what holds.
      assert(received != null, 'The other member must receive the preview')
      assert.notEqual(received.title?.trim() ?? '', '')
      assert.equal(new URL(received.url).host, PREVIEW_HOST)
    },
    pending: async (ctx: HarnessContext) => {
      await runLinkPreviews(ctx, 'pending')
    }
  }
})
