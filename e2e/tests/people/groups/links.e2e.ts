import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  answer,
  apiAs,
  CREATION_CLOCK,
  openPage,
  rows
} from '../../../rigs/people/creationWeb'
import { containing } from '../../../rigs/people/creationWebLogic'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * Linking the `league-pair` world's groups: a division adopting a team it
 * manages, a division inviting a team to compete, a placeholder team handed
 * to an outside administrator, and an invitation withdrawn, sent again and
 * left to expire. `leagueAdmin` runs Demo League A and Demo Hawks,
 * `hostAdmin` Demo Tournament, `standaloneAdmin` Demo Visitors.
 */

const WORLD = 'league-pair'
const PINNED = { clock: CREATION_CLOCK }

/**
 * A group picker's row for `name`. The picker adds the group's place
 * (`, Demo City, Demo Region, US`) only where two rows share a name
 * (`GroupLinkScreen`); the legacy check's shared database held many a
 * "Demo Hawks", but a world's names end in its nonce, so the name is the
 * whole label.
 */
function chooseRow(name: string): string {
  return `Choose ${name}`
}

/** Regular and playoff parents in one league; a parent from another league is refused. */
async function parentLink(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const page = await openPage(ctx, 'leagueAdmin', PINNED)
  try {
    await page.go(`/groups/division/${ids.playoffs}?tab=teams`)
    await page.press('Add team')
    await page.press('Team this division manages')
    await page.fill('Search by name or city', ids.teamAName)
    await page.press(chooseRow(ids.teamAName))
    await page.text('You can approve every affected group')
    await page.press('Save')
    await page.waitPath(path => !path.includes('/link'), 'the link to save')
    await page.go(`/groups/team/${ids.teamA}/settings`)
    await page.text(ids.playoffsName)
    await page.text('PARENT ORGANIZATIONS')
    await ctx.checkpoint(
      'parent-divisions',
      {
        expect: [
          { text: containing(ids.divisionAName) },
          { text: containing(ids.playoffsName) }
        ],
        readBack: async () => {
          const parents = await rows(
            ctx,
            'SELECT division_id FROM division_team_parents WHERE team_id = $1',
            [ids.teamA]
          )
          expect(parents.map(row => row.division_id)).to.have.members([
            ids.divisionA,
            ids.playoffs
          ])
          // Managed by both, it plays in both: they are in no season.
          const plays = await rows(
            ctx,
            'SELECT division_id FROM division_teams WHERE team_id = $1 AND active',
            [ids.teamA]
          )
          expect(plays.map(row => row.division_id)).to.have.members([
            ids.divisionA,
            ids.playoffs
          ])
        }
      },
      page.m
    )
    await page.go(
      `/groups/team/${ids.teamA}/link?target=division&relationship=parent&direction=parents`
    )
    await page.fill('Search by name or city', ids.divisionBName)
    await page.press(`Choose ${ids.divisionBName}`)
    await page.text('same league')
    await ctx.checkpoint(
      'parent-conflict',
      { expect: [{ text: containing('same league') }] },
      page.m
    )
    await page.press('Cancel')
  } finally {
    await page.close()
  }
}

