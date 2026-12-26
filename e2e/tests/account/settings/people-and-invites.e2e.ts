import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  contains,
  exists,
  expectCancel,
  go,
  labelled,
  literal,
  near,
  type Opened,
  openSettings,
  sql,
  tap
} from './settingsScreens'

/**
 * A team's people and links (`settingsCleanup4.e2e.ts`'s E5–E8 and
 * `settingsCleanup3.e2e.ts`'s Cancel checks on the same dialogs): removing a
 * player, disabling a link, withdrawing an invitation and taking a role away
 * each ask first, their Cancel writing nothing, and the confirmed one
 * changes only the row it names.
 */

interface People extends Opened {
  team: string
  links: { families: string; guests: string; familiesId: string }
  invited: { first: string; second: string }
}

/** The team as `settingsCleanup4` set it up, under this world's nonce. */
async function people(ctx: HarnessContext): Promise<People> {
  const opened = await openSettings(ctx)
  const { web, ids, nonce, world } = opened
  const { mintUserId } = await import('../../../../src/server/users/mintUserId')
  await sql(
    ctx,
    `insert into memberships (id, user_id, team_id, role, is_player)
     values ($1, $2, $3, 'member', true)`,
    [makeId('membership'), world.accounts.member.userId, ids.teamA]
  )
  // A player with no address and no sign-in, as `insertFixtureUsers` made him.
  const noEmail = mintUserId()
  await sql(
    ctx,
    `insert into users (id, display_name, first_name, last_name, login_enabled, is_admin)
     values ($1, 'Mookie Betts', 'Mookie', 'Betts', false, false)`,
    [noEmail]
  )
  await sql(
    ctx,
    `insert into memberships (id, user_id, team_id, role, is_player)
     values ($1, $2, $3, 'member', true)`,
    [makeId('membership'), noEmail, ids.teamA]
  )
  await go(opened, web, '/account', 'EMAIL ADDRESSES')
  const role = await api(
    web,
    'PUT',
    `/manage/team/${ids.teamA}/people/${world.accounts.member.userId}/roles/coach`,
    {}
  )
  expect(role.status, JSON.stringify(role.body)).lessThan(300)
  const links = {
    families: `rowsone${nonce}`,
    guests: `rowstwo${nonce}`,
    familiesId: ''
  }
  for (const [code, label] of [
    [links.families, 'Families'],
    [links.guests, 'Guests']
  ]) {
    const made = await api(web, 'POST', '/invites', {
      scopeType: 'team',
      scopeId: ids.teamA,
      code,
      label
    })
    expect(made.status, JSON.stringify(made.body)).lessThan(300)
    if (label === 'Families') links.familiesId = made.body.id
  }
  const invited = {
    first: ctx.address('settings-first-invite'),
    second: ctx.address('settings-second-invite')
  }
  for (const address of [invited.first, invited.second]) {
    const added = await api(web, 'POST', `/manage/team/${ids.teamA}/people`, {
      email: address
    })
    expect(added.status, JSON.stringify(added.body)).lessThan(300)
  }
  // Oldest first, as the legacy run dated them.
  for (const [index, address] of [invited.first, invited.second].entries())
    await sql(
      ctx,
      'update invites set created_at = $3 where scope_id = $1 and for_email = $2',
      [ids.teamA, address, `2026-10-0${index + 3}T00:00:00Z`]
    )
  for (const [index, label] of ['Families', 'Guests'].entries())
    await sql(
      ctx,
      'update invites set created_at = $3 where scope_id = $1 and label = $2',
      [ids.teamA, label, `2026-10-0${index + 1}T00:00:00Z`]
    )
  return { ...opened, team: `Winter Wolves ${nonce}`, links, invited }
}

async function rostered(opened: Opened, userId: string): Promise<boolean> {
  const roster = await api(
    opened.web,
    'GET',
    `/teams/${opened.ids.teamA}/roster`
  )
  return (roster.body as Array<{ userId: string }>).some(
    row => row.userId === userId
  )
}

async function pending(opened: Opened): Promise<string[]> {
  const page = await api(opened.web, 'GET', `/manage/team/${opened.ids.teamA}`)
  return (page.body.pending as Array<{ email: string }>).map(row => row.email)
}

async function teamRoles(
  opened: Opened,
  userId: string
): Promise<{ status: number; roles: string[] }> {
  const profile = await api(
    opened.web,
    'GET',
    `/teams/${opened.ids.teamA}/people/${userId}`
  )
  if (profile.status !== 200) return { status: profile.status, roles: [] }
  const section = (
    profile.body.sections as Array<{ level: string; roles: string[] }>
  ).find(row => row.level === 'team')
  return { status: 200, roles: section?.roles ?? [] }
}

