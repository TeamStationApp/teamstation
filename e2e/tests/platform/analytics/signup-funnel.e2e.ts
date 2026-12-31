import { expect } from 'chai'

import { signedOutUnlessAs } from '../../../core/accountSession'
import { onCloudAndroid } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { keyboardShowing } from '../../../core/keyboard'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { EMAIL_FIELD } from '../../../core/signIn'
import {
  appBug,
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'
import { typeInto, typeIntoField } from '../../../core/typeInto'
import { lowestButton, type TreeNode } from '../../../rigs/app/lowestButton'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  analyticsRowsWhen,
  readerToken
} from '../../../rigs/platform/analyticsQuery'
import {
  type AnalyticsRow,
  eventsQuery,
  hasEventBy,
  leakedValues,
  missingEvents,
  PHONE_APP,
  PHONE_FUNNEL_EVENTS,
  rowsOf,
  signedOutBetween,
  WEB_APP,
  WEB_FUNNEL_EVENTS
} from '../../../rigs/platform/analyticsRows'

/**
 * The product funnel reaches the admin analytics with the right actors and
 * none of what was typed: a new person signs up with an e-mailed code,
 * names themself and takes their initials, searches for a team and follows
 * it (on the web also joins another through its invite link, after the
 * administrator made an event), signs out, and a second account signs in.
 * The stored rows hold every funnel event, the account's creation and
 * onboarding by the new account, the second sign-in by the second account,
 * and no address, code, password, invite code or name typed.
 *
 * Device Farm: this file and what it imports outside `e2e/core` name no
 * step a cloud phone lacks.
 */

/** The new account's name, as the person types it. */
const SIGNUP_NAME = 'Shohei Ohtani'
const DESKTOP = { width: 1280, height: 800 }
const SEARCH_FIELD = 'Search leagues, divisions, teams and people'

/** Whether `text` (a maestro-d regex) is on screen within `timeout`. */
async function shows(m: any, text: string, timeout: number): Promise<boolean> {
  return await m.assertVisible({ text, timeout }).then(
    () => true,
    () => false
  )
}

/** Taps `text` when it is on screen within `timeout`; a screen without it is fine. */
async function tapIfShown(m: any, text: string, timeout = 3000): Promise<void> {
  if (await shows(m, text, timeout)) await m.tapOn({ text })
}

/**
 * Sends a form by its button `label`, unless the screen that follows,
 * `next`, is already up (a phone's Return can send it). The tap names the
 * label as plain text: a browser then looks among its buttons first, where
 * the regex `^Sign in$` would find the page header's own "Sign in" title
 * and tap that instead (`e2e/core/signIn.ts` does the same). On Android the
 * keyboard the field raised stays over the button, whose node the tree
 * still lists, so the tap lands on the keyboard and sends nothing: a
 * keyboard that is up is hidden first (only one that is up: with none,
 * Android's hide is Back, which leaves the screen), as `signIn.ts` does. A
 * cloud Android phone's hide leaves the app (`onCloudAndroid`), so there the
 * keyboard's action key sends the field instead.
 * `byButton` taps the lowest button so labelled by its point, for a label
 * the screen also gives a title. An iPhone with iOS 27 can take that tap
 * with the number pad up and send nothing (seen once: the code typed, the
 * button's centre tapped, the screen unchanged), so when `next` is still
 * not up the keyboard's own Go is pressed, which submits the field.
 */
async function send(
  m: any,
  label: string,
  next: string,
  android: boolean,
  byButton = false
): Promise<void> {
  if (await shows(m, next, 2000)) return
  if (android && (await onCloudAndroid(m))) {
    await m.pressKey({ key: 'Enter' }).catch(() => undefined)
    if (await shows(m, next, 2000)) return
  } else if (
    android &&
    typeof m.hideKeyboard === 'function' &&
    (await keyboardShowing(m)) === true
  ) {
    await m.hideKeyboard()
    if (await shows(m, next, 2000)) return
  }
  if (!(await shows(m, `^${label}$`, 3000))) return
  const point = byButton
    ? lowestButton((await m.hierarchy()) as TreeNode, label)
    : undefined
  await m.tapOn(point == null ? { text: label } : { point })
  if (
    byButton &&
    !(await shows(m, next, 5000)) &&
    (await shows(m, '^Go$', 1000))
  )
    await m.tapOn({ text: '^Go$' })
}

/** The stack's control routes, or blocked: the checks read its database. */
function control(ctx: HarnessContext): StackControl {
  const found = ctx.stack.control
  if (found == null) throw new BlockedError('this stack has no control routes')
  return found
}

/** The account an address signed up as, read from the stack's database. */
async function accountOf(ctx: HarnessContext, email: string): Promise<string> {
  const { rows } = await control(ctx).sql(
    'select user_id from user_emails where lower(email) = lower($1)',
    [email]
  )
  expect(rows, `the account of ${email}`).length(1)
  return String(rows[0].user_id)
}