/** A division's invitation to compete: the bell, the card's decision, competition without a parent. */
async function participationInvite(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const host = await openPage(ctx, 'hostAdmin', PINNED)
  const team = await openPage(ctx, 'leagueAdmin', PINNED)
  const invited = `${ids.teamAName} invited to ${ids.divisionBName}`
  try {
    await host.go(`/groups/division/${ids.divisionB}`)
    await host.press('Teams', 'tab')
    await host.press('Add team')
    await host.press('Team that competes')
    await host.fill('Search by name or city', ids.teamAName)
    await host.press(chooseRow(ids.teamAName))
    await host.press('Send invitation')
    await host.text('Pending')
    const invitation = (
      await rows(
        ctx,
        "SELECT id FROM group_requests WHERE kind = 'participation' AND sender_id = $1 AND sender_scope_id = $2 ORDER BY sent_at DESC LIMIT 1",
        [accounts.hostAdmin.userId, ids.divisionB]
      )
    )[0]?.id as string
    expect(invitation, 'the invitation sent').to.be.a('string')
    await host.go('/notifications')
    await host.press('Sent')
    await host.text(invited)

    await team.go('/')
    await team.present('[data-testid="notification-pending-dot"]')
    await ctx.checkpoint(
      'bell-dot',
      { expect: [{ id: 'notification-pending-dot' }] },
      team.m
    )
    await team.openNotifications()
    await team.text(invited)
    // Decided on its card in the list: Accept and Reject, and no detail.
    await team.text(`organized by ${ids.leagueBName}`)
    const accept = `Accept ${invited}`
    await team.present(`[aria-label="${accept}"]`)
    await team.present(`[aria-label="Reject ${invited}"]`)
    const teamApi = await apiAs(ctx, accounts.leagueAdmin)
    await ctx.checkpoint(
      'invitation-card',
      {
        expect: [
          { text: containing(accept) },
          { text: containing(`Reject ${invited}`) }
        ],
        readBack: async () => {
          // Viewing it leaves it waiting.
          const summary = await answer<{ hasPending: boolean }>(
            await teamApi('GET', '/me/notifications/summary'),
            200,
            'The notification summary'
          )
          expect(summary.hasPending).equals(true)
        }
      },
      team.m
    )
    await team.press(accept)
    await team.gone(`[aria-label="${accept}"]`)
    expect(new URL(await team.url()).pathname).equals('/notifications')
    await team.press('History')
    await team.text('Accepted')
    const hostApi = await apiAs(ctx, accounts.hostAdmin)
    await ctx.checkpoint(
      'invitation-accepted',
      {
        expect: [{ text: containing('Accepted') }],
        readBack: async () => {
          // Competing, and no parent: acceptance grants competition only.
          expect(
            await rows(
              ctx,
              'SELECT active FROM division_teams WHERE team_id = $1 AND division_id = $2',
              [ids.teamA, ids.divisionB]
            )
          ).deep.equals([{ active: true }])
          expect(
            await rows(
              ctx,
              'SELECT 1 FROM division_team_parents WHERE team_id = $1 AND division_id = $2',
              [ids.teamA, ids.divisionB]
            )
          ).length(0)
          // The sender reads the same outcome.
          const shared = await answer<{ status: string }>(
            await hostApi('GET', `/me/notifications/${invitation}`),
            200,
            "The host's notification"
          )
          expect(shared.status).equals('accepted')
        }
      },
      team.m
    )

    // Leaving a parent keeps the competition.
    const leave = `Leave ${ids.divisionAName}`
    await team.go(`/groups/team/${ids.teamA}/settings`)
    await team.press(leave)
    await team.text(`${leave}?`)
    await ctx.checkpoint(
      'parent-unlink-preview',
      { expect: [{ text: containing(`${leave}?`) }] },
      team.m
    )
    // The sheet's Leave reads its whole name; the row's own is labelled.
    const point = await team.web.web.evaluate((wanted: string) => {
      const confirm = [
        ...document.querySelectorAll<HTMLElement>('[role="button"]')
      ].find(
        node =>
          !node.hasAttribute('aria-label') && node.innerText.trim() === wanted
      )
      if (confirm == null) return undefined
      const box = confirm.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }, leave)
    expect(point, `the sheet's ${leave}`).not.equals(undefined)
    await team.m.tapOnPoint(tapPoint(point!))
    // Gone from the settings on top; a covered screen may still hold its own.
    await team.gone(`[data-scene-role="top"] [aria-label="${leave}"]`)
    await ctx.checkpoint(
      'parent-left',
      {
        readBack: async () => {
          expect(
            await rows(
              ctx,
              'SELECT active FROM division_teams WHERE team_id = $1 AND division_id = $2',
              [ids.teamA, ids.divisionB]
            )
          ).deep.equals([{ active: true }])
        }
      },
      team.m
    )
  } finally {
    await host.close()
    await team.close()
  }
}

