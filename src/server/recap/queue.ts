import { createHash, randomUUID } from 'node:crypto'

import { type Kysely, type RawBuilder, sql } from 'kysely'

import type { RecapDocument } from '../../common/gameRecap'
import type { Database } from '../db/database'
import { hasRecapPlaysSql } from '../games/scoringActivity'
import { GAME_CHANGES_CHANNEL } from '../socket/gameChanges'
import type { RecapCause } from './model'
import type { StoredScope } from './version'

/**
 * Every write to `game_recaps`. Each is one statement, which also tells the
 * game's viewers (`recap`) when it changes what a reader of the recap sees:
 * a row that turns `pending`, `ready` or `failed`, or goes.
 */

/** The most times one request is tried. */
export const RECAP_ATTEMPTS = 3

/** How long after a correction its recap is due: more may follow it. */
const QUIET = sql.lit('20 seconds')
/** How long an attempt may take before its row is another's to take. */
const LEASE = sql.lit('6 minutes')
/** The wait after a first failure, and after a second. */
const RETRIES = [sql.lit('10 seconds'), sql.lit('60 seconds')]
/** How long a failure not the game's own stands before a visit asks again. */
const REVISIT = sql.lit('10 minutes')

/** The row's columns once a new writing is asked for. */
const ASKED = sql`
  status = 'pending', attempts = 0, lease_id = null, document = null,
  failure = null, context_version = null, names_scope = null,
  updated_at = now()`

type Json = Record<string, unknown>

/** What a recap reads of a stored play. */
function readOf(gumbo: unknown): Json {
  const { tagTargets: _tags, ...play } = gumbo as Json
  const { radarMeasurements: _radar, ...record } = (play.teamStation ??
    {}) as Json
  const events = (play.playEvents ?? []) as Json[]
  return {
    ...play,
    teamStation: record,
    playEvents: events.map(({ pitchData: _pitch, hitData, ...event }) => {
      const { launchSpeed: _speed, ...hit } = (hitData ?? {}) as Json
      return { ...event, hitData: hit }
    })
  }
}

/**
 * A sha256 of a game's stored plays, in index order, as a recap reads them.
 * The speeds a radar gave and the tags are left out: no recap tells of them,
 * and the server writes them into the plays by itself, a radar's shortly
 * after the post that ends the game.
 */
export function recapDigest(plays: ReadonlyArray<{ gumbo: unknown }>): string {
  return createHash('sha256')
    .update(JSON.stringify(plays.map(({ gumbo }) => readOf(gumbo))))
    .digest('hex')
}

/** The notice that this row's recap changed. */
const told = (gameId: RawBuilder<unknown>): RawBuilder<unknown> =>
  sql`pg_notify(${GAME_CHANGES_CHANNEL}, json_build_object('game', ${gameId}, 'kind', 'recap')::text)`

/** One attempt under way: only its holder may write what came of it. */
export interface RecapLease {
  gameId: string
  requestId: string
  leaseId: string
}

/** The row, while this attempt is still the one under way. */
const held = ({
  gameId,
  requestId,
  leaseId
}: RecapLease): RawBuilder<unknown> =>
  sql`game_recaps.game_id = ${gameId}
    and game_recaps.request_id = ${requestId}
    and game_recaps.lease_id = ${leaseId}`

/**
 * What a post does to the recap of a game it found or left final, in the
 * post's transaction, which holds the game's row. `digest` is of the plays it
 * leaves (`recapDigest`). A final game whose plays are the ones the row was
 * made for keeps it; one that is not final, or holds no play to tell of,
 * has none.
 *
 * With plays changed, a scorer's own post (`queue`) asks for a writing: at
 * once for a game's first, and after a quiet period for a correction, which
 * each further one moves on. Any other writer (`forget`) leaves no row, and
 * the next visit asks.
 */
export async function recapAfterPost(
  db: Kysely<Database>,
  gameId: string,
  digest: string,
  how: 'queue' | 'forget'
): Promise<void> {
  const game = sql`
    select games.id from games
    where games.id = ${gameId} and games.status = 'final' and ${hasRecapPlaysSql}`
  if (how === 'forget') {
    await sql`
      with game as (${game}),
      gone as (
        delete from game_recaps
        where game_id = ${gameId}
          and (plays_digest <> ${digest} or not exists (select from game))
        returning game_id
      )
      select ${told(sql`game_id`)} from gone`.execute(db)
    return
  }
  // The row is locked as it is read, so what it was is what this replaces.
  await sql`
    with game as (${game}),
    was as materialized (
      select status from game_recaps where game_id = ${gameId} for update
    ),
    gone as (
      delete from game_recaps
      where game_id = ${gameId} and not exists (select from game)
      returning game_id
    ),
    queued as (
      insert into game_recaps (game_id, request_id, plays_digest, status)
      select game.id, ${randomUUID()}, ${digest}, 'pending'
      from game left join was on true
      on conflict (game_id) do update set
        request_id = excluded.request_id,
        plays_digest = excluded.plays_digest,
        available_at = now() + interval ${QUIET},
        ${ASKED}
      where game_recaps.plays_digest <> excluded.plays_digest
      returning game_id
    )
    select ${told(sql`changed.game_id`)} from (
      select game_id from gone
      union all
      select game_id from queued
      where not exists (select from was where was.status = 'pending')
    ) changed`.execute(db)
}

/**
 * Drops a game's recap, in the transaction of a write that changed or cleared
 * its plays outside a post.
 */
export async function forgetRecap(
  db: Kysely<Database>,
  gameId: string
): Promise<void> {
  await sql`
    with gone as (
      delete from game_recaps where game_id = ${gameId} returning game_id
    )
    select ${told(sql`game_id`)} from gone`.execute(db)
}

