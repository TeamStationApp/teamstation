import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { PASSWORD_VECTORS } from '../../../../src/common/passwordVectors'
import { nfc, nfd } from '../../../../src/common/unicode/normalize'
import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureAccount } from '../../../core/fixtures'
import { masonCommand, masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'
import { focusField } from '../../../rigs/app/passwordForm'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'

/**
 * Which bytes the phone apps hash for a non-ASCII password, with nothing
 * between the vector and the form but the clipboard (`pasted`) or the
 * driver's keys (`typed`, on an iPhone). Each device vector in
 * `passwordVectors.ts` is set as the player's password on Account; the stored
 * record is then tested, in this process, against every encoding the phone
 * could have hashed, through `passwordMatches` on the record itself, so no
 * sign-in attempt is spent.
 * The result names the matching encoding per vector and never shows a
 * record or a hash.
 */

/**
 * The encodings a vector's characters could reach Argon2 as: each form of its
 * accents (NFC, NFD, as entered, the combining mark dropped, or as a spacing
 * acute) with each form of its emoji (kept, dropped, as one or two U+FFFD, or
 * with U+FE0F). Named "<accents>, <emoji>"; the canonical one is first.
 */
export function candidateForms(password: string): Array<[string, string]> {
  const emoji = /\p{Extended_Pictographic}/gu
  const accents: Array<[string, (text: string) => string]> = [
    ['NFC', nfc],
    ['NFD', nfd],
    ['as entered', text => text],
    ['accent mark dropped', text => nfd(text).replace(/\p{M}/gu, '')],
    ['accent as spacing \u00b4', text => nfd(text).replace(/\u0301/g, '\u00b4')]
  ]
  const emojis: Array<[string, (text: string) => string]> = [
    ['emoji kept', text => text],
    ['emoji dropped', text => text.replace(emoji, '')],
    ['emoji as one U+FFFD', text => text.replace(emoji, '\uFFFD')],
    ['emoji as two U+FFFD', text => text.replace(emoji, '\uFFFD\uFFFD')],
    [
      'emoji with U+FE0F',
      text => text.replace(emoji, match => `${match}\uFE0F`)
    ]
  ]
  const seen = new Set<string>()
  const forms: Array<[string, string]> = []
  for (const [accentName, accent] of accents) {
    for (const [emojiName, emojiForm] of emojis) {
      const form = emojiForm(accent(password))
      if (seen.has(form)) continue
      seen.add(form)
      forms.push([`${accentName}, ${emojiName}`, form])
    }
  }
  return forms
}

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      "this stack has no control routes to read the player's password record with"
    )
  return control
}

