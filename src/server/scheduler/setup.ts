import { isDeepStrictEqual } from 'node:util'

import { type Kysely, sql } from 'kysely'

import {
  asWindowPeriods,
  boundedDivisionWindows,
  defaultScheduleSettings,
  type DivisionScheduleSettings,
  type ScheduleSettings,
  type ScheduleSetup,
  type ScheduleSetupChoice,
  type SetupField,
  windowRange
} from '../../common/divisionScheduling'
import { badRequest, conflict, notFound } from '../../common/errors'
import type { WindowPeriod } from '../../common/fieldAvailability'
import { calendarDateText } from '../../common/groupCreation'
import { asFieldSize } from '../../common/venues'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { divisionParticipants } from '../stats/divisionTeams'
import { claimCounts } from '../venues/ownership'
import { datesOf } from '../venues/venues'

type Db = Kysely<Database>

export interface DivisionRow {
  id: string
  name: string
  year: number
  timezone: string
  league_id: string | null
  starts_on: string | null
  ends_on: string | null
}

async function divisionRow(db: Db, divisionId: string): Promise<DivisionRow> {
  const division = await db
    .selectFrom('divisions')
    .select([
      'id',
      'name',
      'year',
      'timezone',
      'league_id',
      'starts_on',
      'ends_on'
    ])
    .where('id', '=', divisionId)
    .executeTakeFirst()
  if (division == null) throw notFound()
  return division
}

/** Divisions by id, in no particular order. */
export async function divisionRows(
  db: Db,
  ids: string[]
): Promise<DivisionRow[]> {
  if (ids.length === 0) return []
  return await db
    .selectFrom('divisions')
    .select([
      'id',
      'name',
      'year',
      'timezone',
      'league_id',
      'starts_on',
      'ends_on'
    ])
    .where('id', 'in', ids)
    .execute()
}

/** The league a division is scheduled under; a division must have one. */
export async function divisionLeagueId(
  db: Db,
  divisionId: string
): Promise<string> {
  const division = await divisionRow(db, divisionId)
  if (division.league_id == null)
    throw conflict('A division must belong to a league to be scheduled')
  return division.league_id
}

/**
 * A division's windows with the dates it schedules in: those its windows
 * cover, or the saved dates while it has none.
 */
function divisionDates(
  windows: WindowPeriod[],
  startsOn: string,
  endsOn: string
): Pick<ScheduleSettings, 'startsOn' | 'endsOn' | 'windows'> {
  return { ...(windowRange(windows) ?? { startsOn, endsOn }), windows }
}

/**
 * The live fields each league chose for its runs before divisions chose
 * their own, by league, in id order as migration 119 gave saved divisions.
 */
async function legacyFieldsOf(
  db: Db,
  divisions: DivisionRow[]
): Promise<Map<string, Array<{ id: string; sizes: string[] }>>> {
  const leagueIds = [
    ...new Set(divisions.flatMap(division => division.league_id ?? []))
  ]
  if (leagueIds.length === 0) return new Map()
  const setups = await db
    .selectFrom('league_schedule_setups')
    .select(['league_id', 'field_ids'])
    .where('league_id', 'in', leagueIds)
    .execute()
  const ids = [...new Set(setups.flatMap(setup => setup.field_ids))]
  const fields =
    ids.length === 0
      ? []
      : await db
          .selectFrom('venue_fields')
          .select(['id', 'sizes'])
          .where('id', 'in', ids)
          .where('deleted_at', 'is', null)
          .orderBy('id')
          .execute()
  return new Map(
    setups.map(setup => [
      setup.league_id,
      fields.filter(field => setup.field_ids.includes(field.id))
    ])
  )
}

