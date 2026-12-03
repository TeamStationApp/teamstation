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
      // A browser's sign-in mails the server's own web sign-in, never the
      // app-link host's form (which names its server): `/signin-browser/`
      // where the server's host is also an app's link host, as production's
      // is, and `/signin/` on a stack's host, which no app claims.
      const mailed = new URL(link ?? '')
      expect(mailed.origin, 'the mail links the stack itself').equals(
        new URL(ctx.stack.origin).origin
      )
      expect(
        mailed.searchParams.get('server'),
        'a browser sign-in is not the app-link form'
      ).equals(null)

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
