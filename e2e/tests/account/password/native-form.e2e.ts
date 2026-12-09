import { expect } from 'chai'
import { writeFileSync } from 'fs'
import { join } from 'path'

import { retryWhileBusy } from '../../../core/busyRetry'
import { launchAppFresh, onCloudPhone } from '../../../core/cloudPhone'
import type { FixtureAccount } from '../../../core/fixtures'
import { masonCommand } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'
import { framesText, recordScreen } from '../../../core/video'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { tapAboveTabBar } from '../../../rigs/platform/existingPlayerNative'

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

/**
 * Taps the field reading `label` once it is in the tree and clear of the
 * floating tab bar: a tap on a field under the bar opened the Schedule tab
 * instead, or landed under the system bar (the Android phones, triage 1–4).
 */
async function focusField(m: any, label: string): Promise<void> {
  await m.scrollUntilVisible({ element: { text: label }, direction: 'DOWN' })
  await tapAboveTabBar(m, label)
}

/** Clears a field by its label, types `value`, and puts the keyboard away. */
async function fill(m: any, label: string, value: string): Promise<void> {
  await focusField(m, label)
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
 * (as the benchmark's was), on Account with its password form open; with
 * `open: false`, on Account with "Set password" in view, not yet tapped.
 */
async function openPasswordForm(
  ctx: HarnessContext,
  { open = true }: { open?: boolean } = {}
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
  if (open) await m.tapOn({ text: 'Set password' })
  return { m, player }
}

/** Signs in from this process with `password`, hashing as Node does. */
async function signsInWith(
  ctx: HarnessContext,
  player: FixtureAccount,
  password: string
): Promise<void> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { legacyPasswordBytes, passwordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { nativeArgon } = await import('../../../../src/server/auth/passwords')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`,
    passwordKdf: async (value, parameters, options) =>
      await nativeArgon(
        options?.asGiven === true
          ? legacyPasswordBytes(value)
          : passwordBytes(value),
        parameters
      )
  })
  const session = await retryWhileBusy(
    'signing in with the password set on the phone',
    async () => await client.signInWithPassword(player.email, password)
  )
  expect(session.user.id).equals(player.userId)
}

/**
 * Puts `value` in a field by pasting it: Mason writes the device's clipboard
 * with the value's exact bytes (on an iPhone since 2.2.0, through
 * WebDriverAgent's pasteboard) and pastes it through the field's edit menu.
 * A Mason that cannot write an iPhone's clipboard (one before 2.2.0 asked
 * for a helper app, or WebDriverAgent refused) Blocks the row on
 * `iphone-clipboard`.
 */
async function paste(m: any, label: string, value: string): Promise<void> {
  await focusField(m, label)
  await m.eraseText({ characters: 100 })
  await masonCommand(
    'iphone-clipboard',
    { commands: ['setClipboard'], also: [/helper app|not supported via WDA/] },
    () => m.setClipboard({ text: value })
  )
  await m.pasteText()
  await m.hideKeyboard()
}

/** What the form says of the uppercase, lowercase and number rows. */
type Composition = 'Complete' | 'Not required with 17 or more characters'

/**
 * Sets a non-ASCII `password` on the phone (its requirements checked in the
 * phone's own JavaScript runtime), then signs in with it from this process,
 * hashing as Node does: the phone's native hash and Node's agree. The
 * uppercase, lowercase and number rows read `composition`: Complete below 17
 * characters, waived from 17 on.
 */
async function unicodeRow(
  ctx: HarnessContext,
  password: string,
  how: 'typed' | 'pasted',
  composition: Composition = 'Complete'
): Promise<void> {
  const { m, player } = await openPasswordForm(ctx)
  const enter = how === 'typed' ? fill : paste
  await enter(m, 'New password', password)
  await enter(m, 'Confirm new password', password)
  await ctx.checkpoint('unicode-requirements', {
    expect: [
      { text: 'At least 8 characters: Complete' },
      { text: `An uppercase letter: ${composition}` },
      { text: `A lowercase letter: ${composition}` },
      { text: `A number: ${composition}` },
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
      await signsInWith(ctx, player, password)
    }
  })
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
    'src/app/platform/passwordKdfNative.ts',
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
  faults: ['app-crash'],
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
    // An accented password, typed: an iOS secure field takes the accent
    // (composed as it is typed) but not an emoji, which has no key there.
    'unicode-password': async ctx => {
      await unicodeRow(ctx, 'Argon2 parity: \u00e9', 'typed')
    },
    // The old benchmark's vector, emoji included, pasted: the only way an
    // emoji reaches a secure field. It is 17 characters, so the form waives
    // the uppercase, lowercase and number rows.
    'unicode-password-pasted': async ctx => {
      await unicodeRow(
        ctx,
        'Argon2 parity: \u00e9\u{1F600}',
        'pasted',
        'Not required with 17 or more characters'
      )
    },
    // A decomposed password (é as e U+0301), pasted, as one copied from
    // somewhere that keeps the decomposed form: the phone saves its NFC form,
    // which signs in from Node however the password is typed.
    'unicode-password-pasted-decomposed': async ctx => {
      await unicodeRow(ctx, 'Argon2 parity: e\u0301', 'pasted')
    },
    'preparing-while-typing': async ctx => {
      // The form calibrates the device's costs as it opens (local work, no
      // request): the line shows until that ends, a few seconds on a phone,
      // which can be less than one read of the screen. So the screen is
      // recorded from the tap on "Set password" through the first keys in
      // "New password", and the line is read from the recording's frames.
      const { m } = await openPasswordForm(ctx, { open: false })
      const recording = await recordScreen(
        m,
        ctx.runDir,
        'preparing',
        async () => {
          await m.tapOn({ text: 'Set password' })
          await focusField(m, 'New password')
          await m.inputText({ text: 'Exam' })
        }
      )
      const frames = framesText(
        recording.file,
        join(ctx.runDir, 'scratch'),
        0,
        10
      )
      const seen = frames.find(frame =>
        frame.lines.some(line => line.includes('Preparing password security'))
      )
      if (seen == null)
        throw new Error(
          `No frame of the first 10 s of preparing.mp4 (${frames.length} read, 4 a second) shows "Preparing password security"`
        )
      const said = `"Preparing password security" read at ${seen.atSec.toFixed(2)} s of preparing.mp4`
      writeFileSync(ctx.artifact('preparing.txt'), `${said}\n`)
      console.log(said)
      await ctx.checkpoint('preparing', {
        expect: [{ text: 'New password' }, { text: 'Confirm new password' }]
      })
    },
    'failed-preparation': async () => {
      throw new BlockedError(
        "needs a way to make the release app's password preparation fail (the benchmark app's 'Show failed password form' stood in for it): the app has no such hook, so 'Retry password preparation' cannot be reached"
      )
    }
  }
})
