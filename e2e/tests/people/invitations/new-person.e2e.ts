import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  mailedSignInCode,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * An invitation to somebody TeamStation has never seen: Demo Hawks'
 * administrator (`leagueAdmin`, `league-pair` world) invites a fresh
 * address as a coach. No account exists until the address is proved; the
 * person then claims only the role the invitation named, finishes their
 * name and photo, and finds themselves on the team.
 */

const WORLD = 'league-pair'

async function claimCoach(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const address = ctx.address(`new-person-${world.nonce}`)
  const name = `Hank Aaron ${world.nonce}`
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  const invited = await answer<{ invited: { code: string } }>(
    await api('POST', `/manage/team/${ids.teamA}/people`, {
      email: address,
      flags: ['coach'],
      idempotencyKey: `browser-new-person-${world.nonce}`
    }),
    201,
    'Inviting the new person'
  )
  // No account is made early.
  expect(
    await rows(ctx, 'SELECT id FROM user_emails WHERE lower(email) = $1', [
      address.toLowerCase()
    ])
  ).length(0)
  const page = await openPage(ctx, null, { clock: CREATION_CLOCK })
  try {
    await page.go(`/i/${invited.invited.code}`)
    await page.fill('Your name', name)
    await page.fill('E-mail address', address)
    const asked = Date.now()
    await page.press('Send me a sign-in code')
    await page.present('input[aria-label="Sign-in code"]')
    await page.fill('Sign-in code', await mailedSignInCode(ctx, address, asked))
    await page.press('Join')
    await page.present('input[aria-label="Name"]')
    await page.fill('Name', name)
    await page.press('Continue')
    await page.press('Use my initials')
    await page.text('You can already watch')
    await ctx.checkpoint(
      'onboarded',
      { expect: [{ text: containing('You can already watch') }] },
      page.m
    )
    await page.press('Have a look')
    const person = (
      await rows(
        ctx,
        'SELECT user_id FROM user_emails WHERE lower(email) = $1',
        [address.toLowerCase()]
      )
    )[0]?.user_id as string
    expect(person, 'the account the address proved').to.be.a('string')
    await page.go(`/teams/${ids.teamA}?tab=team`)
    await page.text(name)
    await ctx.checkpoint(
      'on-the-team',
      {
        expect: [{ text: containing(name) }],
        readBack: async () => {
          // Only the coach role the invitation named.
          expect(
            await rows(
              ctx,
              'SELECT scope_type, scope_id, role FROM scope_roles WHERE user_id = $1',
              [person]
            )
          ).deep.equals([
            { scope_type: 'team', scope_id: ids.teamA, role: 'coach' }
          ])
          expect(
            await rows(
              ctx,
              'SELECT is_admin, onboarding_step FROM users WHERE id = $1',
              [person]
            )
          ).deep.equals([{ is_admin: false, onboarding_step: 'complete' }])
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

export default defineHarness({
  id: 'people/invitations/new-person',
  title:
    'A new person claims only the coach role their invitation named, and finishes onboarding on the team',
  kind: 'e2e',
  covers: [
    'src/app/screens/JoinScreen.tsx',
    'src/app/screens/OnboardingScreen.tsx',
    'src/server/invites/personRequests.ts',
    'src/server/invites/invites.ts',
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
  minutes: 5,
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
    'claim-coach': claimCoach
  }
})
