import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

import { expect } from 'chai'

import { exchangeLine } from '../../../core/networkLog'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  clearLimits,
  contains,
  fill,
  hasButton,
  literal,
  mailedCode,
  type Opened,
  openSettings,
  sql,
  tap,
  waitForCss
} from './settingsScreens'

/**
 * Account passwords (`accountSettings.e2e.ts`'s second and third
 * scenarios): one is set, changed behind its current password, and signs in
 * again, with the e-mail code still working; an account with only a legacy
 * hash sets one after verifying its address; a forgotten one is reset with
 * a mailed code. The page sends the password itself to nobody.
 */

const SIZE = { width: 1100, height: 1000 }

/** A password nobody else knows, made for this scenario. */
function secret(): string {
  return randomBytes(18).toString('base64url')
}

/**
 * Opens Account for the admin. `leaks` names the API requests so far that
 * carried a password or a `currentPassword` field: none may.
 */
async function openWatched(
  ctx: HarnessContext,
  secrets: string[]
): Promise<{ opened: Opened; leaks: () => Promise<string[]> }> {
  const opened = await openSettings(ctx, {
    size: SIZE,
    emulation: { observeNetwork: true }
  })
  const leaks = async (): Promise<string[]> => {
    const sent = await opened.web.network.exchanges(
      { url: '/api/v1/' },
      { need: 'sent' }
    )
    expect(
      sent.filter(({ request }) => request.postData != null).length,
      'requests with a body were seen'
    ).greaterThan(0)
    return sent
      .filter(({ request }) => {
        // Cut short, a body cannot be said to hold no password.
        expect(request.postDataTruncated, 'a whole body').not.equals(true)
        return [...secrets, 'currentPassword'].some(
          value => request.postData?.includes(value) === true
        )
      })
      .map(exchangeLine)
  }
  await opened.web.m.openLink({ link: `${opened.origin}/account` })
  await contains(opened.web, 'EMAIL ADDRESSES')
  return { opened, leaks }
}

/**
 * Signs out and waits for the signed-out screen, as a person would before
 * going on: sign-out finishes chat's own leaving first.
 */
async function signOut(opened: Opened): Promise<void> {
  await tap(opened.web, 'Sign out')
  await waitForCss(opened.web, 'input[aria-label="E-mail address"]', {
    timeout: 30000
  })
}

/** Signs in with a password through the form, then opens Account. */
async function login(
  opened: Opened,
  email: string,
  password: string
): Promise<void> {
  const { web } = opened
  await web.m.openLink({ link: `${opened.origin}/sign-in` })
  await tap(web, 'Use a password instead')
  await fill(web, 'E-mail address', email)
  await fill(web, 'Password', password)
  await tap(web, 'Sign in')
  await web.web.waitFor(
    () => document.querySelector('[aria-label^="Account, "]') != null,
    { timeout: 30000 }
  )
  await web.m.openLink({ link: `${opened.origin}/account` })
  await contains(web, 'EMAIL ADDRESSES')
}

