import { expect } from 'chai'

import { signedOutUnlessAs } from '../../../core/accountSession'
import type { FixtureAccount } from '../../../core/fixtures'
import { MOTION_FRAMES_GAP, pageFor } from '../../../core/masonGap'
import { EMAIL_FIELD, signedInMark } from '../../../core/signIn'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import type { GooglePerson } from '../../../faults/googleStandIn'
import { googleMotion } from '../../../rigs/account/googleMotion'
import { bothModes } from '../../../rigs/league/draftMotion'
import {
  controlOf,
  mailedSignInCode,
  rows
} from '../../../rigs/people/creationWeb'

/**
 * Signing in with Google, against the stack's own stand-in for it
 * (`e2e/faults/googleStandIn.ts`): the server's side of the round trip is the
 * real one, and the page an account is chosen on is the stand-in's.
 */

const CONTINUE = 'Continue with Google'
const DESKTOP = { width: 1280, height: 800 }

function person(
  subject: string,
  email: string,
  over: Partial<GooglePerson> = {}
): GooglePerson {
  return {
    subject: `${subject}-${email}`,
    email,
    name: 'Shohei Ohtani',
    emailVerified: true,
    ...over
  }
}

/** Scripts who Google knows, clears the limits, and opens the sign-in form. */
async function openForm(
  ctx: HarnessContext,
  people: GooglePerson[],
  next?: string
): Promise<{ m: any; web: WebSession }> {
  const control = controlOf(ctx)
  await control.google.set({ people })
  await control.rateLimits({ clear: ['google', 'emailCode', 'password'] })
  const web = await ctx.browser(DESKTOP)
  const { m } = web
  const query = next == null ? '' : `?next=${encodeURIComponent(next)}`
  await m.openLink({ link: `${ctx.stack.origin}/sign-in${query}` })
  return { m, web }
}

/** Asks Google, and waits for its account page. */
async function askGoogle(m: any): Promise<void> {
  await m.assertVisible({ text: CONTINUE, timeout: 20000 })
  await m.tapOn({ text: CONTINUE })
  await m.assertVisible({ text: 'Choose an account', timeout: 20000 })
}

/** Chooses `who` on Google's page. */
async function choose(m: any, who: GooglePerson): Promise<void> {
  await askGoogle(m)
  await m.tapOn({ text: `.*${who.email.replace(/[.+]/g, '[$&]')}.*` })
}

async function linksOf(
  ctx: HarnessContext,
  userId: string
): Promise<Array<Record<string, unknown>>> {
  return await rows(
    ctx,
    'SELECT subject, email FROM google_links WHERE user_id = $1',
    [userId]
  )
}

/** The accounts an address is on. */
async function accountsWith(
  ctx: HarnessContext,
  email: string
): Promise<Array<Record<string, unknown>>> {
  return await rows(
    ctx,
    `SELECT u.id, u.display_name, e.verified_at
       FROM user_emails e JOIN users u ON u.id = e.user_id
      WHERE lower(e.email) = lower($1)`,
    [email]
  )
}

/** Signs `account` in with an emailed code, from the form on screen. */
async function signInByCode(
  ctx: HarnessContext,
  m: any,
  account: FixtureAccount
): Promise<void> {
  const since = Date.now()
  await typeIntoField(m, EMAIL_FIELD, account.email)
  await m.tapOn({ text: 'Send me a sign-in code' })
  const code = await mailedSignInCode(ctx, account.email, since)
  await m.assertVisible({ text: 'Sign-in code', timeout: 10000 })
  await typeIntoField(m, { id: 'Sign-in code', name: 'Sign-in code' }, code)
  await m.tapOn({ text: '^Sign in$' })
  await m.assertVisible({ text: signedInMark(account), timeout: 20000 })
}

