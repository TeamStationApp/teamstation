import { type Kysely, sql } from 'kysely'

import type {
  DivisionResult,
  DivisionTeam
} from '../../common/divisionStandings'
import { crossDivisionScope } from '../access'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'
import {
  OFFICIAL_COLUMNS,
  officialResultOf,
  officialScoreSql,
  playedSql
} from '../games/officialResult'
import { visibleScheduleGame } from '../schedule/visibleGames'

type Participant = DivisionTeam & {
  activeMember: boolean
  parentMember: boolean
  /** Flagged as an exhibition team in this division. */
  exhibition: boolean
  divisionCategory: 'inSeason' | 'exhibition' | 'unscheduled'
  /** Plays a non-exhibition game here, cancelled or not. */
  playsInDivision: boolean
}

/** Rows by the division each is of. */
function byDivision<R extends { division_id: string }>(
  rows: readonly R[]
): Map<string, R[]> {
  const grouped = new Map<string, R[]>()
  for (const row of rows) {
    const list = grouped.get(row.division_id)
    if (list == null) grouped.set(row.division_id, [row])
    else list.push(row)
  }
  return grouped
}

/**
 * Each division's participants, by division id: five reads however many
 * divisions there are. Owned children, competition members and committed
 * participants share one read-only list. A crossover's away team plays in its
 * own division, where the game counts in both, and never in the one the game
 * is filed in. A team's `exhibition` flag is the one its division admin set. A
 * team's games are counted in one grouped read, so the list never reads the
 * divisions' game rows.
 */
