import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  contains,
  evaluate,
  fill,
  go,
  gone,
  labelled,
  literal,
  near,
  type Opened,
  openSettings,
  sql,
  tap
} from './settingsScreens'

/**
 * A team's settings (`settingsCleanup.e2e.ts`'s E11–E25, and
 * `settingsCleanup2.e2e.ts`'s E1): the name saves on its own, Add People is
 * a route of its own that checks its addresses and sends invitations, every
 * player is managed there, spectator links count their uses, a parent is
 * left only after its review, and a league's or division's placeholder team
 * starts from the shared creation and Location screens.
 */

const TORONTO = {
  city: 'Toronto',
  region: 'Ontario',
  country: 'Canada',
  placeId: null,
  timezone: 'America/Toronto'
}

interface Harbor extends Opened {
  team: string
  league: string
  division: string
  invited: string
}

/**
 * Bluebirds of Harbor League, both in Toronto, playing its Spring 2026
 * division; Mike Trout (with no address) and Ichiro Suzuki play for it, Tim
 * Raines is a member, and an invitation is waiting.
 */
async function harbor(ctx: HarnessContext): Promise<Harbor> {
  const opened = await openSettings(ctx)
  const { ids, nonce, world, web } = opened
  const team = `Bluebirds ${nonce}`
  const league = `Harbor League ${nonce}`
  const division = `Spring 2026 ${nonce}`
  await sql(ctx, 'update teams set name = $2, locality = $3 where id = $1', [
    ids.teamA,
    team,
    JSON.stringify(TORONTO)
  ])
  await sql(ctx, 'update leagues set name = $2, locality = $3 where id = $1', [
    ids.leagueA,
    league,
    JSON.stringify(TORONTO)
  ])
  await sql(ctx, 'update divisions set name = $2 where id = $1', [
    ids.divisionA,
    division
  ])
  for (const [role, isPlayer] of [
    ['coach', true],
    ['member', false]
  ] as const)
    await sql(
      ctx,
      `insert into memberships (id, user_id, team_id, role, is_player)
       values ($1, $2, $3, 'member', $4)`,
      [makeId('membership'), world.accounts[role].userId, ids.teamA, isPlayer]
    )
  await sql(ctx, 'delete from user_emails where user_id = $1', [
    world.accounts.coach.userId
  ])
  const invited = ctx.address('settings-invite')
  await web.m.openLink({ link: `${opened.origin}/account` })
  await contains(web, 'EMAIL ADDRESSES')
  const sent = await api(web, 'POST', `/manage/team/${ids.teamA}/people`, {
    email: invited,
    admin: false,
    flags: [],
    idempotencyKey: `settings-invitation-${nonce}`
  })
  expect(sent.status, JSON.stringify(sent.body)).lessThan(300)
  return { ...opened, team, league, division, invited }
}

function settingsPath(opened: Opened): string {
  return `/groups/team/${opened.ids.teamA}/settings`
}

