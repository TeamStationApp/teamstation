import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { otherServerOf } from '../../../rigs/platform/otherServerLink'
import {
  expectClaimed,
  expectWaiting,
  qrLinkOnStack,
  qrToken,
  signedInBrowser,
  signedOutBrowser,
  startTv,
  typedCode
} from '../../../rigs/platform/tvRequest'

const UNREADABLE = 'The server sent something unreadable.'
const ENTER_CODE = 'Enter the eight letters shown on your TV to sign it in.'
const SIGNED_IN = 'Your TV is signed in'
const CODE_FIELD = 'input[aria-label="Eight-letter TV login code"]'
/** The preview's location line, which depends on where the stack thinks the TV is. */
const LOCATION = { text: '(Approximate location: .*|Location unavailable)' }

/** The world's player, signed in, on Account. */
async function account(ctx: HarnessContext): Promise<{
  m: any
  nonce: string
}> {
  const world = await ctx.fixture('team-with-roster')
  const { m } = await signedInBrowser(ctx, 'player')
  await m.openLink({ link: `${ctx.stack.origin}/account` })
  return { m, nonce: world.nonce }
}

/**
 * A person approves a TV from a browser: by the eight letters the TV shows,
 * or by the TV's QR link, which a signed-out browser reaches through
 * sign-in. Each approval signs the TV in once; a link from another server,
 * a cancel or a signed-out browser signs it in to nothing.
 */
