import { isDeepStrictEqual } from 'node:util'

import { type Kysely, sql, type Transaction } from 'kysely'

import { asFieldRanks } from '../../common/autoScheduler/fieldRanks'
import { asTimedBlackouts } from '../../common/blackouts'
import {
  asCrossSchedule,
  asWindowPeriods,
  boundedDivisionWindows,
  type CrossSchedule,
  defaultScheduleSettings,
  type DivisionScheduleSettings,
  keepGroupDivisions,
  MAX_CROSS_GROUPS,
  MAX_RUN_LEAGUES,
  type ScheduleSettings,
  type ScheduleSetup,
  type ScheduleSetupChoice,
  type SetupDivision,
  type SetupField,
  windowRange
} from '../../common/divisionScheduling'
import { badRequest, conflict, notFound } from '../../common/errors'
import type { WindowPeriod } from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { calendarDateText } from '../../common/groupCreation'
import {
  hasPracticeDates,
  type PracticeBlock
} from '../../common/practiceSettings'
import { asFieldSize, type VenueUse } from '../../common/venues'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { type Clock, realClock } from '../groups/requests'
import { orderDivisions } from '../seasons/order'
import {
  divisionParticipants,
  type SchedulingTeam,
  schedulingTeamsOf
} from '../stats/divisionTeams'
import { byVenueSql } from '../venues/mainFields'
import { claimCounts, leagueNames } from '../venues/ownership'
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
            {
              saved: false,
              settings: { ...settings, fieldIds, fieldRanks: {} }
            }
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
              blackouts: datesOf(row.blackouts),
              timedBlackouts: asTimedBlackouts(row.timed_blackouts ?? []),
              fieldRanks: asFieldRanks(row.field_ranks ?? {})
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
    ...(settings.timedBlackouts === undefined
      ? {}
      : { timed_blackouts: JSON.stringify(settings.timedBlackouts) }),
    windows: JSON.stringify(windows),
    ...(settings.fieldRanks === undefined
      ? {}
      : { field_ranks: JSON.stringify(settings.fieldRanks) }),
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

/** The teams the scheduler gives one division's games (`schedulingTeamsOf`). */
export async function schedulingTeams(
  db: Db,
  divisionId: string
): Promise<SchedulingTeam[]> {
  return (await schedulingTeamsOf(db, [divisionId])).get(divisionId)!
}

/**
 * The fields each division practises on, its priority on each, and whether it
 * has practices to schedule, by id.
 */
