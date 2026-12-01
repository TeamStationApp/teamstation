import { randomBytes } from 'node:crypto'

import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { signInCodeOf } from '../../../rigs/app-shell/creationLogic'
import {
  DESKTOP,
  fill,
  has,
  open,
  pageJson,
  present,
  press,
  reload,
  waitText
} from '../../../rigs/app-shell/creationSteps'

/** The name the new person gives, and what the account button then reads. */
const NAME = 'Mike Trout'
const ACCOUNT = `[aria-label^="Account, ${NAME}"]`

/**
 * A fresh address signs up with a mailed code: no account exists until the
 * code is in, the person then names themselves, and the photo step they
 * reach survives a reload. Returns the browser, on the photo step.
 */
async function signUpToPhoto(ctx: HarnessContext): Promise<WebSession> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to read its accounts with'
    )
  // Its own address every run: the harness's `ctx.address` gives the same
  // address for the same label, and a pool stack keeps the account an
  // earlier sign-up scenario made with it.
  const address = ctx.address(`sign-up-${randomBytes(4).toString('hex')}`)
  const web = await ctx.browser(DESKTOP)
  await open(ctx, web, '/sign-in')
  await fill(web, 'E-mail address', address)
  await press(web, 'Send me a sign-in code')
  await waitText(web, 'six-digit code is on its way')
  await ctx.checkpoint('code-sent', {
    expect: [{ text: '.*six-digit code is on its way.*' }],
    readBack: async () => {
      // Asking for a code makes no account: only the code's proof does.
      const { rows } = await control.sql(
        'SELECT count(*)::int AS n FROM user_emails WHERE lower(email) = lower($1)',
        [address]
      )
      expect(rows[0].n, 'accounts holding the address').equals(0)
    }
  })
  const mail = await ctx.mail(address, '@')
  const code = signInCodeOf(mail.subject)
  expect(code, 'the mailed sign-in code').not.equals(undefined)
  await fill(web, 'Sign-in code', code!)
  await press(web, 'Sign in')
  await waitText(web, 'What is your name?')
  await ctx.checkpoint('name-step', {
    expect: [{ text: 'What is your name\\?' }]
  })
  await fill(web, 'Name', NAME)
  await press(web, 'Continue')
  await waitText(web, 'Choose your photo')
  await reload(web)
  await waitText(web, 'Choose your photo')
  await ctx.checkpoint('photo-step-resumed', {
    expect: [{ text: 'Choose your photo' }],
    readBack: async () => {
      const me = await pageJson(web, '/api/v1/auth/me')
      expect(me.displayName).equals(NAME)
      expect(me.onboarding?.step, 'onboarding resumes at the photo').equals(
        'photo'
      )
      // One plain account: it belongs to no group yet.
      expect(await pageJson(web, '/api/v1/me/groups')).deep.equals([])
    }
  })
  return web
}

export default defineHarness({
  id: 'app-shell/onboarding/sign-up',
  title:
    'A new address signs up with a mailed code, names itself, resumes at the photo step and finishes with its initials',
  kind: 'e2e',
  covers: [
    'src/app/screens/LoginScreen.tsx',
    'src/app/screens/OnboardingScreen.tsx',
    'src/server/routes/auth.ts',
    'src/server/auth/emailCodes.ts',
    'src/server/routes/account.ts'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['api-500', 'api-hang', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: {
    'code-signup-resumes-photo': async ctx => {
      await signUpToPhoto(ctx)
    },

    'initials-complete-profile': async ctx => {
      const web = await signUpToPhoto(ctx)
      await waitText(
        web,
        'Add a photo from your photo album or use your initials.'
      )
      // Only the album or initials: no sports pictures to choose from.
      await ctx.checkpoint('photo-choices', {
        expect: [
          { text: '^Add Photo$' },
          { text: '^Use my initials$' },
          { text: '^Baseball$', absent: true },
          { id: 'sports-picture-grid', absent: true }
        ]
      })
      expect(await has(web, '[aria-label="Baseball"]')).equals(false)
      await press(web, 'Use my initials')
      await present(web, ACCOUNT)
      await reload(web)
      await present(web, ACCOUNT)
      await ctx.checkpoint('profile-complete', {
        expect: [{ text: `^Account, ${NAME}.*` }],
        readBack: async () => {
          // Initials store no picture: the account has none to show.
          const me = await pageJson(web, '/api/v1/auth/me')
          expect(me.onboarding?.step).equals('complete')
          expect(me.avatarUrl ?? null, 'a stored picture').equals(null)
        }
      })
      await web.m.tapOn({ css: ACCOUNT, timeout: 15000 })
      // Wide, the sidebar's account opens the account page itself;
      // narrower, its menu's Account does.
      if (!(await has(web, '[data-testid="sidebar-account-footer"]')))
        await press(web, 'Account')
      await waitText(web, 'Email addresses')
      await ctx.checkpoint('account-page', {
        expect: [{ text: '.*Email addresses.*' }]
      })
    }
  }
})
