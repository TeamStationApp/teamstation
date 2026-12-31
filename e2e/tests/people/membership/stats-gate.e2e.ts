import { expect } from 'chai'

import { signedOutUnlessAs } from '../../../core/accountSession'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { snapsOf } from '../../../core/lateFrames'
import { checkMotion } from '../../../core/motion'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { motionPage } from '../../../rigs/app/motionPage'
import { centreButtonScript } from '../../../rigs/people/guardianPagesLogic'
import {
  signInCodeOf,
  signInFromNobody,
  signInPath
} from '../../../rigs/people/membershipGateLogic'

/**
 * The stats gate: a team's Stats tab and a game's box score ask a guest to
 * log in, inline, with no warning sheet, and a signed-in non-member to
 * request membership. Grant Hartwig (`follower`, `guardians` world) follows
 * Demo Hawks and belongs to nothing. On `web-safari-ios` it is the phone's
 * Safari, as the legacy module drove; on `web-chromium` a phone-sized
 * window.
 *
 * Its drivers live here, not in `rigs/people/guardianPages.ts`: a phone
 * spec reaches no module a cloud phone's scan refuses, and that rig's API
 * sign-in reaches the app's client (`src/common/api.ts`, whose imports
 * declare API key permissions). So the API is signed in to with `fetch`
 * and the password protocol alone.
 */

const LOG_IN = 'Log in / Sign up'
const NO_SHEET = 'Close warning'
const REQUEST = 'Request membership'
const BOX_MEMBERS_ONLY =
  'You need to be a member of one of these teams to see individual player stats.'
/** The phone-sized window of the desktop browser, as the legacy module's. */
const PHONE = { width: 390, height: 844 }

/** The stack's origin, without a trailing slash. */
function originOf(ctx: HarnessContext): string {
  return ctx.stack.origin.replace(/\/+$/, '')
}

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to read the sign-in and the request back through'
    )
  return control
}

/** Runs a read-back statement on the stack's own database. */
async function sqlRows(
  ctx: HarnessContext,
  text: string,
  values: unknown[]
): Promise<Array<Record<string, unknown>>> {
  return (await controlOf(ctx).sql(text, values)).rows
}

/** Clears the stack's sign-in limits: each scenario signs in or asks a code. */
async function clearSignInLimits(ctx: HarnessContext): Promise<void> {
  await controlOf(ctx).rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
}

/** The `guardians` world, seeded for this scenario alone. */
async function guardiansWorld(ctx: HarnessContext): Promise<FixtureManifest> {
  return await ctx.fixture('guardians')
}

/**
 * A GET on the stack's API as `account`, signed in with its password as
 * the app does (the password's hash is worked out here, never sent raw).
 */
