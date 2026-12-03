import type { Kysely } from 'kysely'

import type { Database } from '../db/database'
import { noteScopeChange } from '../socket/syncRevision'

/**
 * A change to the Game Rules a league, season, division or team stores, or
 * to a season's division pairs, changes what `GET /games/:gameId` serves for
 * every game below it that is not locked yet. Its readers are told, as a
 * player name privacy change tells the games around it.
 */

/** A level whose stored Game Rules or division pairs changed. */
export type RulesLevel =
  | { kind: 'league'; id: string }
  | { kind: 'season'; id: string }
  | { kind: 'division'; id: string }
  | { kind: 'team'; id: string }

const DAY_MS = 24 * 60 * 60 * 1000
/** `gamesAround`'s window: a game somebody could have open now. */
const BEFORE_MS = 3 * DAY_MS
const AFTER_MS = DAY_MS

/**
 * The divisions and teams whose games a change at this level reaches: a
 * game resolves each side through the division its team plays it for, else
 * the game's own division, else the team's own (or, in none, its league's).
 */
async function reached(
  trx: Kysely<Database>,
  level: RulesLevel
): Promise<{ divisionIds: string[]; teamIds: string[] }> {
  if (level.kind === 'team') return { divisionIds: [], teamIds: [level.id] }
  const divisionIds =
    level.kind === 'division'
      ? [level.id]
      : (
          await trx
            .selectFrom('divisions')
            .select('id')
            .where(
              level.kind === 'season' ? 'season_id' : 'league_id',
              '=',
              level.id
            )
            .execute()
        ).map(row => row.id)
  const members =
    divisionIds.length === 0
      ? []
      : await trx
          .selectFrom('division_teams')
          .select('team_id')
          .where('division_id', 'in', divisionIds)
          .execute()
  const leagueTeams =
    level.kind !== 'league'
      ? []
      : await trx
          .selectFrom('teams')
          .select('id')
          .where('league_id', '=', level.id)
          .execute()
  return {
    divisionIds,
    teamIds: [
      ...new Set([
        ...members.map(row => row.team_id),
        ...leagueTeams.map(row => row.id)
      ])
    ]
  }
}

/**
 * Notes the scope of each game below `level` that is not locked and that
 * somebody could have open now (`gamesAround`'s window), so its screens and
 * the caches behind them read it again with the rules it resolves to now.
 * A locked game folds with its locked rules whatever changes above it.
 * Answers the games noted.
 */
export async function noteUnlockedGamesBelow(
  trx: Kysely<Database>,
  level: RulesLevel,
  now: Date
): Promise<string[]> {
  const { divisionIds, teamIds } = await reached(trx, level)
  if (divisionIds.length === 0 && teamIds.length === 0) return []
  const games = await trx
    .selectFrom('games')
    .select('id')
    .where('locked_at', 'is', null)
    .where('locked_rules', 'is', null)
    .where('start_at', '>=', new Date(now.getTime() - BEFORE_MS))
    .where('start_at', '<=', new Date(now.getTime() + AFTER_MS))
    .where(eb =>
      eb.or([
        ...(teamIds.length === 0
          ? []
          : [
              eb('home_team_id', 'in', teamIds),
              eb('away_team_id', 'in', teamIds)
            ]),
        ...(divisionIds.length === 0
          ? []
          : [eb('division_id', 'in', divisionIds)])
      ])
    )
    .execute()
  for (const game of games) noteScopeChange(trx, { gameId: game.id })
  return games.map(game => game.id)
}
