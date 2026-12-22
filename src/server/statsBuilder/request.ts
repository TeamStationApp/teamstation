import { type Kysely, sql } from 'kysely'

import type { Database } from '../db/database'

/** The notice that is about no one game: any of them may be owed or outdated. */
export const ALL_GAMES = 'all'

/** A game already queued starts over, whatever state it had reached. */
const askAgain = sql`
    on conflict (game_id) do update
      set requested_generation = game_stats_state.requested_generation + 1,
          status = 'pending',
          attempts = 0,
          retry_at = null::timestamptz,
          requested_at = now()`

/**
 * Ask the stats builder to (re)build one game. The upsert is the durable
 * queue entry; `pg_notify` only wakes a listening builder. Postgres delivers
 * the notify when the surrounding transaction commits, so a rolled-back post
 * never wakes anyone.
 */
export async function requestGameStats(
  db: Kysely<Database>,
  gameId: string
): Promise<void> {
  await sql`
    insert into game_stats_state (
      game_id, requested_generation, status, attempts, retry_at, requested_at
    )
    values (${gameId}, 1, 'pending', 0, null::timestamptz, now())
    ${askAgain}
  `.execute(db)
  await sql`select pg_notify('game_stats', ${gameId})`.execute(db)
}

/**
 * `requestGameStats` for many games in one write and one wake-up statement,
 * each game still woken by its own notice. A game no longer there is skipped.
 */
export async function requestGamesStats(
  db: Kysely<Database>,
  gameIds: readonly string[]
): Promise<void> {
  if (gameIds.length === 0) return
  await sql`
    insert into game_stats_state (
      game_id, requested_generation, status, attempts, retry_at, requested_at
    )
    select id, 1, 'pending', 0, null::timestamptz, now()
    from games where id = any(${[...gameIds]}::text[])
    ${askAgain}
  `.execute(db)
  await sql`select pg_notify('game_stats', id) from games where id = any(${[...gameIds]}::text[])`.execute(
    db
  )
}

/**
 * Ask for every game that has at least one play. One notify wakes the builder;
 * the rows are what it drains.
 */
export async function requestAllGameStats(db: Kysely<Database>): Promise<void> {
  await sql`
    insert into game_stats_state (
      game_id, requested_generation, status, attempts, retry_at, requested_at
    )
    select distinct "gameId", 1, 'pending', 0, null::timestamptz, now()
    from events
    ${askAgain}
  `.execute(db)
  await wakeGameStats(db)
}

/**
 * Wake the builder with nothing of its own asked for: it then looks for games
 * counted by what no longer holds (a division's old hard-hit speed). Whatever
 * can leave a game so, and does not ask for that game itself, calls this.
 */
export async function wakeGameStats(db: Kysely<Database>): Promise<void> {
  await sql`select pg_notify('game_stats', ${ALL_GAMES})`.execute(db)
}
