import { type Kysely, sql } from 'kysely'

import type { Database } from '../db/database'

/**
 * A team's record in one division, read from the games themselves.
 *
 * Only a finished game with both scores counts: a scheduled or abandoned one
 * has no result to record. Nothing is stored, so a game that becomes final, a
 * score that is corrected, a game moved between divisions and a team merge all
 * show on the next read, and no script has to be run to catch up.
 */
export interface TeamRecord {
  teamId: string
  divisionId: string | null
  w: number
  l: number
  t: number
  runsFor: number
  runsAgainst: number
}

export interface TeamRecordFilter {
  /** Only these teams. An empty list is nobody. */
  teamIds?: string[]
  /** Omitted keeps the historical inclusion of exhibitions. */
  includeExhibitions?: boolean
  /**
   * One division, or `null` for games with no division. Absent is every
   * division. A crossover that counts in both is each side's own division's.
   */
  divisionId?: string | null
}

/** One row per team per division that has played at least one finished game. */
export async function teamRecords(
  db: Kysely<Database>,
  filter: TeamRecordFilter = {}
): Promise<TeamRecord[]> {
  const { teamIds, divisionId } = filter
  const exhibitionClause =
    filter.includeExhibitions === false ? sql`and exhibition = false` : sql``
  if (teamIds?.length === 0) return []

  // The away side of a counting crossover is its own division's, each arm
  // looked up by an index.
  const clause = (away: boolean): ReturnType<typeof sql> =>
    divisionId === undefined
      ? sql``
      : divisionId === null
        ? sql`and division_id is null`
        : away
          ? sql`and ((division_id = ${divisionId}
                and (cross_division_id is null or not counts_in_both))
              or (cross_division_id = ${divisionId} and counts_in_both))`
          : sql`and division_id = ${divisionId}`

  // Each finished game seen from both sides, so a team's runs for and against
  // are its own score and the other's, whichever side it was on.
  const sides = sql`
    select home_team_id as team_id, division_id,
           home_score as runs_for, away_score as runs_against
    from games
    where status = 'final' and home_score is not null and away_score is not null
      ${clause(false)} ${exhibitionClause}
    union all
    select away_team_id as team_id,
           case when counts_in_both then coalesce(cross_division_id, division_id)
                else division_id end as division_id,
           away_score as runs_for, home_score as runs_against
    from games
    where status = 'final' and home_score is not null and away_score is not null
      ${clause(true)} ${exhibitionClause}
  `
  // An open side has no team whose record it could be.
  const teamClause =
    teamIds == null
      ? sql`where team_id is not null`
      : sql`where team_id in (${sql.join(teamIds)})`

  const result = await sql<{
    teamId: string
    divisionId: string | null
    w: string | number
    l: string | number
    t: string | number
    runsFor: string | number
    runsAgainst: string | number
  }>`
    select team_id as "teamId",
           division_id as "divisionId",
           count(*) filter (where runs_for > runs_against) as w,
           count(*) filter (where runs_for < runs_against) as l,
           count(*) filter (where runs_for = runs_against) as t,
           sum(runs_for) as "runsFor",
           sum(runs_against) as "runsAgainst"
    from (${sides}) as sides
    ${teamClause}
    group by team_id, division_id
    order by team_id, division_id nulls last
  `.execute(db)

  // `count` and `sum` come back as bigint/numeric, which pg hands over as
  // strings; a division is tens of games, so a number holds them exactly.
  return result.rows.map(row => ({
    teamId: row.teamId,
    divisionId: row.divisionId,
    w: Number(row.w),
    l: Number(row.l),
    t: Number(row.t),
    runsFor: Number(row.runsFor),
    runsAgainst: Number(row.runsAgainst)
  }))
}
