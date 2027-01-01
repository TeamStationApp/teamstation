import { type RawBuilder, sql } from 'kysely'

import type { OfficialResult } from '../../common/officialResult'

/**
 * Reading a game's official result. One rule for every reader: an official
 * result counts, and is served, only while its game is final. The migration
 * holds a result only on a final game, so this is the same rule twice: a
 * reader that met a row mid-change still never counts a stale one.
 */

/** A side's score as the lists and standings count it: the official one of a final game that holds one. */
export const officialScoreSql = (
  side: 'home' | 'away'
): RawBuilder<number | null> =>
  side === 'home'
    ? sql<
        number | null
      >`(case when games.status = 'final' and games.official_result is not null then games.official_home_score else games.home_score end)`
    : sql<
        number | null
      >`(case when games.status = 'final' and games.official_result is not null then games.official_away_score else games.away_score end)`

/**
 * The status a game's plays give it, as `status`: under a forfeit, the one
 * undoing it restores (a result no forfeit entered was held by a final
 * game). Read from the row whole, so a migration older than these columns
 * may run it: its games hold no official result.
 */
export const playedStatus =
  sql<string>`(case when games.status = 'final' and to_jsonb(games) ->> 'official_result' is not null then coalesce(to_jsonb(games) ->> 'status_before_forfeit', 'final') else games.status end)`.as(
    'status'
  )

/** The columns `officialResultOf` reads. */
export const OFFICIAL_COLUMNS = [
  'games.official_result',
  'games.forfeiting_team_id',
  'games.official_home_score',
  'games.official_away_score',
  'games.status'
] as const

/** The official columns, cleared: what a reset and an undo write. */
export const OFFICIAL_CLEARED = Object.freeze({
  official_result: null,
  forfeiting_team_id: null,
  official_home_score: null,
  official_away_score: null,
  status_before_forfeit: null
})

export interface OfficialColumns {
  official_result: 'forfeit' | 'doubleForfeit' | null
  forfeiting_team_id: string | null
  official_home_score: number | null
  official_away_score: number | null
  status: string
}

/** A game row's official result, or null unless it is final and holds one. */
export function officialResultOf(row: OfficialColumns): OfficialResult | null {
  if (row.status !== 'final' || row.official_result == null) return null
  const homeScore = row.official_home_score ?? 0
  const awayScore = row.official_away_score ?? 0
  return {
    kind: row.official_result,
    forfeitingTeamId:
      row.official_result === 'forfeit' ? row.forfeiting_team_id : null,
    homeScore,
    awayScore
  }
}

/**
 * Whether the game has been played as standings and records count it: a
 * forfeit or double forfeit entered ahead of its game's start is not played
 * (and so not counted) until that start passes; every other game is. Never
 * null.
 */
export const playedSql = sql<boolean>`(games.official_result is null or games.start_at is null or games.start_at <= now())`
