import { isDeepStrictEqual } from 'node:util'

import { type Kysely, sql } from 'kysely'

import { asTimedBlackouts } from '../../common/blackouts'
import { badRequest, conflict, notFound } from '../../common/errors'
import type { WindowPeriod } from '../../common/fieldAvailability'
import { calendarDateText } from '../../common/groupCreation'
import {
  asWindowPeriods,
  boundedSeasonWindows,
  defaultScheduleSettings,
  type ScheduleSettings,
  type ScheduleSetup,
  type ScheduleSetupChoice,
  type SeasonScheduleSettings,
  type SetupField,
  windowRange
} from '../../common/seasonScheduling'
import { asFieldSize } from '../../common/venues'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { seasonParticipants } from '../stats/seasonTeams'
import { byVenueSql } from '../venues/mainFields'
import { claimCounts } from '../venues/ownership'
import { datesOf } from '../venues/venues'

type Db = Kysely<Database>

export interface SeasonRow {
  id: string
  name: string
  year: number
  timezone: string
  league_id: string | null
  starts_on: string | null
  ends_on: string | null
}

async function seasonRow(db: Db, seasonId: string): Promise<SeasonRow> {
  const season = await db
    .selectFrom('seasons')
    .select([
      'id',
      'name',
      'year',
      'timezone',
      'league_id',
      'starts_on',
      'ends_on'
    ])
    .where('id', '=', seasonId)
    .executeTakeFirst()
  if (season == null) throw notFound()
  return season
}

/** Seasons by id, in no particular order. */
export async function seasonRows(db: Db, ids: string[]): Promise<SeasonRow[]> {
  if (ids.length === 0) return []
  return await db
    .selectFrom('seasons')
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

/** The league a season is scheduled under; a season must have one. */
export async function seasonLeagueId(
  db: Db,
  seasonId: string
): Promise<string> {
  const season = await seasonRow(db, seasonId)
  if (season.league_id == null)
    throw conflict('A season must belong to a league to be scheduled')
  return season.league_id
}

/**
 * A season's windows with the dates it schedules in: those its windows
 * cover, or the saved dates while it has none.
 */
function seasonDates(
  windows: WindowPeriod[],
  startsOn: string,
  endsOn: string
): Pick<ScheduleSettings, 'startsOn' | 'endsOn' | 'windows'> {
  return { ...(windowRange(windows) ?? { startsOn, endsOn }), windows }
}

/**
 * The live fields each league chose for its runs before seasons chose
 * their own, by league, in id order as migration 119 gave saved seasons.
 */
async function legacyFieldsOf(
  db: Db,
  seasons: SeasonRow[]
): Promise<Map<string, Array<{ id: string; sizes: string[] }>>> {
  const leagueIds = [
    ...new Set(seasons.flatMap(season => season.league_id ?? []))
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

/** The settings of seasons, saved or their defaults. */
export async function settingsOf(
  db: Db,
  seasons: SeasonRow[]
): Promise<Map<string, { saved: boolean; settings: ScheduleSettings }>> {
  const rows =
    seasons.length === 0
      ? []
      : await db
          .selectFrom('season_schedule_settings')
          .selectAll()
          .where(
            'season_id',
            'in',
            seasons.map(season => season.id)
          )
          .execute()
  const legacy = await legacyFieldsOf(
    db,
    seasons.filter(season => !rows.some(row => row.season_id === season.id))
  )
  return new Map(
    seasons.map(
      (season): [string, { saved: boolean; settings: ScheduleSettings }] => {
        const row = rows.find(item => item.season_id === season.id)
        if (row == null) {
          const settings = defaultScheduleSettings({
            startsOn: calendarDateText(season.starts_on),
            endsOn: calendarDateText(season.ends_on),
            year: season.year
          })
          // A season never saved keeps the fields its league chose for runs
          // before seasons chose their own, as a saved one was migrated to.
          const fieldIds = (legacy.get(season.league_id ?? '') ?? []).flatMap(
            field =>
              field.sizes.includes(settings.fieldSize) ? [field.id] : []
          )
          return [
            season.id,
            { saved: false, settings: { ...settings, fieldIds } }
          ]
        }
        return [
          season.id,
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
              ...seasonDates(
                boundedSeasonWindows(
                  asWindowPeriods(row.windows),
                  calendarDateText(row.starts_on)!,
                  calendarDateText(row.ends_on)!
                ),
                calendarDateText(row.starts_on)!,
                calendarDateText(row.ends_on)!
              ),
              blackouts: datesOf(row.blackouts),
              timedBlackouts: asTimedBlackouts(row.timed_blackouts ?? [])
            }
          }
        ]
      }
    )
  )
}

export async function seasonScheduleSettings(
  db: Db,
  seasonId: string
): Promise<SeasonScheduleSettings> {
  const season = await seasonRow(db, seasonId)
  const found = (await settingsOf(db, [season])).get(season.id)!
  return { seasonId, ...found }
}

/** The lock a league's schedule setup and its seasons' settings are written under. */
function setupLock(leagueId: string | null, seasonId: string): string {
  return leagueId == null
    ? `schedule-settings:${seasonId}`
    : `schedule-setup:${leagueId}`
}

export async function saveSeasonScheduleSettings(
  db: Db,
  seasonId: string,
  settings: ScheduleSettings,
  clock: Clock = realClock
): Promise<SeasonScheduleSettings> {
  const season = await seasonRow(db, seasonId)
  return await atomic(db, async trx => {
    await lockKeys(trx, [setupLock(season.league_id, seasonId)])
    return await writeSeasonScheduleSettings(
      trx,
      seasonId,
      season.league_id,
      settings,
      clock
    )
  })
}

async function writeSeasonScheduleSettings(
  db: Db,
  seasonId: string,
  leagueId: string | null,
  settings: ScheduleSettings,
  clock: Clock
): Promise<SeasonScheduleSettings> {
  const previous = await seasonScheduleSettings(db, seasonId)
  const chosen = settings.fieldIds ?? previous.settings.fieldIds ?? []
  const fields =
    chosen.length === 0
      ? []
      : await db
          .selectFrom('venue_fields')
          .select(['id', 'name', 'venue_id', 'sizes', 'deleted_at'])
          .where('id', 'in', chosen)
          .execute()
  // A stored field deleted or changed since is dropped quietly, so other
  // edits still save; only a field added in this request must be usable.
  const stored = new Set(previous.settings.fieldIds ?? [])
  const live = fields.filter(field => field.deleted_at == null)
  const practiceOnly = live.find(
    field =>
      field.sizes.length === 0 && settings.fieldIds?.includes(field.id) === true
  )
  if (practiceOnly != null)
    throw badRequest(`${practiceOnly.name} is for practices only`)
  if (
    chosen.some(id => !stored.has(id) && !live.some(field => field.id === id))
  )
    throw badRequest('Choose available fields for this season')
  // A league's season chooses among the fields its setup lists: its own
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
      'Give each time window an end date within the season. Update the app to add windows after the last one.'
    )
  const windows = boundedSeasonWindows(
    settings.windows,
    settings.startsOn,
    settings.endsOn
  )
  // The windows set the season's dates. An older app that moves only the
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
      'The season’s time windows set its dates. Update the app to change them.'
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
    // A season schedules only within its time windows, so they set its dates.
    starts_on: dates.startsOn,
    ends_on: dates.endsOn,
    blackouts: settings.blackouts,
    ...(settings.timedBlackouts === undefined
      ? {}
      : { timed_blackouts: JSON.stringify(settings.timedBlackouts) }),
    windows: JSON.stringify(windows),
    updated_at: new Date()
  }
  await db
    .insertInto('season_schedule_settings')
    .values({ season_id: seasonId, ...values })
    .onConflict(oc => oc.column('season_id').doUpdateSet(values))
    .execute()
  return await seasonScheduleSettings(db, seasonId)
}