/** The settings of divisions, saved or their defaults. */
export async function settingsOf(
  db: Db,
  divisions: DivisionRow[]
): Promise<Map<string, { saved: boolean; settings: ScheduleSettings }>> {
  const rows =
    divisions.length === 0
      ? []
      : await db
          .selectFrom('division_schedule_settings')
          .selectAll()
          .where(
            'division_id',
            'in',
            divisions.map(division => division.id)
          )
          .execute()
  const legacy = await legacyFieldsOf(
    db,
    divisions.filter(
      division => !rows.some(row => row.division_id === division.id)
    )
  )
  return new Map(
    divisions.map(
      (division): [string, { saved: boolean; settings: ScheduleSettings }] => {
        const row = rows.find(item => item.division_id === division.id)
        if (row == null) {
          const settings = defaultScheduleSettings({
            startsOn: calendarDateText(division.starts_on),
            endsOn: calendarDateText(division.ends_on),
            year: division.year
          })
          // A division never saved keeps the fields its league chose for runs
          // before divisions chose their own, as a saved one was migrated to.
          const fieldIds = (legacy.get(division.league_id ?? '') ?? []).flatMap(
            field =>
              field.sizes.includes(settings.fieldSize) ? [field.id] : []
          )
          return [
            division.id,
            { saved: false, settings: { ...settings, fieldIds } }
          ]
        }
        return [
          division.id,
          {
            saved: true,
            settings: {
              fieldIds: row.field_ids,
              fieldSize: asFieldSize(row.field_size),
              gameMinutes: row.game_minutes,
              bufferMinutes: row.buffer_minutes,
              regularGames: row.regular_games,
              exhibitionGames: row.exhibition_games,
              doubleheaders: row.doubleheaders,
              maxGamesOnWeekdays: row.max_games_on_weekdays,
              maxGamesOnWeekend: row.max_games_on_weekend,
              preferGameOn: row.prefer_game_on,
              ...divisionDates(
                boundedDivisionWindows(
                  asWindowPeriods(row.windows),
                  calendarDateText(row.starts_on)!,
                  calendarDateText(row.ends_on)!
                ),
                calendarDateText(row.starts_on)!,
                calendarDateText(row.ends_on)!
              ),
              blackouts: datesOf(row.blackouts)
            }
          }
        ]
      }
    )
  )
}

export async function divisionScheduleSettings(
  db: Db,
  divisionId: string
): Promise<DivisionScheduleSettings> {
  const division = await divisionRow(db, divisionId)
  const found = (await settingsOf(db, [division])).get(division.id)!
  return { divisionId, ...found }
}

/** The lock a league's schedule setup and its divisions' settings are written under. */
function setupLock(leagueId: string | null, divisionId: string): string {
  return leagueId == null
    ? `schedule-settings:${divisionId}`
    : `schedule-setup:${leagueId}`
}

export async function saveDivisionScheduleSettings(
  db: Db,
  divisionId: string,
  settings: ScheduleSettings,
  clock: Clock = realClock
): Promise<DivisionScheduleSettings> {
  const division = await divisionRow(db, divisionId)
  return await atomic(db, async trx => {
    await lockKeys(trx, [setupLock(division.league_id, divisionId)])
    return await writeDivisionScheduleSettings(
      trx,
      divisionId,
      division.league_id,
      settings,
      clock
    )
  })
}

