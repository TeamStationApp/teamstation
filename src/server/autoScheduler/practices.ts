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
import type { PlannedPractice } from '../../common/practiceScheduler/types'
import { asPracticeSettings } from '../../common/practiceSettings'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database, PracticePreviewsTable } from '../db/database'
import { runsOf } from '../db/runs'
import { type Clock, realClock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { cleanBody } from '../jsonBody'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import {
  practiceDeviceInput,
  practiceInput,
  type PracticeSnapshot,
  type RemovedPractice
} from './practiceInput'
import { bookedOver, joinedTeamIds } from './practiceView'
import {
  type LockedField,
  lockGameClosures,
  lockLeaguesForWrite,
  requireSeason,
  solverLimitFor
} from './previews'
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

/**
 * Puts a publication's practices on the calendar, each on its field as it was
 * locked, under the marker of the preview that made them, and lets their
 * teams' screens know. The fields' warnings are the caller's to refresh.
 */
export async function insertPractices(
  trx: Db,
  practices: readonly PlannedPractice[],
  fields: ReadonlyMap<string, LockedField>,
  marker: { practice_preview_id: string } | { schedule_preview_id: string },
  now: Date
): Promise<void> {
  const rows = practices.map(practice => {
    const field = fields.get(practice.fieldId)!
    return {
      id: makeId('teamEvent'),
      team_id: practice.teamId,
      division_id: practice.divisionId,
      ...marker,
      field_id: practice.fieldId,
      event_type: 'practice' as const,
      title: 'Practice',
      start_at: new Date(practice.startAt),
      end_at: new Date(practice.endAt),
      venue: field.name,
      address: field.address,
      timezone: field.timezone,
      latitude: field.field_lat ?? field.latitude,
      longitude: field.field_lng ?? field.longitude,
      created_at: now,
      updated_at: now
    }
  })
  // The driver can bind at most 65,535 parameters in one INSERT.
  for (const run of runsOf(rows))
    await trx.insertInto('team_events').values(run).execute()
  for (const teamId of new Set(practices.map(practice => practice.teamId)))
    noteScopeChange(trx, { teamId })
}

/**
 * Takes practices off the calendar, their answers with them, and lets their
 * teams' screens know. A team keeps its place in its division's next summary,
 * also when it has left the division and this was its last practice.
 */
export async function deletePractices(
  trx: Db,
  practices: ReadonlyArray<
    Pick<RemovedPractice, 'id' | 'team_id' | 'division_id'>
  >
): Promise<void> {
  if (practices.length === 0) return
  await trx
    .deleteFrom('team_events')
    .where('id', '=', anyOf(practices.map(({ id }) => id)))
    .execute()
  const recipients = new Map<string, { division_id: string; team_id: string }>()
  for (const { division_id: divisionId, team_id: teamId } of practices)
    if (divisionId != null)
      recipients.set(divisionId + ' ' + teamId, {
        division_id: divisionId,
        team_id: teamId
      })
  for (const run of runsOf([...recipients.values()]))
    await trx
      .insertInto('pending_schedule_summary_teams')
      .values(run)
      .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
      .execute()
  for (const teamId of new Set(practices.map(({ team_id: id }) => id)))
    noteScopeChange(trx, { teamId })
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
    const fields = await lockGameClosures(
      trx,
      [row.league_id],
      result.practices
    )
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
    const vanished = result.practices
      .filter(p => !fields.has(p.fieldId))
      .map(p => p.key)
    if (vanished.length > 0)
      throw conflict('A practice field is no longer available.', {
        stale: vanished
      })
    await insertPractices(
      trx,
      result.practices,
      fields,
      { practice_preview_id: id },
      clock.now()
    )
    await refreshFieldWarnings(trx, [...fields.keys()], clock, [], 'record', [
      row.league_id
    ])
    await markSchedulesChanged(
      trx,
      result.practices.map(p => p.divisionId),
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
