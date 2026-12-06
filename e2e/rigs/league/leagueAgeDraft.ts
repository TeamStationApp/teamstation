import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { hierarchyReady } from '../eventWeb'
import { insert, newId, stackSql } from '../umpires/seed'
import { assessmentDay } from './assessmentDay'
import { seedRoom } from './draftRoom'

export async function seedAgeRoom(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<{
  draft: string
  path: string
  year: number
  source: string
  secondTeamId: string
  players: Array<{
    id: string
    name: string
    age: number | null
    throwing: number | null
  }>
}> {
  await hierarchyReady(ctx)
  const sql = stackSql(ctx)
  const { draft, path } = await seedRoom(ctx, world, 'Age draft')
  const { regular, league } = world.ids
  const secondTeamId = newId('team')
  await insert(sql, 'teams', {
    id: secondTeamId,
    name: 'Draft Eagles',
    kind: 'full',
    league_id: league
  })
  await insert(sql, 'season_teams', {
    team_id: secondTeamId,
    season_id: regular,
    active: true
  })
  await insert(sql, 'draft_teams', {
    draft_id: draft,
    team_id: secondTeamId,
    position: 1,
    allow_proxy: true
  })
  const year = Number(
    (await sql('select year from seasons where id=$1', [regular])).rows[0].year
  )
  const source = await assessmentDay(ctx, world, 'Age draft readings')
  const sample = [
    ['Zack', 'Greinke', 12, 4],
    ['Aaron', 'Judge', 12, 4],
    ['Rod', 'Carew', 12, 2],
    ['Cal', 'Ripken', 10, null],
    ['Hank', 'Aaron', null, 5],
    ['Babe', 'Ruth', 12, null]
  ] as const
  const ids = sample.map(() => mintUserId()).sort((a, b) => a.localeCompare(b))
  const players = []
  for (const [index, [first, last, age, throwing]] of sample.entries()) {
    const id = ids[index]
    const name = first + ' ' + last
    await insert(sql, 'users', {
      id,
      first_name: first,
      last_name: last,
      display_name: name,
      login_enabled: false,
      birth_year: age == null ? null : year - age,
      birth_month: age == null ? null : 8
    })
    await insert(sql, 'assessment_players', {
      assessment_id: source,
      user_id: id,
      number: 20 + index
    })
    if (throwing != null)
      await insert(sql, 'assessment_entries', {
        assessment_id: source,
        player_id: id,
        assessor_id: world.accounts.uma.userId,
        rating_id: 'arm',
        reading: throwing,
        version: 1
      })
    await insert(sql, 'draft_players', { draft_id: draft, user_id: id })
    await insert(sql, 'draft_player_sources', {
      draft_id: draft,
      user_id: id,
      assessment_id: source
    })
    players.push({ id, name, age, throwing })
  }
  return { draft, path, source, year, secondTeamId, players }
}
