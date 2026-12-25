import { compareIds } from '../../../src/common/nameOrder'
import { mintUserId } from '../../../src/server/users/mintUserId'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { hierarchyReady } from '../eventWeb'
import { insert, newId, stackSql } from '../umpires/seed'
import { assessmentDay } from './assessmentDay'
import { seedRoom } from './draftRoom'
import { inProgramSeason } from './programSeason'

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
  await insert(sql, 'division_teams', {
    team_id: secondTeamId,
    division_id: regular,
    active: true
  })
  await insert(sql, 'draft_teams', {
    draft_id: draft,
    team_id: secondTeamId,
    position: 1,
    allow_proxy: true
  })
  const year = Number(
    (await sql('select year from divisions where id=$1', [regular])).rows[0]
      .year
  )
  const source = await assessmentDay(ctx, world, 'Age draft readings')
  // Synthetic registration days straddle the August 15 cutoff. The shared
  // account month alone cannot resolve those birthdays, including August 15.
  const sample = [
    {
      first: 'Zack',
      last: 'Greinke',
      age: 12,
      throwing: 4,
      birthMonth: 8,
      day: 14
    },
    {
      first: 'Aaron',
      last: 'Judge',
      age: 12,
      throwing: 4,
      birthMonth: 8,
      day: 15
    },
    {
      first: 'Rod',
      last: 'Carew',
      age: 12,
      throwing: 2,
      birthMonth: 7,
      day: null
    },
    {
      first: 'Cal',
      last: 'Ripken',
      age: 11,
      throwing: null,
      birthMonth: 8,
      day: 16
    },
    {
      first: 'Hank',
      last: 'Aaron',
      age: null,
      throwing: 5,
      birthMonth: null,
      day: null
    },
    {
      first: 'Babe',
      last: 'Ruth',
      age: 12,
      throwing: null,
      birthMonth: 7,
      day: null
    }
  ] as const
  const ids = sample.map(() => mintUserId()).sort(compareIds)
  const players = []
  for (const [
    index,
    { first, last, age, throwing, birthMonth, day }
  ] of sample.entries()) {
    const id = ids[index]
    const name = first + ' ' + last
    await insert(sql, 'users', {
      id,
      first_name: first,
      last_name: last,
      display_name: name,
      login_enabled: false,
      birth_year: birthMonth == null ? null : year - 12,
      birth_month: birthMonth
    })
    if (day != null)
      await insert(sql, 'league_player_registrations', {
        league_id: league,
        user_id: id,
        birth_date: `${year - 12}-08-${day}`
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
  await inProgramSeason(ctx, world, ids)
  return { draft, path, source, year, secondTeamId, players }
}