async function writeDivisionScheduleSettings(
  db: Db,
  divisionId: string,
  leagueId: string | null,
  settings: ScheduleSettings,
  clock: Clock
): Promise<DivisionScheduleSettings> {
  const previous = await divisionScheduleSettings(db, divisionId)
  const chosen = settings.fieldIds ?? previous.settings.fieldIds ?? []
  const fields =
    chosen.length === 0
      ? []
      : await db
          .selectFrom('venue_fields')
          .select(['id', 'venue_id', 'sizes', 'deleted_at'])
          .where('id', 'in', chosen)
          .execute()
  // A stored field deleted or changed since is dropped quietly, so other
  // edits still save; only a field added in this request must be usable.
  const stored = new Set(previous.settings.fieldIds ?? [])
  const live = fields.filter(field => field.deleted_at == null)
  if (
    chosen.some(id => !stored.has(id) && !live.some(field => field.id === id))
  )
    throw badRequest('Choose available fields for this division')
  // A league's division chooses among the fields its setup lists: its own
  // venues' and those added to the list, so the list can take one away.
  const added = live.filter(field => !stored.has(field.id))
  if (leagueId != null && added.length > 0) {
    const setup = await db
      .selectFrom('league_schedule_setups')
      .select(['field_ids', 'added_field_ids'])
      .where('league_id', '=', leagueId)
      .executeTakeFirst()
    const listed = new Set([
      ...(setup?.field_ids ?? []),
      ...(setup?.added_field_ids ?? [])
    ])
    const owned = await ownedVenueIds(db, leagueId, clock)
    if (
      added.some(
        field => !listed.has(field.id) && !owned.includes(field.venue_id)
      )
    )
      throw badRequest('Add the field to the league’s list first')
  }
  const changedSize = previous.settings.fieldSize !== settings.fieldSize
  if (
    !changedSize &&
    live.some(
      field =>
        !stored.has(field.id) && !field.sizes.includes(settings.fieldSize)
    )
  )
    throw badRequest('Choose fields matching the required size')
  const fieldIds = live
    .filter(field => field.sizes.includes(settings.fieldSize))
    .map(field => field.id)
  // Open windows are cut to the dates sent with them. Sent beside ended
  // ones, as an older app sends one it adds to the windows it read, an open
  // window starting after those dates would vanish, so it is refused.
  if (
    settings.windows.some(period => period.until != null) &&
    settings.windows.some(
      period => period.until == null && period.from > settings.endsOn
    )
  )
    throw badRequest(
      'Give each time window an end date within the division. Update the app to add windows after the last one.'
    )
  const windows = boundedDivisionWindows(
    settings.windows,
    settings.startsOn,
    settings.endsOn
  )
  // The windows set the division's dates. An older app that moves only the
  // dates would see its change undone, so that is refused.
  const range = windowRange(windows)
  if (
    range != null &&
    settings.windows.every(period => period.until != null) &&
    (settings.startsOn !== range.startsOn ||
      settings.endsOn !== range.endsOn) &&
    isDeepStrictEqual(settings.windows, previous.settings.windows)
  )
    throw badRequest(
      'The division’s time windows set its dates. Update the app to change them.'
    )
  const dates = range ?? settings
  const values = {
    field_ids: fieldIds,
    field_size: settings.fieldSize,
    game_minutes: settings.gameMinutes,
    buffer_minutes: settings.bufferMinutes,
    regular_games: settings.regularGames,
    exhibition_games: settings.exhibitionGames,
    doubleheaders: settings.doubleheaders,
    ...(settings.maxGamesOnWeekdays === undefined
      ? {}
      : { max_games_on_weekdays: settings.maxGamesOnWeekdays }),
    ...(settings.maxGamesOnWeekend === undefined
      ? {}
      : { max_games_on_weekend: settings.maxGamesOnWeekend }),
    ...(settings.preferGameOn === undefined
      ? {}
      : { prefer_game_on: settings.preferGameOn }),
    // A division schedules only within its time windows, so they set its dates.
    starts_on: dates.startsOn,
    ends_on: dates.endsOn,
    blackouts: settings.blackouts,
    windows: JSON.stringify(windows),
    updated_at: new Date()
  }
  await db
    .insertInto('division_schedule_settings')
    .values({ division_id: divisionId, ...values })
    .onConflict(oc => oc.column('division_id').doUpdateSet(values))
    .execute()
  return await divisionScheduleSettings(db, divisionId)
}

/**
 * The divisions chosen for a league's next run that are still the league's,
 * in the order they were chosen: the setup's `divisionIds`, without reading
 * the rest of the setup.
 */
export async function chosenDivisionIds(
  db: Db,
  leagueId: string
): Promise<string[]> {
  const chosen = await db
    .selectFrom('league_schedule_setups')
    .select('division_ids')
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const ids = chosen?.division_ids ?? []
  if (ids.length === 0) return []
  const own = await db
    .selectFrom('divisions')
    .select('id')
    .where('league_id', '=', leagueId)
    .where('id', 'in', ids)
    .execute()
  return ids.filter(id => own.some(division => division.id === id))
}

