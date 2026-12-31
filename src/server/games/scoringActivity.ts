import { type RawBuilder, sql, type SqlBool } from 'kysely'

import { SUBSTITUTION_TYPES } from '../../common/gumboPlay'

/**
 * Shared by status writes and every LIVE projection, including after undo. A
 * `score_correction` play is activity too: a game reopened with its score
 * carried (`reopenGame`) is under way before its next pitch.
 */
export function scoringActivitySql(
  currentPlay: RawBuilder<unknown>
): RawBuilder<boolean> {
  return sql<boolean>`(
    exists(select 1 from events where events."gameId" = games.id
      and (ts_play_has_started(events.gumbo)
        or events."eventType" = 'score_correction'))
    or ts_play_has_started(${currentPlay})
  )`
}

export const hasScoringEventsSql = scoringActivitySql(
  sql.ref('games.currentPlay')
)

/**
 * The `hasScoringEvents` a reader is sent, which offers a game's Plays and
 * says which section comes first: a final game that holds no more than a score
 * put right, as one reopened by mistake and ended again, has no play to show.
 */
export const showsScoringSql = sql<boolean>`(
    case when games.status = 'final' then
      exists(select 1 from events where events."gameId" = games.id
        and ts_play_has_started(events.gumbo))
      or ts_play_has_started(${sql.ref('games.currentPlay')})
    else ${hasScoringEventsSql} end
  )`

/**
 * A stored play with a result of its own: an intentional walk begins no game
 * by `hasScoringEventsSql`'s reading, and is on the record all the same, with
 * the game's lineup past reconciling. A lineup change stored ahead of a first
 * pitch is neither.
 */
export const isRealPlaySql = sql<SqlBool>`coalesce(
    events.gumbo->'result'->>'eventType', ''
  ) not in (${sql.join(SUBSTITUTION_TYPES.map(type => sql.lit(type)))})`
