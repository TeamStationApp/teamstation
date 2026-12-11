import { expect } from 'chai'
import { writeFileSync } from 'fs'
import { join } from 'path'

import { retryWhileBusy } from '../../../core/busyRetry'
import { launchAppFresh, onCloudPhone } from '../../../core/cloudPhone'
import type { FixtureAccount } from '../../../core/fixtures'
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
import { nodePasswordKdf } from '../../../rigs/passwordKdfStub'
import {
  pinUnderHeader,
  tapAboveTabBar
} from '../../../rigs/platform/existingPlayerNative'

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

/** Whether the screen's tree has a node reading `text`. */
async function onScreen(m: any, text: string): Promise<boolean> {
  const has = (node: any): boolean =>
    node != null &&
    (node.text === text ||
      node.accessibilityText === text ||
      (node.children ?? []).some(has))
  return has(await m.hierarchy())
}

/**
 * Clears a field by its label, types `value`, and puts the keyboard away. A
 * field holding text shows "Clear <label>", which empties it: on the Galaxy
 * S23 `eraseText` left "Example8" in both fields and "abc" went on after it
 * (11 bullets, "✓ At least 8 characters"), so the field's own Clear is
 * used, and `eraseText` only where there is none.
 */
async function fill(m: any, label: string, value: string): Promise<void> {
  await focusField(m, label)
  if (await onScreen(m, `Clear ${label}`)) {
    await m.tapOn({ text: `Clear ${label}` })
    await focusField(m, label)
  } else {
    await m.eraseText({ characters: 100 })
  }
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
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`,
    passwordKdf: nodePasswordKdf
  })
  const session = await retryWhileBusy(
    'signing in with the password set on the phone',
    async () => await client.signInWithPassword(player.email, password)
  )
  expect(session.user.id).equals(player.userId)
}

/** How much of preparing.mp4 is read for the preparing line, and how densely. */
const PREPARING_SECONDS = 6
const PREPARING_FPS = 60

/** Puts `value` in a field by pasting it, which needs the device's clipboard. */
async function paste(m: any, label: string, value: string): Promise<void> {
  await focusField(m, label)
  await m.eraseText({ characters: 100 })
  try {
    await m.setClipboard({ text: value })
  } catch (error) {
    // maestro-d sets a physical iPhone's clipboard only through a helper app (L27).
    if (/helper app|not supported via WDA/.test(String(error)))
      throw new BlockedError(
        "lane 0: L27 (maestro-d can't set a physical iPhone's clipboard yet)"
      )
    throw error
  }
  await m.pasteText()
  await m.hideKeyboard()
}

/**
 * Sets a non-ASCII `password` on the phone (its requirements checked in the
 * phone's own JavaScript runtime), then signs in with it from this process,
 * hashing as Node does: the phone's native hash and Node's agree.
 */
async function unicodeRow(
  ctx: HarnessContext,
  password: string,
  how: 'typed' | 'pasted'
): Promise<void> {
  const { m, player } = await openPasswordForm(ctx)
  const enter = how === 'typed' ? fill : paste
  await enter(m, 'New password', password)
  await enter(m, 'Confirm new password', password)
  // With 17 or more characters (the NFC form's, as the app counts them) the
  // letter and number rules read as waived, not complete: the emoji row's.
  const { newPasswordRequirements } =
    await import('../../../../src/common/passwordProtocol')
  const rule = newPasswordRequirements(password).long
    ? 'Not required with 17 or more characters'
    : 'Complete'
  await ctx.checkpoint('unicode-requirements', {
    expect: [
      { text: 'At least 8 characters: Complete' },
      { text: `An uppercase letter: ${rule}` },
      { text: `A lowercase letter: ${rule}` },
      { text: `A number: ${rule}` },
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
    // An accented password, typed: an iOS secure field takes the accent
    // (composed as it is typed) but not an emoji, which has no key there.
    'unicode-password': async ctx => {
      await unicodeRow(ctx, 'Argon2 parity: \u00e9', 'typed')
    },
    // The old benchmark's vector, emoji included, pasted: the only way an
    // emoji reaches a secure field.
    'unicode-password-pasted': async ctx => {
      await unicodeRow(ctx, 'Argon2 parity: \u00e9\u{1F600}', 'pasted')
    },
    // A decomposed password (é as e U+0301), pasted, as one copied from
    // somewhere that keeps the decomposed form: the phone saves its NFC form,
    // which signs in from Node however the password is typed.
    'unicode-password-pasted-decomposed': async ctx => {
      await unicodeRow(ctx, 'Argon2 parity: e\u0301', 'pasted')
    },
    'preparing-while-typing': async ctx => {
      // The form calibrates the device's costs as it opens (local work, no
      // request): the line shows until that ends, four frames (about 67 ms)
      // on an iPhone 15, far less than one read of the screen. So the screen
      // is recorded from before the tap on "Set password" through the first
      // keys in "New password", and the line is read from every frame of the
      // recording's first PREPARING_SECONDS.
      const { m } = await openPasswordForm(ctx, { open: false })
      // The line sits under "Confirm new password": with "Set password" low
      // on the screen the form opens under the floating tab bar and the line
      // is never on screen to record. Pinned under the header, the form
      // opens above the bar.
      await pinUnderHeader(m, 'Set password', { header: ['Account'] })
      const recording = await recordScreen(
        m,
        ctx.runDir,
        'preparing',
        async () => {
          // Android's recorder gives its first frame about a second in: a tap
          // at once opened the form, and its line went, before it.
          await new Promise(resolve => setTimeout(resolve, 1500))
          await m.tapOn({ text: 'Set password' })
          await focusField(m, 'New password')
          await m.inputText({ text: 'Exam' })
        }
      )
      const frames = framesText(
        recording.file,
        join(ctx.runDir, 'scratch'),
        0,
        PREPARING_SECONDS,
        PREPARING_FPS
      )
      const seen = frames.find(frame =>
        frame.lines.some(line => line.includes('Preparing password security'))
      )
      if (seen == null)
        throw new Error(
          `No frame of the first ${PREPARING_SECONDS} s of preparing.mp4 (${frames.length} read, ${PREPARING_FPS} a second) shows "Preparing password security"`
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