/** A placeholder team handed to an outside administrator keeps its identity and gains no parent. */
async function externalCustody(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids, accounts } = world
  const name = `Demo Outside Opponent ${world.nonce}`
  const host = await openPage(ctx, 'hostAdmin', PINNED)
  try {
    await host.go(`/groups/division/${ids.divisionB}`)
    await host.press('Teams', 'tab')
    await host.press('Create team')
    await host.press('Placeholder team')
    await host.fill('Team name', name)
    await host.press('Continue')
    await host.chooseLocation(ids.city)
    await host.press('Continue')
    await host.press('Use initials')
    await host.press('Create Team')
    await host.text(name)
    await host.go(new URL(await host.url()).pathname + '/settings')
    await host.press('Invite team administrator')
    await host.fill('Administrator email', accounts.standaloneAdmin.email)
    await host.press('Send administrator invitation')
    await host.text('Pending')
  } finally {
    await host.close()
  }
  const external = (
    await rows(ctx, 'SELECT id FROM teams WHERE name = $1', [name])
  )[0]?.id as string
  expect(external, 'the placeholder team').to.be.a('string')
  const recipient = await openPage(ctx, 'standaloneAdmin', PINNED)
  try {
    const accept = `Accept Become administrator of ${name}`
    await recipient.openNotifications()
    await recipient.press(accept)
    await recipient.gone(`[aria-label="${accept}"]`)
    await recipient.press('History')
    await recipient.text('Accepted')
    await recipient.go(`/groups/team/${external}`)
    // An administrator now: the team's Settings let them add people.
    await recipient.press('Manage')
    await recipient.text('Add Person to Team')
    await ctx.checkpoint(
      'external-promoted',
      {
        expect: [{ text: 'Add Person to Team' }],
        readBack: async () => {
          expect(
            await rows(
              ctx,
              'SELECT kind, custodian_id FROM teams WHERE id = $1',
              [external]
            )
          ).deep.equals([{ kind: 'full', custodian_id: null }])
        }
      },
      recipient.m
    )
  } finally {
    await recipient.close()
  }
}

/** Withdrawing closes the old request, resending opens a new one, and seven days close it. */
async function resendExpiry(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  const host = await openPage(ctx, 'hostAdmin', PINNED)
  try {
    await host.go(`/groups/division/${ids.divisionB}`)
    await host.press('Teams', 'tab')
    await host.press('Add team')
    await host.press('Team that competes')
    await host.fill('Search by name or city', ids.standaloneTeamName)
    await host.press(`Choose ${ids.standaloneTeamName}`)
    await host.press('Send invitation')
    await host.text('Pending')
    const old = await host.pathId()
    await host.press('Withdraw invitation')
    await host.text('Cancelled')
    await host.press('Submit again')
    await host.text('Pending')
    await host.waitPath(path => !path.endsWith(old), 'the new request')
    const fresh = await host.pathId()
    expect(fresh).not.equals(old)
    await ctx.checkpoint(
      'resent',
      {
        expect: [{ text: containing('Pending') }],
        readBack: async () => {
          expect(
            await rows(ctx, 'SELECT status FROM group_requests WHERE id = $1', [
              old
            ])
          ).deep.equals([{ status: 'cancelled' }])
        }
      },
      host.m
    )
  } finally {
    await host.close()
  }
  // The world's own invitation from Demo Tournament, sent a week and an hour ago.
  const recipient = await openPage(ctx, 'standaloneAdmin', PINNED)
  try {
    await recipient.go(`/notifications/${ids.expiredParticipation}`)
    await recipient.text('Expired')
    await recipient.lacks('Accept invitation')
    await ctx.checkpoint(
      'expired',
      {
        expect: [
          { text: containing('Expired') },
          { text: 'Accept invitation', absent: true }
        ]
      },
      recipient.m
    )
  } finally {
    await recipient.close()
  }
}

export default defineHarness({
  id: 'people/groups/links',
  title:
    'Divisions adopt and invite teams, a placeholder team is handed over, and invitations resend and expire',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupLinkScreen.tsx',
    'src/app/screens/GroupRelationshipRow.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/PromoteExternalScreen.tsx',
    'src/app/screens/ManagementCard.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/groups/relationships.ts',
    'src/server/groups/requests.ts',
    'src/server/routes/groups.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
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
    'parent-link': parentLink,
    'participation-invite': participationInvite,
    'external-custody': externalCustody,
    'resend-expiry': resendExpiry
  }
})
