import type { Kysely } from 'kysely'

import { divisionZones } from '../../common/autoScheduler/divisionZones'
import type { PlannedGame } from '../../common/autoScheduler/types'
import { badRequest } from '../../common/errors'
import { gameCalendarDay } from '../../common/gameTime'
import { leagueAvailability } from '../../common/leagueFieldWindows'
import { fieldSizeLabel } from '../../common/venues'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import { fieldFacts } from '../venues/fieldWarnings'
import { leagueFieldWindowsOf } from '../venues/leagueFieldWindows'
import { venueRoles } from '../venues/ownership'
import { type Holding, type RuleContext, ruleProblem } from './rules'
import type { Snapshot } from './snapshot'
import type { RunRole } from './teamEventBookings'

// The hard rules an admin's added games and a publication's games are
// checked by, against what holds the run's fields and teams.

/**
 * Refresh hard closures without turning later shared venue changes into
 * publish blockers, each field read as the run's league may schedule on it
 * now. Answers each field's owners as they now stand, read with them.
 */
export async function refreshPlacementFields(
  db: Kysely<Database>,
  leagueId: string,
  snap: Snapshot,
  clock: Clock
): Promise<RunRole['owners']> {
  const fieldIds = snap.engine.fields.map(field => field.id)
  const facts = await fieldFacts(db, fieldIds)
  const restrictions = await leagueFieldWindowsOf(db, leagueId, fieldIds)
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
    const shared = snap.sharedAvailability?.[field.id] ?? field.availability
    field.availability = leagueAvailability(
      {
        ...shared,
        timedBlackouts: facts.get(field.id)?.availability.timedBlackouts ?? []
      },
      restrictions.get(field.id) ?? null,
      { owner: role?.keepers.has(leagueId) === true }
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
  return {
    headCoaches,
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
          switchMs: field.switchMinutes * 60000
        }
      ])
    ),
    divisions: new Map(
      snap.engine.divisions.map(division => [
        division.id,
        {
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
 * Checks an added game against the hard rules the engine places games by,
 * among the given other games, and says what is wrong with it: it is still
 * to come, within its division's dates on its field's local calendar, in the
 * division's field size, and between two of the division's teams.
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
  if (day < division.settings.startsOn || day > division.settings.endsOn)
    throw badRequest(`Choose a day within ${division.name}’s dates`)
  if (game.size !== division.settings.fieldSize)
    throw badRequest(
      `${division.name} plays on ${fieldSizeLabel(division.settings.fieldSize)} fields`
    )
  const teams = new Set([...division.participants, ...division.exhibitionTeams])
  if (!teams.has(game.homeTeamId) || !teams.has(game.awayTeamId))
    throw badRequest(`Choose two of ${division.name}’s teams`)
  const problem = ruleProblem(
    {
      ...holdingOf(game),
      fieldId: game.fieldId,
      size: game.size,
      divisionId: game.divisionId
    },
    { ...ruleContext(snap, others, headCoaches, role), weeklyOthers }
  )
  if (problem != null) throw badRequest(problem)
}
