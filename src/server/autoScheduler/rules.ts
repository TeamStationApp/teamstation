import { divisionZones } from '../../common/autoScheduler/divisionZones'
import type { Doubleheaders } from '../../common/divisionScheduling'
import type { Availability } from '../../common/fieldAvailability'
import { coversGame, periodOn } from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { gameWeekPart, weekPartMaximum } from '../../common/gameWeekPart'
import { type FieldSize, fieldSizeLabel, placeWhere } from '../../common/venues'
import type { WindowPeriod } from '../../common/windowPeriods'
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

/** The days a division plays: none of these is every day. */
export interface DivisionDays {
  name?: string
  /** Its dates: it plays on no day before or after them. */
  startsOn?: string
  endsOn?: string
  /**
   * Its date windows: it plays on no day outside them all, and so on none
   * with no windows. Absent, its first and last dates alone say.
   */
  windows?: WindowPeriod[]
  blackouts?: ReadonlySet<string>
}

export interface RuleContext {
  headCoaches?: Record<string, string>
  /**
   * The run's league: with each field's `owners`, which holdings on a field
   * hold it against the run. Absent, every holding does.
   */
  leagueId?: string
  owners?: ReadonlyMap<string, readonly string[]>
  /** The leagues whose holdings always hold their field, as `RunRole` has them. */
  runLeagues?: ReadonlySet<string>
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
      /**
       * Each run league's times on the field, null for one that does not use
       * it; absent in a run of one league, which has `availability` alone.
       */
      availabilityByLeague?: ReadonlyArray<Availability | null>
      switchMs: number
    }
  >
  divisions: Map<
    string,
    DivisionDays & {
      /** Its league, in a run of several: `leagueId` in a run of one. */
      leagueId?: string
      /** Its league's place in the run, where its fields' times are kept. */
      league?: number
      fieldIds?: string[]
      bufferMinutes: number
      doubleheaders: Doubleheaders
      maxGamesOnWeekdays?: number
      maxGamesOnWeekend?: number
      /** The zone of a retained game outside the run for a game of this size, worked out ahead. */
      fallback?: { size: string; zone: string }
    }
  >
  /**
   * The divisions outside the run that games it places again were filed
   * with. They close days to those games, and nothing of theirs counts in
   * the run.
   */
  filedDivisions?: ReadonlyMap<string, DivisionDays>
  /**
   * Each team's limits, the strictest of the run's divisions it plays in. A
   * team left out takes its game's division's.
   */
  limits?: ReadonlyMap<string, TeamLimits>
  /** Everything else holding the run's fields and teams. */
  others: Holding[]
  /** Live division games for weekly caps while other rules use preview holdings. */
  weeklyOthers?: Holding[]
  /** Counts the holdings the checks look at, for tests. */
  looked?: { holdings: number }
}

/** How many games a team may play, by its own division's settings. */
export interface TeamLimits {
  /** The division whose settings they are, the first of them for a team in several. */
  divisionId: string
  oneADay: boolean
  weekdays: number
  weekend: number
}

/** A division's limits on each of its teams, as the engine reads them. */
export function limitsOf(
  divisionId: string,
  settings: {
    doubleheaders?: Doubleheaders
    maxGamesOnWeekdays?: number
    maxGamesOnWeekend?: number
  }
): TeamLimits {
  return {
    divisionId,
    oneADay: settings.doubleheaders === 'never',
    weekdays: weekPartMaximum(settings, 'weekdays'),
    weekend: weekPartMaximum(settings, 'weekend')
  }
}

/** Where a list of holdings has each field's, team's and head coach's. */
interface HoldingIndex {
  managers: Record<string, string> | undefined
  size: number
  byField: Map<string, number[]>
  byTeam: Map<string, number[]>
  byManager: Map<string, number[]>
}

// A context's holdings are looked up for every game it checks, and a game
// touches few of them: each list is indexed once.
const indexes = new WeakMap<Holding[], HoldingIndex>()

function indexOf(
  holdings: Holding[],
  managers: Record<string, string> | undefined
): HoldingIndex {
  const known = indexes.get(holdings)
  if (
    known != null &&
    known.managers === managers &&
    known.size === holdings.length
  )
    return known
  const index: HoldingIndex = {
    managers,
    size: holdings.length,
    byField: new Map(),
    byTeam: new Map(),
    byManager: new Map()
  }
  const add = (map: Map<string, number[]>, key: string, at: number): void => {
    const list = map.get(key)
    if (list == null) map.set(key, [at])
    else if (list[list.length - 1] !== at) list.push(at)
  }
  for (const [at, { fieldId, teamIds }] of holdings.entries()) {
    if (fieldId != null) add(index.byField, fieldId, at)
    for (const team of teamIds) {
      add(index.byTeam, team, at)
      const manager = managers?.[team]
      if (manager != null) add(index.byManager, manager, at)
    }
  }
  indexes.set(holdings, index)
  return index
}

