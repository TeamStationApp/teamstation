import {
  type Expression,
  type ExpressionBuilder,
  type Kysely,
  type Selectable,
  sql,
  type SqlBool
} from 'kysely'

import {
  effectiveRanks,
  rankTenths
} from '../../common/autoScheduler/fieldRanks'
import { badRequest } from '../../common/errors'
import { gameCalendarDay } from '../../common/gameTime'
import { leagueAvailability } from '../../common/leagueFieldWindows'
import type { PracticeInput } from '../../common/practiceScheduler/buildPractices'
import { DEFAULT_BUFFER_MINUTES } from '../../common/practiceScheduler/planned'
import {
  checkPracticeHorizon,
  type PracticeSettings
} from '../../common/practiceSettings'
import type { PracticeField } from '../../common/schedulePreviews'
import { placeLabel } from '../../common/venues'
import { wallInstant, wallMinutes } from '../../common/weeklyHours'
import { roleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { anyOf } from '../db/anyOf'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { schedulesFor } from '../groups/rights'
import { practiceSettingsOfAll } from '../scheduler/practiceSettings'
import { divisionRows } from '../scheduler/setup'
import { fieldFacts } from '../venues/fieldWarnings'
import { leagueRowsOf, rowKey } from '../venues/leagueFieldWindows'
import {
  type Booking,
  type EventHolds,
  occupancy,
  teamEventHolds
} from '../venues/occupancy'
import { bookingHold, leagueNames, venueRoles } from '../venues/ownership'
import { headCoachesOf } from './snapshot'

type Db = Kysely<Database>

/** Whose booking a practice may be placed over, as its preview names it. */
export interface SoftBooking {
  league: string
  kind: 'game' | 'practice'
}

/** Calendar inputs and the participant names the admin's preview may display. */
export interface PracticeSnapshot {
  input: PracticeInput
  teamNames: Record<string, string>
  divisionNames: Record<string, string>
  /**
   * Each of the input's soft busy times, by its `ref`: the league whose
   * booking it is and what kind. Kept here, beside the input, so the device
   * gets no other league's name. Absent from a preview before them.
   */
  softBookings?: Record<string, SoftBooking>
  /**
   * The names and zone of each of the input's fields, for a schedule
   * preview's boxes. Absent from a practice preview stored before them.
   */
  fields?: PracticeField[]
}

/**
 * The upcoming practices of these leagues' teams in these divisions that the
 * Auto-Scheduler made, a practice build's or a schedule's: those a build may
 * replace. One an admin has since edited is still one of them. One that was
 * canceled, turned into another kind of event, or entered by hand is not, nor
 * is one of a team these leagues have no authority over.
 */
export async function schedulerPractices(
  db: Db,
  leagueIds: readonly string[],
  divisionIds: readonly string[],
  now: Date
): Promise<string[]> {
  if (divisionIds.length === 0) return []
  const rows = await db
    .selectFrom('team_events')
    .select('id')
    .where(replaceable(leagueIds, divisionIds, now))
    .orderBy('id')
    .execute()
  return rows.map(row => row.id)
}

/** A practice taken off the calendar, by what its going changes. */
export type RemovedPractice = Pick<
  Selectable<Database['team_events']>,
  'id' | 'team_id' | 'division_id' | 'field_id'
>

/**
 * Those of these practices that a build may still replace, held as they are
 * until the write that takes them off. One that has started since the build,
 * was canceled, or left these divisions or leagues is not among them.
 */
export async function lockReplaceable(
  db: Db,
  leagueIds: readonly string[],
  divisionIds: readonly string[],
  ids: readonly string[],
  now: Date
): Promise<RemovedPractice[]> {
  if (divisionIds.length === 0 || ids.length === 0) return []
  return await db
    .selectFrom('team_events')
    .select(['id', 'team_id', 'division_id', 'field_id'])
    .where('id', '=', anyOf(ids))
    .where(replaceable(leagueIds, divisionIds, now))
    .orderBy('id')
    .forNoKeyUpdate()
    .execute()
}

/**
 * Whether an event is a coming practice of these divisions a scheduler made,
 * of a team these leagues have authority over: their own and their divisions',
 * by the rule for the games a build replaces (`leagueTeamIds`). Another
 * league's team may play in a division while its practices are not theirs to
 * place: what it has stays.
 */
const replaceable =
  (leagueIds: readonly string[], divisionIds: readonly string[], now: Date) =>
  (eb: ExpressionBuilder<Database, 'team_events'>): Expression<SqlBool> =>
    eb.and([
      eb('division_id', 'in', divisionIds),
      eb.or([
        eb(
          'team_id',
          'in',
          eb
            .selectFrom('teams')
            .select('teams.id')
            .where('teams.league_id', 'in', leagueIds)
        ),
        eb(
          'team_id',
          'in',
          eb
            .selectFrom('division_team_parents')
            .innerJoin(
              'divisions',
              'divisions.id',
              'division_team_parents.division_id'
            )
            .select('division_team_parents.team_id')
            .where('divisions.league_id', 'in', leagueIds)
        )
      ]),
      eb('start_at', '>', now),
      eb('event_type', '=', 'practice'),
      eb('status', '=', 'scheduled'),
      eb.or([
        eb('practice_preview_id', 'is not', null),
        eb('schedule_preview_id', 'is not', null)
      ])
    ])

/** One league's divisions to place practices in. */
export interface PracticeLeague {
  leagueId: string
  divisionIds: string[]
}

type InputDivision = PracticeInput['divisions'][number]
type Slots = NonNullable<InputDivision['publishedSlots']>

/**
 * Published starts in these blocks guide recurring and rotating schedules,
 * even after their dates pass: each division's, by its id, from one read of
 * every division's days from its first block to its last. The practices in
 * `leaveOut` guide nothing: the build takes them off.
 */
async function publishedSlots(
  db: Db,
  divisions: readonly InputDivision[],
  leaveOut: ReadonlySet<string>
): Promise<Map<string, Slots>> {
  const guided = divisions.filter(
    ({ settings, teamIds }) => settings.blocks.length > 0 && teamIds.length > 0
  )
  const slots = new Map<string, Slots>(divisions.map(({ id }) => [id, []]))
  if (guided.length === 0) return slots
  const spans = guided.map(({ settings, timezone }) => ({
    from: Math.min(
      ...settings.blocks.map(({ from }) => wallInstant(from, '00:00', timezone))
    ),
    until: Math.max(
      ...settings.blocks.map(({ until }) =>
        wallInstant(until, '24:00', timezone)
      )
    )
  }))
  const rows = await db
    .selectFrom('team_events')
    .innerJoin('divisions', 'divisions.id', 'team_events.division_id')
    .select([
      'team_events.id',
      'team_events.division_id as divisionId',
      'team_events.team_id as teamId',
      'team_events.field_id as fieldId',
      sql<string>`to_char(team_events.start_at at time zone divisions.timezone, 'YYYY-MM-DD HH24:MI')`.as(
        'localStart'
      )
    ])
    .where(
      'team_events.division_id',
      'in',
      guided.map(division => division.id)
    )
    .where('team_events.status', '=', 'scheduled')
    .where('team_events.event_type', '=', 'practice')
    // Either scheduler's marker: a practice build's own, or a schedule's.
    .where(eb =>
      eb.or([
        eb('team_events.practice_preview_id', 'is not', null),
        eb('team_events.schedule_preview_id', 'is not', null)
      ])
    )
    .where('team_events.field_id', 'is not', null)
    .where(
      'team_events.start_at',
      '>=',
      new Date(Math.min(...spans.map(span => span.from)))
    )
    .where(
      'team_events.start_at',
      '<',
      new Date(Math.max(...spans.map(span => span.until)))
    )
    .orderBy('team_events.start_at')
    .orderBy('team_events.id')
    .execute()
  const guides = new Map(
    guided.map(({ id, teamIds, settings }) => [
      id,
      { teams: new Set(teamIds), blocks: settings.blocks }
    ])
  )
  for (const { id, divisionId, teamId, fieldId, localStart } of rows) {
    const guide = guides.get(divisionId!)
    const date = localStart.slice(0, 10)
    if (
      leaveOut.has(id) ||
      guide?.teams.has(teamId) !== true ||
      !guide.blocks.some(({ from, until }) => from <= date && date <= until)
    )
      continue
    slots.get(divisionId!)!.push({
      teamId,
      fieldId: fieldId!,
      date,
      minute: wallMinutes(localStart.slice(11))
    })
  }
  return slots
}

/** Builds the same local calendars for the device and for the final publication recheck. */
export async function practiceInput(
  db: Db,
  actor: Actor,
  leagueId: string,
  divisionIds: string[],
  clock: Clock,
  purpose: 'prepare' | 'recheck' = 'recheck'
): Promise<PracticeSnapshot> {
  const [snapshot] = await practiceInputs(
    db,
    actor,
    [{ leagueId, divisionIds }],
    clock,
    { purpose }
  )
  return snapshot
}

/** What one read of the calendars found, for every league of a run. */
interface RunRead {
  /** The run's leagues, whose bookings hold for each of them. */
  inRun: ReadonlySet<string>
  facts: Awaited<ReturnType<typeof fieldFacts>>
  hours: Awaited<ReturnType<typeof leagueRowsOf>>
  roles: Awaited<ReturnType<typeof venueRoles>>
  /** The head coach of each team, those of coaches' other teams included. */
  headCoaches: Record<string, string>
  games: Booking[]
  events: EventHolds
  buffers: ReadonlyMap<string, number>
  slots?: Map<string, Slots>
  now: number
}

/** A league's divisions, with its teams in them. */
interface LeagueRead {
  leagueId: string
  divisions: InputDivision[]
  /** Every active team of these divisions, by id. */
  names: Map<string, string>
  divisionNames: Record<string, string>
  avoidsCoachConflicts: boolean
}

/**
 * The practice input of each of a run's leagues, in the order given, from one
 * read of the calendars for them all: as many statements for eight leagues as
 * for one. An existing booking of any league of the run is a hard hold,
 * whoever owns its field; `runLeagueIds` names them when leagues of the run
 * place no practices. `leaveOut` are the games and practices the build takes
 * off when it is published, which hold nothing here, a pending change to one
 * of the games included.
 */
export async function practiceInputs(
  db: Db,
  actor: Actor,
  leagues: readonly PracticeLeague[],
  clock: Clock,
  {
    purpose = 'recheck',
    leaveOut = [],
    runLeagueIds = []
  }: {
    purpose?: 'prepare' | 'recheck'
    leaveOut?: readonly string[]
    runLeagueIds?: readonly string[]
  } = {}
): Promise<PracticeSnapshot[]> {
  if (leagues.length === 0) return []
  const divisionIds = leagues.flatMap(league => league.divisionIds)
  const rows = await divisionRows(db, divisionIds)
  const byId = new Map(rows.map(row => [row.id, row]))
  if (
    leagues.some(
      ({ leagueId, divisionIds: ids }) =>
        ids.length === 0 || ids.some(id => byId.get(id)?.league_id !== leagueId)
    )
  )
    throw badRequest('Choose divisions of this league')
  const memberRows = await db
    .selectFrom('division_teams')
    .innerJoin('teams', 'teams.id', 'division_teams.team_id')
    .select(['division_teams.division_id', 'teams.id', 'teams.name'])
    .where('division_teams.division_id', 'in', divisionIds)
    .where('division_teams.active', '=', true)
    .where('teams.kind', '=', 'full')
    .where('teams.merged_into', 'is', null)
    .orderBy('division_teams.division_id')
    .orderBy('teams.id')
    .execute()
  const membersOf = new Map<string, typeof memberRows>()
  for (const row of memberRows) {
    const list = membersOf.get(row.division_id)
    if (list === undefined) membersOf.set(row.division_id, [row])
    else list.push(row)
  }
  const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
  const settings = await practiceSettingsOfAll(db, divisionIds)
  const read = leagues.map(({ leagueId, divisionIds: ids }): LeagueRead => {
    const members = ids.flatMap(id => membersOf.get(id) ?? [])
    return {
      leagueId,
      divisions: ids.map(id => ({
        id,
        timezone: byId.get(id)!.timezone,
        practiceDates: {},
        occupiedPracticeDates: {},
        teamIds: (membersOf.get(id) ?? []).flatMap(row => {
          // Full teams have their own calendars and administer themselves.
          const team = { kind: 'team' as const, id: row.id }
          return schedulesFor(scopes, team, team) ? [row.id] : []
        }),
        settings: settings.get(id)!
      })),
      names: new Map(members.map(row => [row.id, row.name])),
      divisionNames: Object.fromEntries(
        ids.map(id => [id, byId.get(id)!.name])
      ),
      avoidsCoachConflicts: true
    }
  })
  const divisions = read.flatMap(league => league.divisions)
  try {
    for (const division of divisions)
      checkPracticeHorizon(division.settings.blocks)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
  const fieldIds = [
    ...new Set(divisions.flatMap(division => division.settings.fieldIds))
  ]
  const facts = await fieldFacts(db, fieldIds)
  const hours = await leagueRowsOf(
    db,
    read.flatMap(({ leagueId, divisions: own }) =>
      fieldsOf(own).map(fieldId => ({ leagueId, fieldId }))
    )
  )
  const roles = await venueRoles(
    db,
    [...facts.values()].map(field => field.venueId),
    clock
  )
  const setups = await db
    .selectFrom('league_schedule_setups')
    .select(['league_id', 'avoid_head_coach_conflicts'])
    .where(
      'league_id',
      'in',
      leagues.map(league => league.leagueId)
    )
    .execute()
  const crossing = new Set(
    setups
      .filter(setup => !setup.avoid_head_coach_conflicts)
      .map(setup => setup.league_id)
  )
  for (const league of read)
    league.avoidsCoachConflicts = !crossing.has(league.leagueId)
  const coached = read
    .filter(league => league.avoidsCoachConflicts)
    .flatMap(league => teamsOf(league.divisions))
  const headCoaches =
    coached.length === 0 ? {} : await headCoachesOf(db, [...new Set(coached)])
  const left = new Set(leaveOut)
  // Practices earlier in this division-local week still count against its targets.
  const now = clock.now()
  const query = {
    fieldIds,
    teamIds: [...new Set([...teamsOf(divisions), ...Object.keys(headCoaches)])],
    from: new Date(now.getTime() - 8 * 86400000),
    includePendingMoves: true
  }
  const games = (await occupancy(db, query, clock)).filter(
    game => !left.has(game.key)
  )
  const events = await teamEventHolds(db, { ...query, leaveOut })
  const gameDivisions = [
    ...new Set(
      games.flatMap(g => (g.divisionId === null ? [] : [g.divisionId]))
    )
  ]
  const bufferRows =
    gameDivisions.length === 0
      ? []
      : await db
          .selectFrom('division_schedule_settings')
          .select(['division_id', 'buffer_minutes'])
          .where('division_id', 'in', gameDivisions)
          .execute()
  const run: RunRead = {
    inRun: new Set([
      ...leagues.map(league => league.leagueId),
      ...runLeagueIds
    ]),
    facts,
    hours,
    roles,
    headCoaches,
    games,
    events,
    buffers: new Map(
      bufferRows.map(row => [row.division_id, row.buffer_minutes])
    ),
    ...(purpose === 'prepare' && {
      slots: await publishedSlots(db, divisions, left)
    }),
    now: now.getTime()
  }
  const made = read.map(league => leagueInput(league, run))
  const softNames = new Map(
    (
      await leagueNames(db, [
        ...new Set(
          made.flatMap(({ soft }) => soft.map(booking => booking.leagueId))
        )
      ])
    ).map(league => [league.id, league.name])
  )
  return made.map(({ snapshot, soft }) => ({
    ...snapshot,
    ...(soft.length > 0 && {
      softBookings: Object.fromEntries(
        soft.map(({ ref, leagueId, kind }) => [
          ref,
          { league: softNames.get(leagueId) ?? 'League', kind }
        ])
      )
    })
  }))
}

const fieldsOf = (divisions: readonly InputDivision[]): string[] => [
  ...new Set(divisions.flatMap(division => division.settings.fieldIds))
]
const teamsOf = (divisions: readonly InputDivision[]): string[] => [
  ...new Set(divisions.flatMap(division => division.teamIds))
]

/** A booking of another league a practice may be placed over, by its `ref`. */
interface SoftHold {
  ref: string
  leagueId: string
  kind: SoftBooking['kind']
}

/** One league's input, made in memory from what was read for the run. */
function leagueInput(
  {
    leagueId,
    divisions,
    names,
    divisionNames,
    avoidsCoachConflicts
  }: LeagueRead,
  run: RunRead
): { snapshot: PracticeSnapshot; soft: SoftHold[] } {
  const { facts, roles, events } = run
  const fields = fieldsOf(divisions)
  const onFields = new Set(fields)
  const roleOf = (fieldId: string): ReturnType<typeof roles.get> =>
    roles.get(facts.get(fieldId)?.venueId ?? '')
  const live = fields.flatMap(id => {
    const field = facts.get(id)
    return field == null || field.deleted ? [] : [field]
  })
  const selected = live.map(field => ({
    id: field.id,
    // The preview names each practice's place with its venue.
    name: placeLabel(field),
    availability: leagueAvailability(
      field.availability,
      run.hours.get(rowKey(leagueId, field.id)) ?? null,
      { owner: roleOf(field.id)?.keepers.has(leagueId) === true }
    )
  }))
  // Each division's priority on the fields it can practice on, in tenths.
  const ranksOf = ({
    fieldIds,
    fieldRanks
  }: PracticeSettings): Record<string, number> =>
    Object.fromEntries(
      Object.entries(
        effectiveRanks(
          fieldRanks,
          selected.filter(field => fieldIds.includes(field.id))
        )
      ).map(([id, rank]) => [id, rankTenths(rank)])
    )
  // How this league's build treats another booking on a field: one of the
  // run's own leagues holds it. Of the others, an owner passes over the
  // bookings of leagues that do not own the venue, and any other league may
  // place a practice over another league's booking.
  const holdOf = (
    fieldId: string,
    other: string | undefined
  ): ReturnType<typeof bookingHold> =>
    other !== undefined && run.inRun.has(other)
      ? 'hard'
      : bookingHold(roleOf(fieldId)?.owners ?? [], leagueId, other)
  const softFieldBusy: NonNullable<PracticeInput['softFieldBusy']> = []
  const softHolds: SoftHold[] = []
  function soft(
    fieldId: string,
    start: number,
    end: number,
    other: string,
    kind: SoftBooking['kind']
  ): void {
    const ref = `soft:${softFieldBusy.length + 1}`
    softFieldBusy.push({ fieldId, start, end, ref })
    softHolds.push({ ref, leagueId: other, kind })
  }
  const members = new Set(teamsOf(divisions))
  // This league's coaches, and every other team of theirs.
  const coaches = new Set(
    avoidsCoachConflicts
      ? [...members].flatMap(team => run.headCoaches[team] ?? [])
      : []
  )
  const headCoaches = Object.fromEntries(
    Object.entries(run.headCoaches).filter(([, coach]) => coaches.has(coach))
  )
  const teamIds = new Set([...members, ...Object.keys(headCoaches)])
  const zones = [...new Set(divisions.map(division => division.timezone))]
  const daysByZone = new Map(
    zones.map(zone => [zone, new Map<string, Set<string>>()])
  )
  const divisionsOf = new Map<string, InputDivision[]>()
  for (const division of divisions)
    for (const team of division.teamIds)
      divisionsOf.set(team, [...(divisionsOf.get(team) ?? []), division])
  function addDay(
    team: string,
    start: number,
    practiceDivision?: string | null
  ): void {
    for (const division of divisionsOf.get(team) ?? []) {
      const teams = daysByZone.get(division.timezone)!
      let dates = teams.get(team)
      if (dates === undefined) {
        dates = new Set()
        teams.set(team, dates)
      }
      const date = gameCalendarDay(
        new Date(start).toISOString(),
        division.timezone
      )
      dates.add(date)
      if (practiceDivision !== undefined)
        (division.occupiedPracticeDates![team] ??= []).push(date)
      if (practiceDivision === null || practiceDivision === division.id)
        (division.practiceDates![team] ??= []).push(date)
    }
  }
  const datesOf = (teams: Map<string, Set<string>>): Record<string, string[]> =>
    Object.fromEntries([...teams].map(([id, dates]) => [id, [...dates].sort()]))
  // A published practice of a division this build places is one team in its
  // slot, and its coach's slot, which the division's other teams may share.
  // Only those name their division, team and field: the teams are this
  // league's own, and no other division's id reaches the device.
  const building = new Set(divisions.map(division => division.id))
  const fieldBusy: PracticeInput['fieldBusy'] = []
  for (const {
    fieldId,
    start,
    end,
    divisionId,
    teamId,
    leagueId: other
  } of events.fieldHolds) {
    if (!onFields.has(fieldId)) continue
    const hold = holdOf(fieldId, other)
    if (hold === 'none') continue
    if (hold === 'soft') soft(fieldId, start, end, other!, 'practice')
    else
      fieldBusy.push(
        divisionId !== undefined && building.has(divisionId)
          ? {
              fieldId,
              start,
              end,
              divisionId,
              ...(teamId !== undefined && { teamId })
            }
          : { fieldId, start, end }
      )
  }
  const teamBusy: PracticeInput['teamBusy'] = events.teamHolds
    .filter(hold => teamIds.has(hold.teamId))
    .map(hold => ({
      teamIds: [hold.teamId],
      start: hold.start,
      end: hold.end,
      ...(hold.fieldId !== undefined &&
        hold.divisionId !== undefined &&
        building.has(hold.divisionId) && {
          fieldId: hold.fieldId,
          divisionId: hold.divisionId
        })
    }))
  // The preview names the team of a published practice another team joins,
  // which need not be one this build schedules.
  const teamNames = Object.fromEntries(
    [...members].map(id => [id, names.get(id)!])
  )
  for (const { teamId } of fieldBusy) {
    if (teamId === undefined || teamId in teamNames) continue
    const name = names.get(teamId)
    if (name !== undefined) teamNames[teamId] = name
  }
  const practiceDayHolds: NonNullable<PracticeInput['practiceDayHolds']> = []
  for (const practice of events.practiceDays) {
    addDay(practice.teamId, practice.start, practice.divisionId ?? null)
    if (!members.has(practice.teamId)) continue
    const zone = practice.divisionTimezone ?? practice.timezone
    const day = gameCalendarDay(new Date(practice.start).toISOString(), zone)
    practiceDayHolds.push({
      teamId: practice.teamId,
      start: wallInstant(day, '00:00', zone),
      end: wallInstant(day, '24:00', zone)
    })
  }
  for (const game of run.games) {
    if (
      game.managerOnly !== true &&
      game.fieldId !== null &&
      onFields.has(game.fieldId)
    ) {
      const minutes =
        game.divisionId === null
          ? 0
          : (run.buffers.get(game.divisionId) ?? DEFAULT_BUFFER_MINUTES)
      const start = game.start - minutes * 60_000
      const hold = holdOf(game.fieldId, game.leagueId)
      if (hold === 'soft')
        soft(game.fieldId, start, game.end, game.leagueId!, 'game')
      else if (hold === 'hard')
        fieldBusy.push({ fieldId: game.fieldId, start, end: game.end })
    }
    const affected = [game.homeTeamId, game.awayTeamId].filter(id =>
      teamIds.has(id)
    )
    if (affected.length === 0) continue
    teamBusy.push({
      teamIds: affected,
      start: game.start,
      end: game.end,
      game: true
    })
    for (const id of affected) addDay(id, game.start)
  }
  return {
    soft: softHolds,
    snapshot: {
      input: {
        divisions:
          run.slots === undefined
            ? divisions
            : divisions.map(division => ({
                ...division,
                fieldRanks: ranksOf(division.settings),
                publishedSlots: run.slots!.get(division.id)!
              })),
        fields: selected,
        fieldBusy,
        ...(softFieldBusy.length > 0 && { softFieldBusy }),
        practiceDayHolds,
        teamBusy,
        gameDays: zones.length === 1 ? datesOf(daysByZone.get(zones[0])!) : {},
        ...(zones.length > 1 && {
          gameDaysByTimezone: Object.fromEntries(
            [...daysByZone].map(([zone, teams]) => [zone, datesOf(teams)])
          )
        }),
        headCoaches,
        notBefore: run.now
      },
      teamNames,
      divisionNames,
      fields: live.map(({ id, name, venueName, byVenue, availability }) => ({
        id,
        name,
        venueName,
        byVenue,
        timezone: availability.timezone
      }))
    }
  }
}

/** A run's stand-ins for the ids its devices are not told. */
export interface PracticeTokens {
  /** The run's teams, which keep their ids. */
  teamIds: ReadonlySet<string>
  outside: Map<string, string>
  coaches: Map<string, string>
}

/**
 * The stand-ins of one build, for every league's input of it: a team or a
 * head coach has the same one in them all.
 */
export function practiceTokens(teamIds: Iterable<string>): PracticeTokens {
  return { teamIds: new Set(teamIds), outside: new Map(), coaches: new Map() }
}

/**
 * The input as the device gets it, with how long it may place practices
 * (`solverLimitMs`). IDs for coaches, and for teams outside the run, stay on
 * the server, with the preferred times of teams this build does not schedule.
 */
export function practiceDeviceInput(
  input: PracticeInput,
  solverLimitMs: number,
  { teamIds: participants, outside, coaches }: PracticeTokens = practiceTokens(
    teamsOf(input.divisions)
  )
): PracticeInput {
  function token(map: Map<string, string>, prefix: string, id: string): string {
    let value = map.get(id)
    if (value === undefined) {
      value = prefix + String(map.size + 1)
      map.set(id, value)
    }
    return value
  }
  const team = (id: string): string =>
    participants.has(id) ? id : token(outside, 'team:', id)
  const aliases = (days: Record<string, string[]>): Record<string, string[]> =>
    Object.fromEntries(
      Object.entries(days).map(([id, dates]) => [team(id), dates])
    )
  return {
    ...input,
    solverLimitMs,
    divisions: input.divisions.map(division => {
      const { fieldRanks: _stored, ...settings } = division.settings
      return {
        ...division,
        settings: {
          ...settings,
          teamPreferences: Object.fromEntries(
            division.teamIds.flatMap(id => {
              const days = settings.teamPreferences?.[id]
              return days === undefined ? [] : [[id, days]]
            })
          )
        }
      }
    }),
    gameDays: aliases(input.gameDays),
    ...(input.gameDaysByTimezone !== undefined && {
      gameDaysByTimezone: Object.fromEntries(
        Object.entries(input.gameDaysByTimezone).map(([zone, days]) => [
          zone,
          aliases(days)
        ])
      )
    }),
    teamBusy: input.teamBusy.map(hold => ({
      ...hold,
      teamIds: hold.teamIds.map(team)
    })),
    headCoaches: Object.fromEntries(
      Object.entries(input.headCoaches).map(([id, coach]) => [
        team(id),
        token(coaches, 'coach:', coach)
      ])
    ),
    // A published practice's team, which this build need not schedule.
    fieldBusy: input.fieldBusy.map(hold =>
      hold.teamId === undefined ? hold : { ...hold, teamId: team(hold.teamId) }
    )
  }
}
