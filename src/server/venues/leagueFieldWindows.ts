import { type Kysely, type Selectable, sql, type Transaction } from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import { gameCalendarDay } from '../../common/gameTime'
import { calendarDateText } from '../../common/groupCreation'
import {
  asLeagueFieldWindows,
  type LeagueFieldWindows,
  narrowAvailability,
  ownersTimesCopy,
  storableTimes
} from '../../common/leagueFieldWindows'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, LeagueFieldWindowsTable } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { fieldFacts } from './fieldWarnings'
import { venueRoles } from './ownership'
import { type FieldsChanged, settle } from './venues'

type Db = Kysely<Database>

/**
 * One league's overrides, indexed by field, or several leagues' from one
 * read, under `rowKey`. A field absent here retains its shared hours.
 */
export async function leagueFieldWindowsOf(
  db: Db,
  leagues: string | readonly string[],
  fieldIds: string[]
): Promise<Map<string, LeagueFieldWindows>> {
  if (fieldIds.length === 0) return new Map()
  const one = typeof leagues === 'string'
  const rows = await db
    .selectFrom('league_field_windows')
    .select([
      'league_id',
      'field_id',
      'windows',
      'blackouts',
      'timed_blackouts'
    ])
    .where(eb =>
      one
        ? eb('league_id', '=', leagues)
        : sql<boolean>`league_id = any(${[...leagues]}::text[])`
    )
    .where('field_id', 'in', fieldIds)
    .execute()
  return new Map(
    rows.map(row => [
      one ? row.field_id : rowKey(row.league_id, row.field_id),
      overrideOf(row)
    ])
  )
}

type OverrideRow = Pick<
  Selectable<LeagueFieldWindowsTable>,
  'field_id' | 'windows' | 'blackouts' | 'timed_blackouts'
>

function overrideOf(row: OverrideRow): LeagueFieldWindows {
  return {
    fieldId: row.field_id,
    ...asLeagueFieldWindows({
      windows: row.windows,
      blackouts: Array.isArray(row.blackouts)
        ? row.blackouts.map(calendarDateText)
        : [],
      timedBlackouts: row.timed_blackouts
    })
  }
}

/** The key `leagueRowsOf` answers a league's row on a field under. */
export function rowKey(leagueId: string, fieldId: string): string {
  return `${leagueId}\u0000${fieldId}`
}

/**
 * Each league's row on each field asked for, from one read keyed by the
 * pairs, under `rowKey`: the times a game of that league on that field is
 * judged on.
 */
export async function leagueRowsOf(
  db: Db,
  pairs: Array<{ leagueId: string; fieldId: string }>
): Promise<Map<string, LeagueFieldWindows>> {
  const unique = [
    ...new Map(
      pairs.map(pair => [rowKey(pair.leagueId, pair.fieldId), pair])
    ).values()
  ]
  if (unique.length === 0) return new Map()
  const rows = await db
    .selectFrom('league_field_windows')
    .select([
      'league_id',
      'field_id',
      'windows',
      'blackouts',
      'timed_blackouts'
    ])
    .where(eb =>
      eb(
        eb.refTuple('league_id', 'field_id'),
        'in',
        unique.map(pair => eb.tuple(pair.leagueId, pair.fieldId))
      )
    )
    .execute()
  return new Map(
    rows.map(row => [rowKey(row.league_id, row.field_id), overrideOf(row)])
  )
}

/**
 * A live field's venue, read with no row lock, so a writer can take the
 * venue's key before it locks any row.
 */
