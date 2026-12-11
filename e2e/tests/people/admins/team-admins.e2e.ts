import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * A team's administrators, in the `league-pair` world: Demo Visitors'
 * only administrator (`standaloneAdmin`) cannot be taken out; Demo Hawks'
 * (`leagueAdmin`, who also runs its league) adds `emptyHome` as an
 * administrator from Settings, which takes effect at once; and with the
 * league above it, the direct administrator can then be removed.
 */

const WORLD = 'league-pair'
const PINNED = { clock: CREATION_CLOCK }

/** `emptyHome` made an administrator of Demo Hawks by its administrator, through the API. */
async function addAdmin(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  const api = await apiAs(ctx, world.accounts.leagueAdmin)
  await answer(
    await api('POST', `/manage/team/${world.ids.teamA}/people`, {
      email: world.accounts.emptyHome.email,
      admin: true,
      idempotencyKey: `team-admin-${world.nonce}`
    }),
    201,
    'Adding the administrator'
  )
}

async function adminRoles(
  ctx: HarnessContext,
  team: string,
  user: string
): Promise<unknown[]> {
  return await rows(
    ctx,
    "SELECT role FROM scope_roles WHERE scope_type = 'team' AND scope_id = $1 AND user_id = $2 AND role = 'admin'",
    [team, user]
  )
}

async function lastAdmin(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const owner = accounts.standaloneAdmin
  const api = await apiAs(ctx, owner)
  // A standalone team's last administrator cannot be taken out.
  expect(
    (
      await api(
        'DELETE',
        `/manage/team/${ids.standaloneTeam}/people/${owner.userId}`
      )
    ).status
  ).equals(409)
  const page = await openPage(ctx, 'standaloneAdmin', PINNED)
  try {
    await page.go(`/teams/${ids.standaloneTeam}?tab=team`)
    await page.text('ADMINS')
    await page.text(owner.displayName)
    await ctx.checkpoint(
      'still-admin',
      {
        expect: [{ text: containing(owner.displayName) }],
        readBack: async () => {
          expect(
            await adminRoles(ctx, ids.standaloneTeam, owner.userId)
          ).length(1)
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

async function addAdminFromSettings(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const team = await openPage(ctx, 'leagueAdmin', PINNED)
  try {
    // Adding somebody is in the team's Settings, and an address an account
    // has verified is added at once, with nothing to accept.
    await team.go(`/groups/team/${ids.teamA}`)
    await team.press('Manage')
    await team.press('Add Person to Team')
    await team.fill('E-mail addresses', accounts.emptyHome.email)
    await team.toggle('Team admin')
    await team.press('Add people')
    await team.text('Team management')
    await ctx.checkpoint(
      'admin-added-at-once',
      {
        expect: [{ text: containing('Team management') }],
        readBack: async () => {
          expect(
            await adminRoles(ctx, ids.teamA, accounts.emptyHome.userId)
          ).length(1)
        }
      },
      team.m
    )
  } finally {
    await team.close()
  }
  const recipient = await openPage(ctx, 'emptyHome', PINNED)
  try {
    await recipient.go('/notifications')
    await recipient.press('History')
    await recipient.text('added you as Admin')
    await ctx.checkpoint(
      'told-in-inbox',
      { expect: [{ text: containing('added you as Admin') }] },
      recipient.m
    )
  } finally {
    await recipient.close()
  }
}

async function coveredAdmin(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  await addAdmin(ctx, world)
  // Demo League A still administers Demo Hawks, so its direct administrator
  // can be taken out.
  const api = await apiAs(ctx, accounts.leagueAdmin)
  await answer(
    await api(
      'DELETE',
      `/manage/team/${ids.teamA}/people/${accounts.leagueAdmin.userId}`
    ),
    200,
    'Removing the covered administrator'
  )
  const recipient = await openPage(ctx, 'emptyHome', PINNED)
  try {
    // The new administrator finds themselves among the team's Admins, by
    // their own name, in full.
    await recipient.go(`/teams/${ids.teamA}?tab=team`)
    await recipient.text('ADMINS')
    await recipient.text(accounts.emptyHome.displayName)
    await ctx.checkpoint(
      'roster-admins',
      {
        expect: [{ text: containing(accounts.emptyHome.displayName) }],
        readBack: async () => {
          expect(
            await adminRoles(ctx, ids.teamA, accounts.leagueAdmin.userId)
          ).length(0)
          expect(
            await adminRoles(ctx, ids.teamA, accounts.emptyHome.userId)
          ).length(1)
        }
      },
      recipient.m
    )
  } finally {
    await recipient.close()
  }
}

export default defineHarness({
  id: 'people/admins/team-admins',
  title:
    'A team keeps its last administrator, gains one at once from Settings, and loses a covered one',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupPeoplePage.tsx',
    'src/app/screens/ManagementCard.tsx',
    'src/app/screens/ManagePlayers.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/invites/personRequests.ts',
    'src/server/invites/grants.ts',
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
  minutes: 6,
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
    'last-admin': lastAdmin,
    'add-admin': addAdminFromSettings,
    'covered-admin': coveredAdmin
  }
})