export default defineHarness({
  id: 'account/settings/password',
  title:
    'A person sets, changes and resets their password on Account, and signs in with it',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/screens/LoginScreen.tsx',
    'src/server/routes/account.ts',
    'src/server/routes/auth.ts',
    'src/server/account/passwordReset.ts',
    'src/server/auth/passwords.ts'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'set-and-change': async ctx => {
      const first = secret()
      const next = secret()
      const { opened, leaks } = await openWatched(ctx, [first, next])
      const { web } = opened
      const admin = opened.world.accounts.admin
      // An account with no password yet, as the legacy fixture's was.
      await sql(ctx, 'update users set password_hash = null where id = $1', [
        admin.userId
      ])
      await web.m.openLink({ link: `${opened.origin}/account` })
      await tap(web, 'Set password')
      await fill(web, 'New password', first)
      await fill(web, 'Confirm new password', first)
      await tap(web, 'Save password')
      await contains(web, 'Password saved')
      await ctx.checkpoint('password-set', {
        expect: [{ text: literal('Password saved') }],
        readBack: async () => {
          const [row] = await sql(
            ctx,
            'select password_hash from users where id = $1',
            [admin.userId]
          )
          expect(row.password_hash).not.equals(null)
        }
      })
      await signOut(opened)
      await login(opened, admin.email, first)
      await tap(web, 'Change password')
      await fill(web, 'Current password', 'wrong')
      await fill(web, 'New password', next)
      await fill(web, 'Confirm new password', next)
      await tap(web, 'Save password')
      await contains(web, 'current password is incorrect')
      await fill(web, 'Current password', first)
      await tap(web, 'Save password')
      await contains(web, 'Password saved')
      await signOut(opened)
      await login(opened, admin.email, next)
      await signOut(opened)
      await web.m.openLink({ link: `${opened.origin}/sign-in` })
      await fill(web, 'E-mail address', admin.email)
      const asked = Date.now()
      await tap(web, 'Send me a sign-in code')
      await contains(web, 'Verifying your email creates an')
      await fill(web, 'Sign-in code', await mailedCode(ctx, admin.email, asked))
      await tap(web, 'Sign in')
      await waitForCss(web, `[aria-label^="Account, ${admin.displayName}"]`, {
        timeout: 30000
      })
      // A role with text matches the whole name exactly: by its label's start.
      await web.m.tapOn({
        css: '[role="button"][aria-label^="Account, "]',
        timeout: 15000
      })
      await tap(web, 'Account')
      await contains(web, 'EMAIL ADDRESSES')
      await ctx.checkpoint('code-sign-in-kept', {
        expect: [{ text: 'EMAIL ADDRESSES' }]
      })
      expect(await leaks(), 'requests carrying a password').deep.equals([])
    },
    'legacy-upgrade-and-reset': async ctx => {
      const next = secret()
      const { opened, leaks } = await openWatched(ctx, [next])
      const { web } = opened
      const admin = opened.world.accounts.admin
      await clearLimits(ctx)
      await sql(ctx, 'update users set password_hash = $2 where id = $1', [
        admin.userId,
        '$2b$11$legacy-synthetic-fixture'
      ])
      await web.m.openLink({ link: `${opened.origin}/account` })
      await contains(web, 'EMAIL ADDRESSES')
      const verifying = Date.now()
      await tap(web, 'Verify email and set password')
      await contains(web, 'Enter the code sent')
      await ctx.checkpoint('verify-to-set', {
        expect: [{ text: containingCode() }]
      })
      await fill(web, 'Password reset code', 'wrong')
      await fill(web, 'New password', next)
      await fill(web, 'Confirm new password', next)
      await tap(web, 'Save password')
      await contains(web, 'incorrect or expired')
      await fill(
        web,
        'Password reset code',
        await mailedCode(ctx, admin.email, verifying)
      )
      await tap(web, 'Save password')
      await contains(web, 'Password saved')
      await tap(web, 'Change password')
      const resetting = Date.now()
      await tap(web, 'Reset with an email code')
      await contains(web, 'Enter the code sent')
      await fill(
        web,
        'Password reset code',
        await mailedCode(ctx, admin.email, resetting)
      )
      await fill(web, 'New password', next)
      await fill(web, 'Confirm new password', next)
      await tap(web, 'Save password')
      await contains(web, 'Password saved')
      await signOut(opened)
      await web.m.openLink({ link: `${opened.origin}/sign-in` })
      await tap(web, 'Use a password instead')
      await fill(web, 'E-mail address', admin.email)
      await fill(web, 'Password', 'wrong invented password')
      await tap(web, 'Sign in')
      await contains(web, 'Use an email code')
      await ctx.checkpoint('wrong-password-offers-code', {
        expect: [{ text: '.*Use an email code.*' }]
      })
      await login(opened, admin.email, next)
      // A password is set: the button offers to change it, not to verify.
      expect(
        await hasButton(web, 'Change password'),
        'the "Change password" button after signing in with the new password'
      ).equals(true)
      await ctx.checkpoint('two-stage-record', {
        expect: [{ text: 'EMAIL ADDRESSES' }],
        readBack: async () => {
          const { readPasswordRecord } =
            await import('../../../../src/server/auth/passwords')
          const [row] = await sql(
            ctx,
            'select password_hash from users where id = $1',
            [admin.userId]
          )
          const record = readPasswordRecord(row.password_hash as string)
          expect(record).not.equals(null)
          await writeFile(
            ctx.artifact('password-protocol.log'),
            [
              'Legacy account: wrong code -> refused; verified code -> saved.',
              'Forgotten password: fresh reset code -> new two-stage record; sign-in -> signed in.',
              `Saved client: Argon2id v${record!.client.version}, memory=${record!.client.memoryKiB} KiB, iterations=${record!.client.iterations}, lanes=${record!.client.parallelism}.`,
              `Saved server: Argon2id v${record!.server.version}, memory=${record!.server.memoryKiB} KiB, iterations=${record!.server.iterations}, lanes=${record!.server.parallelism}.`
            ].join('\n') + '\n'
          )
        }
      })
      expect(await leaks(), 'requests carrying a password').deep.equals([])
    }
  }
})

/** The verify form's prompt, whatever address it names. */
function containingCode(): string {
  return '.*Enter the code sent.*'
}
