import { type Kysely, sql } from 'kysely'

import { namedTeamIds } from '../../common/openSides'
import type { Database } from '../db/database'
import { countedIn, statDivision } from '../seasons/crossDivision'

/**
 * The channel a write that changes a screen scope announces itself on. The
 * worker that holds sockets listens on it (`screenScope.ts`) and tells the
 * home, schedule and event scopes the ids concern.
 */
export const SCREEN_SCOPES_CHANNEL = 'screen_scopes'

/** What a write names, so the worker can tell which scopes it concerns. */
export interface ScreenScopeIds {
  gameId?: string
  teamId?: string
  divisionId?: string
  userId?: string
}

/**
 * A `screen_scopes` notify: the ids a write changed, and `byPost` when a
 * scorer's post of plays made the change. That post's play frames already
 * make the game's own screen read it, so that screen lets the notice pass.
 * `ofGames` when only the games of the division it names changed: a page
 * reading the division itself, its league and season, lets that pass.
 */
export interface ScreenScopePayload extends ScreenScopeIds {
  byPost?: boolean
  ofGames?: boolean
}

const ID_KEYS = ['gameId', 'teamId', 'divisionId', 'userId'] as const
/** What a notice says of its change, kept only while every note agrees. */
export const MARKS = ['byPost', 'ofGames'] as const

/**
 * Announces the write, as the last statement of the writing transaction:
 * one statement that notifies once for each distinct set of ids the write
 * names. A set is `byPost`, or `ofGames`, only when every note of it was. The
 * notices carry no revision: a screen reads on a notice, gated by time.
 * Postgres delivers them on commit, so a rollback announces nothing, and this
 * takes no row: writers that announce never wait on each other here.
 */
export async function announceNotedScopes(
  trx: Kysely<Database>,
  ids: ScreenScopePayload | readonly ScreenScopePayload[]
): Promise<void> {
  if (!trx.isTransaction)
    throw new Error(
      'Scope changes are announced inside the writing transaction'
    )
  const named = new Map<string, ScreenScopePayload>()
  for (const each of Array.isArray(ids) ? ids : [ids]) {
    const payload: ScreenScopePayload = {}
    for (const key of ID_KEYS) {
      const id = (each as ScreenScopePayload)[key]
      if (id != null) payload[key] = id
    }
    const key = JSON.stringify(payload)
    const held = named.get(key)
    for (const mark of MARKS)
      if (
        (each as ScreenScopePayload)[mark] === true &&
        (held == null || held[mark] === true)
      )
        payload[mark] = true
    named.set(key, payload)
  }
  const payloads = [...named.values()].map(payload => JSON.stringify(payload))
  await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, payload) from unnest(${payloads}::text[]) as payload`.execute(
    trx
  )
}

/** What each open transaction has changed, until it announces. */
const noted = new WeakMap<Kysely<Database>, ScreenScopePayload[]>()

/**
 * The transactions `atomic` opened, and so announces for when their work is
 * done. A note anywhere else would be kept and never announced.
 */
const announcing = new WeakSet<Kysely<Database>>()

/** `atomic` opened `trx`: it announces what is noted in it. */
export function announcesWhenDone(trx: Kysely<Database>): void {
  announcing.add(trx)
}

/**
 * Records that this transaction changed what a screen scope shows, for the
 * function that opened the transaction to announce once every later write
 * in it is done (`announceNoted`, which `atomic` runs when it opened the
 * transaction). A function given a transaction notes and never announces, so
 * the notify stays the last statement however the writes are composed. A
 * transaction `atomic` did not open throws: nothing would ever announce the
 * note. `byPost` marks a change a post of plays made (`ScreenScopePayload`).
 */
export function noteScopeChange(
  trx: Kysely<Database>,
  ids: ScreenScopePayload
): void {
  if (!trx.isTransaction)
    throw new Error('A screen scope change is noted inside its transaction')
  // A transaction opened some other way would drop the note without a sign.
  if (!announcing.has(trx))
    throw new Error(
      'A screen scope change is noted inside a transaction atomic opened'
    )
  // Nothing the worker could match a socket on: nobody to tell.
  if (ID_KEYS.every(key => ids[key] == null)) return
  const list = noted.get(trx)
  if (list == null) noted.set(trx, [ids])
  else list.push(ids)
}

/** A game's teams and division, as a row names them; a null side is open. */
export interface GameFigureIds {
  home_team_id: string | null
  away_team_id: string | null
  division_id: string | null
}

/**
 * Notes a change to what a game counts for on Home's lists, beyond the game
 * itself: its teams' records (a final score), its divisions' games and
 * videos. Those lists pass over a notice that names only a game, as every
 * play's does, so this also tells the game's teams and every division it
 * counts in (its own and each team's, `countedIn`), as its row stands in
 * `trx`, and those of `before` when the write moved it. Only for the writes
 * that change those figures, never for a play. `byPost` marks the game's own
 * notice as a post of plays' (`ScreenScopePayload`).
 */
export async function noteGameFigures(
  trx: Kysely<Database>,
  gameId: string,
  before?: GameFigureIds,
  options: { byPost?: boolean } = {}
): Promise<void> {
  noteScopeChange(
    trx,
    options.byPost === true ? { gameId, byPost: true } : { gameId }
  )
  const now = await trx
    .selectFrom('games')
    .select([
      'home_team_id',
      'away_team_id',
      'division_id',
      statDivision(sql.ref('games.home_team_id')).as('homeDivisionId'),
      statDivision(sql.ref('games.away_team_id')).as('awayDivisionId')
    ])
    .where('id', '=', gameId)
    .executeTakeFirst()
  const counted: Array<[GameFigureIds, Array<string | null>]> = []
  if (before != null) counted.push([before, await countedIn(trx, before)])
  if (now != null)
    counted.push([
      now,
      [now.division_id, now.homeDivisionId, now.awayDivisionId]
    ])
  for (const [row, divisions] of counted) {
    for (const teamId of namedTeamIds(row.home_team_id, row.away_team_id))
      noteScopeChange(trx, { teamId })
    for (const divisionId of new Set(divisions))
      if (divisionId != null)
        noteScopeChange(trx, { divisionId, ofGames: true })
  }
}

/**
 * Announces everything this transaction noted, as its last statement, or
 * does nothing when it noted nothing. Only the function that opened the
 * transaction calls it.
 */
export async function announceNoted(trx: Kysely<Database>): Promise<void> {
  const list = noted.get(trx)
  if (list == null || list.length === 0) return
  noted.delete(trx)
  await announceNotedScopes(trx, list)
}

/** The ids a change to a team, division or league names; a league names none. */
export function groupScopeIds(
  kind: 'team' | 'division' | 'league',
  id: string
): ScreenScopeIds {
  if (kind === 'team') return { teamId: id }
  if (kind === 'division') return { divisionId: id }
  return {}
}