/**
 * The teams the scheduler gives a division's games: its active and
 * parent-managed teams, not merged away. Flagged ones are its exhibition
 * teams; the rest are its participants.
 */
export async function schedulingTeams(
  db: Db,
  divisionId: string
): Promise<Array<{ id: string; name: string; exhibition: boolean }>> {
  const { teams } = await divisionParticipants(db, divisionId)
  return teams
    .filter(team => team.activeMember || team.parentMember)
    .map(team => ({
      id: team.id,
      name: team.name,
      exhibition: team.exhibition
    }))
}

/** Marks a team in a division as an exhibition team, or not. */
export async function setExhibition(
  db: Db,
  divisionId: string,
  teamId: string,
  exhibition: boolean
): Promise<void> {
  const { teams } = await divisionParticipants(db, divisionId)
  if (
    !teams.some(
      team => team.id === teamId && (team.activeMember || team.parentMember)
    )
  )
    throw notFound()
  await db
    .insertInto('division_team_flags')
    .values({ division_id: divisionId, team_id: teamId, exhibition })
    .onConflict(oc =>
      oc.columns(['division_id', 'team_id']).doUpdateSet({ exhibition })
    )
    .execute()
}

/** The venues the league owns: a claim of its that counts. */
async function ownedVenueIds(
  db: Db,
  leagueId: string,
  clock: Clock
): Promise<string[]> {
  const claims = await db
    .selectFrom('venue_claims')
    .selectAll()
    .where('league_id', '=', leagueId)
    .where('status', 'in', ['pending', 'approved'])
    .execute()
  return [
    ...new Set(
      claims
        .filter(claim => claimCounts(claim, clock))
        .map(claim => claim.venue_id)
    )
  ]
}

/**
 * Who owns each of these venues: the leagues whose claims count, by id
 * and name.
 */
async function venueOwners(
  db: Db,
  venueIds: string[],
  clock: Clock
): Promise<Map<string, Array<{ id: string; name: string }>>> {
  const owners = new Map<string, Array<{ id: string; name: string }>>()
  if (venueIds.length === 0) return owners
  const claims = await db
    .selectFrom('venue_claims')
    .innerJoin('leagues', 'leagues.id', 'venue_claims.league_id')
    .selectAll('venue_claims')
    .select('leagues.name as league_name')
    .where('venue_claims.venue_id', 'in', venueIds)
    .where('venue_claims.status', 'in', ['pending', 'approved'])
    .execute()
  for (const claim of claims) {
    if (!claimCounts(claim, clock)) continue
    const list = owners.get(claim.venue_id) ?? []
    if (!list.some(owner => owner.id === claim.league_id))
      list.push({ id: claim.league_id, name: claim.league_name })
    owners.set(claim.venue_id, list)
  }
  return owners
}

async function setupFields(
  db: Db,
  leagueId: string,
  where: { venueIds: string[]; fieldIds: string[]; addedFieldIds: string[] },
  clock: Clock
): Promise<SetupField[]> {
  if (
    where.venueIds.length === 0 &&
    where.fieldIds.length === 0 &&
    where.addedFieldIds.length === 0
  )
    return []
  const rows = await db
    .selectFrom('venue_fields')
    .innerJoin('venues', 'venues.id', 'venue_fields.venue_id')
    .select([
      'venue_fields.id',
      'venue_fields.name',
      'venue_fields.venue_id',
      'venues.name as venue_name',
      'venue_fields.sizes',
      'venue_fields.starts_on',
      'venue_fields.ends_on',
      'venue_fields.deleted_at'
    ])
    .where(eb =>
      eb.or([
        ...(where.venueIds.length === 0
          ? []
          : [
              eb.and([
                eb('venue_fields.venue_id', 'in', where.venueIds),
                eb('venue_fields.deleted_at', 'is', null)
              ])
            ]),
        ...(where.fieldIds.length === 0
          ? []
          : [eb('venue_fields.id', 'in', where.fieldIds)]),
        // An added field is listed until it is removed, or deleted.
        ...(where.addedFieldIds.length === 0
          ? []
          : [
              eb.and([
                eb('venue_fields.id', 'in', where.addedFieldIds),
                eb('venue_fields.deleted_at', 'is', null)
              ])
            ])
      ])
    )
    .orderBy('venues.name')
    .orderBy('venue_fields.name')
    .orderBy('venue_fields.id')
    .execute()
  const owners = await venueOwners(
    db,
    [...new Set(rows.map(row => row.venue_id))],
    clock
  )
  return rows.map(row => {
    const owning = owners.get(row.venue_id) ?? []
    return {
      id: row.id,
      name: row.name,
      venueId: row.venue_id,
      venueName: row.venue_name,
      sizes: row.sizes.map(size => asFieldSize(size)),
      startsOn: calendarDateText(row.starts_on),
      endsOn: calendarDateText(row.ends_on),
      deleted: row.deleted_at != null,
      ours: owning.some(owner => owner.id === leagueId),
      ownerNames: owning
        .map(owner => owner.name)
        .sort((a, b) => a.localeCompare(b))
    }
  })
}

