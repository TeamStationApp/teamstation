import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { insert, newId, stackSql } from '../umpires/seed'
import { programSeason } from './programSeason'

export async function seedRoom(
  ctx: HarnessContext,
  world: FixtureManifest,
  name = 'Spring draft'
): Promise<{ draft: string; path: string }> {
  const sql = stackSql(ctx)
  const { league, hawks } = world.ids
  const draft = newId('draft')
  await insert(sql, 'league_drafts', {
    id: draft,
    name,
    league_id: league,
    season_id: await programSeason(ctx, world)
  })
  await insert(sql, 'draft_teams', {
    draft_id: draft,
    team_id: hawks,
    position: 0
  })
  const incumbent = await sql(
    "select user_id from scope_roles where scope_type='team' and scope_id=$1 and is_head_coach",
    [hawks]
  )
  if (incumbent.rows[0]?.user_id !== world.accounts.lou.userId) {
    await sql(
      "update scope_roles set is_head_coach=false where scope_type='team' and scope_id=$1 and is_head_coach",
      [hawks]
    )
    await insert(sql, 'scope_roles', {
      id: newId('role'),
      scope_type: 'team',
      scope_id: hawks,
      role: 'coach',
      is_head_coach: true,
      user_id: world.accounts.lou.userId,
      granted_by: world.accounts.ada.userId
    })
  }
  return { draft, path: '/groups/league/' + league + '/drafts/' + draft }
}
