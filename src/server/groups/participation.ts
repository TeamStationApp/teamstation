import { type Kysely, sql } from 'kysely'

import { conflict } from '../../common/errors'
import type { Database } from '../db/database'
import { noteScopeChange } from '../socket/syncRevision'

/** A team and a division: one manages the other, or the team plays there. */
export interface TeamDivision {
  teamId: string
  divisionId: string
}

/**
 * Makes each division manage its team, and the team play in it: a team a
 * division manages always plays there. One statement writes each
 * relationship for all the pairs. An ended participation becomes active
 * again, and one that is active keeps its row as it is.
 *
 * This is the only code that adds management, but for two development worlds
 * whose teams play in the division already. It runs in the caller's
 * transaction, under the `creation:parent-graph` lock the caller holds.
 */
export async function addManagement(
  trx: Kysely<Database>,
  pairs: readonly TeamDivision[]
): Promise<void> {
  if (pairs.length === 0) return
  const rows = pairs.map(({ teamId, divisionId }) => ({
    team_id: teamId,
    division_id: divisionId
  }))
  await trx
    .insertInto('division_team_parents')
    .values(rows)
    .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
    .execute()
  await trx
    .insertInto('division_teams')
    .values(rows.map(row => ({ ...row, active: true })))
    .onConflict(oc =>
      oc
        .columns(['division_id', 'team_id'])
        .doUpdateSet({ active: true })
        .where('division_teams.active', '=', false)
    )
    .execute()
  for (const { teamId, divisionId } of pairs)
    noteScopeChange(trx, { teamId, divisionId })
}

/** What a batch changes beside the pairs it adds. */
export interface BatchChanges {
  /** The participations the same batch ends. They do not count. */
  leaving?: readonly TeamDivision[]
  /**
   * The season each division whose season the batch changes will have, null
   * for none. Every other division keeps the one it has.
   */
  seasons?: ReadonlyMap<string, string | null>
}

/**
 * Refuses `pairs` that would have a team play in two divisions of one season,
 * before the trigger would: a 409 naming the team and the division it plays
 * in already, "Tigers already plays in 10U this season", or both divisions
 * when it plays in neither yet. One query reads the pairs beside the teams'
 * participations, so a pair is held to the other pairs too.
 */
export async function refuseManagementConflict(
  db: Kysely<Database>,
  pairs: readonly TeamDivision[],
  { leaving = [], seasons = new Map() }: BatchChanges = {}
): Promise<void> {
  if (pairs.length === 0) return
  const teams = pairs.map(pair => pair.teamId)
  const { rows } = await sql<{
    team: string
    division: string
    other: string
    plays: boolean
  }>`
    with changed as (
      select * from unnest(
        ${[...seasons.keys()]}::text[], ${[...seasons.values()]}::text[]
      ) as t (division_id, season_id)
    ), wanted as (
      select * from unnest(
        ${teams}::text[], ${pairs.map(pair => pair.divisionId)}::text[]
      ) as t (team_id, division_id)
    ), leaving as (
      select * from unnest(
        ${leaving.map(pair => pair.teamId)}::text[],
        ${leaving.map(pair => pair.divisionId)}::text[]
      ) as t (team_id, division_id)
    ), held as (
      select team_id, division_id, bool_or(plays) as plays
      from (
        select team_id, division_id, false as plays from wanted
        union all
        select team_id, division_id, true from division_teams
        where active and team_id = any(${teams}::text[])
          and (team_id, division_id) not in (
            select team_id, division_id from leaving
          )
      ) as every_place
      group by team_id, division_id
    ), placed as (
      select held.team_id, held.division_id, held.plays, d.name,
        changed.division_id is not null as moved,
        case when changed.division_id is null then d.season_id
          else changed.season_id end as season_id
      from held
      join divisions d on d.id = held.division_id
      left join changed on changed.division_id = held.division_id
    )
    select teams.name as team, mine.name as division, theirs.name as other,
      theirs.plays
    from placed mine
    join placed theirs on theirs.team_id = mine.team_id
      and theirs.season_id = mine.season_id
      and theirs.division_id <> mine.division_id
    join teams on teams.id = mine.team_id
    -- The division it plays in leads, one already in the season before one
    -- the batch brings in.
    order by theirs.plays desc, theirs.moved, teams.name, mine.name,
      theirs.name, theirs.division_id
    limit 1`.execute(db)
  const found = rows.at(0)
  if (found == null) return
  throw conflict(
    found.plays
      ? `${found.team} already plays in ${found.other} this season`
      : `${found.team} cannot play in both ${found.division} and ${found.other} this season`
  )
}
