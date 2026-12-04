import { expect } from 'chai'

import { retryWhileBusy } from '../../../core/busyRetry'
import { launchAppFresh, onCloudPhone } from '../../../core/cloudPhone'
import type { FixtureAccount } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'

/**
 * The password form on Account in the TeamStation app on iOS and Android
 * (the old `src/app/passwordForm.e2e.ts` and `src/app/passwordNative.e2e.ts`,
 * which drove a password benchmark app, with no build recipe, on a pinned
 * simulator). Here it is the app's real form, on the caller's
 * build, against the stack: its requirements and match line as a password
 * is typed, the 17-character waiver, its preparing line, and a password set
 * on the phone that a sign-in from this process, hashing with Node's
 * Argon2id, then accepts. That sign-in is the old parity check: the phone's
 * native hash and this machine's agree, through the real API and database.
 */

/**
 * The cloud Android phones this run attached. On one, Appium's hideKeyboard
 * sends the app behind the launcher (Device Farm Pixels), so the keyboard is
 * put away by dragging the page, which Screen's keyboardDismissMode="on-drag"
 * answers.
 */
const cloudAndroid = new WeakSet<object>()

/** Clears a field by its label, types `value`, and puts the keyboard away. */
async function fill(m: any, label: string, value: string): Promise<void> {
  await m.tapOn({ text: label })
  await m.eraseText({ characters: 100 })
  await m.inputText({ text: value })
  if (cloudAndroid.has(m)) {
    await m.swipe({ start: '50%,45%', end: '50%,35%', duration: 400 })
  } else {
    await m.hideKeyboard()
  }
}

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to clear the password with'
    )
  return control
}

/**
 * The app signed in as the world's player, an account with no password yet
 * (as the benchmark's was), on Account with its password form open.
 */
async function openPasswordForm(
  ctx: HarnessContext
): Promise<{ m: any; player: FixtureAccount }> {
  const control = controlOf(ctx)
  const world = await ctx.fixture('team-with-roster')
  const player = world.accounts.player
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('user', { appId })
  if (ctx.surface === 'android-app' && onCloudPhone(m)) cloudAndroid.add(m)
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('player')
  await control.sql('UPDATE users SET password_hash = NULL WHERE id = $1', [
    player.userId
  ])
  await openInApp(m, appId, appLink('account'))
  await m.scrollUntilVisible({
    element: { text: 'Set password' },
    direction: 'DOWN'
  })
  await m.tapOn({ text: 'Set password' })
  return { m, player }
}

/** Signs in from this process with `password`, hashing as Node does. */
async function signsInWith(
  ctx: HarnessContext,
  player: FixtureAccount,
  password: string
): Promise<void> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { passwordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../../../src/server/auth/passwords')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`,
    passwordKdf: async (value: string, parameters: any) =>
      await nativeArgon(passwordBytes(value), parameters)
  })
  const session = await retryWhileBusy(
    'signing in with the password set on the phone',
    async () => await client.signInWithPassword(player.email, password)
  )
  expect(session.user.id).equals(player.userId)
}

const DEVICES = {
  'ios-app': {
    devices: [
      { role: 'user', needs: ['ios-phone'], simulator: 'allowed' as const }
    ]
  },
  'android-app': {
    devices: [
      {
        role: 'user',
        needs: ['android-phone'],
        simulator: 'allowed' as const
      }
    ]
  }
}

