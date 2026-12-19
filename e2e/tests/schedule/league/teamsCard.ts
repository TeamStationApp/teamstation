import { expect } from 'chai'

import { readJson } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import {
  api,
  go,
  literal,
  type Opened,
  openSettings,
  sql
} from '../../account/settings/settingsScreens'

/**
 * The league of the `settings-league` world and its Teams card, for the
 * `schedule/league/*` Teams card specs in the desktop browser and in Safari
 * on the iPhone (`leagueTeamsSharedCard.e2e.ts`).
 */

export const SIZE = { width: 390, height: 844 }

export interface League extends Opened {
  team: string
  league: string
  division: string
  kept: string
}

/** The world's league, with an external team it keeps beside Winter Wolves. */
export async function league(ctx: HarnessContext): Promise<League> {
  const opened = await openSettings(ctx, { size: SIZE })
  const { web, ids, nonce } = opened
  // SectionHeader draws its title in capitals (`title.toUpperCase()`).
  await go(opened, web, '/account', 'EMAIL ADDRESSES')
  const kept = `Willow Woods Westward Wanderers ${nonce}`
  const made = await api(web, 'POST', '/teams', {
    kind: 'team',
    name: kept,
    external: true,
    custodian: { kind: 'league', id: ids.leagueA },
    idempotencyKey: `kept-team-${nonce}`
  })
  expect(made.status, JSON.stringify(made.body)).equals(201)
  await sql(
    ctx,
    'insert into division_teams (division_id, team_id, active) values ($1, $2, true)',
    [ids.divisionA, made.body.id as string]
  )
  return {
    ...opened,
    team: `Winter Wolves ${nonce}`,
    league: `Willow Woods ${nonce}`,
    division: `Winter Weekends ${nonce}`,
    kept
  }
}

/** Where `navigationAndLeave` leaves the scenario, for its checkpoint. */
export interface Left {
  /** The maestro-d session the walk drove. */
  m: any
  /** The team the walk took out of the league. */
  team: string
  /** The league it left. */
  leagueId: string
  /** The team's parents, read back through the API as the admin. */
  parents: () => Promise<string[]>
}

/**
 * Add and Create open their screens, a team and its division open their
 * pages, and Leave asks first: its Cancel writes nothing. Then Leave again
 * and Break relationship; the spec checks the team has left the league. In
 * the desktop browser on `web-chromium`, in Safari on the leased iPhone on
 * `web-safari-ios`.
 */
export async function navigationAndLeave(ctx: HarnessContext): Promise<Left> {
  const opened = await league(ctx)
  const { ids, origin, world } = opened
  const teamsTab = `${origin}/groups/league/${ids.leagueA}?tab=teams`
  const phone = ctx.surface === 'web-safari-ios'
  const m = phone
    ? await ctx.mobileBrowser('phone', `${origin}/sign-in`)
    : opened.web.m
  if (phone) await ctx.signIn('admin', m)
  const open = async (): Promise<void> => {
    await m.openLink({
      link: teamsTab,
      ...(phone ? { browser: true } : {})
    })
    await m.assertVisible({
      text: literal(`Open ${opened.team}`),
      timeout: 20000
    })
  }
  const visible = async (text: string): Promise<void> => {
    await m.assertVisible({ text, timeout: 15000 })
  }
  await open()
  await m.tapOn({ text: 'Add team' })
  await visible('.*Search by name or city.*')
  await open()
  await m.tapOn({ text: 'Create team' })
  await visible('.*Placeholder team.*')
  await open()
  await m.tapOn({ text: literal(`Open ${opened.team}`) })
  await visible(`.*${literal(opened.team)}.*`)
  await m.assertNotVisible({ text: literal(`Open ${opened.team}`) })
  await open()
  await m.tapOn({ text: literal(`Open ${opened.division}`) })
  await visible(`.*${literal(opened.division)}.*`)
  await open()
  const leave = literal(`Leave ${opened.team} from ${opened.league}`)
  await m.tapOn({ text: leave })
  await visible('.*Review relationship changes.*')
  await m.tapOn({ text: 'Cancel' })
  await visible(literal(`Open ${opened.team}`))
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts.admin
  )
  const parents = async (): Promise<string[]> =>
    (
      (await readJson(origin, `/api/v1/teams/${ids.teamA}`, {
        headers: { authorization: `Bearer ${token}` }
      })) as { parents: Array<{ id: string }> }
    ).parents.map(row => row.id)
  expect(await parents()).includes(ids.leagueA)
  await m.tapOn({ text: leave })
  await m.tapOn({ text: 'Break relationship' })
  return { m, team: opened.team, leagueId: ids.leagueA, parents }
}
