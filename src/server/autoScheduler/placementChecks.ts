import type { Kysely } from 'kysely'

import { divisionZones } from '../../common/autoScheduler/divisionZones'
import type {
  EngineBooking,
  PlannedGame
} from '../../common/autoScheduler/types'
import { badRequest } from '../../common/errors'
import {
  addDays,
  type Availability,
  wallInstant
} from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { leagueAvailability } from '../../common/leagueFieldWindows'
import { fieldSizeLabel } from '../../common/venues'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { fieldFacts } from '../venues/fieldWarnings'
import { leagueFieldWindowsOf, rowKey } from '../venues/leagueFieldWindows'
import { venueRoles } from '../venues/ownership'
import {
  type CheckedGame,
  closed,
  type Holding,
  limitsOf,
  type RuleContext,
  ruleProblem,
  type TeamLimits
} from './rules'
import type { Snapshot } from './snapshot'
import type { RunRole } from './teamEventBookings'

// The hard rules an admin's added games and a publication's games are
// checked by, against what holds the run's fields and teams.

/** The leagues a snapshot schedules, the one it was built for first. */
export function runLeagueIds(snap: Snapshot, leagueId: string): string[] {
  return snap.engine.leagues ?? [leagueId]
}

/** A game between two divisions of a run's group, as its away team sees it. */
export interface Crossover {
  /** The away team's division. */
  divisionId: string
  group: NonNullable<Snapshot['run']>['groups'][number]
}

/**
 * Finds what makes a run's game a crossover, or null for a division's own
 * game: its away team plays in another division of its division's group.
 */
export function crossoversOf(
  snap: Snapshot
): (
  game: Pick<PlannedGame, 'divisionId' | 'awayTeamId' | 'groupId'>
) => Crossover | null {
  const groupOf = new Map(
    (snap.run?.groups ?? []).flatMap(group =>
      group.divisionIds.map(id => [id, group] as const)
    )
  )
  if (groupOf.size === 0) return () => null
  const divisionsOf = new Map<string, string[]>()
  for (const { id, participants } of snap.engine.divisions)
    for (const team of participants) {
      const divisions = divisionsOf.get(team)
      if (divisions == null) divisionsOf.set(team, [id])
      else divisions.push(id)
    }
  return ({ divisionId, awayTeamId, groupId }) => {
    const group = groupOf.get(divisionId)
    if (group == null) return null
    const divisions = divisionsOf.get(awayTeamId) ?? []
    // A team of both divisions plays the division's own game, unless the
    // engine placed it as a crossover.
    if (groupId == null && divisions.includes(divisionId)) return null
    const other = divisions.find(
      id => id !== divisionId && groupOf.get(id) === group
    )
    return other == null ? null : { divisionId: other, group }
  }
}

/**
 * Finds the visitors' division of a run's game between two, or undefined for
 * a division's own game: the one its group joins them by, or for a game
 * placed again since no group does, the one it was filed with.
 */
export function visitorsDivisionOf(
  snap: Snapshot
): (
  game: Pick<PlannedGame, 'key' | 'divisionId' | 'awayTeamId' | 'groupId'>
) => string | undefined {
  const crossoverOf = crossoversOf(snap)
  return game =>
    crossoverOf(game)?.divisionId ?? snap.crossings?.[game.key]?.crossDivisionId
}

/**
 * The days the visitors of the games a run must place can't play, whole days
 * booked for them alone: those their own division is closed on. The engine
 * works them out itself for a game of one of its groups, and knows no other
 * game's visitors to be another division's. They only steer the placement:
 * `checkedOf` holds the placed games to the division's days as they stand.
 */
