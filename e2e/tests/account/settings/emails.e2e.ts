import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  clearLimits,
  contains,
  fill,
  literal,
  mailedCode,
  openSettings,
  tap
} from './settingsScreens'

/**
 * Account e-mail addresses (`accountSettings.e2e.ts`'s fourth scenario): an
 * added address signs in only once confirmed with the mailed code, becomes
 * the primary, and a replacement takes over only when it is confirmed in
 * turn; another account's address is refused.
 */

/**
 * The status the API answers a password sign-in with: 200, or the refusal's
 * (the client derives the hash as the app does; nothing sends the password).
 */
async function passwordStatus(
  origin: string,
  email: string,
  password: string
): Promise<number> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  try {
    await signInTestAccount(`${origin}/api/v1`, { email, password })
    return 200
  } catch (error) {
    const status = (error as { status?: unknown }).status
    if (typeof status !== 'number') throw error
    return status
  }
}

export default defineHarness({
  id: 'account/settings/emails',
  title:
    'A person adds, confirms, makes primary and replaces an e-mail address on Account',
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/server/routes/account.ts',
    'src/server/account/emails.ts',
    'src/server/auth/emails.ts'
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'add-replace-primary': async ctx => {
      const opened = await openSettings(ctx, {
        size: { width: 1100, height: 1000 }
      })
      const { web, origin } = opened
      const { admin, visitor } = opened.world.accounts
      const added = ctx.address('settings-added')
      const replaced = ctx.address('settings-replaced')
      await clearLimits(ctx)
      await web.m.openLink({ link: `${origin}/account` })
      await contains(web, 'Email addresses')
      await tap(web, 'Add email address')
      await fill(web, 'New email address', added)
      const sent = Date.now()
      await tap(web, 'Send confirmation code')
      await contains(web, 'not active yet')
      await ctx.checkpoint('added-pending', {
        expect: [{ text: '.*not active yet.*' }],
        readBack: async () => {
          // A pending address signs in to nothing.
          expect(await passwordStatus(origin, added, admin.password)).equals(
            401
          )
        }
      })
      await fill(web, 'Confirmation code', 'wrong')
      await tap(web, 'Confirm email')
      await contains(web, 'incorrect or expired')
      await fill(web, 'Confirmation code', await mailedCode(ctx, added, sent))
      await tap(web, 'Confirm email')
      await contains(web, 'Email address confirmed')
      await tap(web, `Make ${added} primary`)
      await contains(web, 'Primary email updated')
      await tap(web, `Change ${added}`)
      await fill(web, 'New email address', replaced)
      const replacing = Date.now()
      await tap(web, 'Send confirmation code')
      await contains(web, 'not active yet')
      // Until the replacement is confirmed, the address it replaces still signs in.
      expect(await passwordStatus(origin, added, admin.password)).equals(200)
      await fill(
        web,
        'Confirmation code',
        await mailedCode(ctx, replaced, replacing)
      )
      await tap(web, 'Confirm email')
      await contains(web, 'Email address confirmed')
      expect(await passwordStatus(origin, added, admin.password)).equals(401)
      await web.m.openLink({ link: `${origin}/account` })
      await contains(web, `${replaced} · Primary`)
      await ctx.checkpoint('replacement-primary', {
        expect: [{ text: `.*${literal(`${replaced} · Primary`)}.*` }],
        readBack: async () => {
          expect(await passwordStatus(origin, replaced, admin.password)).equals(
            200
          )
        }
      })
      await tap(web, 'Add email address')
      await fill(web, 'New email address', visitor.email.toUpperCase())
      await tap(web, 'Send confirmation code')
      await contains(web, 'belongs to another account')
      await tap(web, 'Cancel email change')
      await ctx.checkpoint('another-account-refused', {
        expect: [{ text: `.*${literal(`${replaced} · Primary`)}.*` }]
      })
    }
  }
})