/**
 * Signs a new person up on the form in front of `m`: the address, the
 * e-mailed code, their name and their initials. Answers the address and
 * the code, which no stored row may hold.
 */
async function signUp(
  ctx: HarnessContext,
  m: any,
  nonce: string
): Promise<{ email: string; code: string; from: string; to: string }> {
  const from = new Date(Date.now() - 2000).toISOString()
  // An address of this world's alone: one an earlier run signed up on the
  // same stack would sign in to that account, with no onboarding.
  const email = ctx.address(`signup-${nonce}`)
  const android = ctx.surface === 'android-app'
  await m.assertVisible({ text: 'E-mail address', timeout: 30_000 })
  await typeIntoField(m, EMAIL_FIELD, email)
  const asked = Date.now()
  await send(m, 'Send me a sign-in code', '^Sign-in code$', android)
  await m.assertVisible({ text: '^Sign-in code$', timeout: 15_000 })
  const mail = await ctx.mail(email, 'TeamStation', { since: asked - 5000 })
  const code = /\b(\d{6})\b/.exec(mail.subject)?.[1] ?? ''
  expect(code, 'the e-mailed sign-in code').matches(/^\d{6}$/)
  await typeInto(m, 'Sign-in code', code)
  // The screen's header is titled "Sign in" too: on the iPhone the form's
  // own button is tapped where the tree draws it (lowestButton).
  await send(m, 'Sign in', 'What is your name?', android, !android)
  await m.assertVisible({ text: 'What is your name?', timeout: 15_000 })
  await typeInto(m, 'Name', SIGNUP_NAME)
  await send(m, 'Continue', 'Choose your photo', android)
  await m.assertVisible({ text: 'Choose your photo', timeout: 15_000 })
  await m.tapOn({ text: 'Use my initials' })
  await ctx.checkpoint('signed-up', {
    expect: [
      { text: `^Account, ${SIGNUP_NAME}.*`, timeout: 15_000 },
      { text: 'What is your name?', absent: true }
    ]
  })
  return { email, code, from, to: new Date().toISOString() }
}

/** Finds the join team on Search and follows it from its row. */
async function searchAndFollow(m: any, name: string): Promise<void> {
  await typeInto(m, SEARCH_FIELD, name)
  await m.assertVisible({ text: `Open ${name}`, timeout: 15_000 })
  await m.tapOn({ text: `Follow ${name}` })
  await m.assertVisible({ text: `Unfollow ${name}`, timeout: 15_000 })
}

/**
 * Waits until the stack's analytics rows hold `newAccount`'s
 * `search_submitted`. The Search tab counts a search after a 250 ms settle
 * and the client sends its events every 5 s, so leaving the tab (a full
 * page load on the web, a sign-out on a phone) right after the search can
 * lose it.
 */
async function searchCounted(
  ctx: HarnessContext,
  options: { token: string; since: string; app: string; newAccount: string }
): Promise<void> {
  await analyticsRowsWhen(
    ctx.stack.origin,
    options.token,
    eventsQuery({ since: options.since, app: options.app }),
    rows => {
      expect(
        hasEventBy(rows, 'search_submitted', options.newAccount),
        'the search counted'
      ).equals(true)
    },
    30_000
  )
}

/**
 * The stored funnel, checked: every event, the actors, and no private
 * value. `admin` is the web's event maker, signed out before the signup.
 */
async function expectFunnel(
  ctx: HarnessContext,
  options: {
    world: FixtureManifest
    token: string
    since: string
    app: string
    events: readonly string[]
    newAccount: string
    /** The sign-up's own minutes, which hold its signed-out rows. */
    signUp: { from: string; to: string }
    privateValues: string[]
  }
): Promise<void> {
  const { world } = options
  const admin = world.accounts.admin
  const second = world.accounts.second
  const people = [options.newAccount, second.userId, admin.userId]
  let rows: AnalyticsRow[] = []
  await analyticsRowsWhen(
    ctx.stack.origin,
    options.token,
    eventsQuery({ since: options.since, app: options.app }),
    all => {
      rows = [
        ...signedOutBetween(
          all,
          ['signup_started', 'signup_step_completed'],
          options.signUp.from,
          options.signUp.to
        ),
        ...rowsOf(all, people)
      ]
      const missing = missingEvents(rows, options.events)
      expect(missing, `events missing: ${missing.join(', ')}`).deep.equals([])
      // Each person's own: the new account signs in too, and the second
      // one's sign-in is stored some seconds after it.
      for (const [event, by, who] of [
        ['account_created', options.newAccount, 'the new account'],
        ['onboarding_completed', options.newAccount, 'the new account'],
        ['login_succeeded', second.userId, 'the second account']
      ] as const)
        expect(hasEventBy(rows, event, by), `${event} by ${who}`).equals(true)
    },
    90_000
  )
  expect(
    leakedValues(rows, [
      ...options.privateValues,
      second.email,
      second.password,
      SIGNUP_NAME
    ]),
    'private values stored'
  ).deep.equals([])
}

