import { type Kysely, sql } from 'kysely'

import type {
  DivisionResult,
  DivisionTeam
} from '../../common/divisionStandings'
import type { Database } from '../db/database'
import { isOpenSideTeam, isTbdPlaceholder } from '../games/namedSides'

/**
 * Owned children, competition members and committed participants share one
 * read-only list. A team's `exhibition` flag is the one its division admin set.
 * A team's games are counted in one grouped read, so the list never reads the
 * division's game rows. The placeholder of a game scored against TBD is no
 * team of the division; once renamed it is one its games are played against.
 */
export async function divisionParticipants(
  db: Kysely<Database>,
  divisionId: string
): Promise<{
  teams: Array<
    DivisionTeam & {
      activeMember: boolean
      parentMember: boolean
      /** Flagged as an exhibition team in this division. */
      exhibition: boolean
      divisionCategory: 'inSeason' | 'exhibition' | 'unscheduled'
      /** Plays a non-exhibition game here, cancelled or not. */
      playsInDivision: boolean
    }
  >
}> {
  const membership = await db
    .selectFrom('division_teams')
    .select('team_id')
    .where('division_id', '=', divisionId)
    .where('active', '=', true)
    .execute()
  const parents = await db
    .selectFrom('division_team_parents')
    .innerJoin('teams', 'teams.id', 'division_team_parents.team_id')
    .select('team_id')
    .where('division_id', '=', divisionId)
    .where(eb => eb.not(isOpenSideTeam()))
    .execute()
  const flagged = new Set(
    (
      await db
        .selectFrom('division_team_flags')
        .select('team_id')
        .where('division_id', '=', divisionId)
        .where('exhibition', '=', true)
        .execute()
    ).map(row => row.team_id)
  )
  const sides = await sql<{
    team_id: string
    scheduled: string | number
    in_division: boolean | null
    plays_in_division: boolean
  }>`
    select team_id,
           count(*) filter (where status <> 'cancelled') as scheduled,
           bool_or(not exhibition) filter (where status <> 'cancelled') as in_division,
           bool_or(not exhibition) as plays_in_division
    from (
      select home_team_id as team_id, status, exhibition from games where division_id = ${divisionId}
      union all
      select away_team_id, status, exhibition from games where division_id = ${divisionId}
    ) sides
    group by team_id
  `.execute(db)
  const played = new Map(sides.rows.map(row => [row.team_id, row]))
  const ids = [
    ...new Set([
      ...membership.map(row => row.team_id),
      ...parents.map(row => row.team_id),
      ...played.keys()
    ])
  ]
  const teams =
    ids.length === 0
      ? []
      : await db
          .selectFrom('teams')
          .select([
            'id',
            'name',
            'kind',
            'logo_path as logoPath',
            'short_name as shortName'
          ])
          .where('id', 'in', ids)
          .where('merged_into', 'is', null)
          .where(eb => eb.not(isTbdPlaceholder()))
          .orderBy('name')
          .orderBy('id')
          .execute()
  return {
    teams: teams.map(team => {
      const games = played.get(team.id)
      return {
        ...team,
        activeMember: membership.some(row => row.team_id === team.id),
        parentMember: parents.some(row => row.team_id === team.id),
        exhibition: flagged.has(team.id),
        // A flagged team is listed with the exhibition teams whatever its
        // games.
        divisionCategory: flagged.has(team.id)
          ? 'exhibition'
          : games?.in_division === true
            ? 'inSeason'
            : Number(games?.scheduled ?? 0) > 0
              ? 'exhibition'
              : 'unscheduled',
        playsInDivision: games?.plays_in_division === true
      }
    })
  }
}

/**
 * The division's games standings count: final, with both scores, oldest first.
 */
export async function divisionResults(
  db: Kysely<Database>,
  divisionId: string
): Promise<DivisionResult[]> {
  const games = await db
    .selectFrom('games')
    .select([
      'id',
      'home_team_id as homeTeamId',
      'away_team_id as awayTeamId',
      'start_at as startAt',
      'status',
      'home_score as homeScore',
      'away_score as awayScore',
      'exhibition'
    ])
    .where('division_id', '=', divisionId)
    .where('status', '=', 'final')
    .where('home_score', 'is not', null)
    .where('away_score', 'is not', null)
    // A game with an open side has no result: it was never scored.
    .where('home_team_id', 'is not', null)
    .where('away_team_id', 'is not', null)
    .$narrowType<{ homeTeamId: string; awayTeamId: string }>()
    .orderBy('start_at')
    .orderBy('id')
    .execute()
  return games.map(game => ({ ...game, startAt: game.startAt.toISOString() }))
}

/** Batched card counts use the same canonical identity union as the team collection. */
export async function divisionParticipantCounts(
  db: Kysely<Database>,
  divisionIds: string[]
): Promise<Map<string, number>> {
  if (divisionIds.length === 0) return new Map()
  const participants = db
    .selectFrom('division_teams')
    .select(['division_id as divisionId', 'team_id as teamId'])
    .where('active', '=', true)
    .where('division_id', 'in', divisionIds)
    .union(
      db
        .selectFrom('division_team_parents')
        .innerJoin('teams', 'teams.id', 'division_team_parents.team_id')
        .select(['division_id as divisionId', 'team_id as teamId'])
        .where('division_id', 'in', divisionIds)
        .where(eb => eb.not(isOpenSideTeam()))
    )
    .union(
      db
        .selectFrom('games')
        .select(['division_id as divisionId', 'home_team_id as teamId'])
        .where('division_id', 'in', divisionIds)
        // An open side is no participant.
        .where('home_team_id', 'is not', null)
        .$narrowType<{ divisionId: string; teamId: string }>()
    )
    .union(
      db
        .selectFrom('games')
        .select(['division_id as divisionId', 'away_team_id as teamId'])
        .where('division_id', 'in', divisionIds)
        .where('away_team_id', 'is not', null)
        .$narrowType<{ divisionId: string; teamId: string }>()
    )
  const rows = await db
    .selectFrom(participants.as('participants'))
    .innerJoin('teams', 'teams.id', 'participants.teamId')
    .select('participants.divisionId')
    .select(eb => eb.fn.countAll().as('teams'))
    .where('teams.merged_into', 'is', null)
    .where(eb => eb.not(isTbdPlaceholder()))
    .groupBy('participants.divisionId')
    .execute()
  return new Map(
    rows
      .filter(
        (row): row is typeof row & { divisionId: string } =>
          row.divisionId != null
      )
      .map(row => [row.divisionId, Number(row.teams)])
  )
}
