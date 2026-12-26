import { expect } from 'chai'

import { retryWhileBusy } from '../../../core/busyRetry'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'

/**
 * The password form on Account in a desktop browser on the stack (the old
 * `src/app/passwordCalibration.e2e.ts`): the requirements and the match
 * line as a password is typed, an eight-character password set, the
 * 16/17-character waiver on a change, a reset with the mailed code, and a
 * sign-in with the last password. Each save is read back from the stack's
 * database: the browser calibrated the client's costs and the server stored
 * four times its iterations.
 */

const SIZE = { width: 1100, height: 1000 }

function controlOf(ctx: HarnessContext): StackControl {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to read its database with'
    )
  return control
}

/** Clears a field by its label and types `value`, then sees the field hold it. */
async function fill(m: any, label: string, value: string): Promise<void> {
  await m.tapOn({ css: `input[aria-label="${label}"]` })
  await m.eraseText({ characters: 1100 })
  await m.tapOn({ css: `input[aria-label="${label}"]` })
  await m.inputText({ text: value })
  await m.assertVisible({
    css: `input[aria-label="${label}"][value="${value}"]`
  })
}

export default defineHarness({
  id: 'account/password/calibration',
  title:
    'A person sets, changes and resets a password on Account, each saved with calibrated costs',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/components/NewPasswordFields.tsx',
    'src/common/passwordCalibration.ts',
    'src/common/passwordProtocol.ts',
    'src/server/routes/account.ts',
    'src/server/auth/passwords.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'set-change-reset': async ctx => {
      const control = controlOf(ctx)
      const { readPasswordRecord } =
        await import('../../../../src/server/auth/passwords')
      const world = await ctx.fixture('team-with-roster')
      const player = world.accounts.player
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      const { m } = await ctx.browser(SIZE)
      await m.openLink({ link: `${origin}/sign-in` })
      await ctx.signIn('player')
      // An account with no password yet, as the old fixture's was: the
      // session stays, and Account offers Set password.
      await control.sql('UPDATE users SET password_hash = NULL WHERE id = $1', [
        player.userId
      ])
      await m.openLink({ link: `${origin}/account` })
      await ctx.checkpoint('no-password-yet', {
        expect: [{ text: 'Set password', timeout: 30000 }]
      })

      const records: unknown[] = []
      const record = async (): Promise<void> => {
        const { rows } = await control.sql(
          'SELECT password_hash FROM users WHERE id = $1',
          [player.userId]
        )
        const saved = readPasswordRecord(rows[0]?.password_hash as string)
        expect(saved).not.equals(null)
        expect(saved!.client.memoryKiB).equals(32768)
        expect(saved!.client.parallelism).equals(4)
        expect(saved!.client.iterations).at.least(6)
        expect(saved!.server.iterations).equals(saved!.client.iterations * 4)
        records.push(saved!.client.iterations)
      }

      await m.tapOn({ text: 'Set password' })
      await fill(m, 'New password', 'abc')
      await fill(m, 'Confirm new password', 'xyz')
      await m.assertVisible({ text: 'Passwords do not match' })
      await fill(m, 'New password', 'Example8')
      await fill(m, 'Confirm new password', 'Example8')
      await m.assertVisible({ text: '✓ Passwords match' })
      await m.tapOn({ text: 'Save password' })
      await ctx.checkpoint('password-set', {
        expect: [{ text: 'Password saved', timeout: 60000 }],
        readBack: record
      })

      await m.tapOn({ text: 'Change password' })
      await fill(m, 'Current password', 'Example8')
      await fill(m, 'New password', 'abcdefghijklmnop')
      await fill(m, 'Confirm new password', 'abcdefghijklmnop')
      await m.assertVisible({
        css: '[aria-label="An uppercase letter: Required"]'
      })
      await fill(m, 'New password', 'abcdefghijklmnopq')
      await fill(m, 'Confirm new password', 'abcdefghijklmnopq')
      await m.assertVisible({
        css: '[aria-label="An uppercase letter: Not required with 17 or more characters"]'
      })
      await m.tapOn({ text: 'Save password' })
      await ctx.checkpoint('password-changed', {
        expect: [{ text: 'Password saved', timeout: 60000 }],
        readBack: record
      })

      // After the save, the sticky Account header covers the button where it
      // stands, and maestro-d fails a covered tap: it is brought to the middle.
      await m.evalBrowserScript({
        script: `for (const node of document.querySelectorAll('[role="button"]')) if (node.textContent.trim() === 'Change password') { node.scrollIntoView({ block: 'center' }); break }`
      })
      await m.tapOn({ text: 'Change password' })
      await m.tapOn({ text: 'Reset with an email code' })
      await m.assertVisible({ css: 'input[aria-label="Password reset code"]' })
      // The reset code, from the mail the stack really sent the account.
      const mail = await ctx.mail(player.email, '@')
      const code = /\b(\d{6})\b/.exec(`${mail.subject}\n${mail.body()}`)?.[1]
      expect(code, 'reset email delivered').not.equals(undefined)
      await fill(m, 'Password reset code', code!)
      await fill(m, 'New password', 'Another9')
      await fill(m, 'Confirm new password', 'Another9')
      await m.tapOn({ text: 'Save password' })
      await ctx.checkpoint('password-reset', {
        expect: [{ text: 'Password saved', timeout: 60000 }],
        readBack: record
      })
      expect(records).lengthOf(3)

      const { TeamStationClient } = await import('../../../../src/common/api')
      const { passwordBytes } =
        await import('../../../../src/common/passwordProtocol')
      const { nativeArgon } =
        await import('../../../../src/server/auth/passwords')
      const login = new TeamStationClient({
        baseUrl: `${origin}/api/v1`,
        passwordKdf: async (password: string, parameters: any) =>
          await nativeArgon(passwordBytes(password), parameters)
      })
      const session = await retryWhileBusy(
        'signing in with the reset password',
        async () => await login.signInWithPassword(player.email, 'Another9')
      )
      expect(session.user.id).equals(player.userId)
    }
  }
})