/**
 * The seasons chosen for a league's next run that are still the league's,
 * in the order they were chosen: the setup's `seasonIds`, without reading
 * the rest of the setup.
 */
export async function chosenSeasonIds(
  db: Db,
  leagueId: string
): Promise<string[]> {
  const chosen = await db
    .selectFrom('league_schedule_setups')
    .select('season_ids')
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const ids = chosen?.season_ids ?? []
  if (ids.length === 0) return []
  const own = await db
    .selectFrom('seasons')
    .select('id')
    .where('league_id', '=', leagueId)
    .where('id', 'in', ids)
    .execute()
  return ids.filter(id => own.some(season => season.id === id))
}

/**
 * The teams the scheduler gives a season's games: its active and
 * parent-managed teams, not merged away. Flagged ones are its exhibition
 * teams; the rest are its participants.
 */
export async function schedulingTeams(
  db: Db,
  seasonId: string
): Promise<Array<{ id: string; name: string; exhibition: boolean }>> {
  const { teams } = await seasonParticipants(db, seasonId)
  return teams
    .filter(team => team.activeMember || team.parentMember)
    .map(team => ({
      id: team.id,
      name: team.name,
      exhibition: team.exhibition
    }))
}

/** Marks a team in a season as an exhibition team, or not. */
export async function setExhibition(
  db: Db,
  seasonId: string,
  teamId: string,
  exhibition: boolean
): Promise<void> {
  const { teams } = await seasonParticipants(db, seasonId)
  if (
    !teams.some(
      team => team.id === teamId && (team.activeMember || team.parentMember)
    )
  )
    throw notFound()
  await db
    .insertInto('season_team_flags')
    .values({ season_id: seasonId, team_id: teamId, exhibition })
    .onConflict(oc =>
      oc.columns(['season_id', 'team_id']).doUpdateSet({ exhibition })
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

export async function setupFields(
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
      'venue_fields.deleted_at',
      byVenueSql('venue_fields').as('by_venue')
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
        .sort((a, b) => a.localeCompare(b)),
      byVenue: row.by_venue === true
    }
  })
}

