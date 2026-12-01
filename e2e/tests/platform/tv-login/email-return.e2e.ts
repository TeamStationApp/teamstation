import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  expectClaimed,
  expectQrRedirect,
  expectWaiting,
  signedOutBrowser,
  startTv
} from '../../../rigs/platform/tvRequest'

const SIGNED_IN = 'Your TV is signed in'

/**
 * A signed-out browser that opens a TV's QR link signs in by the code the app
 * mails, and the mailed link brings it back to the TV's approval, which signs
 * the TV in once. Apart from `browser-approval` because it alone reads mail.
 */
export default defineHarness({
  id: 'platform/tv-login/email-return',
  title:
    'A signed-out browser signs in from the mail and comes back to approve the TV',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamStationTvScreen.tsx',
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
    'signed-out-email-return': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const { email } = world.accounts.player
      const { tv, request } = await startTv(ctx, 'Apple TV')
      const { m } = await signedOutBrowser(ctx)
      // The QR's link, which the server sends to its own approval page.
      const server =
        new URL(request.qrUrl).searchParams.get('server') ??
        new URL(ctx.stack.origin).origin
      await m.openLink({ link: await expectQrRedirect(ctx, request, server) })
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