async function getAs(
  ctx: HarnessContext,
  account: FixtureAccount
): Promise<(path: string) => Promise<number>> {
  await clearSignInLimits(ctx)
  const { argon2id } = await import('hash-wasm')
  const { nativePasswordKdf } =
    await import('../../../../src/app/platform/passwordKdfNative')
  const { asArgonParameters, asClientHash } =
    await import('../../../../src/common/passwordProtocol')
  const api = `${originOf(ctx)}/api/v1`
  const post = async (path: string, body: unknown): Promise<any> => {
    const response = await fetch(`${api}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    expect(response.ok, `POST ${path}: ${response.status}`).equals(true)
    return await response.json()
  }
  const parameters = asArgonParameters(
    await post('/auth/password/parameters', { email: account.email })
  )
  const clientHash = asClientHash(
    await nativePasswordKdf(
      account.password,
      parameters,
      async p =>
        await argon2id({
          password: p.password,
          salt: p.salt,
          memorySize: p.memory,
          iterations: p.iterations,
          parallelism: p.parallelism,
          hashLength: p.hashLength,
          outputType: 'binary'
        })
    )
  )
  const { token } = (await post('/auth/password', {
    email: account.email,
    clientHash
  })) as { token: string }
  return async path => {
    const response = await fetch(`${api}${path}`, {
      headers: { authorization: `Bearer ${token}` }
    })
    await response.arrayBuffer()
    return response.status
  }
}

/** Gives the page 750 ms to take in what it was just sent. */
async function settle(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 750))
}

/** The page as one person, on this run's surface. */
interface Phone {
  /** The maestro-d client the page is driven and checked through. */
  m: any
  /** Opens `path` on the stack. */
  open: (path: string) => Promise<void>
  /** Taps the control whose text is `text`. */
  press: (text: string) => Promise<void>
  /**
   * Taps it as `press` does, waits for `says`, and on the desktop browser,
   * whose page can be read frame by frame, checks that everything the tap
   * changed eased.
   */
  pressAndWatch: (text: string, says: string) => Promise<void>
}

const safari = (ctx: HarnessContext): boolean =>
  ctx.surface === 'web-safari-ios'

/**
 * The phone's Safari on the sign-in page. It keeps an earlier run's
 * session: a guest signs out of it, a member's `ctx.signIn` replaces it.
 */
async function safariPhone(ctx: HarnessContext): Promise<any> {
  return await ctx.mobileBrowser('browser', `${originOf(ctx)}/sign-in`)
}

function phoneOf(ctx: HarnessContext, m: any, web?: WebSession): Phone {
  const origin = originOf(ctx)
  // In the phone-sized window the floating tab bar covers the foot of
  // the page, where the request form's button sits. maestro-d's web
  // driver does not centre an element, so the page scrolls it to the
  // middle itself before the tap.
  const centre = async (text: string): Promise<void> => {
    await m.scrollUntilVisible({
      element: { text, role: 'button' },
      timeout: 15000
    })
    await m.evalBrowserScript({ script: centreButtonScript(text) })
    await m.waitForAnimationToEnd()
  }
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text, role: 'button', timeout: 15000 })
  }
  const phone: Phone = {
    m,
    open: async path => {
      if (web == null) {
        await m.openLink({ link: origin + path, browser: true })
        return
      }
      await m.openLink({ link: origin + path })
      await settle()
    },
    press: async text => {
      if (web == null) {
        await m.tapOn({ text })
        return
      }
      await centre(text)
      await tap(text)
    },
    pressAndWatch: async (text, says) => {
      const shows = async (): Promise<void> => {
        await m.assertVisible({ text: says, timeout: 15000 })
      }
      if (web == null) {
        await phone.press(text)
        await shows()
        return
      }
      await centre(text)
      const report = await checkMotion(
        motionPage(m),
        text,
        async () => {
          await tap(text)
          await shows()
        },
        { dir: ctx.artifact('motion') }
      )
      expect(report.changed, `${text}: something changed`).equals(true)
      expect(
        snapsOf(report).map(({ detail }) => detail),
        `${text}: eased (${report.report})`
      ).deep.equals([])
    }
  }
  return phone
}

/** A guest: nobody signed in. */
async function guest(ctx: HarnessContext): Promise<Phone> {
  await clearSignInLimits(ctx)
  if (safari(ctx)) {
    const m = await safariPhone(ctx)
    await signedOutUnlessAs(m, undefined)
    return phoneOf(ctx, m)
  }
  const web = await ctx.browser(PHONE)
  return phoneOf(ctx, web.m, web)
}

/** `role` signed in through the password form. */
async function member(ctx: HarnessContext, role: string): Promise<Phone> {
  await clearSignInLimits(ctx)
  if (safari(ctx)) {
    const m = await safariPhone(ctx)
    // From nobody: the harness keeps a session whose name matches, and a
    // sweep's earlier row can leave another world's namesake signed in. A
    // spec-local guard until L72 fixes signedInAlready in core.
    await signInFromNobody(
      m,
      async () => await ctx.signIn(role, m),
      signedOutUnlessAs
    )
    return phoneOf(ctx, m)
  }
  const web = await ctx.browser(PHONE)
  await web.m.openLink({ link: `${originOf(ctx)}/sign-in` })
  await ctx.signIn(role, web.m)
  await settle()
  return phoneOf(ctx, web.m, web)
}

/** Asks for a sign-in code for `email` on the sign-in form the page opened. */
async function askForCode(
  ctx: HarnessContext,
  phone: Phone,
  email: string
): Promise<void> {
  if (safari(ctx)) await phone.m.tapOn({ text: 'E-mail address' })
  else
    await phone.m.tapOn({
      css: 'input[aria-label="E-mail address"]',
      timeout: 15000
    })
  await phone.m.inputText({ text: email })
  await phone.m.pressKey({ key: safari(ctx) ? 'ENTER' : 'Enter' })
  await phone.m.assertVisible({ text: 'Sign-in code', timeout: 20000 })
}

const teamStats = (team: string): string => `/teams/${team}?tab=stats`
const gameStats = (game: string): string => `/games/${game}?tab=boxScore`

/**
 * A guest on the team's Stats tab and on a game's box score is asked to
 * log in inline, with no warning sheet. Logging in from the box score asks
 * for a code whose return is that box score.
 */
async function guestInlineLogin(ctx: HarnessContext): Promise<void> {
  const { accounts, ids } = await guardiansWorld(ctx)
  const email = accounts.follower.email
  const phone = await guest(ctx)
  await phone.open(teamStats(ids.teamA))
  await phone.m.assertVisible({ text: LOG_IN, timeout: 20000 })
  await phone.m.assertNotVisible({ text: NO_SHEET })
  await ctx.checkpoint(
    'guest-team-stats',
    { expect: [{ text: LOG_IN }, { text: NO_SHEET, absent: true }] },
    phone.m
  )
  const next = gameStats(ids.game1)
  await phone.open(next)
  await phone.m.assertVisible({ text: LOG_IN, timeout: 20000 })
  await phone.m.assertNotVisible({ text: NO_SHEET })
  await ctx.checkpoint(
    'guest-game-stats',
    { expect: [{ text: LOG_IN }, { text: NO_SHEET, absent: true }] },
    phone.m
  )
  await phone.press(LOG_IN)
  await askForCode(ctx, phone, email)
  const { parseRoute, routePath } =
    await import('../../../../src/app/navigation/routes')
  await ctx.checkpoint(
    'sign-in-code',
    {
      expect: [{ text: 'Sign-in code' }],
      readBack: async () => {
        // The code remembers where to return: the box score it was asked from.
        const stored = await sqlRows(
          ctx,
          'SELECT next_path FROM email_codes WHERE email = $1 ORDER BY created_at DESC LIMIT 1',
          [email.trim().toLowerCase()]
        )
        expect(stored).length(1)
        expect(stored[0].next_path).equals(
          routePath(parseRoute(`/games/${ids.game1}`, next.split('?')[1]))
        )
      }
    },
    phone.m
  )
}

/**
 * The guest logs in from the box score through the link the sign-in mail
 * carries, and is back on that box score, signed in, offered to request
 * membership in place of the players' figures.
 */
async function loginReturns(ctx: HarnessContext): Promise<void> {
  const { accounts, ids } = await guardiansWorld(ctx)
  const email = accounts.follower.email
  const phone = await guest(ctx)
  await phone.open(gameStats(ids.game1))
  await phone.m.assertVisible({ text: LOG_IN, timeout: 20000 })
  await phone.press(LOG_IN)
  await askForCode(ctx, phone, email)
  const mail = await ctx.mail(email, '@')
  expect(signInCodeOf(mail.subject), mail.subject).not.equals(undefined)
  const link = signInPath(mail.body())
  expect(link, 'the sign-in link in the mail').not.equals(undefined)
  // The mail's real token, opened on this stack.
  await phone.open(link!)
  await phone.m.assertVisible({ text: REQUEST, timeout: 20000 })
  await phone.m.assertVisible({ text: BOX_MEMBERS_ONLY })
  await phone.m.assertNotVisible({ text: NO_SHEET })
  await phone.m.assertNotVisible({ text: LOG_IN })
  await ctx.checkpoint(
    'signed-in-game-stats',
    {
      expect: [
        { text: REQUEST },
        { text: BOX_MEMBERS_ONLY },
        { text: NO_SHEET, absent: true },
        { text: LOG_IN, absent: true }
      ]
    },
    phone.m
  )
}

/**
 * Signed in, the follower requests membership from the team's Stats tab,
 * inline, with no warning sheet. The request waits for an administrator,
 * and the game's video stays locked to him.
 */
async function requestFromStats(ctx: HarnessContext): Promise<void> {
  const { accounts, ids } = await guardiansWorld(ctx)
  const follower = accounts.follower
  const phone = await member(ctx, 'follower')
  await phone.open(teamStats(ids.teamA))
  await phone.m.assertVisible({ text: REQUEST, timeout: 20000 })
  await ctx.checkpoint(
    'signed-in-team-stats',
    { expect: [{ text: REQUEST }, { text: NO_SHEET, absent: true }] },
    phone.m
  )
  const ask = async (): Promise<void> => {
    await phone.pressAndWatch(REQUEST, 'Send request')
    await phone.m.assertNotVisible({ text: NO_SHEET })
    await phone.pressAndWatch('Send request', 'Membership request sent')
  }
  if (safari(ctx)) await ask()
  else await recordScreen(phone.m, ctx.runDir, 'membership-team-stats', ask)
  const asFollower = await getAs(ctx, follower)
  await ctx.checkpoint(
    'stats-request-sent',
    {
      expect: [
        { text: 'Membership request sent' },
        { text: NO_SHEET, absent: true }
      ],
      readBack: async () => {
        // The sheet says sent once the server answered; the row is read
        // until it shows, and a miss names every request he has.
        const requests = async (): Promise<Array<Record<string, unknown>>> =>
          await sqlRows(
            ctx,
            'SELECT kind, status FROM group_requests WHERE sender_id = $1',
            [follower.userId]
          )
        const until = Date.now() + 15000
        let rows = await requests()
        while (
          !rows.some(row => row.kind === 'membership') &&
          Date.now() < until
        ) {
          await new Promise(resolve => setTimeout(resolve, 500))
          rows = await requests()
        }
        expect(
          rows.filter(row => row.kind === 'membership').map(row => row.status),
          `the follower's requests: ${JSON.stringify(rows)}`
        ).deep.equals(['pending'])
        expect(await asFollower(`/videos/${ids.video1}/playback`)).equals(403)
      }
    },
    phone.m
  )
}

export default defineHarness({
  id: 'people/membership/stats-gate',
  title:
    'Team and game stats ask a guest to log in inline, return there after login, and let a non-member request membership',
  kind: 'e2e',
  covers: [
    'src/app/screens/MembershipAccess.tsx',
    'src/app/components/Button.tsx',
    'src/app/components/ChangeFade.tsx',
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/LoginScreen.tsx',
    'src/app/screens/SignInLinkScreen.tsx',
    'src/app/navigation/routes.ts',
    'src/server/routes/auth.ts',
    'src/server/auth/emailCodes.ts',
    'src/server/groups/requests.ts',
    'src/server/routes/media.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'browser', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'web-chromium': { devices: [] }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  scenarios: {
    'guest-inline-login': guestInlineLogin,
    'login-returns': loginReturns,
    'request-from-stats': requestFromStats
  }
})