/**
 * A league's Auto-Scheduler setup: its divisions with their settings and team
 * counts; the fields of its venues, every field it added from another
 * venue, chosen or not, and any other field already chosen; and the divisions
 * and fields chosen for the next run.
 */
export async function scheduleSetup(
  db: Db,
  leagueId: string,
  clock: Clock = realClock
): Promise<ScheduleSetup> {
  const chosen = await db
    .selectFrom('league_schedule_setups')
    .select([
      'division_ids',
      'field_ids',
      'added_field_ids',
      'avoid_head_coach_conflicts'
    ])
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const divisions = await db
    .selectFrom('divisions')
    .select([
      'id',
      'name',
      'year',
      'timezone',
      'league_id',
      'starts_on',
      'ends_on'
    ])
    .where('league_id', '=', leagueId)
    .orderBy('starts_on', 'desc')
    .orderBy('year', 'desc')
    .orderBy('name')
    .orderBy('id')
    .execute()
  const settings = await settingsOf(db, divisions)
  const divisionIds = (chosen?.division_ids ?? []).filter(id =>
    divisions.some(division => division.id === id)
  )
  const fields = await setupFields(
    db,
    leagueId,
    {
      venueIds: await ownedVenueIds(db, leagueId, clock),
      fieldIds: [
        ...new Set([
          ...(chosen?.field_ids ?? []),
          ...[...settings.values()].flatMap(
            value => value.settings.fieldIds ?? []
          )
        ])
      ],
      addedFieldIds: chosen?.added_field_ids ?? []
    },
    clock
  )
  return {
    leagueId,
    avoidHeadCoachConflicts: chosen?.avoid_head_coach_conflicts ?? true,
    divisionIds,
    fieldIds: (chosen?.field_ids ?? []).filter(id =>
      fields.some(field => field.id === id)
    ),
    // A deleted field is no longer one to add back, so it is not listed as
    // added, and a save that resends the list needs no change to it.
    addedFieldIds: (chosen?.added_field_ids ?? []).filter(id =>
      fields.some(field => field.id === id && !field.deleted)
    ),
    divisions: await Promise.all(
      divisions.map(async division => {
        const teams = await schedulingTeams(db, division.id)
        const found = settings.get(division.id)!
        return {
          id: division.id,
          name: division.name,
          year: division.year,
          timezone: division.timezone,
          participants: teams.filter(team => !team.exhibition).length,
          exhibitionTeams: teams.filter(team => team.exhibition).length,
          teams,
          saved: found.saved,
          settings: found.settings,
          divisionDates: {
            startsOn:
              calendarDateText(division.starts_on) ?? `${division.year}-01-01`,
            endsOn:
              calendarDateText(division.ends_on) ?? `${division.year}-12-31`
          }
        }
      })
    ),
    fields
  }
}

/**
 * Chooses the next run's divisions and fields: divisions of this league, and
 * any fields in the registry that are not deleted, wherever they are and
 * whether or not anybody claims their venue. With `addedFieldIds`, it also
 * replaces the fields the league added from other venues, less any deleted
 * or unknown one, which the setup lists whether they are chosen or not;
 * left out, they are kept.
 */