/**
 * A league's Auto-Scheduler setup: its seasons with their settings and team
 * counts; the fields of its venues, every field it added from another
 * venue, chosen or not, and any other field already chosen; and the seasons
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
      'season_ids',
      'field_ids',
      'added_field_ids',
      'avoid_head_coach_conflicts'
    ])
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const seasons = await db
    .selectFrom('seasons')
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
  const settings = await settingsOf(db, seasons)
  const seasonIds = (chosen?.season_ids ?? []).filter(id =>
    seasons.some(season => season.id === id)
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
  // A venue can become practice-only after a league saved its game choices.
  // Keep it in the registry for practices, and drop the stale game selections.
  const sendRows =
    seasons.length === 0
      ? []
      : await db
          .selectFrom('season_schedule_sends')
          .selectAll()
          .where(
            'season_id',
            'in',
            seasons.map(s => s.id)
          )
          .execute()
  const sends = new Map(sendRows.map(row => [row.season_id, row]))
  const practiceOnlyIds = new Set(
    fields.filter(field => field.sizes.length === 0).map(field => field.id)
  )
  return {
    leagueId,
    avoidHeadCoachConflicts: chosen?.avoid_head_coach_conflicts ?? true,
    seasonIds,
    fieldIds: (chosen?.field_ids ?? []).filter(
      id => !practiceOnlyIds.has(id) && fields.some(field => field.id === id)
    ),
    // A deleted field is no longer one to add back, so it is not listed as
    // added, and a save that resends the list needs no change to it.
    addedFieldIds: (chosen?.added_field_ids ?? []).filter(
      id =>
        !practiceOnlyIds.has(id) &&
        fields.some(field => field.id === id && !field.deleted)
    ),
    seasons: await Promise.all(
      seasons.map(async season => {
        const teams = await schedulingTeams(db, season.id)
        const found = settings.get(season.id)!
        return {
          id: season.id,
          name: season.name,
          changedAt: sends.get(season.id)?.changed_at?.toISOString() ?? null,
          sentAt: sends.get(season.id)?.sent_at?.toISOString() ?? null,
          year: season.year,
          timezone: season.timezone,
          participants: teams.filter(team => !team.exhibition).length,
          exhibitionTeams: teams.filter(team => team.exhibition).length,
          teams,
          saved: found.saved,
          settings: {
            ...found.settings,
            fieldIds: found.settings.fieldIds?.filter(
              id => !practiceOnlyIds.has(id)
            )
          },
          seasonDates: {
            startsOn:
              calendarDateText(season.starts_on) ?? `${season.year}-01-01`,
            endsOn: calendarDateText(season.ends_on) ?? `${season.year}-12-31`
          }
        }
      })
    ),
    fields
  }
}

/**
 * Chooses the next run's seasons and fields: seasons of this league, and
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
  // One transaction under the league's lock: the seasons lose a dropped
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
  if (choice.seasonIds != null && choice.seasonIds.length > 0) {
    const own = await db
      .selectFrom('seasons')
      .select('id')
      .where('id', 'in', choice.seasonIds)
      .where('league_id', '=', leagueId)
      .execute()
    if (own.length !== choice.seasonIds.length)
      throw badRequest('Choose seasons of this league')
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
  const fields =
    listed.length === 0
      ? []
      : await db
          .selectFrom('venue_fields')
          .select(['id', 'name', 'sizes'])
          .where('id', 'in', listed)
          .where('deleted_at', 'is', null)
          .execute()
  const submitted = new Set([
    ...(choice.fieldIds ?? []),
    ...(choice.addedFieldIds ?? [])
  ])
  const practiceOnly = fields.find(
    field => field.sizes.length === 0 && submitted.has(field.id)
  )
  if (practiceOnly != null)
    throw badRequest(`${practiceOnly.name} is for practices only`)
  const live = new Set(
    fields.filter(field => field.sizes.length > 0).map(field => field.id)
  )
  if (choice.fieldIds?.some(id => !live.has(id)) === true)
    throw badRequest('Choose fields that exist')
  // A field named as taken off the list is no season's any more, so no
  // other season keeps scheduling on a field the setup no longer shows. A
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
        .updateTable('season_schedule_settings')
        .set({
          field_ids: sql<
            string[]
          >`array(select id from unnest(field_ids) as id where id <> all(${dropped}::text[]))`
        })
        .where(
          'season_id',
          'in',
          db
            .selectFrom('seasons')
            .select('id')
            .where('league_id', '=', leagueId)
        )
        .execute()
  }
  const values = {
    ...(choice.seasonIds == null
      ? {}
      : { season_ids: choice.seasonIds, field_ids: choice.fieldIds }),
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