export default defineHarness({
  id: 'account/sign-in/google',
  title:
    'A person signs in with Google: a new account, an existing one after one tap, and every refusal with a way on',
  kind: 'e2e',
  covers: [
    'src/app/screens/LoginScreen.tsx',
    'src/app/screens/GoogleSignInScreen.tsx',
    'src/app/platform/googleSignIn.ts',
    'src/app/hooks/useGoogleHealth.ts',
    'src/server/routes/googleSignIn.ts',
    'src/server/auth/google/attempts.ts',
    'src/server/auth/google/provider.ts',
    'src/server/auth/google/settleGoogle.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster', 'streaming'],
  // The stand-in's people are the whole stack's, and one scenario restarts its API.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['google-sign-in', 'mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'new-account': async ctx => {
      const { gameWithVideos } = (await ctx.fixture('streaming')).ids
      const who = person('new', ctx.address('google-new'))
      const game = `/games/${encodeURIComponent(gameWithVideos)}`
      const { m } = await openForm(ctx, [who], game)
      await choose(m, who)
      await ctx.checkpoint('name-prefilled', {
        expect: [{ text: 'What is your name?', timeout: 20000 }],
        readBack: async () => {
          // Asked for the address and the name, and nothing more.
          expect((await controlOf(ctx).google.read()).scopes).deep.equals([
            'openid email profile'
          ])
          const [account, ...others] = await accountsWith(ctx, who.email)
          expect(others).deep.equals([])
          expect(account.display_name).equals(who.name)
          expect(account.verified_at).not.equals(null)
          expect(await linksOf(ctx, String(account.id))).deep.equals([
            { subject: who.subject, email: who.email.toLowerCase() }
          ])
        }
      })
      const name = { id: 'Name', name: 'Name' }
      await m.assertVisible({ text: who.name })
      await typeIntoField(m, name, 'Sho Ohtani')
      await m.tapOn({ text: '^Continue$' })
      await m.assertVisible({ text: 'Use my initials', timeout: 20000 })
      await m.tapOn({ text: 'Use my initials' })
      await ctx.checkpoint('back-at-the-game', {
        expect: [{ text: 'Play game video', timeout: 20000 }],
        readBack: async () => {
          const [account] = await accountsWith(ctx, who.email)
          expect(account.display_name).equals('Sho Ohtani')
        }
      })
    },
    'link-existing': async ctx => {
      const account = (await ctx.fixture('team-with-roster')).accounts.player
      const who = person('existing', account.email)
      const since = Date.now()
      const { m } = await openForm(ctx, [who])
      await choose(m, who)
      await ctx.checkpoint('asked-first', {
        expect: [
          { text: 'Link Google to your account?', timeout: 20000 },
          { text: `.*${account.displayName}.*` },
          { text: `.*${account.email.replace(/[.+]/g, '[$&]')}.*` }
        ],
        readBack: async () => {
          expect(await linksOf(ctx, account.userId)).deep.equals([])
        }
      })
      await m.tapOn({ text: 'Link and sign in' })
      await ctx.checkpoint('linked', {
        expect: [{ text: signedInMark(account), timeout: 20000 }],
        readBack: async () => {
          expect(await linksOf(ctx, account.userId)).deep.equals([
            { subject: who.subject, email: account.email.toLowerCase() }
          ])
          expect(
            (
              (await controlOf(ctx).mail(account.email, since)) as {
                messages: unknown[]
              }
            ).messages
          ).deep.equals([])
        }
      })
      await signedOutUnlessAs(m, undefined)
      await m.openLink({ link: `${ctx.stack.origin}/sign-in` })
      await choose(m, who)
      await ctx.checkpoint('straight-in', {
        expect: [
          { text: signedInMark(account), timeout: 20000 },
          { text: 'Link Google to your account?', absent: true }
        ]
      })
    },
    cancelled: async ctx => {
      const account = (await ctx.fixture('team-with-roster')).accounts.player
      const who = person('cancelled', account.email)
      const { m } = await openForm(ctx, [who])
      await askGoogle(m)
      await m.tapOn({ text: '^Cancel$' })
      await ctx.checkpoint('left-google', {
        expect: [
          { text: CONTINUE, timeout: 20000 },
          { text: 'Couldn’t sign you in', absent: true }
        ]
      })
      await choose(m, who)
      await m.assertVisible({
        text: 'Link Google to your account?',
        timeout: 20000
      })
      await m.tapOn({ text: '^Cancel$' })
      await ctx.checkpoint('left-the-question', {
        expect: [{ text: CONTINUE, timeout: 20000 }],
        readBack: async () => {
          expect(await linksOf(ctx, account.userId)).deep.equals([])
        }
      })
      await signInByCode(ctx, m, account)
    },
    'account-under-13': async ctx => {
      const account = (await ctx.fixture('team-with-roster')).accounts.player
      const born = new Date()
      born.setUTCFullYear(born.getUTCFullYear() - 10)
      await controlOf(ctx).sql(
        'UPDATE users SET birth_year = $1, birth_month = $2 WHERE id = $3',
        [born.getUTCFullYear(), born.getUTCMonth() + 1, account.userId]
      )
      const who = person('child', account.email)
      const { m } = await openForm(ctx, [who])
      await choose(m, who)
      await ctx.checkpoint('refused', {
        expect: [
          { text: 'Couldn’t sign you in', timeout: 20000 },
          { text: "Google sign-in isn't available here.*" },
          { text: 'Link and sign in', absent: true }
        ],
        readBack: async () => {
          expect(await linksOf(ctx, account.userId)).deep.equals([])
        }
      })
      await m.tapOn({ text: 'Sign in another way' })
      await m.assertVisible({ text: CONTINUE, timeout: 20000 })
      await signInByCode(ctx, m, account)
    },
    'refused-returns': async ctx => {
      const { google } = controlOf(ctx)
      const unverified = person(
        'unverified',
        ctx.address('google-unverified'),
        {
          emailVerified: false
        }
      )
      const plain = person('plain', ctx.address('google-refused'))
      const people = [unverified, plain]
      const { m, web } = await openForm(ctx, people)
      /** What the card says, that no account came of it, and the way on. */
      const refused = async (id: string, words: string): Promise<void> => {
        await ctx.checkpoint(id, {
          expect: [
            { text: 'Couldn’t sign you in', timeout: 20000 },
            { text: words }
          ],
          readBack: async () => {
            for (const { email } of people)
              expect(await accountsWith(ctx, email)).deep.equals([])
          }
        })
        await m.tapOn({ text: 'Sign in another way' })
        await m.assertVisible({ text: CONTINUE, timeout: 20000 })
      }
      const FAILED = 'Google could not sign you in[.] Please try again[.]'
      await choose(m, unverified)
      await refused('unverified', 'Google hasn’t verified that account.*')
      await google.set({ people, fault: 'token-down' })
      await choose(m, plain)
      await refused('token-down', FAILED)
      await google.set({ people, fault: 'wrong-audience' })
      await choose(m, plain)
      await refused('wrong-audience', FAILED)
      // The address Google returned to, opened a second time.
      await google.set({ people })
      await askGoogle(m)
      const chosen = new URL(await web.web.url())
      chosen.searchParams.set('choice', `person:${plain.subject}`)
      const answer = await fetch(chosen, { redirect: 'manual' })
      const back = String(answer.headers.get('location'))
      const first = await fetch(back, { redirect: 'manual' })
      expect(first.headers.get('location')).contains('/google-sign-in?request=')
      await m.openLink({ link: back })
      await refused('used-again', 'That Google sign-in has expired.*')
    },
    'hidden-when-off': async ctx => {
      const control = controlOf(ctx)
      const account = (await ctx.fixture('team-with-roster')).accounts.player
      const set = async (profile: string): Promise<void> => {
        const { changed } = await control.call(
          'PUT',
          'map-providers/profile',
          profile
        )
        if (changed === true) await control.restartApi()
      }
      try {
        await set('no-google-sign-in')
        const { m } = await openForm(ctx, [])
        await m.assertVisible({
          text: 'Use a password instead',
          timeout: 20000
        })
        // The button comes only with the server's answer: give it time to.
        await m.waitForAnimationToEnd()
        await ctx.checkpoint('no-google', {
          expect: [
            { text: 'Send me a sign-in code' },
            { text: CONTINUE, absent: true },
            { text: '^or$', absent: true }
          ]
        })
        await signInByCode(ctx, m, account)
      } finally {
        await set('restore')
      }
    },
    motion: async ctx => {
      await bothModes(
        ctx,
        'e2e/tests/account/sign-in/google.e2e.ts',
        'motion',
        'google-sign-in',
        async (reduced, log, file) => {
          const web = await ctx.browser(DESKTOP, { reducedMotion: reduced })
          // A mesh browser gives no frames: Blocked here, before any step.
          pageFor(web, MOTION_FRAMES_GAP)
          await googleMotion(
            { ctx, web, reduced, log, file, sweep: null },
            ctx.stack.origin
          )
          await web.close()
        }
      )
    }
  }
})
