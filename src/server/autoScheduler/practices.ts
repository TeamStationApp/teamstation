import { isDeepStrictEqual } from 'node:util'

import type { Kysely, Selectable } from 'kysely'

import {
  practiceSolverLimitMs,
  practicesToPlace
} from '../../common/autoScheduler/solverLimit'
import { badRequest, conflict, notFound } from '../../common/errors'
import { makeId } from '../../common/ids'
import {
  asPracticeResult,
  type PracticePreparation,
  type PracticePreview
} from '../../common/practicePreviews'
import { practiceConflicts } from '../../common/practiceScheduler/buildPractices'
import { asPracticeSettings } from '../../common/practiceSettings'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, PracticePreviewsTable } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { cleanBody } from '../jsonBody'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import {
  practiceDeviceInput,
  practiceInput,
  type PracticeSnapshot
} from './practiceInput'
import { bookedOver, joinedTeamIds } from './practiceView'
import { lockLeaguesForWrite, requireSeason, solverLimitFor } from './previews'
import { markSchedulesChanged } from './scheduleChanges'

type Db = Kysely<Database>
type Row = Selectable<PracticePreviewsTable>
const day = 86400000

async function previewRow(
  db: Db,
  actor: Actor,
  id: string,
  locked = false
): Promise<Row> {
  let query = db
    .selectFrom('practice_previews')
    .selectAll()
    .where('id', '=', id)
  if (locked) query = query.forNoKeyUpdate()
  const row = await query.executeTakeFirst()
  if (row == null) throw notFound()
  await requireGroupAdmin(db, actor, { kind: 'league', id: row.league_id })
  return row
}

/**
 * A preview's stored snapshot. One prepared before each date window had its
 * own length, same day and sharing holds them for the division: they are read
 * as every window's.
 */
function snapshotOf(row: Row): PracticeSnapshot {
  const snapshot = row.input as PracticeSnapshot
  return {
    ...snapshot,
    input: {
      ...snapshot.input,
      divisions: snapshot.input.divisions.map(division => ({
        ...division,
        settings: asPracticeSettings(division.settings)
      }))
    }
  }
}

function view(row: Row): PracticePreview {
  if (row.status === 'building')
    throw conflict('The device has not finished building practices')
  const snapshot = snapshotOf(row)
  const result = asPracticeResult(row.result)
  return {
    id: row.id,
    leagueId: row.league_id,
    status: row.status,
    ...result,
    teamNames: snapshot.teamNames,
    divisionNames: snapshot.divisionNames,
    fieldNames: Object.fromEntries(
      snapshot.input.fields.map(f => [f.id, f.name])
    ),
    timezones: Object.fromEntries(
      snapshot.input.divisions.map(s => [s.id, s.timezone])
    ),
    joinedTeamIds: joinedTeamIds(snapshot.input, result.practices),
    bookedOver: bookedOver(snapshot, result.practices)
  }
}

export async function practicePreviewFor(
  db: Db,
  actor: Actor,
  id: string
): Promise<PracticePreview> {
  return view(await previewRow(db, actor, id))
}

export async function preparePracticePreview(
  db: Db,
  actor: Actor,
  leagueId: string,
  divisionIds: string[],
  clock: Clock = realClock,
  /** A test server, whose per-league solver limit is honoured. */
  options: { testSettings?: boolean } = {}
): Promise<PracticePreparation> {
  return await atomic(db, async trx => {
    await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
    await requireSeason(trx, leagueId)
    const snapshot = await practiceInput(
      trx,
      actor,
      leagueId,
      divisionIds,
      clock,
      'prepare'
    )
    const input = practiceDeviceInput(
      snapshot.input,
      await solverLimitFor(
        trx,
        leagueId,
        practiceSolverLimitMs(practicesToPlace(snapshot.input)),
        options.testSettings === true
      )
    )
    await trx
      .deleteFrom('practice_previews')
      .where('status', '=', 'building')
      .where('created_at', '<', new Date(clock.now().getTime() - day))
      .execute()
    const id = makeId('practicePreview')
    await trx
      .insertInto('practice_previews')
      .values({
        id,
        league_id: leagueId,
        created_by: actor.userId,
        created_at: clock.now(),
        division_ids: divisionIds,
        // The server's own snapshot, with every team's real id: the preview
        // reads which teams a practice joins from it.
        input: JSON.stringify(snapshot),
        status: 'building'
      })
      .execute()
    return { id, input }
  })
}