export default defineHarness({
  id: 'platform/tv-login/browser-approval',
  title: 'A person signs a TV in from a browser, by its code or its QR link',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamStationTvScreen.tsx',
    'src/app/screens/AccountScreen.tsx',
    'src/common/tvLogin.ts',
    'src/server/auth/tvLogin.ts',
    'src/server/routes/auth.ts',
    'src/server/routes/appLinks.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'account-shows-tv-entry': async ctx => {
      const { m, nonce } = await account(ctx)
      await m.assertVisible({ text: 'TeamStation TV', timeout: 15000 })
      await m.assertVisible({ text: 'Create API key', timeout: 15000 })
      await m.assertNotVisible({ text: UNREADABLE })
      await ctx.checkpoint('account', {
        expect: [
          { text: 'TeamStation TV' },
          { text: 'Create API key' },
          { text: UNREADABLE, absent: true }
        ],
        // The account's address carries the world's nonce.
        golden: { mask: [{ text: `.*${nonce}.*` }] }
      })
      await m.tapOn({ text: 'TeamStation TV' })
      await m.assertVisible({ text: ENTER_CODE })
      await ctx.checkpoint('tv-approval', {
        expect: [{ text: ENTER_CODE }],
        golden: {}
      })
    },

    'approve-by-code': async ctx => {
      const { m } = await account(ctx)
      await m.assertVisible({ text: 'TeamStation TV', timeout: 15000 })
      await m.tapOn({ text: 'TeamStation TV' })
      await m.assertVisible({ text: ENTER_CODE })
      const { tv, request } = await startTv(ctx, 'Apple TV')
      await m.tapOn({ css: CODE_FIELD })
      await m.inputText({ text: typedCode(request.displayCode) })
      await m.assertVisible({ text: SIGNED_IN, timeout: 15000 })
      await ctx.checkpoint('code-approved', {
        expect: [{ text: SIGNED_IN }],
        readBack: async () => {
          await expectClaimed(tv, request)
        }
      })
    },

    'qr-cancel-then-login': async ctx => {
      const { m } = await account(ctx)
      await m.assertVisible({ text: 'TeamStation TV', timeout: 15000 })
      const { tv, request } = await startTv(ctx, 'Google TV')
      const token = qrToken(request)
      const link = qrLinkOnStack(ctx, request)
      // The QR's link names this stack as its server, and its link route
      // sends a browser to that server's own approval page.
      const server = new URL(request.qrUrl).searchParams.get('server')
      expect(server, 'the QR link names its server').equals(
        new URL(ctx.stack.origin).origin
      )
      const redirected = await fetch(link, { redirect: 'manual' })
      expect(redirected.status).equals(302)
      expect(redirected.headers.get('location')).equals(
        `${server}/account/tv?token=${token}`
      )

      await m.openLink({ link })
      await m.assertVisible({ text: 'Log in to Google TV' })
      await m.waitForAnimationToEnd()
      await new Promise(resolve => setTimeout(resolve, 3000))
      await m.tapOn({ text: 'Log in to Google TV' })
      await ctx.checkpoint('tv-preview', {
        expect: [
          { text: 'Log in to Google TV' },
          { text: 'Sign this TV in to your TeamStation account?' }
        ],
        golden: { mask: [LOCATION] }
      })
      await m.tapOn({ text: 'Cancel' })
      await ctx.checkpoint('cancelled', {
        readBack: async () => {
          await expectWaiting(tv, request)
        }
      })

      await m.openLink({ link })
      await m.assertVisible({ text: 'Log in to Google TV' })
      await m.tapOn({ text: 'Login' })
      await m.assertVisible({ text: SIGNED_IN })
      await ctx.checkpoint('qr-approved', {
        expect: [{ text: SIGNED_IN }],
        readBack: async () => {
          await expectClaimed(tv, request)
        }
      })
    },

    'wrong-server-refused': async ctx => {
      const other = otherServerOf(ctx)
      const { m } = await account(ctx)
      await m.assertVisible({ text: 'TeamStation TV', timeout: 15000 })
      const { tv, request } = await startTv(ctx, 'Apple TV')
      await m.openLink({
        link: `${ctx.stack.origin}/account/tv?token=${qrToken(request)}&server=${encodeURIComponent(other)}`
      })
      await m.assertVisible({
        text: 'This TV uses a different TeamStation server. Open it in your browser to continue.'
      })
      // The browser hand-off is offered only for TeamStation's public
      // servers, which the pages stand-in is not.
      await ctx.checkpoint('wrong-server', {
        expect: [
          {
            text: 'This TV uses a different TeamStation server. Open it in your browser to continue.'
          },
          { text: 'Open in browser', absent: true }
        ],
        readBack: async () => {
          await expectWaiting(tv, request)
        },
        golden: {}
      })
    },

    'signed-out-email-return': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const { email } = world.accounts.player
      const { tv, request } = await startTv(ctx, 'Apple TV')
      const { m } = await signedOutBrowser(ctx)
      await m.openLink({ link: qrLinkOnStack(ctx, request) })
      await m.assertVisible({ text: 'Sign in to TeamStation', timeout: 15000 })
      await m.tapOn({ css: 'input[type="email"]' })
      await m.inputText({ text: email })
      await m.tapOn({ text: 'Send me a sign-in code' })
      await m.assertVisible({ text: 'Sign-in code', timeout: 15000 })

      const mail = await ctx.mail(email, 'TeamStation')
      const link =
        /https?:\/\/[^\s"'<>]+\/signin(?:-browser)?\/[A-Za-z0-9_-]+/.exec(
          mail.body()
        )?.[0]
      expect(link, 'the mail holds a sign-in link').not.equals(undefined)
      expect(
        link,
        'a browser sign-in mails the browser-only path, which no app claims'
      ).includes('/signin-browser/')

      await m.openLink({
        link: `${ctx.stack.origin}${new URL(link ?? '').pathname}`
      })
      await m.assertVisible({ text: 'Log in to Apple TV', timeout: 15000 })
      await ctx.checkpoint('returned-to-tv', {
        expect: [{ text: 'Log in to Apple TV' }],
        readBack: async () => {
          await expectWaiting(tv, request)
        }
      })
      await m.tapOn({ text: 'Login' })
      await m.assertVisible({ text: SIGNED_IN })
      await ctx.checkpoint('email-approved', {
        expect: [{ text: SIGNED_IN }],
        readBack: async () => {
          await expectClaimed(tv, request)
        }
      })
    }
  }
})
