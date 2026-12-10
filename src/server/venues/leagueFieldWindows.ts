import type { Kysely, Selectable } from 'kysely'

import { badRequest, notFound } from '../../common/errors'
import { calendarDateText } from '../../common/groupCreation'
import {
  asLeagueFieldWindows,
  type LeagueFieldWindows
} from '../../common/leagueFieldWindows'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, LeagueFieldWindowsTable } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import type { FieldsChanged } from './venues'

type Db = Kysely<Database>

/** One league's overrides, indexed by field. A field absent here retains its shared hours. */
export async function leagueFieldWindowsOf(
  db: Db,
  leagueId: string,
  fieldIds: string[]
): Promise<Map<string, LeagueFieldWindows>> {
  if (fieldIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('league_field_windows')
    .select(['field_id', 'windows', 'blackouts', 'timed_blackouts'])
    .where('league_id', '=', leagueId)
    .where('field_id', 'in', fieldIds)
    .execute()
  return new Map(rows.map(row => [row.field_id, overrideOf(row)]))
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

/** Each game's season determines which league's rules overlay its physical field. */
export async function gameFieldWindowsOf(
  db: Db,
  gameIds: string[]
): Promise<Map<string, LeagueFieldWindows>> {
  if (gameIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('games')
    .innerJoin('seasons', 'seasons.id', 'games.season_id')
    .innerJoin('league_field_windows as hours', join =>
      join
        .onRef('hours.league_id', '=', 'seasons.league_id')
        .onRef('hours.field_id', '=', 'games.field_id')
    )
    .select([
      'games.id as game_id',
      'hours.field_id',
      'hours.windows',
      'hours.blackouts',
      'hours.timed_blackouts'
    ])
    .where('games.id', 'in', gameIds)
    .execute()
  return new Map(rows.map(row => [row.game_id, overrideOf(row)]))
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
    try {
      parsed = asLeagueFieldWindows(body)
    } catch (error) {
      if (error instanceof TypeError) throw badRequest(error.message)
      throw error
    }
    await lockKeys(trx, [
      `schedule-league:${leagueId}`,
      `schedule-setup:${leagueId}`
    ])
    const field = await trx
      .selectFrom('venue_fields')
      .select('id')
      .where('id', '=', fieldId)
      .where('deleted_at', 'is', null)
      .forShare()
      .executeTakeFirst()
    if (field == null) throw notFound()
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
