import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { type LinkPreviewPart, runLinkPreviews } from './linkPreviewRun'

/** Runs a browser part; no message request may disclose the link or title. */
async function sealedPart(
  ctx: HarnessContext,
  part: LinkPreviewPart
): Promise<void> {
  const { sealedPosts = [] } = await runLinkPreviews(ctx, part)
  expect(sealedPosts.length).to.be.greaterThan(0)
  expect(sealedPosts.every(sealed => sealed)).to.equal(true)
}

/**
 * In a browser, a link to https://edge.app, which sends no CORS headers, goes
 * without a preview, as does one sent while its preview is still loading;
 * neither message discloses the link or the page's title.
 */
export default defineHarness({
  id: 'messaging/chat/link-previews-web',
  title: 'A browser sends a link without a preview it cannot read or finish',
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
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'cors-denied': async (ctx: HarnessContext) => {
      await sealedPart(ctx, 'cors-denied')
    },
    pending: async (ctx: HarnessContext) => {
      await sealedPart(ctx, 'pending')
    },
    'ready-and-received': async (ctx: HarnessContext) => {
      await runLinkPreviews(ctx, 'ready-and-received')
    }
  }
})
