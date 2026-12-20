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
 * The league of the `settings-league` world and its team's Parent
 * Organizations card, for the `schedule/league/*` card specs in the desktop
 * browser and in Safari on the iPhone (`leagueTeamsSharedCard.e2e.ts`).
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
  /** The Leave label of the league's row, gone once the team has left. */
  leave: string
  /** The league it left. */
  leagueId: string
  /** The team's parents, read back through the API as the admin. */
  parents: () => Promise<string[]>
}

/**
 * The team's Parent Organizations card, on its settings: the league's row
 * asks before the team leaves it, and its Cancel writes nothing. Then Leave
 * again and the sheet's own Leave; the spec checks the team has left the
 * league. A league's page lists no teams (its teams are reached through its
 * divisions), so this card is where a team leaves its league. In the
 * desktop browser on `web-chromium`, in Safari on the leased iPhone on
 * `web-safari-ios`.
 */
export async function navigationAndLeave(ctx: HarnessContext): Promise<Left> {
  const opened = await league(ctx)
  const { ids, origin, world } = opened
  const settings = `${origin}/groups/team/${ids.teamA}/settings`
  const phone = ctx.surface === 'web-safari-ios'
  const m = phone
    ? await ctx.mobileBrowser('phone', `${origin}/sign-in`)
    : opened.web.m
  if (phone) await ctx.signIn('admin', m)
  const leave = literal(`Leave ${opened.league}`)
  const visible = async (text: string): Promise<void> => {
    await m.assertVisible({ text, timeout: 15000 })
  }
  await m.openLink({
    link: settings,
    ...(phone ? { browser: true } : {})
  })
  await m.scrollUntilVisible({ element: { text: leave }, timeout: 20000 })
  await m.tapOn({ text: leave })
  await visible(`.*${literal(`will no longer manage ${opened.team}`)}.*`)
  await m.tapOn({ text: 'Cancel' })
  await m.assertNotVisible({
    text: `.*${literal(`will no longer manage ${opened.team}`)}.*`
  })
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
  await visible(`.*${literal(`will no longer manage ${opened.team}`)}.*`)
  // The sheet's confirm button, its first: it bears the row's label, which
  // a match on its words would find on the row under the sheet first.
  await m.tapOn({
    css: '[aria-label="Review relationship changes"] [role="button"]'
  })
  return { m, team: opened.team, leave, leagueId: ids.leagueA, parents }
}
