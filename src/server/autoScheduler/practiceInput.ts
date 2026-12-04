import type { Kysely } from 'kysely'

import { badRequest } from '../../common/errors'
import { gameCalendarDay } from '../../common/gameTime'
import { narrowAvailability } from '../../common/leagueFieldWindows'
import type { PracticeInput } from '../../common/practiceScheduler/buildPractices'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { practiceSettingsOf } from '../scheduler/practiceSettings'
import { seasonRows } from '../scheduler/setup'
import { fieldFacts } from '../venues/fieldWarnings'
import { leagueFieldWindowsOf } from '../venues/leagueFieldWindows'
import { occupancy, teamEventHolds } from '../venues/occupancy'
import { headCoachesOf } from './snapshot'

type Db = Kysely<Database>
/** Calendar inputs and the participant names the admin's preview may display. */
export interface PracticeSnapshot {
  input: PracticeInput
  teamNames: Record<string, string>
  seasonNames: Record<string, string>
}

/** Builds the same local calendars for the device and for the final publication recheck. */
export async function practiceInput(
  db: Db,
  leagueId: string,
  seasonIds: string[],
  clock: Clock
): Promise<PracticeSnapshot> {
  const rows = await seasonRows(db, seasonIds)
  if (
    seasonIds.length === 0 ||
    rows.length !== seasonIds.length ||
    rows.some(row => row.league_id !== leagueId)
  )
    throw badRequest('Choose seasons of this league')
  const byId = new Map(rows.map(row => [row.id, row]))
  const teams = await db
    .selectFrom('season_teams')
    .innerJoin('teams', 'teams.id', 'season_teams.team_id')
    .select(['season_teams.season_id', 'teams.id', 'teams.name'])
    .where('season_teams.season_id', 'in', seasonIds)
    .where('season_teams.active', '=', true)
    .orderBy('season_teams.season_id')
    .orderBy('teams.id')
    .execute()
  const seasons = await Promise.all(
    seasonIds.map(async id => ({
      id,
      timezone: byId.get(id)!.timezone,
      teamIds: teams.filter(row => row.season_id === id).map(t => t.id),
      settings: await practiceSettingsOf(db, id)
    }))
  )
  const fields = [
    ...new Set(seasons.flatMap(season => season.settings.fieldIds))
  ]
  const facts = await fieldFacts(db, fields)
  const leagueHours = await leagueFieldWindowsOf(db, leagueId, fields)
  const selected = fields.flatMap(id => {
    const f = facts.get(id)
    return f == null || f.deleted
      ? []
      : [
          {
            id,
            name: f.name,
            availability: narrowAvailability(
              f.availability,
              leagueHours.get(id) ?? null
            )
          }
        ]
  })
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
  // A practice earlier today still bars a second practice today. Include the
  // previous local day across all zones when looking up calendar entries.
  const now = clock.now()
  const query = {
    fieldIds: fields,
    teamIds,
    from: new Date(now.getTime() - 2 * 86400000),
    keepScheduledFor: teamIds
  }
  const games = await occupancy(db, query, clock)
  const events = await teamEventHolds(db, query)
  const gameSeasons = [
    ...new Set(games.flatMap(g => (g.seasonId === null ? [] : [g.seasonId])))
  ]
  const bufferRows =
    gameSeasons.length === 0
      ? []
      : await db
          .selectFrom('season_schedule_settings')
          .select(['season_id', 'buffer_minutes'])
          .where('season_id', 'in', gameSeasons)
          .execute()
  const buffers = new Map(
    bufferRows.map(row => [row.season_id, row.buffer_minutes])
  )
  const zones = [...new Set(seasons.map(season => season.timezone))]
  const daysByZone = new Map(
    zones.map(zone => [zone, new Map<string, Set<string>>()])
  )
  function addDay(team: string, start: number): void {
    for (const season of seasons) {
      if (!season.teamIds.includes(team)) continue
      const teams = daysByZone.get(season.timezone)!
      let dates = teams.get(team)
      if (dates === undefined) {
        dates = new Set()
        teams.set(team, dates)
      }
      dates.add(gameCalendarDay(new Date(start).toISOString(), season.timezone))
    }
  }
  const datesOf = (teams: Map<string, Set<string>>): Record<string, string[]> =>
    Object.fromEntries([...teams].map(([id, dates]) => [id, [...dates].sort()]))
  const fieldBusy: PracticeInput['fieldBusy'] = events.fieldHolds.map(
    ({ fieldId, start, end }) => ({ fieldId, start, end })
  )
  const teamBusy: PracticeInput['teamBusy'] = events.teamHolds.map(hold => ({
    teamIds: [hold.teamId],
    start: hold.start,
    end: hold.end
  }))
  for (const practice of events.practiceDays)
    addDay(practice.teamId, practice.start)
  for (const game of games) {
    if (
      game.managerOnly !== true &&
      game.fieldId !== null &&
      fields.includes(game.fieldId)
    ) {
      const minutes =
        game.seasonId === null ? 0 : (buffers.get(game.seasonId) ?? 15)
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
    teamBusy.push({ teamIds: affected, start: game.start, end: game.end })
    for (const id of affected) addDay(id, game.start)
  }
  return {
    input: {
      seasons,
      fields: selected,
      fieldBusy,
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
    teamNames: Object.fromEntries(teams.map(t => [t.id, t.name])),
    seasonNames: Object.fromEntries(rows.map(row => [row.id, row.name]))
  }
}

/** IDs for coaches and participants of other leagues stay on the server. */
export function practiceDeviceInput(input: PracticeInput): PracticeInput {
  const participants = new Set(input.seasons.flatMap(s => s.teamIds))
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
    )
  }
}
