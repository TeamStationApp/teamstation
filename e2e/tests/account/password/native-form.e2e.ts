import { expect } from 'chai'

import { retryWhileBusy } from '../../../core/busyRetry'
import type { FixtureAccount } from '../../../core/fixtures'
import { masonCommand } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  fill,
  focusField,
  openPasswordForm,
  PASSWORD_FORM_DEVICES
} from '../../../rigs/app/passwordForm'
import { nodePasswordKdf } from '../../../rigs/passwordKdfStub'

/**
 * The password form on Account in the TeamStation app on iOS and Android
 * (the old `src/app/passwordForm.e2e.ts` and `src/app/passwordNative.e2e.ts`,
 * which drove a password benchmark app, with no build recipe, on a pinned
 * simulator). Here it is the app's real form, on the caller's
 * build, against the stack: its requirements and match line as a password
 * is typed, the 17-character waiver, and a password set on the phone that a
 * sign-in from this process, hashing with Node's Argon2id, then accepts.
 * That sign-in is the old parity check: the phone's native hash and this
 * machine's agree, through the real API and database. The form's preparing
 * line, read from a screen recording, is account/password/native-preparing's,
 * so these rows, which record nothing, keep cloud phones.
 */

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
  surfaces: PASSWORD_FORM_DEVICES,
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
    'failed-preparation': async () => {
      throw new BlockedError(
        "needs a way to make the release app's password preparation fail (the benchmark app's 'Show failed password form' stood in for it): the app has no such hook, so 'Retry password preparation' cannot be reached"
      )
    }
  }
})
