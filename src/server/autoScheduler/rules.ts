import { divisionZones } from '../../common/autoScheduler/divisionZones'
import type { Doubleheaders } from '../../common/divisionScheduling'
import type { Availability } from '../../common/fieldAvailability'
import { coversGame } from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { gameWeekPart, weekPartMaximum } from '../../common/gameWeekPart'
import { type FieldSize, fieldSizeLabel, placeWhere } from '../../common/venues'
import { bookingHold } from '../venues/ownership'

/** A game to check, or something already holding a field or teams. */
export interface Holding {
  /** Restrict this participant hold to games on fields in this time zone. */
  fieldTimezone?: string
  holdsManager?: boolean
  /** Published or proposed interval retained only for the manager while another move is pending. */
  managerOnly?: boolean
  key: string
  fieldId: string | null
  size: string | null
  teamIds: string[]
  divisionId: string | null
  /** The league whose booking it is; absent for the run's own and for none. */
  leagueId?: string | null
  start: number
  end: number
}

export interface RuleContext {
  headCoaches?: Record<string, string>
  /**
   * The run's league: with each field's `owners`, which holdings on a field
   * hold it against the run. Absent, every holding does.
   */
  leagueId?: string
  owners?: ReadonlyMap<string, readonly string[]>
  fields: Map<
    string,
    {
      name: string
      venueName: string
      /**
       * True while the field is its venue's only live field and still named
       * Main field, so the venue's name alone names it.
       */
      byVenue: boolean
      sizes: readonly string[]
      availability: Availability
      switchMs: number
    }
  >
  divisions: Map<
    string,
    {
      fieldIds?: string[]
      blackouts?: ReadonlySet<string>
      bufferMinutes: number
      doubleheaders: Doubleheaders
      maxGamesOnWeekdays?: number
      maxGamesOnWeekend?: number
      /** The zone of a retained game outside the run for a game of this size, worked out ahead. */
      fallback?: { size: string; zone: string }
    }
  >
  /** Everything else holding the run's fields and teams. */
  others: Holding[]
  /** Live division games for weekly caps while other rules use preview holdings. */
  weeklyOthers?: Holding[]
}

// A holding's local day by zone and start: checking many games reads the same holdings again.
const holdingDays = new WeakMap<Holding, Map<string, string>>()

type ManagerBooking = Pick<
  Holding,
  'key' | 'start' | 'end' | 'teamIds' | 'holdsManager'
>

export function managerConflict(
  game: ManagerBooking,
  other: ManagerBooking,
  managers?: Record<string, string>
): boolean {
  return (
    other.holdsManager !== false &&
    game.holdsManager !== false &&
    managers != null &&
    game.key !== other.key &&
    game.start < other.end &&
    other.start < game.end &&
    game.teamIds.some(
      team =>
        managers[team] != null &&
        other.teamIds.some(id => managers[id] === managers[team])
    )
  )
}

/**
 * Why a game breaks one of the scheduler's hard rules, or null when it keeps
 * them all: its field is chosen and takes its size and is open for all of
 * it; nothing else holding the field against the run is closer than the
 * later game's division's time between games, plus the size switch time when
 * the sizes differ;
 * neither team is busy then; and in a division with no doubleheaders, neither
 * team already plays that day.
 */