async function venueOfField(db: Db, fieldId: string): Promise<string> {
  const field = await db
    .selectFrom('venue_fields')
    .select('venue_id')
    .where('id', '=', fieldId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  if (field == null) throw notFound()
  return field.venue_id
}

/**
 * Takes the keys a league's times for a field are written under: the
 * venue's, then the league's. Every path that holds a venue's key and a
 * league's takes the venue's first (`endClaim` lists the league's chosen
 * fields under its setup key while it holds the venue's), so a claim write
 * and a save of the league's times queue rather than deadlock.
 */
async function lockWrite(
  trx: Transaction<Database>,
  leagueId: string,
  venueId: string
): Promise<void> {
  await lockKeys(trx, [`venue:${venueId}`])
  await lockKeys(trx, [
    `schedule-league:${leagueId}`,
    `schedule-setup:${leagueId}`
  ])
}

/**
 * Whether the league keeps the venue's fields' times, from its claims as
 * written: an owner, or the first claimant while no claim counts. Read once
 * the venue's matured claims are settled, so it is the role as it now is.
 */
async function keepsFieldTimes(
  db: Db,
  leagueId: string,
  venueId: string,
  clock: Clock
): Promise<boolean> {
  return (
    (await venueRoles(db, [venueId], clock))
      .get(venueId)
      ?.keepers.has(leagueId) === true
  )
}

/** Save a league's view of this field as one change and update affected game warnings. */
export async function saveLeagueFieldWindows(
  db: Db,
  actor: Actor,
  leagueId: string,
  fieldId: string,
  body: unknown,
  clock: Clock = realClock,
  fieldsChanged?: FieldsChanged
): Promise<LeagueFieldWindows> {
  return await atomic(db, async trx => {
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    let parsed: Omit<LeagueFieldWindows, 'fieldId'>
    let usesFieldTimes: boolean | undefined
    try {
      parsed = asLeagueFieldWindows(body)
      usesFieldTimes = usesFieldTimesOf(body)
    } catch (error) {
      if (error instanceof TypeError) throw badRequest(error.message)
      throw error
    }
    // The venue's key, then the league's, before any row lock, as the
    // owners' field writes and the claim writes take it.
    const venueId = await venueOfField(trx, fieldId)
    await lockWrite(trx, leagueId, venueId)
    const field = await trx
      .selectFrom('venue_fields')
      .select('id')
      .where('id', '=', fieldId)
      .where('deleted_at', 'is', null)
      .forShare()
      .executeTakeFirst()
    if (field == null) throw notFound()
    await settle(trx, venueId, clock)
    // A page read before a claim write changed the league's role would
    // store a row that reads otherwise now: it reloads first.
    if (
      usesFieldTimes !== undefined &&
      (await keepsFieldTimes(trx, leagueId, venueId, clock)) !== usesFieldTimes
    )
      throw conflict(
        'This league’s times for the field changed. Open them again.'
      )
    const values = {
      windows: parsed.windows == null ? null : JSON.stringify(parsed.windows),
      blackouts: parsed.blackouts,
      timed_blackouts: JSON.stringify(parsed.timedBlackouts),
      updated_at: clock.now()
    }
    await trx
      .insertInto('league_field_windows')
      .values({ league_id: leagueId, field_id: fieldId, ...values })
      .onConflict(oc =>
        oc.columns(['league_id', 'field_id']).doUpdateSet(values)
      )
      .execute()
    await fieldsChanged?.(trx, [fieldId])
    return { fieldId, ...parsed }
  })
}

/** The body's `usesFieldTimes`, absent from older callers. */
function usesFieldTimesOf(body: unknown): boolean | undefined {
  const value = (body as { usesFieldTimes?: unknown }).usesFieldTimes
  if (value === undefined) return undefined
  if (typeof value !== 'boolean')
    throw new TypeError('Say whether the league uses the field’s times')
  return value
}

/**
 * A league's times for a field as one of its admins opens them. A league
 * that does not keep the field's times starts from a copy of the owners'
 * times, stored the first time it is opened and frozen from then on; a row
 * of such a league with no windows gets the copy's windows. A league that
 * keeps the field's times stores nothing: it schedules on them as they
 * stand until it changes them.
 */
export async function copyLeagueFieldWindows(
  db: Db,
  actor: Actor,
  leagueId: string,
  fieldId: string,
  clock: Clock = realClock,
  fieldsChanged?: FieldsChanged
): Promise<LeagueFieldWindows & { stored: boolean; usesFieldTimes: boolean }> {
  return await atomic(db, async trx => {
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    const venueId = await venueOfField(trx, fieldId)
    await lockWrite(trx, leagueId, venueId)
    await settle(trx, venueId, clock)
    const usesFieldTimes = await keepsFieldTimes(trx, leagueId, venueId, clock)
    const read = async (): Promise<LeagueFieldWindows | undefined> =>
      (await leagueFieldWindowsOf(trx, leagueId, [fieldId])).get(fieldId)
    const row = await read()
    const answer = (
      times: LeagueFieldWindows | undefined,
      stored: boolean
    ): LeagueFieldWindows & { stored: boolean; usesFieldTimes: boolean } => ({
      ...(times ?? {
        fieldId,
        windows: null,
        blackouts: [],
        timedBlackouts: []
      }),
      stored,
      usesFieldTimes
    })
    if (usesFieldTimes || row?.windows != null) return answer(row, false)
    const field = (await fieldFacts(trx, [fieldId])).get(fieldId)
    if (field == null) throw notFound()
    // A row with only blackouts of its own takes the owners' times whole,
    // their dates and blackouts with its own, as its league reads them now.
    const copy = storedCopy(
      field,
      ownersTimesCopy(
        narrowAvailability(field.availability, row ?? null),
        clock.now()
      ),
      clock
    )
    const windows = JSON.stringify(copy.windows)
    // Two admins opening at once store one copy, and both are answered it.
    const stored =
      row == null
        ? await trx
            .insertInto('league_field_windows')
            .values({
              league_id: leagueId,
              field_id: fieldId,
              windows,
              blackouts: copy.blackouts,
              timed_blackouts: JSON.stringify(copy.timedBlackouts),
              updated_at: clock.now()
            })
            .onConflict(oc => oc.columns(['league_id', 'field_id']).doNothing())
            .returning('field_id')
            .executeTakeFirst()
        : await trx
            .updateTable('league_field_windows')
            .set({
              windows,
              blackouts: copy.blackouts,
              timed_blackouts: JSON.stringify(copy.timedBlackouts),
              updated_at: clock.now()
            })
            .where('league_id', '=', leagueId)
            .where('field_id', '=', fieldId)
            .where('windows', 'is', null)
            .returning('field_id')
            .executeTakeFirst()
    if (stored != null) await fieldsChanged?.(trx, [fieldId])
    return answer(await read(), stored != null)
  })
}

/**
 * Rewrites the rows these leagues keep on the venue's fields as the times
 * they scheduled on while they kept the field's: a row that only narrowed
 * the field's times, with the field's dates folded into its windows and the
 * field's blackouts added, so read as a league's own times it schedules
 * where it did. Runs in the claim write that ends their keeping, before its
 * refresh.
 */
export async function freezeLeagueRows(
  trx: Transaction<Database>,
  venueId: string,
  leagueIds: string[],
  clock: Clock
): Promise<void> {
  if (leagueIds.length === 0) return
  const rows = await trx
    .selectFrom('league_field_windows')
    .innerJoin(
      'venue_fields',
      'venue_fields.id',
      'league_field_windows.field_id'
    )
    .select([
      'league_field_windows.league_id',
      'league_field_windows.field_id',
      'league_field_windows.windows',
      'league_field_windows.blackouts',
      'league_field_windows.timed_blackouts'
    ])
    .where('venue_fields.venue_id', '=', venueId)
    .where('league_field_windows.league_id', 'in', leagueIds)
    .execute()
  if (rows.length === 0) return
  const facts = await fieldFacts(trx, [
    ...new Set(rows.map(row => row.field_id))
  ])
  for (const row of rows) {
    const field = facts.get(row.field_id)
    if (field == null) continue
    const frozen = storedCopy(
      field,
      ownersTimesCopy(
        narrowAvailability(field.availability, overrideOf(row)),
        clock.now()
      ),
      clock
    )
    await trx
      .updateTable('league_field_windows')
      .set({
        windows: JSON.stringify(frozen.windows),
        blackouts: frozen.blackouts,
        timed_blackouts: JSON.stringify(frozen.timedBlackouts),
        updated_at: clock.now()
      })
      .where('league_id', '=', row.league_id)
      .where('field_id', '=', row.field_id)
      .execute()
  }
}

/**
 * A copy of times as a league's row stores them (`storableTimes`), today
 * being the field's own. It never refuses: the freeze runs in a claim's
 * write-down, which nobody makes and every read of the venue retries, and
 * the copy in the opening of a league's screen.
 */
function storedCopy(
  field: { availability: { timezone: string } },
  copy: Omit<LeagueFieldWindows, 'fieldId'>,
  clock: Clock
): Omit<LeagueFieldWindows, 'fieldId'> {
  return storableTimes(
    copy,
    gameCalendarDay(clock.now().toISOString(), field.availability.timezone)
  )
}