export default defineHarness({
  id: 'account/settings/people-and-invites',
  title:
    'A team’s players, links, invitations and roles are removed only after confirming, and Cancel writes nothing',
  kind: 'e2e',
  covers: [
    'src/app/screens/ManagePlayers.tsx',
    'src/app/screens/PlayerRemoveFromTeam.tsx',
    'src/app/screens/InviteSpectatorsScreen.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/PlayerTeamRoles.tsx',
    'src/server/routes/manage.ts',
    'src/server/routes/invites.ts',
    'src/server/routes/people.ts',
    'src/server/invites/personRequests.ts'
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
  faults: [],
  manual: false,
  scenarios: {
    'remove-player': async ctx => {
      const opened = await people(ctx)
      const { web, ids, world } = opened
      const ichiro = world.accounts.player
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'MANAGE PLAYERS'
      )
      await near(web, `Remove ${world.accounts.member.displayName}`)
      // Every player, the one with no address among them.
      await contains(web, 'Mookie Betts')
      await ctx.checkpoint('manage-players', {
        expect: [{ text: 'MANAGE PLAYERS' }]
      })
      await tap(web, `Remove ${ichiro.displayName}`)
      await contains(web, `Remove ${ichiro.displayName} from ${opened.team}?`)
      await expectCancel(web, true)
      await ctx.checkpoint('player-removal-confirm', {
        expect: [
          {
            text: `.*${literal(`Remove ${ichiro.displayName} from ${opened.team}?`)}.*`
          }
        ]
      })
      await tap(web, 'Cancel')
      expect(await rostered(opened, ichiro.userId)).equals(true)
      await tap(web, `Remove ${ichiro.displayName}`)
      await web.m.tapOn({
        css: '[role="dialog"] [data-testid="settings-pill-button"]',
        timeout: 10000
      })
      await ctx.checkpoint('player-removed', {
        expect: [{ text: 'MANAGE PLAYERS' }],
        readBack: async () => {
          await eventually(async () => {
            expect(await rostered(opened, ichiro.userId)).equals(false)
          })
          expect(await rostered(opened, world.accounts.member.userId)).equals(
            true
          )
        }
      })
    },
    'remove-from-player-page': async ctx => {
      const opened = await people(ctx)
      const { web, ids, world } = opened
      const ichiro = world.accounts.player
      await go(
        opened,
        web,
        `/players/${ichiro.userId}?onTeam=${ids.teamA}&tab=settings`,
        `Remove from ${opened.team}`
      )
      await near(web, `Remove from ${opened.team}`)
      await tap(web, `Remove from ${opened.team}`)
      await contains(web, `Remove ${ichiro.displayName} from ${opened.team}?`)
      await expectCancel(web, true)
      await ctx.checkpoint('cancel-player-page', {
        expect: [
          {
            text: `.*${literal(`Remove ${ichiro.displayName} from ${opened.team}?`)}.*`
          }
        ]
      })
      await tap(web, 'Cancel')
      expect(await rostered(opened, ichiro.userId)).equals(true)
    },
    'disable-invite-link': async ctx => {
      const opened = await people(ctx)
      const { web, ids, links } = opened
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings/invites`,
        'Families'
      )
      await ctx.checkpoint('invite-links', {
        expect: [{ text: '.*Families.*' }, { text: '.*Guests.*' }]
      })
      await tap(web, `Copy the invite link ${links.families}`)
      await contains(web, 'Copied')
      await tap(web, 'Create invite link')
      await contains(web, 'INVITE CODE')
      await expectCancel(web, false)
      await ctx.checkpoint('cancel-invite-link', {
        expect: [{ text: '.*INVITE CODE.*' }]
      })
      await tap(web, 'Cancel')
      await tap(web, 'Disable invite link Families')
      await contains(web, `Disable Families for ${opened.team}?`)
      await ctx.checkpoint('disable-link-confirm', {
        expect: [
          { text: `.*${literal(`Disable Families for ${opened.team}?`)}.*` }
        ]
      })
      await tap(web, 'Cancel')
      const problem = async (): Promise<unknown> => {
        const list = await api(
          web,
          'GET',
          `/invites?scopeType=team&scopeId=${ids.teamA}`
        )
        return (
          list.body.invites as Array<{ id: string; problem: unknown }>
        ).find(row => row.id === links.familiesId)?.problem
      }
      expect(await problem()).equals(null)
      await tap(web, 'Disable invite link Families')
      await tap(web, 'Confirm disable')
      await ctx.checkpoint('link-disabled', {
        expect: [{ text: '.*Guests.*' }],
        readBack: async () => {
          await eventually(async () => {
            expect(await problem()).not.equals(null)
          })
        }
      })
    },
    'withdraw-invitation': async ctx => {
      const opened = await people(ctx)
      const { web, ids, invited } = opened
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'INVITATIONS WAITING'
      )
      await web.m.scroll({ direction: 'DOWN' })
      await contains(web, invited.first)
      await ctx.checkpoint('invitations', {
        expect: [{ text: `.*${literal(invited.first)}.*` }]
      })
      const withdraw = `Withdraw invitation to ${invited.first}`
      await tap(web, withdraw)
      await contains(web, `${withdraw}?`)
      await ctx.checkpoint('withdraw-invite-confirm', {
        expect: [{ text: `.*${literal(`${withdraw}?`)}.*` }]
      })
      await tap(web, 'Cancel')
      expect(await pending(opened)).includes(invited.first)
      await tap(web, withdraw)
      await tap(web, 'Confirm withdrawal')
      await ctx.checkpoint('invitation-withdrawn', {
        expect: [{ text: literal(withdraw), absent: true }],
        readBack: async () => {
          await eventually(async () => {
            const left = await pending(opened)
            expect(left).not.includes(invited.first)
            expect(left).includes(invited.second)
          })
        }
      })
    },
    'remove-role': async ctx => {
      const opened = await people(ctx)
      const { web, ids, world } = opened
      const member = world.accounts.member
      await go(
        opened,
        web,
        `/teams/${ids.teamA}/people/${member.userId}`,
        member.displayName
      )
      await near(web, 'Coach')
      await web.m.tapOn({ text: 'Coach', role: 'switch' })
      await contains(web, `Remove Coach from ${member.displayName}`)
      await ctx.checkpoint('role-removal', {
        expect: [
          { text: `.*${literal(`Remove Coach from ${member.displayName}`)}.*` }
        ]
      })
      await tap(web, 'Cancel')
      expect((await teamRoles(opened, member.userId)).roles).includes('coach')
      await web.m.tapOn({ text: 'Coach', role: 'switch' })
      await tap(web, 'Confirm removal')
      await ctx.checkpoint('role-removed', {
        expect: [{ text: '.*Coach.*' }],
        readBack: async () => {
          await eventually(async () => {
            expect((await teamRoles(opened, member.userId)).roles).not.includes(
              'coach'
            )
          })
        }
      })
    },
    'last-membership-removed': async ctx => {
      const opened = await people(ctx)
      const { web, ids } = opened
      const { mintUserId } =
        await import('../../../../src/server/users/mintUserId')
      const mays = mintUserId()
      await sql(
        ctx,
        `insert into users (id, display_name, first_name, last_name, login_enabled, is_admin)
         values ($1, 'Willie Mays', 'Willie', 'Mays', true, false)`,
        [mays]
      )
      await sql(
        ctx,
        `insert into memberships (id, user_id, team_id, role, is_player)
         values ($1, $2, $3, 'member', false)`,
        [makeId('membership'), mays, ids.teamA]
      )
      await go(opened, web, `/teams/${ids.teamA}/people/${mays}`, 'Willie Mays')
      await near(web, 'Member')
      await web.m.tapOn({ text: 'Member', role: 'switch' })
      await tap(web, 'Confirm removal')
      await contains(
        web,
        'Change saved. This person is no longer available in this group.'
      )
<<<<<<< origin/develop
      expect(await labelled(web, 'Confirm removal')).equals(false)
      expect(await exists(web, '[role="switch"]')).equals(false)
=======
      // Its sheet leaves the way it came, over the page that says so.
      await eventually(async () => {
        expect(await labelled(web, 'Confirm removal')).equals(false)
      })
      expect(await web.page.$('[role="switch"]')).equals(null)
>>>>>>> paul/schedulingImprovements
      await ctx.checkpoint('final-membership-removed', {
        expect: [{ text: '.*no longer available in this group.*' }],
        readBack: async () => {
          expect((await teamRoles(opened, mays)).status).equals(404)
        }
      })
    },
    'dialog-cancels': async ctx => {
      const opened = await people(ctx)
      const { web, ids } = opened
      const settings = `/groups/team/${ids.teamA}/settings`
      await go(opened, web, settings, 'TEAM DETAILS')
      await tap(web, 'Add picture')
      await contains(web, 'Save photo')
      await expectCancel(web, false)
      await ctx.checkpoint('cancel-photo', {
        expect: [{ text: 'Save photo' }]
      })
      await tap(web, 'Cancel')
      await go(opened, web, `${settings}/people`, 'Add People')
      await near(web, 'Add people')
      await expectCancel(web, false)
      await ctx.checkpoint('cancel-add-people', {
        expect: [{ text: '.*Add People.*' }]
      })
    }
  }
})
