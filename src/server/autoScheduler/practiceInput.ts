import { type Kysely, sql } from 'kysely'

import {
  effectiveRanks,
  rankTenths
} from '../../common/autoScheduler/fieldRanks'
import { badRequest } from '../../common/errors'
import { gameCalendarDay } from '../../common/gameTime'
import { leagueAvailability } from '../../common/leagueFieldWindows'
import type { PracticeInput } from '../../common/practiceScheduler/buildPractices'
import { checkPracticeHorizon } from '../../common/practiceSettings'
import { placeLabel } from '../../common/venues'
import { wallInstant, wallMinutes } from '../../common/weeklyHours'
import { roleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { schedulesFor } from '../groups/rights'
import { practiceSettingsOf } from '../scheduler/practiceSettings'
import { divisionRows } from '../scheduler/setup'
import { fieldFacts } from '../venues/fieldWarnings'
import { leagueFieldWindowsOf } from '../venues/leagueFieldWindows'
import { occupancy, teamEventHolds } from '../venues/occupancy'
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
}

/** Published starts in these blocks guide recurring and rotating schedules, even after their dates pass. */
async function publishedSlots(
  db: Db,
  division: PracticeInput['divisions'][number]
): Promise<NonNullable<typeof division.publishedSlots>> {
  const { blocks } = division.settings
  if (blocks.length === 0 || division.teamIds.length === 0) return []
  const rows = await db
    .selectFrom('team_events')
    .select([
      'team_id as teamId',
      'field_id as fieldId',
      sql<string>`to_char(start_at at time zone ${division.timezone}, 'YYYY-MM-DD HH24:MI')`.as(
        'localStart'
      )
    ])
    .where('division_id', '=', division.id)
    .where('team_id', 'in', division.teamIds)
    .where('status', '=', 'scheduled')
    .where('event_type', '=', 'practice')
    .where('practice_preview_id', 'is not', null)
    .where('field_id', 'is not', null)
    .where(eb =>
      eb.or(
        blocks.map(block =>
          eb.and([
            eb(
              'start_at',
              '>=',
              new Date(wallInstant(block.from, '00:00', division.timezone))
            ),
            eb(
              'start_at',
              '<',
              new Date(wallInstant(block.until, '24:00', division.timezone))
            )
          ])
        )
      )
    )
    .orderBy('start_at')
    .orderBy('id')
    .execute()
  return rows.map(row => ({
    teamId: row.teamId,
    fieldId: row.fieldId!,
    date: row.localStart.slice(0, 10),
    minute: wallMinutes(row.localStart.slice(11))
  }))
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
  const rows = await divisionRows(db, divisionIds)
  if (
    divisionIds.length === 0 ||
    rows.length !== divisionIds.length ||
    rows.some(row => row.league_id !== leagueId)
  )
    throw badRequest('Choose divisions of this league')
  const byId = new Map(rows.map(row => [row.id, row]))
  const membersOfDivisions = await db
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
  const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
  const teams = membersOfDivisions.filter(({ id }) => {
    // Full teams have their own calendars and administer themselves.
    const team = { kind: 'team' as const, id }
    return schedulesFor(scopes, team, team)
  })
  const divisions = await Promise.all(
    divisionIds.map(async id => {
      const practiceDates: Record<string, string[]> = {}
      const occupiedPracticeDates: Record<string, string[]> = {}
      return {
        id,
        timezone: byId.get(id)!.timezone,
        practiceDates,
        occupiedPracticeDates,
        teamIds: teams.filter(row => row.division_id === id).map(t => t.id),
        settings: await practiceSettingsOf(db, id)
      }
    })
  )
  try {
    for (const division of divisions)
      checkPracticeHorizon(division.settings.blocks)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
  const fields = [
    ...new Set(divisions.flatMap(division => division.settings.fieldIds))
  ]
  const facts = await fieldFacts(db, fields)
  const leagueHours = await leagueFieldWindowsOf(db, leagueId, fields)
  const roles = await venueRoles(
    db,
    [...facts.values()].map(field => field.venueId),
    clock
  )
  const roleOf = (fieldId: string): ReturnType<typeof roles.get> =>
    roles.get(facts.get(fieldId)?.venueId ?? '')
  const selected = fields.flatMap(id => {
    const f = facts.get(id)
    return f == null || f.deleted
      ? []
      : [
          {
            id,
            // The preview names each practice's place with its venue.
            name: placeLabel(f),
            availability: leagueAvailability(
              f.availability,
              leagueHours.get(id) ?? null,
              { owner: roleOf(id)?.keepers.has(leagueId) === true }
            )
          }
        ]
  })
  // Each division's priority on the fields it can practice on, in tenths.
  const ranksOf = ({
    fieldIds,
    fieldRanks
  }: (typeof divisions)[number]['settings']): Record<string, number> =>
    Object.fromEntries(
      Object.entries(
        effectiveRanks(
          fieldRanks,
          selected.filter(field => fieldIds.includes(field.id))
        )
      ).map(([id, rank]) => [id, rankTenths(rank)])
    )
  // How this league's build treats another booking on a field: an owner
  // passes over the bookings of leagues that do not own the venue, and any
  // other league may place a practice over another league's booking.
  const holdOf = (
    fieldId: string,
    other: string | undefined
  ): ReturnType<typeof bookingHold> =>
    bookingHold(roleOf(fieldId)?.owners ?? [], leagueId, other)
  const softFieldBusy: NonNullable<PracticeInput['softFieldBusy']> = []
  const softLeagues: Array<{ ref: string; leagueId: string } & SoftBooking> = []
  function soft(
    fieldId: string,
    start: number,
    end: number,
    other: string,
    kind: SoftBooking['kind']
  ): void {
    const ref = `soft:${softFieldBusy.length + 1}`
    softFieldBusy.push({ fieldId, start, end, ref })
    softLeagues.push({ ref, leagueId: other, league: '', kind })
  }
  const setup = await db
    .selectFrom('league_schedule_setups')
    .select('avoid_head_coach_conflicts')
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  const members = [...new Set(teams.map(row => row.id))]
  const headCoaches =
    setup?.avoid_head_coach_conflicts === false
      ? {}
      : await headCoachesOf(db, members)
  const teamIds = [...new Set([...members, ...Object.keys(headCoaches)])]
  // Practices earlier in this division-local week still count against its targets.
  const now = clock.now()
  const query = {
    fieldIds: fields,
    teamIds,
    from: new Date(now.getTime() - 8 * 86400000),
    includePendingMoves: true
  }
  const games = await occupancy(db, query, clock)
  const events = await teamEventHolds(db, query)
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
  const buffers = new Map(
    bufferRows.map(row => [row.division_id, row.buffer_minutes])
  )
  const zones = [...new Set(divisions.map(division => division.timezone))]
  const daysByZone = new Map(
    zones.map(zone => [zone, new Map<string, Set<string>>()])
  )
  function addDay(
    team: string,
    start: number,
    practiceDivision?: string | null
  ): void {
    for (const division of divisions) {
      if (!division.teamIds.includes(team)) continue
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
      if (practiceDivision !== undefined) {
        const occupied = (division.occupiedPracticeDates[team] ??= [])
        occupied.push(date)
      }
      if (practiceDivision === null || practiceDivision === division.id) {
        const existing = (division.practiceDates[team] ??= [])
        existing.push(date)
      }
    }
  }
  const datesOf = (teams: Map<string, Set<string>>): Record<string, string[]> =>
    Object.fromEntries([...teams].map(([id, dates]) => [id, [...dates].sort()]))
  // A published practice of a division this build places is one team in its
  // slot, and its coach's slot, which the division's other teams may share.
  // Only those name their division, team and field: the teams are this
  // league's own, and no other division's id reaches the device.
  const building = new Set(divisionIds)
  const fieldBusy: PracticeInput['fieldBusy'] = []
  for (const {
    fieldId,
    start,
    end,
    divisionId,
    teamId,
    leagueId: other
  } of events.fieldHolds) {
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
  const teamBusy: PracticeInput['teamBusy'] = events.teamHolds.map(hold => ({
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
  const teamNames = Object.fromEntries(teams.map(t => [t.id, t.name]))
  const memberNames = new Map(membersOfDivisions.map(t => [t.id, t.name]))
  for (const { teamId } of fieldBusy) {
    if (teamId === undefined || teamId in teamNames) continue
    const name = memberNames.get(teamId)
    if (name !== undefined) teamNames[teamId] = name
  }
  const practiceDayHolds: NonNullable<PracticeInput['practiceDayHolds']> = []
  for (const practice of events.practiceDays) {
    addDay(practice.teamId, practice.start, practice.divisionId ?? null)
    if (!members.includes(practice.teamId)) continue
    const zone = practice.divisionTimezone ?? practice.timezone
    const day = gameCalendarDay(new Date(practice.start).toISOString(), zone)
    practiceDayHolds.push({
      teamId: practice.teamId,
      start: wallInstant(day, '00:00', zone),
      end: wallInstant(day, '24:00', zone)
    })
  }
  for (const game of games) {
    if (
      game.managerOnly !== true &&
      game.fieldId !== null &&
      fields.includes(game.fieldId)
    ) {
      const minutes =
        game.divisionId === null ? 0 : (buffers.get(game.divisionId) ?? 15)
      const hold = holdOf(game.fieldId, game.leagueId)
      if (hold === 'soft')
        soft(
          game.fieldId,
          game.start - minutes * 60_000,
          game.end,
          game.leagueId!,
          'game'
        )
      else if (hold === 'hard')
        fieldBusy.push({
          fieldId: game.fieldId,
          start: game.start - minutes * 60_000,
          end: game.end
        })
    }
    const affected = [game.homeTeamId, game.awayTeamId].filter(id =>
      teamIds.includes(id)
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
  const softNames = new Map(
    (
      await leagueNames(db, [
        ...new Set(softLeagues.map(booking => booking.leagueId))
      ])
    ).map(league => [league.id, league.name])
  )
  return {
    input: {
      divisions:
        purpose === 'prepare'
          ? await Promise.all(
              divisions.map(async division => ({
                ...division,
                fieldRanks: ranksOf(division.settings),
                publishedSlots: await publishedSlots(db, division)
              }))
            )
          : divisions,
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
      notBefore: now.getTime()
    },
    teamNames,
    divisionNames: Object.fromEntries(rows.map(row => [row.id, row.name])),
    ...(softLeagues.length > 0 && {
      softBookings: Object.fromEntries(
        softLeagues.map(({ ref, leagueId: other, kind }) => [
          ref,
          { league: softNames.get(other) ?? 'League', kind }
        ])
      )
    })
  }
}

/**
 * The input as the device gets it, with how long it may place practices
 * (`solverLimitMs`). IDs for coaches, and for teams this build does not
 * schedule, stay on the server, with those teams' preferred times.
 */
export function practiceDeviceInput(
  input: PracticeInput,
  solverLimitMs: number
): PracticeInput {
  const participants = new Set(input.divisions.flatMap(s => s.teamIds))
  const outside = new Map<string, string>()
  const coaches = new Map<string, string>()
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
