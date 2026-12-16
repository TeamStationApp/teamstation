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
 * How a double forfeit counts, as its lock says: the one switch read out of
 * the lock, and only for a double forfeit, so no other row's lock is read.
 * `noResult` counts for nobody; anything else, a lock without the switch or
 * none at all, is Baseball's `lossForBoth`, as `readLock` reads it.
 * `countsNothingSql` and `officialResultOf` both read this.
 */
export const doubleForfeitSql = sql<
  string | null
>`(case when games.official_result = 'doubleForfeit' then games.locked_rules->'rules'->>'doubleForfeit' end)`

/** The columns `officialResultOf` reads. */
export const OFFICIAL_COLUMNS = [
  'games.official_result',
  'games.forfeiting_team_id',
  'games.official_home_score',
  'games.official_away_score',
  doubleForfeitSql.as('double_forfeit'),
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
  /** `doubleForfeitSql`. */
  double_forfeit: string | null
  status: string
}

/** A game row's official result, or null unless it is final and holds one. */
export function officialResultOf(row: OfficialColumns): OfficialResult | null {
  if (row.status !== 'final' || row.official_result == null) return null
  const homeScore = row.official_home_score ?? 0
  const awayScore = row.official_away_score ?? 0
  if (row.official_result === 'forfeit')
    return {
      kind: 'forfeit',
      forfeitingTeamId: row.forfeiting_team_id,
      homeScore,
      awayScore,
      doubleForfeit: null
    }
  return {
    kind: 'doubleForfeit',
    forfeitingTeamId: null,
    homeScore,
    awayScore,
    // Baseball's way unless the lock says otherwise, as `countsNothingSql`.
    doubleForfeit:
      row.double_forfeit === 'noResult' ? 'noResult' : 'lossForBoth'
  }
}

/**
 * Whether the game is an exhibition: flagged so, or locked under rules that
 * say so (a division pair's exhibition lives only there). Never null.
 */
export const exhibitionSql = sql<boolean>`coalesce(games.exhibition or (games.locked_rules->>'exhibition') = 'true', false)`

/**
 * Whether the game has been played as standings and records count it: a
 * forfeit or double forfeit entered ahead of its game's start is not played
 * (and so not counted) until that start passes; every other game is. Never
 * null.
 */
export const playedSql = sql<boolean>`(games.official_result is null or games.start_at is null or games.start_at <= now())`

/**
 * Whether the game is a double forfeit that counts for nobody. Never null.
 * The lock is read only for a double forfeit: a game with no official result
 * is false before it is reached.
 */
export const countsNothingSql = sql<boolean>`(case when games.official_result = 'doubleForfeit' then coalesce(games.locked_rules->'rules'->>'doubleForfeit' = 'noResult', false) else false end)`