/** The holdings found under any of these keys, each once, in the list's order. */
function found(
  holdings: Holding[],
  lists: Array<number[] | undefined>
): Holding[] {
  const places = new Set(lists.flatMap(list => list ?? []))
  return [...places].sort((a, b) => a - b).map(at => holdings[at])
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
 * Whether a division plays no game on this day: one before its
 * first date, after its last, outside its date windows, or blacked out.
 */
export function closed(its: DivisionDays | undefined, date: string): boolean {
  return (
    its != null &&
    (date < (its.startsOn ?? date) ||
      date > (its.endsOn ?? date) ||
      (its.windows != null && periodOn(its.windows, date) == null) ||
      its.blackouts?.has(date) === true)
  )
}

/** A game to hold to the hard rules, in the division it is filed in. */
export type CheckedGame = Holding & {
  fieldId: string
  size: FieldSize
  divisionId: string
  /**
   * The visitors' divisions of a crossover, which plays on their days too: the
   * one its visiting team is in, and the one it was filed with.
   */
  crossDivisionIds?: string[]
}

/** The days of a crossover's visitors' division, in the run or out of it. */
export function visitorsDaysOf(
  context: RuleContext,
  divisionId: string
): DivisionDays | undefined {
  return (
    context.divisions.get(divisionId) ?? context.filedDivisions?.get(divisionId)
  )
}

/**
 * Why a game breaks one of the scheduler's hard rules, or null when it keeps
 * them all: its field is chosen and takes its size and is open for all of
 * it; its division, and for a crossover each of the visitors', plays on
 * that day; nothing else holding the field against the run is closer than the
 * later game's division's time between games, plus the size switch time when
 * the sizes differ;
 * neither team is busy then; and neither plays more games in a day, or in a
 * week's weekdays or weekend, than its own division lets it, over every
 * division of the run.
 */
export function ruleProblem(
  game: CheckedGame,
  context: RuleContext
): string | null {
  const field = context.fields.get(game.fieldId)
  if (field == null) return 'Choose one of this run’s fields.'
  const where = placeWhere(field)
  if (!field.sizes.includes(game.size))
    return `${where} can’t be set up as ${fieldSizeLabel(game.size)}.`
  const division = context.divisions.get(game.divisionId)
  // Each league of a run schedules on a field at its own times.
  const times =
    field.availabilityByLeague == null
      ? field.availability
      : field.availabilityByLeague[division?.league ?? 0]
  if (times == null) return 'Choose one of this division’s selected fields.'
  if (
    !coversGame(
      times,
      new Date(game.start).toISOString(),
      new Date(game.end).toISOString()
    )
  )
    return `${where} is not open for all of this game.`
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
  const date = day(game)
  if (closed(division, date))
    return `${division?.name ?? 'The division'} is closed on this date.`
  // The engine keeps a visitor to its own division's days as well.
  for (const id of game.crossDivisionIds ?? []) {
    const visiting = visitorsDaysOf(context, id)
    if (closed(visiting, date))
      return `${visiting?.name ?? 'A division'}, the visiting team’s division, is closed on this date.`
  }
  const portion = partOf(game)
  const limitsFor = (team: string): TeamLimits =>
    context.limits?.get(team) ?? limitsOf(game.divisionId, division ?? {})
  /** A game of the run, which its teams' limits count whichever division has it. */
  const inRun = (other: Holding): boolean =>
    other.divisionId != null && context.divisions.has(other.divisionId)
  const looked = new Set<Holding>()
  const byKeys = (holdings: Holding[], teamsOnly: boolean): Holding[] => {
    const index = indexOf(holdings, context.headCoaches)
    const holding = found(holdings, [
      ...game.teamIds.map(team => index.byTeam.get(team)),
      ...(teamsOnly
        ? []
        : [
            index.byField.get(game.fieldId),
            ...game.teamIds.map(team =>
              index.byManager.get(context.headCoaches?.[team] ?? '')
            )
          ])
    ])
    if (context.looked != null)
      for (const each of holding)
        if (!looked.has(each)) {
          looked.add(each)
          context.looked.holdings++
        }
    return holding
  }
  for (const other of byKeys(context.others, false)) {
    if (other.key === game.key) continue
    if (managerConflict(game, other, context.headCoaches))
      return 'A Manager/Head Coach already has a game at this time.'
    if (other.managerOnly === true) continue
    // An owner passes over the bookings of leagues that do not own the
    // venue, and any other league may book over another league's, which
    // the game then carries as a warning; their teams still hold them. The
    // run's own games hold it for each other, whichever league's they are.
    if (
      other.fieldId === game.fieldId &&
      (inRun(other) ||
        context.runLeagues?.has(other.leagueId ?? '') === true ||
        bookingHold(
          context.owners?.get(game.fieldId) ?? [],
          division?.leagueId ?? context.leagueId,
          other.leagueId
        ) === 'hard')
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
    if (!inRun(other)) continue
    const single = shared.map(limitsFor).find(limits => limits.oneADay)
    if (single != null && day(other) === day(game))
      return single.divisionId === game.divisionId
        ? 'This division has no doubleheaders, and a team already plays that day.'
        : 'A team’s own division has no doubleheaders, and it already plays that day.'
  }
  const counts = new Map<string, number>()
  for (const other of byKeys(context.weeklyOthers ?? context.others, true)) {
    if (
      other.key === game.key ||
      other.managerOnly === true ||
      !inRun(other) ||
      partOf(other).key !== portion.key
    )
      continue
    for (const team of other.teamIds.filter(id => game.teamIds.includes(id)))
      counts.set(team, (counts.get(team) ?? 0) + 1)
  }
  for (const team of game.teamIds) {
    const limits = limitsFor(team)
    const limit = limits[portion.part]
    if ((counts.get(team) ?? 0) >= limit)
      return `A team has reached ${limits.divisionId === game.divisionId ? 'this' : 'its'} division’s maximum of ${limit} games on ${portion.part} in this week.`
  }
  return null
}
