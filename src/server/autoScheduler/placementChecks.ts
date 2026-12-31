import type { Kysely } from 'kysely'

import { divisionZones } from '../../common/autoScheduler/divisionZones'
import type { EngineInput, PlannedGame } from '../../common/autoScheduler/types'
import { badRequest } from '../../common/errors'
import { addDays, type Availability } from '../../common/fieldAvailability'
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
  type TeamLimits,
  visitorsDaysOf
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
 * game: its away team plays in another division of its division's group. Of
 * several, that is the one that asks for the most interleague games, the first
 * on a tie, as the engine has it (`RunContext::groupDivision`).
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
    const asks = (id: string): number => group.interleagueGames[id] ?? 0
    const others = divisions.filter(
      id => id !== divisionId && groupOf.get(id) === group
    )
    if (others.length === 0) return null
    return {
      divisionId: others.reduce((most, id) =>
        asks(id) > asks(most) ? id : most
      ),
      group
    }
  }
}

/**
 * Finds the visitors' divisions of a run's game between two, none for a
 * division's own game: the one its group joins them by, and for a game placed
 * again the one it was filed with, which may be another, or out of the run.
 */
export function visitorsDivisionsOf(
  snap: Snapshot
): (
  game: Pick<PlannedGame, 'key' | 'divisionId' | 'awayTeamId' | 'groupId'>
) => string[] {
  const crossoverOf = crossoversOf(snap)
  return game => [
    ...new Set(
      [
        crossoverOf(game)?.divisionId,
        snap.crossings?.[game.key]?.crossDivisionId
      ].filter(id => id != null)
    )
  ]
}

/**
 * The games a run must place, each with the days its visitors' divisions are
 * closed, for that game alone. A set of days is held once for a home division
 * and its visitors' divisions, however many games name it. The engine works
 * out itself the days of the division a visitor plays in, in a group it is
 * sent, so those are left out. They only steer the placement: `checkedOf`
 * holds the placed games to the divisions' days as they stand.
 */
export function withClosedDays(
  snap: Snapshot
): Pick<EngineInput, 'closedDays' | 'required'> {
  const { groups, required } = snap.engine
  if (required == null) return {}
  const crossoverOf = crossoversOf(snap)
  const visitorsOf = visitorsDivisionsOf(snap)
  const context = ruleContext(snap, [])
  const sent = new Set(groups?.map(({ id }) => id))
  const closedDays: string[][] = []
  /** Each set's index, by its divisions; null for one with no day. */
  const sets = new Map<string, number | null>()
  const setOf = (homeId: string, visitors: string[]): number | null => {
    const key = [homeId, ...visitors.sort()].join(' ')
    const known = sets.get(key)
    if (known !== undefined) return known
    const { startsOn, endsOn } = context.divisions.get(homeId) ?? {}
    const days: string[] = []
    if (startsOn != null && endsOn != null)
      for (let date = startsOn; date <= endsOn; date = addDays(date, 1))
        if (visitors.some(id => closed(visitorsDaysOf(context, id), date)))
          days.push(date)
    const index = days.length === 0 ? null : closedDays.push(days) - 1
    sets.set(key, index)
    return index
  }
  const games = required.map(game => {
    const crossover = crossoverOf(game)
    const known =
      crossover != null && sent.has(crossover.group.id)
        ? crossover.divisionId
        : undefined
    const visitors = visitorsOf(game).filter(id => id !== known)
    const set = visitors.length === 0 ? null : setOf(game.divisionId, visitors)
    return set == null ? game : { ...game, closed: set }
  })
  return closedDays.length === 0
    ? { required }
    : { closedDays, required: games }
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
    ...(role?.run != null && { runLeagues: role.run }),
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
    filedDivisions: new Map(
      Object.entries(snap.filedDivisions ?? {}).map(([id, division]) => [
        id,
        { ...division, blackouts: new Set(division.blackouts) }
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
 * divisions.
 */
export function checkedOf(snap: Snapshot): (game: PlannedGame) => CheckedGame {
  const visitorsOf = visitorsDivisionsOf(snap)
  return game => ({
    ...holdingOf(game),
    fieldId: game.fieldId,
    size: game.size,
    divisionId: game.divisionId,
    crossDivisionIds: visitorsOf(game)
  })
}

/**
 * Checks an added game against the hard rules the engine places games by,
 * among the given other games, and says what is wrong with it: it is still
 * to come, on a day of its division's date windows on its field's local
 * calendar, and for a crossover of each of the visitors' divisions' too,
 * whatever the windows' hours, in the division's field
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
  const context = ruleContext(snap, others, headCoaches, role)
  const visitors = checked.crossDivisionIds ?? []
  for (const id of [division.id, ...visitors]) {
    const {
      name,
      startsOn = day,
      endsOn = day
    } = visitorsDaysOf(context, id) ?? {}
    if (day < startsOn || day > endsOn)
      throw badRequest(`Choose a day within ${name}’s dates`)
  }
  if (game.size !== division.settings.fieldSize)
    throw badRequest(
      `${division.name} plays on ${fieldSizeLabel(division.settings.fieldSize)} fields`
    )
  const teams = new Set(division.participants)
  if (
    !teams.has(game.homeTeamId) ||
    (!teams.has(game.awayTeamId) && visitors.length === 0)
  )
    throw badRequest(`Choose two of ${division.name}’s teams`)
  const problem = ruleProblem(checked, {
    ...context,
    weeklyOthers
  })
  if (problem != null) throw badRequest(problem)
}