async function practiceFieldsOf(
  db: Db,
  divisions: ReadonlyArray<{ id: string; timezone: string }>,
  clock: Clock
): Promise<Map<string, NonNullable<SetupDivision['practices']>>> {
  if (divisions.length === 0) return new Map()
  const zones = new Map(divisions.map(({ id, timezone }) => [id, timezone]))
  const now = clock.now().toISOString()
  const rows = await db
    .selectFrom('division_practice_settings')
    .select(['division_id', 'field_ids', 'field_ranks', 'blocks'])
    .where('division_id', 'in', [...zones.keys()])
    .execute()
  return new Map(
    rows.map(row => [
      row.division_id,
      {
        fieldIds: row.field_ids,
        fieldRanks: asFieldRanks(row.field_ranks ?? {}),
        scheduled: hasPracticeDates(
          {
            fieldIds: row.field_ids,
            // Saved through the settings' cleaner, whose windows have these.
            blocks: row.blocks as PracticeBlock[]
          },
          gameCalendarDay(now, zones.get(row.division_id)!)
        )
      }
    ])
  )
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
 * A setup as the server answers it: `ScheduleSetup`, and on each division
 * what installed apps require to read one, the count of its flagged
 * exhibition teams and each team's flag. This app's `asScheduleSetup` drops
 * both.
 */
interface AnsweredSetup extends Omit<ScheduleSetup, 'divisions'> {
  crossSchedule: CrossSchedule
  divisions: Array<
    Omit<SetupDivision, 'teams'> & {
      exhibitionTeams: number
      teams: Array<SetupDivision['teams'][number] & { exhibition: boolean }>
    }
  >
}

/**
 * A league's Auto-Scheduler setup: its divisions with their settings, team
 * counts and practice fields; the fields of its venues, every field it added
 * from another venue, chosen or not, and any other field already chosen; and
 * the divisions and fields chosen for the next run. With `seasonId`, only
 * that season's divisions (null: those in no season); left out, every
 * division the league ever had. Its reads are a fixed handful, however many
 * divisions the league has. The run it answers (`crossSchedule`) is as it was
 * saved: `readableCrossSchedule` is what a person may be shown of it.
 */
export async function scheduleSetup(
  db: Db,
  leagueId: string,
  { seasonId }: { seasonId?: string | null } = {},
  clock: Clock = realClock
): Promise<AnsweredSetup> {
  const chosen = await db
    .selectFrom('league_schedule_setups')
    .select([
      'division_ids',
      'field_ids',
      'added_field_ids',
      'avoid_head_coach_conflicts',
      'cross_schedule'
    ])
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  // `=` for a season and `is null` for none, never one test for both, which no
  // index serves: a season is read by `divisions_season`, and none by
  // `divisions_league`.
  const divisions = orderDivisions(
    await db
      .selectFrom('divisions')
      .select([
        'id',
        'name',
        'season_id',
        'year',
        'timezone',
        'league_id',
        'starts_on',
        'ends_on'
      ])
      .where('league_id', '=', leagueId)
      .$if(typeof seasonId === 'string', query =>
        query.where('season_id', '=', seasonId!)
      )
      .$if(seasonId === null, query => query.where('season_id', 'is', null))
      .execute()
  )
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
  // A venue can become practice-only after a league saved its game choices.
  // Keep it in the registry for practices, and drop the stale game selections.
  const allIds = divisions.map(division => division.id)
  const teamsOf = await schedulingTeamsOf(db, allIds)
  const practices = await practiceFieldsOf(db, divisions, clock)
  const sendRows =
    divisions.length === 0
      ? []
      : await db
          .selectFrom('division_schedule_sends')
          .selectAll()
          .where('division_id', 'in', allIds)
          .execute()
  const sends = new Map(sendRows.map(row => [row.division_id, row]))
  const practiceOnlyIds = new Set(
    fields.filter(field => field.sizes.length === 0).map(field => field.id)
  )
  return {
    leagueId,
    avoidHeadCoachConflicts: chosen?.avoid_head_coach_conflicts ?? true,
    divisionIds,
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
    divisions: divisions.map(division => {
      const teams = teamsOf.get(division.id)!
      const found = settings.get(division.id)!
      return {
        id: division.id,
        name: division.name,
        seasonId: division.season_id,
        changedAt: sends.get(division.id)?.changed_at?.toISOString() ?? null,
        sentAt: sends.get(division.id)?.sent_at?.toISOString() ?? null,
        year: division.year,
        timezone: division.timezone,
        // Every active team is scheduled, flagged or not.
        participants: teams.length,
        exhibitionTeams: teams.filter(team => team.exhibition).length,
        teams,
        saved: found.saved,
        settings: {
          ...found.settings,
          fieldIds: found.settings.fieldIds?.filter(
            id => !practiceOnlyIds.has(id)
          )
        },
        practices: practices.get(division.id) ?? {
          fieldIds: [],
          fieldRanks: {},
          scheduled: false
        },
        divisionDates: {
          startsOn:
            calendarDateText(division.starts_on) ?? `${division.year}-01-01`,
          endsOn: calendarDateText(division.ends_on) ?? `${division.year}-12-31`
        }
      }
    }),
    fields,
    crossSchedule: asCrossSchedule(chosen?.cross_schedule ?? {})
  }
}

/**
 * What a person may be shown of the run a league saved, which was opened on
 * `seasonId` (left out, any of its seasons): without a league they do not
 * administer, a division that is gone or is no longer in its league's season
 * of the run, or a group those leave with fewer than two divisions. A run
 * that takes in nothing reads nothing.
 */
export async function readableCrossSchedule(
  db: Db,
  actor: Actor,
  leagueId: string,
  run: CrossSchedule,
  seasonId?: string | null
): Promise<CrossSchedule> {
  return (await readRun(db, actor, leagueId, run, seasonId)).shown
}

/** What a person is shown of a saved run, and its grouped divisions' leagues. */
async function readRun(
  db: Db,
  actor: Actor,
  leagueId: string,
  run: CrossSchedule,
  seasonId?: string | null
): Promise<{ shown: CrossSchedule; leagueOf: Map<string, string | null> }> {
  if (run.leagues.length === 0 && run.groups.length === 0)
    return { shown: run, leagueOf: new Map() }
  const scopes = await adminScopes(db, actor.userId, actor.isAdmin)
  const leagues = run.leagues.filter(
    league => scopes.isAdmin || scopes.leagueIds.has(league.leagueId)
  )
  const divisionIds = run.groups.flatMap(group => group.divisionIds)
  const divisions =
    divisionIds.length === 0
      ? []
      : await db
          .selectFrom('divisions')
          .select(['id', 'league_id', 'season_id'])
          .where('id', 'in', divisionIds)
          .execute()
  const seasons = new Map<string | null, string | null | undefined>([
    ...leagues.map(league => [league.leagueId, league.seasonId] as const),
    [leagueId, seasonId]
  ])
  const inRun = new Set(
    divisions
      .filter(division => {
        if (!seasons.has(division.league_id)) return false
        const season = seasons.get(division.league_id)
        return season === undefined || season === division.season_id
      })
      .map(division => division.id)
  )
  return {
    shown: {
      ...run,
      leagues,
      groups: run.groups
        .map(group => keepGroupDivisions(group, id => inRun.has(id)))
        .filter(group => group.divisionIds.length > 1)
    },
    leagueOf: new Map(
      divisions.map(division => [division.id, division.league_id])
    )
  }
}

/**
 * Saves what a league's run takes in, alone, and answers it as it was sent.
 * What `readableCrossSchedule` did not show the person for `seasonId` is
 * kept: another administrator's leagues, and the groups' divisions of other
 * seasons. A league or group that was shown and is not sent is removed.
 */
export async function saveCrossSchedule(
  db: Db,
  actor: Actor,
  leagueId: string,
  crossSchedule: CrossSchedule,
  seasonId?: string | null
): Promise<CrossSchedule> {
  await atomic(db, async trx => {
    // Two saves at once would each keep only what the other found.
    await lockKeys(trx, [setupLock(leagueId, '')])
    const row = await trx
      .selectFrom('league_schedule_setups')
      .select('cross_schedule')
      .where('league_id', '=', leagueId)
      .executeTakeFirst()
    const stored = asCrossSchedule(row?.cross_schedule ?? {})
    const { shown, leagueOf } = await readRun(
      trx,
      actor,
      leagueId,
      stored,
      seasonId
    )
    const hidden = await standingLeagues(
      trx,
      stored.leagues.filter(
        league => !shown.leagues.some(each => each.leagueId === league.leagueId)
      )
    )
    const value = JSON.stringify(
      withHidden(leagueId, crossSchedule, { stored, shown, hidden, leagueOf })
    )
    await trx
      .insertInto('league_schedule_setups')
      .values({ league_id: leagueId, cross_schedule: value })
      .onConflict(oc =>
        oc.column('league_id').doUpdateSet({ cross_schedule: value })
      )
      .execute()
  })
  return crossSchedule
}

/** These leagues of a run, but for one deleted, or whose season was. */
async function standingLeagues(
  db: Db,
  leagues: CrossSchedule['leagues']
): Promise<CrossSchedule['leagues']> {
  if (leagues.length === 0) return []
  const seasons = await db
    .selectFrom('seasons')
    .select(['id', 'league_id'])
    .where(
      'id',
      'in',
      leagues.map(league => league.seasonId)
    )
    .execute()
  const leagueOf = new Map(seasons.map(row => [row.id, row.league_id]))
  return leagues.filter(
    ({ leagueId, seasonId }) => leagueOf.get(seasonId) === leagueId
  )
}

/**
 * A run as it was sent, with what its sender was not shown put back: the
 * leagues in the places they had, and the divisions in the groups they were
 * in, at the interleague games they had. A division stays only while its
 * league is in the run, in no second group, and a group those leave with fewer
 * than two divisions goes.
 */
function withHidden(
  leagueId: string,
  sent: CrossSchedule,
  saved: {
    stored: CrossSchedule
    shown: CrossSchedule
    /** The stored leagues that were not shown and are still there. */
    hidden: CrossSchedule['leagues']
    /** The league of each division of the stored groups. */
    leagueOf: Map<string, string | null>
  }
): CrossSchedule {
  const { stored, shown, hidden, leagueOf } = saved
  const leagues = sent.leagues.filter(
    league => !hidden.some(each => each.leagueId === league.leagueId)
  )
  for (const league of hidden)
    leagues.splice(stored.leagues.indexOf(league), 0, league)
  if (hidden.length > 0 && leagues.length >= MAX_RUN_LEAGUES)
    throw badRequest(
      `Choose at most ${MAX_RUN_LEAGUES - 1} other leagues. ${hidden.length === 1 ? 'One' : hidden.length} you don’t administer ${hidden.length === 1 ? 'is' : 'are'} already in this schedule.`
    )
  const inRun = new Set<string | null | undefined>([
    leagueId,
    ...leagues.map(league => league.leagueId)
  ])
  const grouped = new Set(sent.groups.flatMap(group => group.divisionIds))
  const groups = [...sent.groups]
  for (const group of stored.groups) {
    const seen = shown.groups.find(each => each.id === group.id)
    const at = groups.findIndex(each => each.id === group.id)
    if (seen != null && at < 0) continue
    const kept = keepGroupDivisions(
      group,
      id =>
        seen?.divisionIds.includes(id) !== true &&
        !grouped.has(id) &&
        inRun.has(leagueOf.get(id))
    )
    if (at >= 0)
      groups[at] = {
        ...groups[at],
        divisionIds: [...groups[at].divisionIds, ...kept.divisionIds],
        interleagueGames: {
          ...groups[at].interleagueGames,
          ...kept.interleagueGames
        }
      }
    else if (kept.divisionIds.length > 1) groups.push(kept)
  }
  if (groups.length > MAX_CROSS_GROUPS)
    throw badRequest(
      `Choose at most ${MAX_CROSS_GROUPS} division groups, those of this league’s other seasons included`
    )
  return { ...sent, leagues, groups }
}

/**
 * Chooses the next run's divisions and fields: divisions of this league, and
 * any fields in the registry that are not deleted, wherever they are and
 * whether or not anybody claims their venue. With `addedFieldIds`, it also
 * replaces the fields the league added from other venues, less any deleted
 * or unknown one, which the setup lists whether they are chosen or not;
 * left out, they are kept. With `seasonId`, the divisions chosen are that
 * season's, those chosen in the league's other seasons stay chosen, and the
 * setup answered is that season's.
 */
export async function saveScheduleSetup(
  db: Db,
  leagueId: string,
  choice: ScheduleSetupChoice,
  clock: Clock = realClock
): Promise<AnsweredSetup> {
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
): Promise<AnsweredSetup> {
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
    .select(['added_field_ids', 'field_ids'])
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const { seasonId } = choice
  // A screen that shows one season's divisions says nothing of the others'.
  const otherSeasons =
    choice.divisionIds == null || seasonId === undefined
      ? []
      : (
          await db
            .selectFrom('divisions')
            .select('id')
            .where('league_id', '=', leagueId)
            .where(
              sql<boolean>`id = any(array(
                select unnest(division_ids) from league_schedule_setups
                 where league_id = ${leagueId}))`
            )
            .where(sql<boolean>`season_id is distinct from ${seasonId}::text`)
            .execute()
        ).map(division => division.id)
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
  // The list held before is read too, for the practice-only fields in it.
  const kept = before?.added_field_ids ?? []
  const listed = [
    ...new Set([
      ...(choice.fieldIds ?? []),
      ...(added ?? []),
      ...(added == null ? [] : kept)
    ])
  ]
  const fields =
    listed.length === 0
      ? []
      : await db
          .selectFrom('venue_fields')
          .select(['id', 'name', 'sizes', 'venue_id'])
          .where('id', 'in', listed)
          .where('deleted_at', 'is', null)
          .execute()
  // A field with no sizes takes no games, so no run chooses it; the list
  // of added fields holds it, for practices.
  const practiceOnly = fields.find(
    field =>
      field.sizes.length === 0 && choice.fieldIds?.includes(field.id) === true
  )
  if (practiceOnly != null)
    throw badRequest(`${practiceOnly.name} is for practices only`)
  const live = new Set(fields.map(field => field.id))
  if (choice.fieldIds?.some(id => !live.has(id)) === true)
    throw badRequest('Choose fields that exist')
  // An older client sends the whole list as the setup answered it, which
  // leaves practice-only fields out, so the ones already listed stay.
  const keptPracticeOnly =
    choice.removedFieldIds == null
      ? kept.filter(id =>
          fields.some(field => field.id === id && field.sizes.length === 0)
        )
      : []
  // A client that names its changes chooses for the run only what the setup
  // offers it: the league's own fields, the run already chosen, and the
  // list this save leaves. Another venue's field in none of them is stale,
  // from a screen that read before another admin turned it off, and stays
  // out of the run, so that screen cannot turn it back on.
  const run = before?.field_ids ?? []
  const unlisted =
    choice.removedFieldIds == null || added == null
      ? []
      : choice.fieldIds.filter(id => !run.includes(id) && !added.includes(id))
  const owned =
    unlisted.length > 0 || removed.length > 0
      ? await ownedVenueIds(db, leagueId, clock)
      : []
  const stale = fields
    .filter(
      field => unlisted.includes(field.id) && !owned.includes(field.venue_id)
    )
    .map(field => field.id)
  // A field named as taken off the list is no division's any more, so no
  // other division keeps scheduling or practising on a field the setup no
  // longer shows. A field of the league's own venues stays listed, and
  // stays chosen.
  if (removed.length > 0) {
    const dropped = (
      await db
        .selectFrom('venue_fields')
        .select(['id', 'venue_id'])
        .where('id', 'in', removed)
        .execute()
    )
      .filter(field => !owned.includes(field.venue_id))
      .map(field => field.id)
    await dropFromDivisions(db, leagueId, dropped)
  }
  const values = {
    ...(choice.divisionIds == null
      ? {}
      : {
          division_ids: [...new Set([...otherSeasons, ...choice.divisionIds])],
          field_ids: choice.fieldIds.filter(id => !stale.includes(id))
        }),
    ...(choice.avoidHeadCoachConflicts == null
      ? {}
      : { avoid_head_coach_conflicts: choice.avoidHeadCoachConflicts }),
    ...(added == null
      ? {}
      : {
          added_field_ids: [...new Set([...added, ...keptPracticeOnly])].filter(
            id => live.has(id)
          )
        }),
    updated_at: new Date()
  }
  await db
    .insertInto('league_schedule_setups')
    .values({ league_id: leagueId, ...values })
    .onConflict(oc => oc.column('league_id').doUpdateSet(values))
    .execute()
  return await scheduleSetup(db, leagueId, { seasonId }, clock)
}

/**
 * Takes fields off every division of the league: its game choices and its
 * practice fields, one statement each whatever the league's history. Each
 * rewrites only the divisions whose choices hold one of the fields.
 */
async function dropFromDivisions(
  db: Db,
  leagueId: string,
  fieldIds: string[]
): Promise<void> {
  if (fieldIds.length === 0) return
  const without = sql<
    string[]
  >`array(select id from unnest(field_ids) as id where id <> all(${fieldIds}::text[]))`
  const divisions = db
    .selectFrom('divisions')
    .select('id')
    .where('league_id', '=', leagueId)
  await db
    .updateTable('division_schedule_settings')
    .set({ field_ids: without })
    .where('division_id', 'in', divisions)
    .where(sql<boolean>`field_ids && ${fieldIds}::text[]`)
    .execute()
  await db
    .updateTable('division_practice_settings')
    .set({ field_ids: without })
    .where('division_id', 'in', divisions)
    .where(sql<boolean>`field_ids && ${fieldIds}::text[]`)
    .execute()
}

/**
 * Turns a venue's fields on and off for a league's scheduling, on a venue
 * whose claims do not count for it. The change, not the venue's whole list,
 * so a screen that read before another admin's change, or before a field
 * joined the list another way, cannot undo it: a field turned on joins the
 * league's added fields, a field turned off leaves them and the run choice,
 * and every other field of the venue stays as it is. A field turned off,
 * listed or not, also leaves every division's game and practice choices, so a
 * division that chose it before the list held it stops using it too. It never
 * reads the setup whole: a fixed handful of statements under the league's
 * setup lock.
 */
export async function saveVenueUse(
  db: Db,
  leagueId: string,
  venueId: string,
  change: { addedFieldIds: string[]; removedFieldIds: string[] },
  clock: Clock = realClock
): Promise<VenueUse> {
  const { addedFieldIds, removedFieldIds } = change
  return await atomic(db, async trx => {
    await lockKeys(trx, [setupLock(leagueId, '')])
    // An owner's fields are its own already: its list never holds them, and
    // taking one off would drop it from the divisions that schedule on it.
    const claims = await trx
      .selectFrom('venue_claims')
      .selectAll()
      .where('venue_id', '=', venueId)
      .where('league_id', '=', leagueId)
      .where('status', 'in', ['pending', 'approved'])
      .execute()
    if (claims.some(claim => claimCounts(claim, clock)))
      throw conflict('This venue is already your league’s.')
    const rows = await trx
      .selectFrom('venues')
      .leftJoin('venue_fields', join =>
        join
          .onRef('venue_fields.venue_id', '=', 'venues.id')
          .on('venue_fields.deleted_at', 'is', null)
      )
      .select('venue_fields.id as field_id')
      .where('venues.id', '=', venueId)
      .orderBy('venue_fields.name')
      .orderBy('venue_fields.id')
      .execute()
    if (rows.length === 0) throw notFound('Choose a venue')
    const venueFields = rows.flatMap(row =>
      row.field_id == null ? [] : [row.field_id]
    )
    if (
      [...addedFieldIds, ...removedFieldIds].some(
        id => !venueFields.includes(id)
      )
    )
      throw badRequest('Choose fields of this venue')
    const setup = await trx
      .selectFrom('league_schedule_setups')
      .select(['added_field_ids', 'field_ids'])
      .where('league_id', '=', leagueId)
      .executeTakeFirst()
    const added = setup?.added_field_ids ?? []
    const run = setup?.field_ids ?? []
    const values = {
      added_field_ids: [
        ...added.filter(id => !removedFieldIds.includes(id)),
        ...venueFields.filter(
          id => addedFieldIds.includes(id) && !added.includes(id)
        )
      ],
      // The run's choice can hold another venue's field, chosen before the
      // list was the league's: a field taken off leaves it too.
      field_ids: run.filter(id => !removedFieldIds.includes(id)),
      updated_at: clock.now()
    }
    // Neither list answers the use as it stands, writing nothing.
    if (addedFieldIds.length > 0 || removedFieldIds.length > 0)
      await trx
        .insertInto('league_schedule_setups')
        .values({ league_id: leagueId, ...values })
        .onConflict(oc => oc.column('league_id').doUpdateSet(values))
        .execute()
    await dropFromDivisions(trx, leagueId, removedFieldIds)
    const listed = [...values.added_field_ids, ...values.field_ids]
    const [league] = await leagueNames(trx, [leagueId])
    return {
      leagueId,
      leagueName: league.name,
      fieldIds: venueFields.filter(id => listed.includes(id))
    }
  })
}

/**
 * Lists in a league's added fields the venue's live fields its divisions
 * choose, for games or practices, that neither of its lists holds yet: run
 * in the transaction that ends the league's last claim on the venue that
 * counts. While the venue was the league's, its fields joined neither list,
 * so its use switches would read off while its divisions still schedule on
 * them. Every id already listed stays. Under the league's setup lock, taken
 * after the venue lock its caller holds: every path that holds both takes
 * the venue's first (a save of a league's times for a field too), so the two
 * cannot deadlock. A fixed handful of statements, whatever
 * the league's history, and no write when no division chooses one.
 */
export async function listChosenVenueFields(
  trx: Transaction<Database>,
  leagueId: string,
  venueId: string,
  clock: Clock = realClock
): Promise<void> {
  await lockKeys(trx, [setupLock(leagueId, '')])
  const fields = (
    await trx
      .selectFrom('venue_fields')
      .select('id')
      .where('venue_id', '=', venueId)
      .where('deleted_at', 'is', null)
      .orderBy('name')
      .orderBy('id')
      .execute()
  ).map(field => field.id)
  const chosen = new Set<string>()
  for (const table of [
    'division_schedule_settings',
    'division_practice_settings'
  ] as const) {
    const { rows } = await sql<{ field_id: string }>`
      select distinct chosen.field_id
        from ${sql.table(table)}, unnest(field_ids) as chosen(field_id)
       where division_id in (select id from divisions where league_id = ${leagueId})
         and field_ids && ${fields}::text[]
         and chosen.field_id = any(${fields}::text[])`.execute(trx)
    for (const row of rows) chosen.add(row.field_id)
  }
  if (chosen.size === 0) return
  const setup = await trx
    .selectFrom('league_schedule_setups')
    .select(['added_field_ids', 'field_ids'])
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const added = setup?.added_field_ids ?? []
  const run = setup?.field_ids ?? []
  const joining = fields.filter(
    id => chosen.has(id) && !added.includes(id) && !run.includes(id)
  )
  if (joining.length === 0) return
  const values = {
    added_field_ids: [...added, ...joining],
    updated_at: clock.now()
  }
  await trx
    .insertInto('league_schedule_setups')
    .values({ league_id: leagueId, ...values })
    .onConflict(oc => oc.column('league_id').doUpdateSet(values))
    .execute()
}
