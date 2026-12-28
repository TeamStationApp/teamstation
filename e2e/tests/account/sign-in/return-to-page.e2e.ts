import { expect } from 'chai'

import { signedOutUnlessAs } from '../../../core/accountSession'
import { retryWhileBusy } from '../../../core/busyRetry'
import { BlockedError } from '../../../core/result'
import { EMAIL_FIELD } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { openInSafari } from '../../../rigs/mobileWeb'
import { nodePasswordKdf } from '../../../rigs/passwordKdfStub'

/**
 * Signing in from a game's video returns to that game, on the camera the
 * guest chose, in Safari on an iPhone (the old
 * `src/app/screens/signInReturn.e2e.ts`, on a booted simulator): a guest
 * opens a game with two cameras, picks the second, taps Play and is asked
 * to sign in; the code request stores the game, its Watch tab and that
 * camera as where to return; the mailed link brings the person back to the
 * same game, now signed in, and Play asks them to request membership, since
 * the game is not their team's, and the API refuses them its playback.
 *
 * The game is the `streaming` world's, whose two videos are its cameras;
 * the person is another world's player, a member of no team of that game.
 */

async function sessionToken(
  ctx: HarnessContext,
  account: { email: string; password: string }
): Promise<string> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`,
    passwordKdf: nodePasswordKdf
  })
  const session = await retryWhileBusy(
    'signing the guest in on the API',
    async () => await client.signInWithPassword(account.email, account.password)
  )
  return session.token
}

export default defineHarness({
  id: 'account/sign-in/return-to-page',
  title:
    "Signing in from a game's video returns to the same game and camera, and then asks for membership",
  kind: 'e2e',
  covers: [
    'src/app/screens/MembershipAccess.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/LoginScreen.tsx',
    'src/app/navigation/routes.ts',
    'src/server/auth/emailCodes.ts'
  ],
  stack: 'isolated',
  fixtures: ['streaming', 'team-with-roster'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'returns-to-chosen-camera': async ctx => {
      const control = ctx.stack.control
      if (control == null)
        throw new BlockedError(
          'this stack has no control routes to read the stored code with'
        )
      const { routePath } =
        await import('../../../../src/app/navigation/routes')
      const games = await ctx.fixture('streaming')
      const guest = (await ctx.fixture('team-with-roster')).accounts.player
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      const gameId = games.ids.gameWithVideos
      const first = games.ids.videoA
      const second = games.ids.videoB
      // Safari keeps its site data from run to run, and a pool stack's
      // origin is another run's too: whoever Safari still holds there is
      // signed out through the app's own Sign out, and the game page is
      // opened again, so it shows as a guest's.
      const gamePage = `${origin}/games/${encodeURIComponent(gameId)}?tab=watch&video=${encodeURIComponent(first)}&t=42`
      const m = await ctx.mobileBrowser('phone', gamePage)
      await signedOutUnlessAs(m, undefined)
      await openInSafari(m, gamePage)
      await ctx.checkpoint('guest-game', {
        expect: [{ text: 'Play game video', timeout: 20000 }]
      })
      // The second camera, not the one the link named.
      await m.tapOn({ text: 'First Base' })
      await m.tapOn({ text: 'Play game video' })
      // The highlights' login card, under the sheet, has a button of the same
      // words: the sheet's is the one below its message.
      const asked = { text: 'Log in or create an account first.*' }
      await ctx.checkpoint('asked-to-sign-in', {
        expect: [asked, { text: 'Log in / Sign up' }]
      })
      await m.tapOn({ text: 'Log in / Sign up', below: asked })
      await typeIntoField(m, EMAIL_FIELD, guest.email)
      await m.pressKey({ key: 'ENTER' })
      await ctx.checkpoint('code-requested', {
        expect: [{ text: 'Sign-in code', timeout: 10000 }],
        readBack: async () => {
          const { rows } = await control.sql(
            'SELECT next_path FROM email_codes WHERE email = $1 ORDER BY created_at DESC LIMIT 1',
            [guest.email]
          )
          expect(rows[0]?.next_path).equals(
            routePath({
              name: 'game',
              gameId,
              tab: 'watch',
              videoId: second,
              at: 0
            })
          )
        }
      })
      // The mail the stack really sent: its link's token, opened on the stack.
      const mail = await ctx.mail(guest.email, '@')
      const link =
        /https?:\/\/\S+?(\/signin(?:-browser)?\/[A-Za-z0-9_-]+)/.exec(
          mail.body()
        )
      expect(link, 'the mail carries a sign-in link').not.equals(null)
      await openInSafari(m, origin + link![1])
      await ctx.checkpoint('signed-in-same-game', {
        expect: [
          { text: 'Play game video', timeout: 20000 },
          { text: 'Request membership', absent: true }
        ]
      })
      await m.tapOn({ text: 'Play game video' })
      await ctx.checkpoint('membership-asked', {
        expect: [
          { text: 'Request membership' },
          { text: 'Log in / Sign up', absent: true }
        ],
        readBack: async () => {
          const token = await sessionToken(ctx, guest)
          const blocked = await fetch(
            `${origin}/api/v1/videos/${encodeURIComponent(second)}/playback`,
            { headers: { authorization: `Bearer ${token}` } }
          )
          expect(blocked.status).equals(403)
        }
      })
    }
  }
})