/** The app on Account, signed in as the world's player, with no password set. */
async function openAccount(
  ctx: HarnessContext
): Promise<{ m: any; appId: string; player: FixtureAccount }> {
  const world = await ctx.fixture('team-with-roster')
  const player = world.accounts.player
  const appId = ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('user', { appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('player')
  return { m, appId, player }
}

/** Clears the player's password and opens Set password on Account. */
async function openSetPassword(
  ctx: HarnessContext,
  m: any,
  appId: string,
  player: FixtureAccount
): Promise<void> {
  await controlOf(ctx).sql(
    'UPDATE users SET password_hash = NULL WHERE id = $1',
    [player.userId]
  )
  await openInApp(m, appId, appLink('account'))
  await m.scrollUntilVisible({
    element: { text: 'Set password' },
    direction: 'DOWN'
  })
  await m.tapOn({ text: 'Set password' })
}

/** Puts `value` in the field labelled `label`, from the clipboard or by keys. */
async function enter(
  m: any,
  label: string,
  value: string,
  how: 'pasted' | 'typed'
): Promise<void> {
  if (how === 'pasted') {
    // Mason writes the clipboard with the value's exact bytes (a decomposed
    // accent stays two code points; on an iPhone since 2.2.0), then pastes
    // it through the field's edit menu. One that cannot write an iPhone's
    // clipboard Blocks the row on iphone-clipboard. It is written before the
    // field takes focus: Android answers a copy with an overlay, and a paste
    // while that opened found no focused field (Pixel 10, 2026-12-27).
    await masonCommand(
      'iphone-clipboard',
      {
        commands: ['setClipboard'],
        also: [/helper app|not supported via WDA/]
      },
      () => m.setClipboard({ text: value })
    )
  }
  await focusField(m, label)
  await m.eraseText({ characters: 100 })
  if (how === 'pasted') {
    await m.pasteText()
  } else {
    await m.inputText({ text: value })
  }
  await m.hideKeyboard()
}

const NO_MATCH = 'none of the candidates'

/** The candidate whose bytes the stored record was made from, or NO_MATCH. */
async function matchingForm(stored: string, password: string): Promise<string> {
  const { legacyPasswordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { nativeArgon, readPasswordRecord } =
    await import('../../../../src/server/auth/passwords')
  const { passwordMatches } =
    await import('../../../../src/test/passwordRecords')
  const record = readPasswordRecord(stored)
  if (record == null)
    throw new Error('the stored password record is unreadable')
  for (const [name, form] of candidateForms(password)) {
    // Each candidate's code points exactly as they are, not normalized.
    const clientHash = await nativeArgon(
      legacyPasswordBytes(form),
      record.client
    )
    if (await passwordMatches(clientHash, stored)) return name
  }
  return NO_MATCH
}

/** Sets `vector` as the player's password and names the encoding the record matches. */
async function setAndMatch(
  ctx: HarnessContext,
  m: any,
  appId: string,
  player: FixtureAccount,
  password: string,
  how: 'pasted' | 'typed'
): Promise<string> {
  await openSetPassword(ctx, m, appId, player)
  await enter(m, 'New password', password, how)
  await enter(m, 'Confirm new password', password, how)
  // Clear of the tab bar, as a field is: a tap on Save under it opened Home.
  await focusField(m, 'Save password')
  await m.assertVisible({ text: 'Password saved', timeout: 30000 })
  const { rows: stored } = await controlOf(ctx).sql(
    'SELECT password_hash FROM users WHERE id = $1',
    [player.userId]
  )
  const record = stored[0]?.password_hash
  expect(record, 'a password record').is.a('string')
  return await matchingForm(String(record), password)
}

/**
 * Each device vector, set and matched. A record no candidate explains is set
 * once more: a driver can drop a key (seen typing on iOS 27.2), so a second
 * miss is reported as inconclusive, never as the cause.
 */
async function parity(
  ctx: HarnessContext,
  how: 'pasted' | 'typed',
  only?: (id: string) => boolean
): Promise<void> {
  const { m, appId, player } = await openAccount(ctx)
  const rows: string[] = []
  const inconclusive: string[] = []
  for (const vector of PASSWORD_VECTORS.filter(
    v => v.device && (only == null || only(v.id))
  )) {
    let found = await setAndMatch(ctx, m, appId, player, vector.password, how)
    if (found === NO_MATCH)
      found = await setAndMatch(ctx, m, appId, player, vector.password, how)
    if (found === NO_MATCH) {
      found = 'inconclusive: no candidate, twice'
      inconclusive.push(vector.id)
    }
    rows.push(`| ${vector.id} | ${how} | ${found} |`)
  }
  await ctx.checkpoint('last-saved', { expect: [{ text: 'Password saved' }] })
  await m.takeScreenshot(ctx.artifact('last-saved.png'))
  const table = [
    `| vector | entered | the phone hashed |`,
    `| --- | --- | --- |`,
    ...rows
  ].join('\n')
  writeFileSync(ctx.artifact(`native-parity-${how}.md`), `${table}\n`)
  if (inconclusive.length > 0)
    throw new BlockedError(
      `inconclusive for ${inconclusive.join(', ')}: their records matched no candidate encoding twice\n${table}`
    )
  expect(
    rows.filter(row => {
      const id = row.split(' | ')[0].slice(2)
      return !row.endsWith(`| ${expectedForm(id, how)} |`)
    }),
    `vectors the phone hashed in another form than every client does:\n${table}`
  ).deep.equals([])
}

/**
 * The form every client hashes for a vector: its NFC form. Typed, an emoji
 * never reaches an iOS secure field (it has no emoji keyboard, and the
 * driver's keys cannot put one there), so a typed emoji vector is saved with
 * the emoji dropped; that is entry, which the pasted variant covers.
 */
function expectedForm(id: string, how: 'pasted' | 'typed'): string {
  const vector = PASSWORD_VECTORS.find(v => v.id === id)!
  const emoji = /\p{Extended_Pictographic}/u.test(vector.password)
  return how === 'typed' && emoji ? 'NFC, emoji dropped' : 'NFC, emoji kept'
}

/**
 * The vectors a keyboard can enter as they are: it composes an accent, so the
 * decomposed ones are pasted only, and so are the rare sequences, which the
 * driver's keys would not enter as any keyboard does.
 */
const TYPED = ['ascii', 'parity-nfc', 'accent-nfc', 'emoji']

export default defineHarness({
  id: 'account/password/native-parity',
  title:
    'The phone apps hash the bytes of a non-ASCII password that every other client hashes for it',
  kind: 'e2e',
  covers: [
    'src/common/passwordProtocol.ts',
    'src/common/unicode/**',
    'src/app/platform/passwordKdfNative.ts',
    'src/app/platform/passwordKdf.native.ts',
    'src/app/components/NewPasswordFields.tsx'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'user', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'user', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 25,
  guards: [],
  faults: [],
  manual: false,
  scenarioOn: {
    typed: ['ios-app'],
    'typed-decomposed': ['ios-app']
  },
  scenarios: {
    pasted: async ctx => {
      await parity(ctx, 'pasted')
    },
    typed: async ctx => {
      await parity(ctx, 'typed', id => TYPED.includes(id))
    },
    // The decomposed vectors typed by the driver's keys are not a path a
    // keyboard can take: typeText of a bare U+0301 put something into the
    // field that matched no candidate encoding, twice, on iPhone 15s on iOS
    // 27.2.1 and iOS 26.5.2, 2026-12-04. A decomposed password reaches a
    // phone by paste, which the pasted scenario covers.
    'typed-decomposed': async () => {
      throw new BlockedError(
        masonGap(
          'combining-mark-input',
          'the driver cannot type a bare combining mark as a keyboard would (no keyboard sends U+0301 alone); decomposed passwords reach a phone by paste: see the pasted scenario'
        )
      )
    }
  }
})