export async function completePracticePreview(
  db: Db,
  actor: Actor,
  id: string,
  raw: unknown,
  clock: Clock = realClock
): Promise<PracticePreview> {
  const result = cleanBody(asPracticeResult, raw)
  return await atomic(db, async trx => {
    await lockKeys(trx, [`schedule-preview:${id}`])
    const row = await previewRow(trx, actor, id, true)
    if (row.status !== 'building') {
      if (
        (row.status === 'open' || row.status === 'published') &&
        isDeepStrictEqual(result, row.result)
      )
        return view(row)
      throw conflict('This practice preview is no longer waiting for a result')
    }
    if (row.created_at.getTime() < clock.now().getTime() - day)
      throw conflict('Prepare the practices again')
    const { input } = snapshotOf(row)
    const divisions = new Map(input.divisions.map(s => [s.id, s]))
    if (
      result.practices.some(
        p =>
          divisions.get(p.divisionId)?.teamIds.includes(p.teamId) !== true ||
          divisions.get(p.divisionId)?.settings.fieldIds.includes(p.fieldId) !==
            true
      ) ||
      result.shortfalls.some(
        line =>
          divisions.get(line.divisionId)?.teamIds.includes(line.teamId) !== true
      ) ||
      practiceConflicts(input, result.practices).length > 0
    )
      throw badRequest(
        'Choose practices for the teams, weeks and fields in this build'
      )
    // Serialize two completing devices before replacing the previous open preview.
    await lockKeys(trx, [`practice-build:${row.league_id}`])
    await trx
      .updateTable('practice_previews')
      .set({ status: 'discarded' })
      .where('league_id', '=', row.league_id)
      .where('status', '=', 'open')
      .execute()
    const updated = await trx
      .updateTable('practice_previews')
      .set({ result: JSON.stringify(result), status: 'open' })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow()
    return view(updated)
  })
}

export async function discardPracticePreparation(
  db: Db,
  actor: Actor,
  id: string
): Promise<void> {
  await atomic(db, async trx => {
    const row = await previewRow(trx, actor, id, true)
    if (row.status !== 'building')
      throw conflict('This practice preview has already been built')
    await trx.deleteFrom('practice_previews').where('id', '=', id).execute()
  })
}
export async function discardPracticePreview(
  db: Db,
  actor: Actor,
  id: string
): Promise<void> {
  await atomic(db, async trx => {
    const row = await previewRow(trx, actor, id, true)
    if (row.status === 'discarded') return
    if (row.status !== 'open')
      throw conflict('Only an open practice preview can be discarded')
    await trx
      .updateTable('practice_previews')
      .set({ status: 'discarded' })
      .where('id', '=', id)
      .execute()
  })
}

export async function publishPracticePreview(
  db: Db,
  actor: Actor,
  id: string,
  clock: Clock = realClock
): Promise<PracticePreview> {
  return await atomic(db, async trx => {
    await lockKeys(trx, [`schedule-preview:${id}`])
    const row = await previewRow(trx, actor, id, true)
    await lockLeaguesForWrite(trx, actor, [row.league_id])
    if (row.status === 'published') return view(row)
    if (row.status !== 'open')
      throw conflict('Only an open practice preview can be published')
    const result = asPracticeResult(row.result)
    await lockKeys(trx, [`schedule-setup:${row.league_id}`])
    const fieldIds = [...new Set(result.practices.map(p => p.fieldId))]
    const fields =
      fieldIds.length === 0
        ? []
        : await trx
            .selectFrom('venue_fields')
            .innerJoin('venues', 'venues.id', 'venue_fields.venue_id')
            .select([
              'venue_fields.id',
              'venues.name',
              'venues.address',
              'venues.timezone',
              'venues.latitude',
              'venues.longitude',
              'venue_fields.pin_latitude as field_lat',
              'venue_fields.pin_longitude as field_lng'
            ])
            .where('venue_fields.id', 'in', fieldIds)
            .where('venue_fields.deleted_at', 'is', null)
            .orderBy('venue_fields.id')
            .forShare()
            .execute()
    const fresh = await practiceInput(
      trx,
      actor,
      row.league_id,
      row.division_ids,
      clock
    )
    const stale = practiceConflicts(fresh.input, result.practices)
    if (stale.length > 0)
      throw conflict(
        'The practice schedule has changed. Build a new preview.',
        { stale }
      )
    const byId = new Map(fields.map(f => [f.id, f]))
    const vanished = result.practices
      .filter(p => !byId.has(p.fieldId))
      .map(p => p.key)
    if (vanished.length > 0)
      throw conflict('A practice field is no longer available.', {
        stale: vanished
      })
    const values = result.practices.map(p => {
      const field = byId.get(p.fieldId)!
      return {
        id: makeId('teamEvent'),
        team_id: p.teamId,
        division_id: p.divisionId,
        practice_preview_id: id,
        field_id: p.fieldId,
        event_type: 'practice' as const,
        title: 'Practice',
        start_at: new Date(p.startAt),
        end_at: new Date(p.endAt),
        venue: field.name,
        address: field.address,
        timezone: field.timezone,
        latitude: field.field_lat ?? field.latitude,
        longitude: field.field_lng ?? field.longitude,
        created_at: clock.now(),
        updated_at: clock.now()
      }
    })
    // The driver can bind at most 65,535 parameters in one INSERT.
    for (let offset = 0; offset < values.length; offset += 500)
      await trx
        .insertInto('team_events')
        .values(values.slice(offset, offset + 500))
        .execute()
    for (const teamId of new Set(result.practices.map(p => p.teamId)))
      noteScopeChange(trx, { teamId })
    await refreshFieldWarnings(
      trx,
      fieldIds,
      clock,
      [],
      'record',
      row.league_id
    )
    await markSchedulesChanged(
      trx,
      values.map(p => p.division_id),
      clock.now()
    )
    const published = await trx
      .updateTable('practice_previews')
      .set({ status: 'published', published_at: clock.now() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow()
    return view(published)
  })
}