export function visitorClosures(snap: Snapshot): EngineBooking[] {
  const crossoverOf = crossoversOf(snap)
  const visitorsOf = visitorsDivisionOf(snap)
  const { divisions } = ruleContext(snap, [])
  const zones = new Set(
    snap.engine.fields.map(field => field.availability.timezone)
  )
  const bookings = new Map<string, EngineBooking>()
  for (const game of snap.engine.required ?? []) {
    const groupId = crossoverOf(game)?.group.id
    if (snap.engine.groups?.some(({ id }) => id === groupId) === true) continue
    const visitors = visitorsOf(game)
    const home = snap.engine.divisions.find(({ id }) => id === game.divisionId)
    if (visitors == null || home == null) continue
    const { startsOn, endsOn } = home.settings
    for (let date = startsOn; date <= endsOn; date = addDays(date, 1)) {
      if (!closed(divisions.get(visitors), date)) continue
      for (const zone of zones) {
        const key = `closed:${visitors}:${zone}:${date}`
        const teamIds = bookings.get(key)?.teamIds ?? []
        if (!teamIds.includes(game.awayTeamId)) teamIds.push(game.awayTeamId)
        bookings.set(key, {
          key,
          fieldId: null,
          size: null,
          teamIds,
          holdsManager: false,
          fieldTimezone: zone,
          start: wallInstant(date, '00:00', zone),
          end: wallInstant(date, '24:00', zone)
        })
      }
    }
  }
  return [...bookings.values()]
}

/**
 * Refresh hard closures without turning later shared venue changes into
 * publish blockers, each field read as each of the run's leagues may
 * schedule on it now. Answers each field's owners as they now stand, read
 * with them.
 */
export async function refreshPlacementFields(
  db: Kysely<Database>,
  leagueIds: string[],
  snap: Snapshot,
  clock: Clock
): Promise<RunRole['owners']> {
  const several = leagueIds.length > 1
  const fieldIds = snap.engine.fields.map(field => field.id)
  const facts = await fieldFacts(db, fieldIds)
  const restrictions = await leagueFieldWindowsOf(
    db,
    several ? leagueIds : leagueIds[0],
    fieldIds
  )
  const roles = await venueRoles(
    db,
    [...facts.values()].map(field => field.venueId),
    clock
  )
  const owners = new Map<string, readonly string[]>()
  for (const field of snap.engine.fields) {
    const role = roles.get(facts.get(field.id)?.venueId ?? '')
    owners.set(field.id, role?.owners ?? [])
    // Older previews and fields originally unrestricted already hold their shared hours.
    const shared = {
      ...(snap.sharedAvailability?.[field.id] ?? field.availability),
      timedBlackouts: facts.get(field.id)?.availability.timedBlackouts ?? []
    }
    const timesOf = (leagueId: string): Availability =>
      leagueAvailability(
        shared,
        restrictions.get(several ? rowKey(leagueId, field.id) : field.id) ??
          null,
        { owner: role?.keepers.has(leagueId) === true }
      )
    field.availability = timesOf(leagueIds[0])
    if (field.availabilityByLeague != null)
      field.availabilityByLeague = field.availabilityByLeague.map(
        (times, league) => (times == null ? null : timesOf(leagueIds[league]))
      )
  }
  return owners
}

/**
 * The hard rules' context for a snapshot's fields and divisions. With the
 * run's role, the holdings of other leagues on a field hold it as the run's
 * league reads them.
 */