export default defineHarness({
  id: 'account/settings/team-settings',
  title:
    'A team’s settings save its name, add and manage its people and links, and leave a parent after review',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/AddPeopleScreen.tsx',
    'src/app/screens/GroupPeoplePage.tsx',
    'src/app/screens/ManagePlayers.tsx',
    'src/app/screens/InviteSpectatorsScreen.tsx',
    'src/app/screens/ParentOrganizations.tsx',
    'src/app/screens/PlaceholderTeamForm.tsx',
    'src/server/routes/manage.ts',
    'src/server/routes/invites.ts',
    'src/server/routes/groups.ts',
    'src/app/screens/GroupScreen.tsx'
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
  minutes: 12,
  guards: [],
  faults: ['api-garbage', 'wrong-data'],
  manual: false,
  scenarios: {
    'name-and-add-people': async ctx => {
      const opened = await harbor(ctx)
      const { web, world, nonce } = opened
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      await ctx.checkpoint('team-settings-top', {
        expect: [{ text: 'TEAM DETAILS' }]
      })
      await fill(web, 'Name', `Bluebirds Updated ${nonce}`)
      await tap(web, 'Save name')
      await contains(web, 'Name saved')
      // The name saves on its own: the page stays on settings.
      expect(await web.web.url()).includes('/settings')
      await fill(web, 'Name', opened.team)
      await tap(web, 'Save name')
      await near(web, 'Add Person to Team')
      await ctx.checkpoint('team-settings-management', {
        expect: [{ text: 'Add Person to Team' }]
      })
      await tap(web, 'Add Person to Team')
      await contains(web, 'Add People')
      // Add People is a route of its own: a reload stays there.
      await web.m.openLink({ link: await web.web.url() })
      await contains(web, 'Add People')
      await fill(
        web,
        'E-mail addresses',
        `${world.accounts.player.email}, invalid-address`
      )
      await contains(web, 'Invalid addresses: invalid-address')
      await ctx.checkpoint('add-people-invalid', {
        expect: [{ text: '.*Invalid addresses: invalid-address.*' }]
      })
      const parent = ctx.address('settings-new-parent')
      await fill(
        web,
        'E-mail addresses',
        `${world.accounts.player.email}, ${parent}`
      )
      await web.m.scrollUntilVisible({ element: { id: 'add-people-submit' } })
      await web.m.tapOn({ css: '[data-testid="add-people-submit"]' })
      await contains(web, 'TEAM DETAILS')
      await near(web, 'Withdraw invitation')
      await ctx.checkpoint('invitations-waiting', {
        expect: [{ text: `.*${literal(parent)}.*` }],
        readBack: async () => {
          const rows = await sql(
            ctx,
            `select for_email from invites where scope_id = $1 and for_email is not null`,
            [opened.ids.teamA]
          )
          expect(rows.map(row => row.for_email)).includes(parent)
        }
      })
      await tap(web, `Resend invitation to ${parent}`)
      await contains(web, 'Sent again')
    },
    'manage-players': async ctx => {
      const opened = await harbor(ctx)
      const { web, world, ids } = opened
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      await near(web, 'MANAGE PLAYERS')
      await contains(web, 'Mike Trout')
      await contains(web, 'Ichiro Suzuki')
      await ctx.checkpoint('manage-players', {
        expect: [{ text: 'MANAGE PLAYERS' }],
        readBack: async () => {
          const managed = await api(web, 'GET', `/manage/team/${ids.teamA}`)
          const people = managed.body.people as Array<{
            userId: string
            emails: string[]
            teams: Array<{ id: string; isPlayer: boolean }>
          }>
          const person = (role: string): (typeof people)[number] => {
            const found = people.find(
              row => row.userId === world.accounts[role].userId
            )
            if (found == null) throw new Error(`${role} not managed`)
            return found
          }
          // Every player, the one with no address among them.
          expect(person('coach').emails).lengthOf(0)
          expect(person('player').emails).not.lengthOf(0)
          for (const [role, playing] of [
            ['coach', true],
            ['player', true],
            ['member', false]
          ] as const)
            expect(
              person(role).teams.find(team => team.id === ids.teamA)?.isPlayer,
              role
            ).equals(playing)
        }
      })
      await tap(web, 'Remove Mike Trout')
      await contains(web, `Remove Mike Trout from ${opened.team}?`)
      await ctx.checkpoint('remove-player-modal', {
        expect: [
          { text: `.*${literal(`Remove Mike Trout from ${opened.team}?`)}.*` }
        ]
      })
      await tap(web, 'Cancel')
      await tap(web, 'Remove Mike Trout')
      await web.m.tapOn({
        css: '[aria-modal="true"] [data-testid="settings-pill-button"]',
        timeout: 10000
      })
      await contains(web, `Mike Trout was removed from ${opened.team}`)
    },
    'spectator-invite-links': async ctx => {
      const opened = await harbor(ctx)
      const { web, ids } = opened
      const invites = `/groups/team/${ids.teamA}/settings/invites`
      await go(opened, web, invites, 'Invite Spectators')
      await tap(web, 'Create invite link')
      await fill(web, 'Label', 'Families')
      await tap(web, 'Create')
      await contains(web, 'Families')
      await sql(
        ctx,
        `update invites set uses = 13 where scope_id = $1 and label = 'Families'`,
        [ids.teamA]
      )
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      await go(opened, web, invites, 'Used 13 times')
      await ctx.checkpoint('invite-spectators', {
        expect: [{ text: '.*Used 13 times.*' }]
      })
      await tap(web, 'Disable invite link Families')
      await tap(web, 'Confirm disable')
      await gone(web, 'Used 13 times')
    },
    'leave-parent-league': async ctx => {
      const opened = await harbor(ctx)
      const { web, ids } = opened
      await go(opened, web, settingsPath(opened), 'TEAM DETAILS')
      expect(
        await evaluate(web, () => {
          const copy = document.body.textContent
          return copy === null
            ? false
            : copy.indexOf('DIVISION PARTICIPATION') <
                copy.indexOf('PARENT ORGANIZATIONS')
        })
      ).equals(true)
      await near(web, `Leave ${opened.league}`)
      await ctx.checkpoint('team-settings-bottom', {
        expect: [{ text: literal(`Leave ${opened.league}`) }]
      })
      await tap(web, `Leave ${opened.league}`)
      await contains(web, `will no longer manage ${opened.team}`)
      await ctx.checkpoint('leave-parent-modal', {
        expect: [
          { text: `.*${literal(`will no longer manage ${opened.team}`)}.*` }
        ]
      })
      await tap(web, 'Cancel')
      await tap(web, `Leave ${opened.league}`)
      await web.m.tapOn({
        css: '[aria-label="Review relationship changes"] [data-testid="settings-pill-button"]',
        timeout: 10000
      })
      await web.web.waitFor(
        (label: string) =>
          document.querySelector(`[aria-label="${label}"]`) == null,
        { timeout: 15000 },
        `Leave ${opened.league}`
      )
      await go(
        opened,
        web,
        `/groups/division/${ids.divisionA}/settings`,
        'DIVISION DETAILS'
      )
      expect(await labelled(web, 'Toronto, Ontario, Canada')).equals(false)
      await ctx.checkpoint('division-settings-details', {
        expect: [{ text: 'DIVISION DETAILS' }]
      })
      await go(
        opened,
        web,
        `/groups/league/${ids.leagueA}/settings`,
        'LEAGUE DETAILS'
      )
      await ctx.checkpoint('league-settings-top', {
        expect: [{ text: 'LEAGUE DETAILS' }]
      })
    },
    'placeholder-teams': async ctx => {
      const opened = await harbor(ctx)
      const { web, ids } = opened
      for (const [kind, id, title] of [
        ['division', ids.divisionA, opened.division],
        ['league', ids.leagueA, opened.league]
      ] as const) {
        await go(opened, web, `/groups/${kind}/${id}?tab=teams`, title)
        await near(web, 'Create team')
        await tap(web, 'Create team')
        await tap(web, 'Placeholder team')
        await contains(web, 'Create Placeholder Team')
        await fill(
          web,
          'Team name',
          `${kind === 'division' ? 'Division' : 'League'} Placeholder ${opened.nonce}`
        )
        await tap(web, 'Continue')
        await contains(web, 'Choose this team')
        // The placeholder starts from its group's city.
        expect(await labelled(web, 'Toronto, Ontario, Canada')).equals(true)
        await ctx.checkpoint(`placeholder-${kind}-location`, {
          expect: [{ text: '.*Choose this team.*' }]
        })
        await tap(web, 'Previous step')
        await tap(web, 'Cancel')
      }
    },
    'unknown-invite-link': async ctx => {
      const opened = await openSettings(ctx)
      await go(
        opened,
        opened.web,
        '/i/unknown-placeholder',
        'Invalid invite link'
      )
      await ctx.checkpoint('unknown-invitation', {
        expect: [{ text: '.*Invalid invite link.*' }]
      })
    }
  }
})