async function participantsOf(
  db: Kysely<Database>,
  divisionIds: string[]
): Promise<Map<string, Participant[]>> {
  if (divisionIds.length === 0) return new Map()
  const membership = byDivision(
    await db
      .selectFrom('division_teams')
      .select(['division_id', 'team_id'])
      .where('division_id', 'in', divisionIds)
      .where('active', '=', true)
      .execute()
  )
  const parents = byDivision(
    await db
      .selectFrom('division_team_parents')
      .select(['division_id', 'team_id'])
      .where('division_id', 'in', divisionIds)
      .execute()
  )
  const flags = byDivision(
    await db
      .selectFrom('division_team_flags')
      .select(['division_id', 'team_id'])
      .where('division_id', 'in', divisionIds)
      .where('exhibition', '=', true)
      .execute()
  )
  const sides = await sql<{
    division_id: string
    team_id: string
    scheduled: string | number
    in_division: boolean | null
    plays_in_division: boolean
  }>`
    select division_id, team_id,
           count(*) filter (where status <> 'cancelled') as scheduled,
           bool_or(not exhibition) filter (where status <> 'cancelled') as in_division,
           bool_or(not exhibition) as plays_in_division
    from (
      select division_id, home_team_id as team_id, status, exhibition from games where division_id = any(${divisionIds}::text[])
      union all
      select division_id, away_team_id, status, exhibition from games where division_id = any(${divisionIds}::text[]) and cross_division_id is null
      union all
      select cross_division_id, away_team_id, status, exhibition from games where cross_division_id = any(${divisionIds}::text[]) and counts_in_both
    ) sides
    group by division_id, team_id
  `.execute(db)
  const played = byDivision(sides.rows)
  const ids = [
    ...new Set(
      [membership, parents, played].flatMap(rows =>
        [...rows.values()].flat().map(row => row.team_id)
      )
    )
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
          .orderBy('name')
          .orderBy('id')
          .execute()
  return new Map(
    divisionIds.map((divisionId): [string, Participant[]] => {
      const teamIds = (
        rows: Map<string, Array<{ team_id: string }>>
      ): Set<string> =>
        new Set(rows.get(divisionId)?.map(({ team_id: id }) => id))
      const active = teamIds(membership)
      const parented = teamIds(parents)
      const flagged = teamIds(flags)
      const games = new Map(
        played.get(divisionId)?.map(row => [row.team_id, row])
      )
      return [
        divisionId,
        // In the order the teams were read, by name.
        teams
          .filter(
            ({ id }) => active.has(id) || parented.has(id) || games.has(id)
          )
          .map(team => {
            const side = games.get(team.id)
            return {
              ...team,
              activeMember: active.has(team.id),
              parentMember: parented.has(team.id),
              exhibition: flagged.has(team.id),
              // A flagged team is listed with the exhibition teams whatever
              // its games.
              divisionCategory: flagged.has(team.id)
                ? 'exhibition'
                : side?.in_division === true
                  ? 'inSeason'
                  : Number(side?.scheduled ?? 0) > 0
                    ? 'exhibition'
                    : 'unscheduled',
              playsInDivision: side?.plays_in_division === true
            }
          })
      ]
    })
  )
}

/** One division's participants (`participantsOf`). */
export async function divisionParticipants(
  db: Kysely<Database>,
  divisionId: string
): Promise<{ teams: Participant[] }> {
  const found = await participantsOf(db, [divisionId])
  return { teams: found.get(divisionId)! }
}

/** A team the scheduler gives a division's games. */
export interface SchedulingTeam {
  id: string
  name: string
  exhibition: boolean
}

/**
 * The teams the scheduler gives each division's games, by division id: its
 * active and parent-managed teams, not merged away. Each is a participant; the
 * setup answers the exhibition flag for installed apps. Five reads however
 * many divisions there are.
 */
export async function schedulingTeamsOf(
  db: Kysely<Database>,
  divisionIds: string[]
): Promise<Map<string, SchedulingTeam[]>> {
  const found = await participantsOf(db, divisionIds)
  return new Map(
    [...found].map(([divisionId, teams]) => [
      divisionId,
      teams
        .filter(team => team.activeMember || team.parentMember)
        .map(({ id, name, exhibition }) => ({ id, name, exhibition }))
    ])
  )
}

/**
 * The division's games standings count: final, with both scores, oldest
 * first, its own and the crossovers that count in it, each of those with the
 * side that plays in this division: the home team where the game is filed, the
 * away team in the other. A final game's scores are its official ones when it
 * holds an official result, so a forfeit with no plays is a result too; its
 * `officialResult` says how it counts, from its game's start: one entered ahead
 * of the start is not played until then. A game is an exhibition when it is
 * flagged so or its locked rules say so (a division pair's).
 */
export async function divisionResults(
  db: Kysely<Database>,
  divisionId: string
): Promise<DivisionResult[]> {
  const games = await db
    .selectFrom('games')
    .select([
      'games.id',
      'games.home_team_id as homeTeamId',
      'games.away_team_id as awayTeamId',
      'games.start_at as startAt',
      'games.division_id as filedIn',
      'games.cross_division_id as crossDivisionId',
      'games.counts_in_both as countsInBoth',
      ...OFFICIAL_COLUMNS
    ])
    .select(officialScoreSql('home').as('homeScore'))
    .select(officialScoreSql('away').as('awayScore'))
    .select('games.exhibition')
    .where(eb =>
      eb.or([
        eb('division_id', '=', divisionId),
        eb.and([
          eb('cross_division_id', '=', divisionId),
          eb('counts_in_both', '=', true)
        ])
      ])
    )
    .where('games.status', '=', 'final')
    .where(officialScoreSql('home'), 'is not', null)
    .where(officialScoreSql('away'), 'is not', null)
    .where(playedSql)
    .orderBy('games.start_at')
    .orderBy('games.id')
    .execute()
  return games.map(game => ({
    id: game.id,
    homeTeamId: game.homeTeamId,
    awayTeamId: game.awayTeamId,
    startAt: game.startAt.toISOString(),
    status: game.status,
    homeScore: game.homeScore,
    awayScore: game.awayScore,
    exhibition: game.exhibition,
    officialResult: officialResultOf(game),
    side:
      game.crossDivisionId == null || !game.countsInBoth
        ? null
        : game.filedIn === divisionId
          ? 'home'
          : 'away'
  }))
}

/**
 * The games each division's schedule lists as filed in it or as a crossover
 * that counts in it, and their videos, by division id; one with no game is
 * left out. One read however many divisions there are.
 */
export async function divisionGameCounts(
  db: Kysely<Database>,
  divisionIds: string[]
): Promise<Map<string, { games: number; videos: number }>> {
  const counts = new Map<string, { games: number; videos: number }>()
  if (divisionIds.length === 0) return counts
  const rows = await db
    .selectFrom('games')
    .leftJoin('videos', join =>
      join.onRef('videos.game_id', '=', 'games.id').on(isRealVideo)
    )
    .select([
      'games.division_id as divisionId',
      crossDivisionScope.as('crossDivisionId')
    ])
    .select(eb => eb.fn.count<number>('videos.id').as('videoCount'))
    .where(eb =>
      eb.or([
        eb('games.division_id', 'in', divisionIds),
        eb.and([
          eb('games.cross_division_id', 'in', divisionIds),
          eb('games.counts_in_both', '=', true)
        ])
      ])
    )
    .where(visibleScheduleGame())
    .groupBy('games.id')
    .execute()
  const asked = new Set(divisionIds)
  for (const row of rows)
    for (const id of [row.divisionId, row.crossDivisionId]) {
      if (id == null || !asked.has(id)) continue
      const held = counts.get(id) ?? { games: 0, videos: 0 }
      held.games += 1
      held.videos += Number(row.videoCount)
      counts.set(id, held)
    }
  return counts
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
        .select(['division_id as divisionId', 'team_id as teamId'])
        .where('division_id', 'in', divisionIds)
    )
    .union(
      db
        .selectFrom('games')
        .select(['division_id as divisionId', 'home_team_id as teamId'])
        .where('division_id', 'in', divisionIds)
        .$narrowType<{ divisionId: string }>()
    )
    .union(
      db
        .selectFrom('games')
        .select(['division_id as divisionId', 'away_team_id as teamId'])
        .where('division_id', 'in', divisionIds)
        .where('cross_division_id', 'is', null)
        .$narrowType<{ divisionId: string }>()
    )
    .union(
      db
        .selectFrom('games')
        .select(['cross_division_id as divisionId', 'away_team_id as teamId'])
        .where('cross_division_id', 'in', divisionIds)
        .where('counts_in_both', '=', true)
        .$narrowType<{ divisionId: string }>()
    )
  const rows = await db
    .selectFrom(participants.as('participants'))
    .innerJoin('teams', 'teams.id', 'participants.teamId')
    .select('participants.divisionId')
    .select(eb => eb.fn.countAll().as('teams'))
    .where('teams.merged_into', 'is', null)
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