async function onWeb(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('observability-funnel')
  // A stack that cannot answer the query is blocked before the funnel runs.
  const token = await readerToken(ctx.stack.origin, world.accounts.admin)
  const since = new Date(Date.now() - 5000).toISOString()
  const web = await ctx.browser(DESKTOP)
  const { m } = web
  await m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn('admin')

  // The administrator makes a practice on the creator team, then signs out.
  await m.openLink({
    link: `${ctx.stack.origin}/groups/team/${world.ids.creatorTeam}/create-game`
  })
  await m.tapOn({ text: '^Practice$', timeout: 15_000 })
  // Plain text, so the form's button is found and not a title of the same words.
  await m.tapOn({ text: 'Create event' })
  await eventually(async () => {
    const { rows } = await control(ctx).sql(
      'select count(*)::int as made from team_events where team_id = $1',
      [world.ids.creatorTeam]
    )
    expect(rows[0].made, 'the practice made').equals(1)
  }, 15_000)
  await m.openLink({ link: `${ctx.stack.origin}/account` })
  await signedOutUnlessAs(m, undefined)

  const { email, code, ...minutes } = await signUp(ctx, m, world.nonce)
  const newAccount = await accountOf(ctx, email)

  await m.openLink({ link: `${ctx.stack.origin}/discover` })
  await searchAndFollow(m, world.ids.joinTeamName)
  await searchCounted(ctx, { token, since, app: WEB_APP, newAccount })

  // The join team's invite link: asked, accepted, and the team looked at.
  await m.openLink({ link: `${ctx.stack.origin}/i/${world.ids.joinCode}` })
  await m.tapOn({ text: '^Accept the invitation$', timeout: 15_000 })
  await m.tapOn({ text: '^Have a look$', timeout: 15_000 })
  await ctx.checkpoint('joined', {
    expect: [{ text: world.ids.joinTeamName, timeout: 15_000 }]
  })

  await m.openLink({ link: `${ctx.stack.origin}/account` })
  await signedOutUnlessAs(m, undefined)
  await ctx.signIn('second')
  await ctx.checkpoint('second-signed-in', {
    expect: [{ text: `^Account, ${world.accounts.second.displayName}.*` }],
    readBack: async () => {
      await expectFunnel(ctx, {
        world,
        token,
        since,
        app: WEB_APP,
        events: WEB_FUNNEL_EVENTS,
        newAccount,
        signUp: minutes,
        privateValues: [email, code, world.ids.joinCode]
      })
    }
  })
}

async function onPhone(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('observability-funnel')
  // A stack that cannot answer the query is blocked before the funnel runs.
  const token = await readerToken(ctx.stack.origin, world.accounts.admin)
  const since = new Date(Date.now() - 5000).toISOString()
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { appId })
  // The runner launched the app fresh on the stack; anyone still signed in goes.
  await signedOutUnlessAs(m, undefined)

  const { email, code, ...minutes } = await signUp(ctx, m, world.nonce)
  const newAccount = await accountOf(ctx, email)

  await openInApp(m, appId, appLink('discover'))
  await searchAndFollow(m, world.ids.joinTeamName)
  await searchCounted(ctx, { token, since, app: PHONE_APP, newAccount })
  if (ctx.surface === 'android-app') await m.pressKey({ key: 'BACK' })
  else await tapIfShown(m, '^Back$')

  await signedOutUnlessAs(m, undefined)
  await ctx.signIn('second')
  await ctx.checkpoint('second-signed-in', {
    expect: [{ text: `^Account, ${world.accounts.second.displayName}.*` }],
    readBack: async () => {
      await expectFunnel(ctx, {
        world,
        token,
        since,
        app: PHONE_APP,
        events: PHONE_FUNNEL_EVENTS,
        newAccount,
        signUp: minutes,
        privateValues: [email, code]
      })
    }
  })
}

export default defineHarness({
  id: 'platform/analytics/signup-funnel',
  title:
    'Signup, onboarding, search, follow, join, sign-out and sign-in reach the analytics with the right actors and no typed values',
  kind: 'e2e',
  covers: [
    'src/app/observability/AnalyticsContext.tsx',
    'src/app/observability/lifecycle.ts',
    'src/app/screens/LoginScreen.tsx',
    'src/app/screens/OnboardingScreen.tsx',
    'src/app/screens/SearchScreen.tsx',
    'src/app/screens/JoinScreen.tsx',
    'src/server/observability/analytics.ts',
    'src/server/observability/query.ts',
    'src/common/observability/contract.ts'
  ],
  stack: 'isolated',
  fixtures: ['observability-funnel'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: ['mail-capture'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  // Switched off on the web for app bug #607; delete the entry to run it there again.
  disabled: {
    'signup-funnel': {
      ...appBug(
        607,
        'following a team on the web records no follow_changed event: the follow is never stored'
      ),
      surfaces: ['web-chromium']
    }
  },
  scenarios: {
    'signup-funnel': async ctx => {
      if (ctx.surface === 'web-chromium') await onWeb(ctx)
      else await onPhone(ctx)
    }
  }
})