export function ruleProblem(
  game: Holding & { fieldId: string; size: FieldSize; divisionId: string },
  context: RuleContext
): string | null {
  const field = context.fields.get(game.fieldId)
  if (field == null) return 'Choose one of this run’s fields.'
  const where = placeWhere(field)
  if (!field.sizes.includes(game.size))
    return `${where} can’t be set up as ${fieldSizeLabel(game.size)}.`
  if (
    !coversGame(
      field.availability,
      new Date(game.start).toISOString(),
      new Date(game.end).toISOString()
    )
  )
    return `${where} is not open for all of this game.`
  const division = context.divisions.get(game.divisionId)
  if (!(division?.fieldIds ?? []).includes(game.fieldId))
    return 'Choose one of this division’s selected fields.'
  const bufferMs = (division?.bufferMinutes ?? 0) * 60 * 1000
  // A retained game outside the run uses this division's selected-field zone.
  const fallbackZone =
    (division?.fallback?.size === game.size
      ? division.fallback.zone
      : undefined) ??
    divisionZones(
      [...context.fields].map(([id, each]) => ({ id, ...each })),
      { fieldIds: division?.fieldIds, fieldSize: game.size }
    )[0]
  const day = (holding: Holding): string => {
    const zone =
      (holding.fieldId == null
        ? undefined
        : context.fields.get(holding.fieldId)?.availability.timezone) ??
      fallbackZone
    let byZone = holdingDays.get(holding)
    if (byZone == null) {
      byZone = new Map()
      holdingDays.set(holding, byZone)
    }
    const key = `${zone}|${holding.start}`
    let found = byZone.get(key)
    if (found == null) {
      found = gameCalendarDay(new Date(holding.start).toISOString(), zone)
      byZone.set(key, found)
    }
    return found
  }
  const partOf = (holding: Holding): ReturnType<typeof gameWeekPart> =>
    gameWeekPart(Math.round(Date.parse(`${day(holding)}T00:00:00Z`) / 86400000))
  if (division?.blackouts?.has(day(game)) === true)
    return 'The division is closed on this date.'
  const portion = partOf(game)
  const counts = new Map<string, number>()
  for (const other of context.others) {
    if (other.key === game.key) continue
    if (managerConflict(game, other, context.headCoaches))
      return 'A Manager/Head Coach already has a game at this time.'
    if (other.managerOnly === true) continue
    // An owner passes over the bookings of leagues that do not own the
    // venue, and any other league may book over another league's, which
    // the game then carries as a warning; their teams still hold them.
    if (
      other.fieldId === game.fieldId &&
      bookingHold(
        context.owners?.get(game.fieldId) ?? [],
        context.leagueId,
        other.leagueId
      ) === 'hard'
    ) {
      const switching =
        other.size != null && other.size !== game.size ? field.switchMs : 0
      // The later game's division sets the time between them, as the engine
      // places them; a booking outside the run takes this game's.
      const otherDivision =
        other.divisionId == null
          ? undefined
          : context.divisions.get(other.divisionId)
      const before = bufferMs + switching
      const after =
        (otherDivision == null
          ? bufferMs
          : otherDivision.bufferMinutes * 60 * 1000) + switching
      if (game.start < other.end + before && other.start < game.end + after)
        return `Another game on ${where} is too close to this one.`
    }
    const shared = other.teamIds.filter(id => game.teamIds.includes(id))
    if (shared.length === 0) continue
    if (
      (other.fieldTimezone === undefined ||
        other.fieldTimezone === field.availability.timezone) &&
      game.start < other.end &&
      other.start < game.end
    )
      return 'A team already plays at this time.'
    if (
      division?.doubleheaders === 'never' &&
      other.divisionId === game.divisionId &&
      day(other) === day(game)
    )
      return 'This division has no doubleheaders, and a team already plays that day.'
  }
  for (const other of context.weeklyOthers ?? context.others) {
    if (
      other.key === game.key ||
      other.managerOnly === true ||
      other.divisionId !== game.divisionId ||
      partOf(other).key !== portion.key
    )
      continue
    for (const team of other.teamIds.filter(id => game.teamIds.includes(id)))
      counts.set(team, (counts.get(team) ?? 0) + 1)
  }
  const limit = weekPartMaximum(division ?? {}, portion.part)
  if (game.teamIds.some(team => (counts.get(team) ?? 0) >= limit))
    return `A team has reached this division’s maximum of ${limit} games on ${portion.part} in this week.`
  return null
}