export function ruleContext(
  snap: Snapshot,
  others: RuleContext['others'],
  headCoaches?: Record<string, string>,
  role?: RunRole
): RuleContext {
  // A team in several of the run's divisions keeps the strictest of them.
  const limits = new Map<string, TeamLimits>()
  for (const { id, settings, participants } of snap.engine.divisions) {
    const own = limitsOf(id, settings)
    for (const team of participants) {
      const kept = limits.get(team)
      limits.set(
        team,
        kept == null
          ? own
          : {
              divisionId: kept.divisionId,
              oneADay: kept.oneADay || own.oneADay,
              weekdays: Math.min(kept.weekdays, own.weekdays),
              weekend: Math.min(kept.weekend, own.weekend)
            }
      )
    }
  }
  return {
    headCoaches,
    limits,
    ...(role != null && { leagueId: role.leagueId, owners: role.owners }),
    fields: new Map(
      snap.engine.fields.map(field => [
        field.id,
        {
          name: field.name,
          venueName: field.venueName,
          byVenue: field.byVenue,
          sizes: field.sizes,
          availability: field.availability,
          ...(field.availabilityByLeague != null && {
            availabilityByLeague: field.availabilityByLeague
          }),
          switchMs: field.switchMinutes * 60000
        }
      ])
    ),
    divisions: new Map(
      snap.engine.divisions.map(division => [
        division.id,
        {
          name: division.name,
          startsOn: division.settings.startsOn,
          endsOn: division.settings.endsOn,
          windows: division.settings.windows,
          ...(snap.engine.leagues != null &&
            role != null && {
              leagueId: snap.engine.leagues[division.league ?? 0]
            }),
          league: division.league,
          fieldIds: division.settings.fieldIds ?? [],
          blackouts: new Set(division.settings.blackouts),
          bufferMinutes: division.settings.bufferMinutes,
          doubleheaders: division.settings.doubleheaders,
          maxGamesOnWeekdays: division.settings.maxGamesOnWeekdays,
          maxGamesOnWeekend: division.settings.maxGamesOnWeekend,
          fallback: {
            size: division.settings.fieldSize,
            zone: divisionZones(snap.engine.fields, division.settings)[0]
          }
        }
      ])
    ),
    others: [
      ...others,
      ...snap.engine.bookings
        .filter(
          booking =>
            booking.fieldId === null && booking.key.startsWith('blackout:')
        )
        .map(booking => ({ ...booking, divisionId: null }))
    ]
  }
}

/** A game, fixed or placed, as the hard rules see it. */
export function holdingOf(game: PlannedGame): Holding {
  return {
    key: game.key,
    fieldId: game.fieldId,
    size: game.size,
    teamIds: [game.homeTeamId, game.awayTeamId],
    divisionId: game.divisionId,
    start: Date.parse(game.startAt),
    end: Date.parse(game.endAt)
  }
}

/**
 * How the hard rules check a run's games, each crossover with its visitors'
 * division.
 */
export function checkedOf(snap: Snapshot): (game: PlannedGame) => CheckedGame {
  const visitorsOf = visitorsDivisionOf(snap)
  return game => ({
    ...holdingOf(game),
    fieldId: game.fieldId,
    size: game.size,
    divisionId: game.divisionId,
    crossDivisionId: visitorsOf(game)
  })
}

/**
 * Checks an added game against the hard rules the engine places games by,
 * among the given other games, and says what is wrong with it: it is still
 * to come, on a day of its division's date windows on its field's local
 * calendar, and for a crossover of the visitors' division's too, whatever
 * the windows' hours, in the division's field
 * size, and between two of the division's teams, or for a crossover one of
 * them and a visitor from another division of its group.
 */
export function requireKeepsRules(
  snap: Snapshot,
  game: PlannedGame,
  others: Holding[],
  now: Date,
  headCoaches?: Record<string, string>,
  weeklyOthers?: Holding[],
  role?: RunRole
): void {
  const division = snap.engine.divisions.find(
    each => each.id === game.divisionId
  )
  if (division == null) throw badRequest('Choose a division of this run')
  if (Date.parse(game.startAt) <= now.getTime())
    throw badRequest('Choose a time still to come')
  const field = snap.engine.fields.find(each => each.id === game.fieldId)
  const day = gameCalendarDay(
    game.startAt,
    field?.availability.timezone ?? 'UTC'
  )
  const checked = checkedOf(snap)(game)
  for (const { id, name, settings } of snap.engine.divisions)
    if (
      (id === division.id || id === checked.crossDivisionId) &&
      (day < settings.startsOn || day > settings.endsOn)
    )
      throw badRequest(`Choose a day within ${name}’s dates`)
  if (game.size !== division.settings.fieldSize)
    throw badRequest(
      `${division.name} plays on ${fieldSizeLabel(division.settings.fieldSize)} fields`
    )
  const teams = new Set(division.participants)
  if (
    !teams.has(game.homeTeamId) ||
    (!teams.has(game.awayTeamId) && checked.crossDivisionId == null)
  )
    throw badRequest(`Choose two of ${division.name}’s teams`)
  const problem = ruleProblem(checked, {
    ...ruleContext(snap, others, headCoaches, role),
    weeklyOthers
  })
  if (problem != null) throw badRequest(problem)
}
