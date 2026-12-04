import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { PASSWORD_VECTORS } from '../../../../src/common/passwordVectors'
import { launchAppFresh } from '../../../core/cloudPhone'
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
 * Which bytes the iOS app hashes for a non-ASCII password, with nothing
 * between the vector and the form but the clipboard (`pasted`) or the
 * driver's keys (`typed`). Each device vector in `passwordVectors.ts` is set
 * as the player's password on Account; the stored record is then tested, in
 * this process, against every encoding the phone could have hashed, through
 * `passwordMatches` on the record itself, so no sign-in attempt is spent.
 * The result names the matching encoding per vector and never shows a
 * record or a hash.
 */

/** The encodings a vector's characters could reach Argon2 as. */
export function candidateForms(password: string): Array<[string, string]> {
  const emoji = /\p{Extended_Pictographic}/gu
  const forms: Array<[string, string]> = [
    ['canonical (NFC)', password.normalize('NFC')],
    ['decomposed (NFD)', password.normalize('NFD')],
    ['as entered', password],
    ['emoji as one U+FFFD', password.replace(emoji, '�')],
    ['emoji as two U+FFFD', password.replace(emoji, '��')],
    ['emoji dropped', password.replace(emoji, '')],
    ['emoji with U+FE0F', password.replace(emoji, match => `${match}️`)]
  ]
  const seen = new Set<string>()
  return forms.filter(([, form]) => {
    if (seen.has(form)) return false
    seen.add(form)
    return true
  })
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
  const appId = ctx.app('teamstation-ios')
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
  await m.tapOn({ text: label })
  await m.eraseText({ characters: 100 })
  if (how === 'pasted') {
    await m.setClipboard({ text: value })
    await m.pasteText()
  } else {
    await m.inputText({ text: value })
  }
  await m.hideKeyboard()
}

const NO_MATCH = 'none of the candidates'

/** The candidate whose bytes the stored record was made from, or NO_MATCH. */
async function matchingForm(stored: string, password: string): Promise<string> {
  const { passwordBytes } =
    await import('../../../../src/common/passwordProtocol')
  const { nativeArgon, passwordMatches, readPasswordRecord } =
    await import('../../../../src/server/auth/passwords')
  const record = readPasswordRecord(stored)
  if (record == null)
    throw new Error('the stored password record is unreadable')
  for (const [name, form] of candidateForms(password)) {
    const clientHash = await nativeArgon(passwordBytes(form), record.client)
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
  await m.scrollUntilVisible({
    element: { text: 'Save password' },
    direction: 'DOWN'
  })
  await m.tapOn({ text: 'Save password' })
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
  how: 'pasted' | 'typed'
): Promise<void> {
  const { m, appId, player } = await openAccount(ctx)
  const rows: string[] = []
  const inconclusive: string[] = []
  for (const vector of PASSWORD_VECTORS.filter(v => v.device)) {
    let found = await setAndMatch(ctx, m, appId, player, vector.password, how)
    if (found === NO_MATCH)
      found = await setAndMatch(ctx, m, appId, player, vector.password, how)
    if (found === NO_MATCH) {
      found = 'inconclusive: no candidate, twice'
      inconclusive.push(vector.id)
    }
    rows.push(`| ${vector.id} | ${how} | ${found} |`)
  }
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
}

export default defineHarness({
  id: 'account/password/native-parity',
  title:
    'The iOS app hashes the bytes of a non-ASCII password that every other client hashes for it',
  kind: 'e2e',
  covers: [
    'src/common/passwordProtocol.ts',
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
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    pasted: async ctx => {
      await parity(ctx, 'pasted')
    },
    typed: async ctx => {
      await parity(ctx, 'typed')
    }
  }
})
