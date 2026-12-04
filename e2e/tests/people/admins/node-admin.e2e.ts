import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  openPage
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'

/**
 * The node's administration, in the `league-pair` world: the site
 * administrator (`siteAdmin`) suspends and reactivates an account
 * (`emptyHome`) and makes it a node administrator; a league's
 * administrator (`leagueAdmin`) can read none of it.
 */

const WORLD = 'league-pair'
const PINNED = { clock: CREATION_CLOCK }

async function suspendReactivate(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const person = accounts.emptyHome
  // A sole direct team administrator: the parent league still has an
  // active administrator, so the team stays administered.
  const league = await apiAs(ctx, accounts.leagueAdmin)
  await answer(
    await league('POST', `/manage/team/${ids.teamA}/people`, {
      email: person.email,
      admin: true,
      idempotencyKey: `node-admin-${world.nonce}`
    }),
    201,
    'Adding the team administrator'
  )
  await answer(
    await league(
      'DELETE',
      `/manage/team/${ids.teamA}/people/${accounts.leagueAdmin.userId}`
    ),
    200,
    'Removing the covered administrator'
  )
  const signedIn = await apiAs(ctx, person)
  const node = await apiAs(ctx, accounts.siteAdmin)
  const page = await openPage(ctx, 'siteAdmin', PINNED)
  try {
    await page.go('/node')
    await page.fill('Find an account', person.displayName)
    await page.text(person.displayName)
    await ctx.checkpoint(
      'account-found',
      { expect: [{ text: containing(person.displayName) }] },
      page.m
    )
    // Suspension remains an API action; this screen manages node access.
    await answer(
      await node('PATCH', `/users/${person.userId}/administration`, {
        suspended: true
      }),
      200,
      'Suspending the account'
    )
    expect((await signedIn('GET', '/me/groups')).status).equals(401)
    await answer(
      await node('PATCH', `/users/${person.userId}/administration`, {
        suspended: false
      }),
      200,
      'Reactivating the account'
    )
    // Reactivation keeps the account, and asks for a fresh sign-in.
    expect((await signedIn('GET', '/me/groups')).status).equals(401)
    await page.reload()
    await page.fill('Find an account', person.displayName)
    await page.text(person.displayName)
    await ctx.checkpoint(
      'account-reactivated',
      {
        expect: [{ text: containing(person.displayName) }],
        readBack: async () => {
          const again = await apiAs(ctx, person)
          expect((await again('GET', '/me/groups')).status).equals(200)
        }
      },
      page.m
    )
  } finally {
    await page.close()
  }
}

async function nodeRole(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const person = world.accounts.emptyHome
  const node = await openPage(ctx, 'siteAdmin', PINNED)
  try {
    await node.go('/node')
    await node.fill('Find an account', person.displayName)
    await node.press(`Add ${person.displayName}`)
    await node.present(`[aria-label="Revoke ${person.displayName}"]`)
    await ctx.checkpoint(
      'node-admin-added',
      { expect: [{ text: `Revoke ${person.displayName}` }] },
      node.m
    )
  } finally {
    await node.close()
  }
  const recipient = await openPage(ctx, 'emptyHome', PINNED)
  try {
    // Node administration is the sidebar's row above the account.
    await recipient.go('/')
    await recipient.press('Node administration')
    await recipient.present('[aria-label="Find an account"]')
    await ctx.checkpoint(
      'node-role-shown',
      { expect: [{ text: 'Find an account' }] },
      recipient.m
    )
  } finally {
    await recipient.close()
  }
  const league = await openPage(ctx, 'leagueAdmin', PINNED)
  try {
    await league.go('/node')
    await league.text('Only a node administrator')
    await league.lacks(person.email)
    await ctx.checkpoint(
      'node-protected',
      {
        expect: [
          { text: containing('Only a node administrator') },
          { text: containing(person.email), absent: true }
        ]
      },
      league.m
    )
  } finally {
    await league.close()
  }
}

export default defineHarness({
  id: 'people/admins/node-admin',
  title:
    'The node administrator suspends, reactivates and promotes an account; nobody else reads node administration',
  kind: 'e2e',
  covers: [
    'src/app/screens/NodeAdministrationScreen.tsx',
    'src/app/screens/nodeOnly.ts',
    'src/app/screens/UserManagementScreen.tsx',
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
    'suspend-reactivate': suspendReactivate,
    'node-role': nodeRole
  }
})