/** Asks for a game's first writing, due at once. A row already there stands. */
export async function askRecap(
  db: Kysely<Database>,
  gameId: string,
  digest: string
): Promise<void> {
  await sql`
    with queued as (
      insert into game_recaps (game_id, request_id, plays_digest, status)
      values (${gameId}, ${randomUUID()}, ${digest}, 'pending')
      on conflict (game_id) do nothing
      returning game_id
    )
    select ${told(sql`game_id`)} from queued`.execute(db)
}

/**
 * Asks for a new writing of the same plays, due at once: of a `ready` recap
 * gone out of date, or a `failed` one that a later try may write. Only the
 * row its reader read is asked for again, so any number of readers ask once.
 */
export async function askRecapAgain(
  db: Kysely<Database>,
  read: { gameId: string; requestId: string; status: 'ready' | 'failed' }
): Promise<void> {
  await sql`
    with queued as (
      update game_recaps set
        request_id = ${randomUUID()}, available_at = now(), ${ASKED}
      where game_id = ${read.gameId}
        and request_id = ${read.requestId}
        and status = ${read.status}
        and (status = 'ready'
          or (failure = 'outside' and available_at <= now()))
      returning game_id
    )
    select ${told(sql`game_id`)} from queued`.execute(db)
}

/** A row taken to be written, and which attempt of its request this is. */
export interface ClaimedRecap extends RecapLease {
  attempt: number
}

/**
 * Takes up to `limit` due rows, the longest due first and none that another
 * worker is taking. A row whose worker died comes due again by its lease
 * running out; one that did so on its last attempt is failed here instead.
 */
export async function claimRecaps(
  db: Kysely<Database>,
  limit: number
): Promise<ClaimedRecap[]> {
  const spent = sql`game_recaps.attempts >= ${sql.lit(RECAP_ATTEMPTS)}`
  const { rows } = await sql<{
    gameId: string
    requestId: string
    leaseId: string | null
    attempt: number
  }>`
    with due as (
      select game_id from game_recaps
      where status = 'pending' and available_at <= now()
      order by available_at
      limit ${limit}
      for update skip locked
    ),
    taken as (
      update game_recaps set
        status = case when ${spent} then 'failed' else 'pending' end,
        failure = case when ${spent} then 'outside' end,
        lease_id = case when ${spent} then null else gen_random_uuid()::text end,
        attempts = case when ${spent} then attempts else attempts + 1 end,
        available_at = now()
          + case when ${spent} then interval ${REVISIT} else interval ${LEASE} end,
        updated_at = now()
      from due where due.game_id = game_recaps.game_id
      returning game_recaps.*
    )
    select game_id as "gameId", request_id as "requestId",
      lease_id as "leaseId", attempts as attempt,
      case when status = 'failed' then ${told(sql`game_id`)}::text end as told
    from taken`.execute(db)
  return rows.flatMap(({ gameId, requestId, leaseId, attempt }) =>
    leaseId == null ? [] : [{ gameId, requestId, leaseId, attempt }]
  )
}

/**
 * Stores a finished writing, if the attempt still holds its row and the game
 * is still final. Answers whether it did: otherwise the result is dropped.
 */
export async function finishRecap(
  db: Kysely<Database>,
  lease: RecapLease,
  written: { document: RecapDocument; version: string; scope: StoredScope }
): Promise<boolean> {
  const { rows } = await sql`
    with done as (
      update game_recaps set
        status = 'ready',
        document = ${JSON.stringify(written.document)}::jsonb,
        context_version = ${written.version},
        names_scope = ${JSON.stringify(written.scope)}::jsonb,
        lease_id = null,
        updated_at = now()
      where ${held(lease)}
        and exists (
          select from games
          where games.id = game_recaps.game_id and games.status = 'final'
        )
      returning game_id
    )
    select ${told(sql`game_id`)} from done`.execute(db)
  return rows.length > 0
}

/** Sets a failed attempt's next try, or after the last fails its request. */
export async function failRecap(
  db: Kysely<Database>,
  lease: RecapLease,
  cause: RecapCause
): Promise<void> {
  const last = sql`attempts >= ${sql.lit(RECAP_ATTEMPTS)}`
  await sql`
    with done as (
      update game_recaps set
        status = case when ${last} then 'failed' else 'pending' end,
        failure = case when ${last} then ${cause}::text end,
        lease_id = null,
        available_at = now() + case
          when ${last} then interval ${REVISIT}
          when attempts = 1 then interval ${RETRIES[0]}
          else interval ${RETRIES[1]} end,
        updated_at = now()
      where ${held(lease)}
      returning game_id, status
    )
    select ${told(sql`game_id`)} from done where status = 'failed'`.execute(db)
}

/** Gives an attempt back unused, its row due again `afterMs` from now. */
export async function returnRecap(
  db: Kysely<Database>,
  lease: RecapLease,
  afterMs: number
): Promise<void> {
  await sql`
    update game_recaps set
      attempts = attempts - 1,
      lease_id = null,
      available_at = now() + ${afterMs}::float8 * interval '1 millisecond',
      updated_at = now()
    where ${held(lease)}`.execute(db)
}

/** Drops the row of a game that no longer has a recap to write. */
export async function dropRecap(
  db: Kysely<Database>,
  lease: RecapLease
): Promise<void> {
  await sql`
    with gone as (
      delete from game_recaps where ${held(lease)} returning game_id
    )
    select ${told(sql`game_id`)} from gone`.execute(db)
}