export default defineHarness({
  id: 'account/password/native-form',
  title:
    "The app's password form checks a new password as it is typed, and saves one the server accepts",
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/components/NewPasswordFields.tsx',
    'src/app/platform/passwordKdf.native.ts',
    'src/common/passwordCalibration.ts',
    'src/common/passwordProtocol.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: DEVICES,
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'set-password': async ctx => {
      const { m, player } = await openPasswordForm(ctx)
      await fill(m, 'New password', 'Example8')
      await fill(m, 'Confirm new password', 'Example8')
      await m.scrollUntilVisible({
        element: { text: 'Save password' },
        direction: 'DOWN'
      })
      await ctx.checkpoint('eight-characters', {
        expect: [{ text: '✓ Passwords match' }, { text: 'A number: Complete' }]
      })
      await fill(m, 'New password', 'abc')
      await fill(m, 'Confirm new password', 'xyz')
      await ctx.checkpoint('incomplete', {
        expect: [
          { text: 'Passwords do not match' },
          { text: 'At least 8 characters: Required' }
        ]
      })
      await fill(m, 'New password', 'abcdefghijklmnopq')
      await fill(m, 'Confirm new password', 'abcdefghijklmnopq')
      await ctx.checkpoint('long-waives', {
        expect: [{ text: 'A number: Not required with 17 or more characters' }]
      })
      await m.tapOn({ text: 'Save password' })
      await ctx.checkpoint('saved', {
        expect: [{ text: 'Password saved', timeout: 30000 }],
        readBack: async () => {
          await signsInWith(ctx, player, 'abcdefghijklmnopq')
        }
      })
    },
    'unicode-password': async ctx => {
      // The old benchmark's vector: its requirements in the phone's own
      // JavaScript runtime, and its hash, native on the phone, matching Node's.
      const password = 'Argon2 parity: é😀'
      const { m, player } = await openPasswordForm(ctx)
      await fill(m, 'New password', password)
      await fill(m, 'Confirm new password', password)
      await ctx.checkpoint('unicode-requirements', {
        expect: [
          { text: 'At least 8 characters: Complete' },
          { text: 'An uppercase letter: Complete' },
          { text: 'A lowercase letter: Complete' },
          { text: 'A number: Complete' },
          { text: '✓ Passwords match' },
          { text: 'Use at most 1024 UTF-8 bytes.', absent: true }
        ]
      })
      await m.scrollUntilVisible({
        element: { text: 'Save password' },
        direction: 'DOWN'
      })
      await m.tapOn({ text: 'Save password' })
      await ctx.checkpoint('unicode-saved', {
        expect: [{ text: 'Password saved', timeout: 30000 }],
        readBack: async () => {
          try {
            await signsInWith(ctx, player, password)
          } catch (error) {
            // passwordBytes hashes code points as given, with no
            // normalization: a phone that typed é decomposed (NFD) saved
            // other bytes than the composed é (NFC) sent here.
            const decomposed = password.normalize('NFD')
            const signsInDecomposed = await signsInWith(ctx, player, decomposed)
              .then(() => true)
              .catch(() => false)
            if (signsInDecomposed)
              throw new Error(
                'the phone saved the password with é decomposed (NFD, U+0065 U+0301), not composed (NFC, U+00E9) as sent here: passwordBytes does not normalize, so the composed password cannot sign in'
              )
            throw error
          }
        }
      })
    },
    'preparing-while-typing': async ctx => {
      // The form calibrates the device's costs as it opens: the line shows
      // until that ends, a few seconds on a phone. A cloud phone's every read
      // is a round trip to AWS, which can outlast the line, so there a miss
      // is blocked with the round trip it measured.
      const { m } = await openPasswordForm(ctx)
      try {
        await ctx.checkpoint('preparing', {
          expect: [
            {
              text: 'Preparing password security… You can keep typing.',
              timeout: 3000
            }
          ]
        })
      } catch (error) {
        if (!onCloudPhone(m)) throw error
        const started = Date.now()
        await m.hierarchy()
        const seconds = ((Date.now() - started) / 1000).toFixed(1)
        throw new BlockedError(
          `physical phone only: the calibration line outlives no cloud read (one read of this phone's screen took ${seconds} s)`
        )
      }
    },
    'failed-preparation': async () => {
      throw new BlockedError(
        "needs a way to make the release app's password preparation fail (the benchmark app's 'Show failed password form' stood in for it): the app has no such hook, so 'Retry password preparation' cannot be reached"
      )
    }
  }
})
