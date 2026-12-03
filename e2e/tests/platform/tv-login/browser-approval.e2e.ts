import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { GoldenOptions } from '../../../core/visual'
import { otherServerOf } from '../../../rigs/platform/otherServerLink'
import { seedGolden } from '../../../rigs/platform/seedMasks'
import {
  expectClaimed,
  expectQrRedirect,
  expectWaiting,
  qrToken,
  signedInBrowser,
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
  web: WebSession
  nonce: string
  person: string
}> {
  const world = await ctx.fixture('team-with-roster')
  const web = await signedInBrowser(ctx, 'player')
  await web.m.openLink({ link: `${ctx.stack.origin}/account` })
  return {
    m: web.m,
    web,
    nonce: world.nonce,
    person: world.accounts.player.displayName
  }
}

/** A person's tile letters as the app draws them: their two words' initials. */
function initialsOf(displayName: string): string {
  return displayName
    .split(/\s+/)
    .slice(0, 2)
    .map(word => word.slice(0, 1).toUpperCase())
    .join('')
}

/**
 * The page's golden as it is now, with what differs from seed to seed
 * masked: every name or address carrying the world's nonce, the team
 * `Sox <nonce>`'s tile, which reads S and the nonce's first character and is
 * tinted from the team's id, and the signed-in person's (`person`'s) avatar
 * tiles and emblems, tinted from their id. `extra` masks what varies
 * otherwise.
 */
async function seeded(
  web: WebSession,
  { nonce, person }: { nonce: string; person: string },
  extra: Array<Record<string, unknown>> = []
): Promise<GoldenOptions> {
  const golden = await seedGolden(
    web.m,
    {
      nonce,
      texts: [`S${nonce.slice(0, 1).toUpperCase()}`, initialsOf(person)],
      ids: ['emblem']
    },
    web
  )
  return { ...golden, mask: [...(golden.mask ?? []), ...extra] }
}

/**
 * A person approves a TV from a browser: by the eight letters the TV shows,
 * or by the TV's QR link. Each approval signs the TV in once; a link from
 * another server or a cancel signs it in to nothing. A signed-out browser's
 * return through the mailed link is `platform/tv-login/email-return`.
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
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'account-shows-tv-entry': async ctx => {
      const { m, web, ...seed } = await account(ctx)
      await m.assertVisible({ text: 'TeamStation TV', timeout: 15000 })
      await m.assertVisible({ text: 'Create API key', timeout: 15000 })
      await m.assertNotVisible({ text: UNREADABLE })
      await ctx.checkpoint('account', {
        expect: [
          { text: 'TeamStation TV' },
          { text: 'Create API key' },
          { text: UNREADABLE, absent: true }
        ],
        golden: await seeded(web, seed)
      })
      await m.tapOn({ text: 'TeamStation TV' })
      await m.assertVisible({ text: ENTER_CODE })
      await ctx.checkpoint('tv-approval', {
        expect: [{ text: ENTER_CODE }],
        golden: await seeded(web, seed)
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
      const { m, web, ...seed } = await account(ctx)
      await m.assertVisible({ text: 'TeamStation TV', timeout: 15000 })
      const { tv, request } = await startTv(ctx, 'Google TV')
      // The QR's link names this stack as its server, and its link route
      // sends a browser to that server's own approval page.
      const server = new URL(request.qrUrl).searchParams.get('server')
      expect(server, 'the QR link names its server').equals(
        new URL(ctx.stack.origin).origin
      )
      const link = await expectQrRedirect(ctx, request, server ?? '')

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
        golden: await seeded(web, seed, [LOCATION])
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
      const { m, web, ...seed } = await account(ctx)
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
        golden: await seeded(web, seed)
      })
    }
  }
})
