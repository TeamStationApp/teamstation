import { type Kysely, sql } from 'kysely'

import { OPEN_SIDE_NAME, wireSideId } from '../../common/openSides'
import { crossDivisionScope } from '../access'
import type { Database } from '../db/database'

/**
 * What a scoreboard needs from its game: when, whether, who and the score,
 * and the teams and division that decide who may see it (a `GameScope`).
 * An open side is a team named TBD with the id `''` (`wireSideId`).
 */
export interface GameRecord {
  /** Milliseconds. */
  startAt: number
  status: string
  homeTeamId: string
  awayTeamId: string
  divisionId: string | null
  crossDivisionId?: string | null
  homeTeam: string
  awayTeam: string
  homeScore: number | null
  awayScore: number | null
}

/**
 * Whether `gameId` could be one of our ids at all (`makeId` gives a short
 * prefix and base64url). Anything else, a NUL byte or a control character or
 * a page of text, is no game: it is answered as unknown without asking
 * Postgres, which would refuse some of it with an error.
 */
export function mayBeGameId(gameId: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(gameId)
}

/** The game's record, or undefined when there is no such game. */
export async function gameRecord(
  db: Kysely<Database>,
  gameId: string
): Promise<GameRecord | undefined> {
  if (!mayBeGameId(gameId)) return undefined
  const row = await db
    .selectFrom('games')
    // An open side joins no team: the game is TBD with no plays yet, and
    // its board opens as any other game's does.
    .leftJoin('teams as home', 'home.id', 'games.home_team_id')
    .leftJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      'games.start_at as startAt',
      'games.status as status',
      'games.home_team_id as homeTeamId',
      'games.away_team_id as awayTeamId',
      'games.division_id as divisionId',
      crossDivisionScope.as('crossDivisionId'),
      sql<string>`coalesce(home.name, ${OPEN_SIDE_NAME})`.as('homeTeam'),
      sql<string>`coalesce(away.name, ${OPEN_SIDE_NAME})`.as('awayTeam'),
      'games.home_score as homeScore',
      'games.away_score as awayScore'
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (row == null) return undefined
  return {
    ...row,
    homeTeamId: wireSideId(row.homeTeamId),
    awayTeamId: wireSideId(row.awayTeamId),
    startAt: new Date(row.startAt).getTime()
  }
}
