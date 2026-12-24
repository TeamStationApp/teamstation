import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { insertRows } from '../search/resultLines'
import { insert, newId, stackSql } from '../umpires/seed'

/** The name of the season `programSeason` makes. */
export const PROGRAM_SEASON = 'Demo Season'

/**
 * The season the world's regular division is in, which its league's
 * assessments and drafts belong to. The first call makes it, with the
 * division's own dates, so nothing scheduled in the division moves.
 */
export async function programSeason(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<string> {
  const sql = stackSql(ctx)
  const { league, regular } = world.ids
  const [division] = (
    await sql(
      'select season_id, starts_on::text as starts_on, ends_on::text as ends_on, timezone from divisions where id=$1',
      [regular]
    )
  ).rows
  if (typeof division.season_id === 'string') return division.season_id
  const id = newId('szn')
  await insert(sql, 'seasons', {
    id,
    league_id: league,
    name: PROGRAM_SEASON,
    starts_on: division.starts_on,
    ends_on: division.ends_on,
    timezone: division.timezone
  })
  await sql('update divisions set season_id=$2 where id=$1', [regular, id])
  return id
}

/**
 * Puts people in that season, as adding them to one of its assessments or
 * drafts does: a draft offers and picks only players of its season.
 */
export async function inProgramSeason(
  ctx: HarnessContext,
  world: FixtureManifest,
  userIds: string[]
): Promise<void> {
  const season = await programSeason(ctx, world)
  await insertRows(
    stackSql(ctx),
    'season_players',
    userIds.map(user => ({ season_id: season, user_id: user }))
  )
}