export async function saveScheduleSetup(
  db: Db,
  leagueId: string,
  choice: ScheduleSetupChoice,
  clock: Clock = realClock
): Promise<ScheduleSetup> {
  // One transaction under the league's lock: the divisions lose a dropped
  // field together with the setup row, and no other save lands in between.
  return await atomic(db, async trx => {
    await lockKeys(trx, [setupLock(leagueId, '')])
    return await writeScheduleSetup(trx, leagueId, choice, clock)
  })
}

async function writeScheduleSetup(
  db: Db,
  leagueId: string,
  choice: ScheduleSetupChoice,
  clock: Clock
): Promise<ScheduleSetup> {
  if (choice.divisionIds != null && choice.divisionIds.length > 0) {
    const own = await db
      .selectFrom('divisions')
      .select('id')
      .where('id', 'in', choice.divisionIds)
      .where('league_id', '=', leagueId)
      .execute()
    if (own.length !== choice.divisionIds.length)
      throw badRequest('Choose divisions of this league')
  }
  // The fields added from other venues. A client that names what it
  // removes changes only those, so a list it read before another admin's
  // change can't drop that admin's field; an older one sends the whole list.
  const before = await db
    .selectFrom('league_schedule_setups')
    .select('added_field_ids')
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const removed = choice.removedFieldIds ?? []
  const added =
    choice.removedFieldIds != null
      ? [
          ...new Set([
            ...(before?.added_field_ids ?? []),
            ...(choice.addedFieldIds ?? [])
          ])
        ].filter(id => !removed.includes(id))
      : choice.addedFieldIds
  // The chosen fields must exist. The added ones are remembered rows, not a
  // choice: their owners can delete them while the setup is open, and every
  // save resends the list, so a deleted or unknown one is dropped instead.
  const listed = [...new Set([...(choice.fieldIds ?? []), ...(added ?? [])])]
  const live = new Set(
    listed.length === 0
      ? []
      : (
          await db
            .selectFrom('venue_fields')
            .select('id')
            .where('id', 'in', listed)
            .where('deleted_at', 'is', null)
            .execute()
        ).map(field => field.id)
  )
  if (choice.fieldIds?.some(id => !live.has(id)) === true)
    throw badRequest('Choose fields that exist')
  // A field named as taken off the list is no division's any more, so no
  // other division keeps scheduling on a field the setup no longer shows. A
  // field of the league's own venues stays listed, and stays chosen.
  if (removed.length > 0) {
    const owned = await ownedVenueIds(db, leagueId, clock)
    const dropped = (
      await db
        .selectFrom('venue_fields')
        .select(['id', 'venue_id'])
        .where('id', 'in', removed)
        .execute()
    )
      .filter(field => !owned.includes(field.venue_id))
      .map(field => field.id)
    if (dropped.length > 0)
      await db
        .updateTable('division_schedule_settings')
        .set({
          field_ids: sql<
            string[]
          >`array(select id from unnest(field_ids) as id where id <> all(${dropped}::text[]))`
        })
        .where(
          'division_id',
          'in',
          db
            .selectFrom('divisions')
            .select('id')
            .where('league_id', '=', leagueId)
        )
        .execute()
  }
  const values = {
    ...(choice.divisionIds == null
      ? {}
      : { division_ids: choice.divisionIds, field_ids: choice.fieldIds }),
    ...(choice.avoidHeadCoachConflicts == null
      ? {}
      : { avoid_head_coach_conflicts: choice.avoidHeadCoachConflicts }),
    ...(added == null
      ? {}
      : {
          added_field_ids: [...new Set(added)].filter(id => live.has(id))
        }),
    updated_at: new Date()
  }
  await db
    .insertInto('league_schedule_setups')
    .values({ league_id: leagueId, ...values })
    .onConflict(oc => oc.column('league_id').doUpdateSet(values))
    .execute()
  return await scheduleSetup(db, leagueId, clock)
}
