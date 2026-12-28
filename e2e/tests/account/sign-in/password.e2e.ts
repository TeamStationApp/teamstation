import { expect } from 'chai'

import { VECTOR_PARAMETERS } from '../../../../src/common/passwordVectors'
import { launchAppFresh } from '../../../core/cloudPhone'
import { type FixtureAccount, signInWithPassword } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { pointAtStack } from '../../../rigs/app/pointAtStack'

/**
 * Puts the surface's sign-in form on screen, and returns once a scenario can
 * use it. The app is the caller's build, launched fresh and pointed back at
 * the stack, since clearing its state forgets the stack.
 */
async function openSignIn(ctx: HarnessContext): Promise<void> {
  if (ctx.surface === 'web-chromium') {
    const { m } = await ctx.browser({ width: 1280, height: 800 })
    await m.openLink({ link: `${ctx.stack.origin}/sign-in` })
    return
  }
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('user', { appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
}

const GOOGLE = 'Continue with Google'

/** An accented password, composed (é is U+00E9) and decomposed (e U+0301). */
const COMPOSED = 'Accent parity 9 \u00e9'
const DECOMPOSED = 'Accent parity 9 e\u0301'

/**
 * Gives `account` the record a client saved before passwords were
 * normalized, from the decomposed form's code points as typed, as the web
 * could on a keyboard that sends a combining accent.
 */
async function seedDecomposedRecord(
  ctx: HarnessContext,
  account: FixtureAccount
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to seed a password record with'
    )
  const { legacyPasswordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { createPasswordRecord, nativeArgon } =
    await import('../../../../src/server/auth/passwords')
  const legacyHash = await nativeArgon(
    legacyPasswordBytes(DECOMPOSED),
    VECTOR_PARAMETERS
  )
  await control.sql('UPDATE users SET password_hash = $1 WHERE id = $2', [
    await createPasswordRecord(legacyHash, VECTOR_PARAMETERS, {
      accountId: account.userId
    }),
    account.userId
  ])
}

/** Whether `account`'s record now holds the canonical (NFC) client hash. */
async function holdsCanonical(
  ctx: HarnessContext,
  account: FixtureAccount
): Promise<boolean> {
  const { passwordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { matchingClientHash, nativeArgon } =
    await import('../../../../src/server/auth/passwords')
  const { rows } = await ctx.stack.control!.sql(
    'SELECT password_hash FROM users WHERE id = $1',
    [account.userId]
  )
  const canonical = await nativeArgon(
    passwordBytes(COMPOSED),
    VECTOR_PARAMETERS
  )
  return (
    (await matchingClientHash([canonical], String(rows[0]?.password_hash)))
      .found === 0
  )
}

/** Signs `account` in with `typed` against a decomposed-era record. */
async function signsInAndUpgrades(
  ctx: HarnessContext,
  typed: string
): Promise<void> {
  const account = (await ctx.fixture('team-with-roster')).accounts.player
  await seedDecomposedRecord(ctx, account)
  await openSignIn(ctx)
  // The harness path: each field tapped and read back by its id, focus
  // confirmed, three tries, so a key the phone keyboard dropped costs a try
  // rather than the row.
  await signInOnAnySurface(ctx.lastDevice(), {
    email: account.email,
    password: typed,
    displayName: account.displayName
  })
  const first = account.displayName.split(' ')[0]
  await ctx.checkpoint('signed-in', {
    expect: [{ text: `Account, ${first}.*` }],
    readBack: async () => {
      expect(
        await holdsCanonical(ctx, account),
        'the record moved to the canonical hash'
      ).equals(true)
    }
  })
}

export default defineHarness({
  id: 'account/sign-in/password',
  title:
    'A person signs in with a password on each surface, and sees only their own team',
  kind: 'e2e',
  covers: [
    'src/server/routes/auth.ts',
    'src/server/auth/passwords.ts',
    'src/common/passwordProtocol.ts',
    'src/app/screens/LoginScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'user', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'user', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: ['google-sign-in'],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['missing-font'],
  manual: false,
  // No iOS keyboard sends a combining mark alone, and the Mason iOS driver
  // drops one: the decomposed password is typed on Android and the web only.
  scenarioOn: {
    'decomposed-record-decomposed-typed': ['android-app', 'web-chromium']
  },
  scenarios: {
    'baseline-account': async ctx => {
      // A plain account of its own: the roster world's player, seeded for
      // this scenario alone, as every scenario starts from its own world.
      await ctx.fixture('team-with-roster')
      await openSignIn(ctx)
      const account = await ctx.signIn('player')
      const first = account.displayName.split(' ')[0]
      await ctx.checkpoint('signed-in', {
        expect: [
          { text: `Account, ${first}.*` },
          { text: 'Use a password instead', absent: true }
        ]
      })
    },
    'wrong-password-refused': async ctx => {
      await openSignIn(ctx)
      const { email } = (await ctx.fixture('team-with-roster')).accounts.coach
      const refused = await signInWithPassword(ctx.lastDevice(), {
        email,
        password: 'not the password'
      }).then(
        () => false,
        () => true
      )
      expect(refused).equals(true)
      const web = ctx.surface === 'web-chromium'
      if (web) {
        // The whole form at rest: the way in with Google comes with the
        // server's answer, and the error line grows open.
        await ctx.lastDevice().assertVisible({ text: GOOGLE, timeout: 20000 })
        await ctx.lastDevice().waitForAnimationToEnd()
      }
      await ctx.checkpoint('still-signed-out', {
        expect: [
          { text: 'Wrong e-mail or password.*' },
          ...(web ? [{ text: GOOGLE }] : [])
        ],
        // The sign-in page's words are the same every run, so on the web its
        // golden is what a lost font is caught by; the fields hold the
        // world's e-mail, new each run.
        ...(web ? { golden: { mask: [{ css: 'input', every: true }] } } : {})
      })
    },
    // A record saved decomposed, before passwords were normalized, signs in
    // typed composed (as iOS composes an accent as it is typed) and typed
    // decomposed, and holds the canonical hash afterwards.
    'decomposed-record-composed-typed': async ctx => {
      await signsInAndUpgrades(ctx, COMPOSED)
    },
    'decomposed-record-decomposed-typed': async ctx => {
      await signsInAndUpgrades(ctx, DECOMPOSED)
    },
    'own-team-only': async ctx => {
      const other = await ctx.fixture('team-with-roster')
      const mine = await ctx.fixture('team-with-roster')
      await openSignIn(ctx)
      await ctx.signIn('coach')
      const teamName = (nonce: string): string => `Sox ${nonce}`
      await ctx.checkpoint('team-listed', {
        expect: [
          { text: teamName(mine.nonce), timeout: 20000 },
          { text: teamName(other.nonce), absent: true }
        ]
      })
    }
  }
})
