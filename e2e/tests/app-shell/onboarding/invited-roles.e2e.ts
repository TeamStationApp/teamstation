import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  type CreationPage,
  mailedSignInCode,
  openPage,
  rows,
  until
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * An imported person on the `group-review` world
 * (`src/server/dev/fixtures/leaguePair.ts`): Rickey Henderson's address came
 * from another system in capitals, unproved, and Demo League A's
 * administrator (`leagueAdmin`) has invited it to coach Demo Hawks. Proving
 * the address with a mailed code signs him in to that same account, takes
 * him through the onboarding he never finished, and gives him the coach role
 * at once; a role added after that is given without asking, and the screens
 * it opens work in the same session.
 */

const WORLD = 'group-review'
const CLOCK = { clock: CREATION_CLOCK }

/** The imported person, signed in by a mailed code and through onboarding. */
async function importedSignsIn(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<CreationPage> {
  const { ids } = world
  const page = await openPage(ctx, null, CLOCK)
  await page.go('/sign-in')
  await clearSignInLimits(ctx)
  // Typed in lower case; the account holds it in capitals.
  await page.fill('E-mail address', ids.importedEmail)
  const since = Date.now()
  await page.press('Send me a sign-in code')
  await page.text('six-digit code is on its way')
  const code = await mailedSignInCode(ctx, ids.importedEmail, since)
  await page.fill('Sign-in code', code)
  await page.press('Sign in')
  await page.fill('Name', ids.importedName)
  await page.press('Continue')
  await page.text('Add a photo from your photo album or use your initials.')
  expect(
    await page.web.page.evaluate(
      () => document.querySelector('[aria-label="Baseball"]') != null
    ),
    'a sports picture offered at onboarding'
  ).equals(false)
  await ctx.checkpoint(
    'onboarding-photo-or-initials',
    {
      expect: [
        {
          text: containing(
            'Add a photo from your photo album or use your initials.'
          )
        }
      ]
    },
    page.m
  )
  await page.press('Use my initials')
  await page.text('Your Home')
  return page
}

async function teamRoles(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string[]> {
  return (
    await rows(
      ctx,
      "SELECT role FROM scope_roles WHERE scope_type = 'team' AND scope_id = $1 AND user_id = $2",
      [world.ids.teamA, world.ids.importedUserId]
    )
  )
    .map(row => String(row.role))
    .sort()
}

/**
 * E8: proving the imported address signs in to the same account, resumes its
 * onboarding, and applies the invitation waiting for it without an Accept,
 * with only the role it named; the inbox's History says what was given.
 */
async function importedAddress(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const page = await importedSignsIn(ctx, world)
  try {
    await ctx.checkpoint(
      'imported-home',
      {
        expect: [{ text: containing('Your Home') }],
        readBack: async () => {
          const owners = await rows(
            ctx,
            'SELECT user_id FROM user_emails WHERE lower(email) = lower($1)',
            [ids.importedEmail]
          )
          expect(owners.map(row => row.user_id)).deep.equals([
            ids.importedUserId
          ])
          expect(await teamRoles(ctx, world)).deep.equals(['coach'])
          const [invitation] = await rows(
            ctx,
            'SELECT status FROM group_requests WHERE id = $1',
            [ids.importedInvitation]
          )
          expect(invitation?.status).equals('accepted')
        }
      },
      page.m
    )
    // A grant is recorded accepted, so it is in History, with nothing to accept.
    const granted = `${accounts.leagueAdmin.displayName} added you as Coach of ${ids.teamAName}`
    await page.openNotifications()
    await page.press('History')
    await page.text(granted)
    await page.lacks('Accept invitation')
    await ctx.checkpoint(
      'coach-granted-history',
      {
        expect: [
          { text: containing(granted) },
          { text: 'Accept invitation', absent: true }
        ]
      },
      page.m
    )
    await page.press('Back')
    await page.text('Your Home')
  } finally {
    await page.close()
  }
}

/**
 * E8/E9: the coach role applied at sign-in opens a player's settings, which
 * save; a songkeeper role added afterwards is given at once and told, and
 * its Walk-up tab opens in the same session without a reload.
 */
async function rolesAtSignIn(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts, nonce } = world
  const page = await importedSignsIn(ctx, world)
  try {
    await page.press(ids.teamAName)
    await until('the team page to finish loading', async () =>
      (await page.web.page.evaluate(() =>
        document.body.innerText.includes('Loading')
      ))
        ? undefined
        : true
    )
    await page.press('Team', 'tab')
    await page.press(accounts.teamPlayer.displayName)
    await page.press('Player settings', 'button')
    await page.fill('Jersey number', '17')
    await page.press('Save')
    await page.text('Saved.')
    await ctx.checkpoint(
      'player-settings-saved',
      {
        expect: [{ text: containing('Saved.') }],
        readBack: async () => {
          const [membership] = await rows(
            ctx,
            'SELECT jersey FROM memberships WHERE id = $1',
            [ids.teamPlayerMembership]
          )
          expect(membership?.jersey).equals('17')
        }
      },
      page.m
    )
    const leagueApi = await apiAs(ctx, accounts.leagueAdmin)
    // The address is proved now, so Songkeeper is given at once, and told.
    expect(
      await answer(
        await leagueApi('POST', `/manage/team/${ids.teamA}/people`, {
          email: ids.importedEmail,
          admin: false,
          flags: ['songkeeper'],
          idempotencyKey: `browser-songkeeper-upgrade-${nonce}`
        }),
        201,
        'Adding Songkeeper'
      )
    ).deep.include({ added: true })
    expect(await teamRoles(ctx, world)).deep.equals(['coach', 'songkeeper'])
    const told = `added you as Songkeeper of ${ids.teamAName}`
    await page.openNotifications()
    await page.press('History')
    await page.text(told)
    await ctx.checkpoint(
      'songkeeper-told',
      { expect: [{ text: containing(told) }] },
      page.m
    )
    await page.press('Back')
    await page.press('Walk-up', 'tab')
    await page.text('No walk-up song yet')
    await ctx.checkpoint(
      'walk-up-open',
      {
        expect: [{ text: containing('No walk-up song yet') }],
        readBack: async () => {
          expect(await teamRoles(ctx, world)).deep.equals([
            'coach',
            'songkeeper'
          ])
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

export default defineHarness({
  id: 'app-shell/onboarding/invited-roles',
  title:
    'An imported address proved by a mailed code gets its invited role at sign-in, and later roles at once',
  kind: 'e2e',
  covers: [
    'src/app/screens/LoginScreen.tsx',
    'src/app/screens/OnboardingScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/server/invites/people.ts',
    'src/server/invites/personRequests.ts',
    'src/server/routes/manage.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['mail-capture'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  scenarios: {
    'roles-at-sign-in': rolesAtSignIn,
    'imported-address': importedAddress
  }
})
