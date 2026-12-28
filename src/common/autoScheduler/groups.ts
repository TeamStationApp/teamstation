import { INTERLEAGUE_GAMES } from '../divisionScheduling'
import { periodOn } from '../fieldAvailability'
import {
  divisionSlotsSteps,
  type DivisionWindow,
  divisionWindowsSteps,
  gridStarts,
  LocalClock,
  MINUTE,
  type Slot
} from './slots'
import { finishSteps } from './steps'
import type { EngineDivision, EngineInput } from './types'

/**
 * What a run with division groups can be checked for before it is built: how
 * a group's counts work out, and how large the engine's model gets.
 */

/** The most columns the engine takes in a model (`maxColumns`, Engine.h). */
export const MAX_RUN_COLUMNS = 400_000

/** A division of a group, as its balance is worked out and named. */
export interface AskingDivision {
  id: string
  /** Its league's name and its own: "Westside Majors". */
  name: string
  /** How many teams it schedules. */
  teams: number
  /** All of a team's games, its interleague games among them. */
  games: number
  /** The interleague games each of its teams asks for. */
  interleague: number
}

/** What a group's one division that can't have all its interleague games lacks. */
export interface GroupShortfall {
  division: AskingDivision
  /** How many of its teams' interleague games have no opponent. */
  short: number
  /** What the group's other divisions ask for: all they can give it. */
  given: number
  /** The number a team that would come nearest to working. */
  nearest: number
}

const asksOf = ({ teams, interleague }: AskingDivision): number =>
  teams * interleague

/**
 * The division that is left a team short when a group's games add up to an odd
 * number, as the engine has it (`groupSpecs`, native/scheduler/Model.cpp): the
 * one with the most teams, of those that ask for any, and the first on a tie.
 */
const oddDivision = (divisions: readonly AskingDivision[]): AskingDivision =>
  divisions
    .filter(each => asksOf(each) > 0)
    .reduce((most, each) => (each.teams > most.teams ? each : most))
const sumOf = (numbers: readonly number[]): number =>
  numbers.reduce((sum, number) => sum + number, 0)

/**
 * The division of a group whose teams can't all have the interleague games they
 * ask for: the one that asks for more than all the others together, or, when
 * the group's games add up to an odd number, the one the engine leaves a team
 * short in. Null when the group fits.
 */
export function groupShortfall(
  divisions: readonly AskingDivision[]
): GroupShortfall | null {
  const all = sumOf(divisions.map(asksOf))
  const over = divisions.find(each => 2 * asksOf(each) > all)
  const division = over ?? (all % 2 === 0 ? undefined : oddDivision(divisions))
  if (division == null) return null
  const given = all - asksOf(division)
  return {
    division,
    short: over == null ? 1 : asksOf(division) - given,
    given,
    nearest: Math.round(given / division.teams)
  }
}

/** The most interleague games a division can be set to. */
const interleagueLimit = ({ games }: AskingDivision): number =>
  Math.min(games, INTERLEAGUE_GAMES.max)

/** The games missed in a group whose divisions ask for so many. */
function missedGames(asks: readonly number[]): number {
  const all = sumOf(asks)
  const most = Math.max(...asks)
  return 2 * most > all ? 2 * most - all : all % 2
}

/** Past this many divisions each takes its nearest number, unsearched. */
const SEARCHED_DIVISIONS = 10

/**
 * Equal share: for each other division of the group, the number that has it
 * ask for about as many games as the one just typed does, never over `limit`.
 * Of the ways to round them it takes the one that leaves the fewest games
 * missed, then the fewest games in all.
 */
function equalShares(
  divisions: readonly AskingDivision[],
  typedId: string,
  limit: (division: AskingDivision) => number
): Record<string, number> {
  const typed = divisions.find(({ id }) => id === typedId)
  if (typed == null || typed.teams === 0) return {}
  const want = asksOf(typed)
  const others = divisions.filter(
    ({ id, teams }) => id !== typedId && teams > 0
  )
  if (divisions.length > SEARCHED_DIVISIONS)
    return Object.fromEntries(
      others.map(each => [
        each.id,
        Math.min(Math.round(want / each.teams), limit(each))
      ])
    )
  let tries: number[][] = [[]]
  for (const each of others) {
    const share = want / each.teams
    const rounded = new Set(
      [Math.floor(share), Math.ceil(share)].map(games =>
        Math.min(games, limit(each))
      )
    )
    tries = tries.flatMap(before =>
      [...rounded].map(games => [...before, games])
    )
  }
  const missed = (games: readonly number[]): number =>
    missedGames([want, ...games.map((each, at) => each * others[at].teams)])
  const best = tries.reduce((least, each) => {
    const by = missed(each) - missed(least)
    return by < 0 || (by === 0 && sumOf(each) < sumOf(least)) ? each : least
  })
  return Object.fromEntries(others.map(({ id }, at) => [id, best[at]]))
}

/**
 * What Auto-calculate sets, by division: an equal share for every other
 * division of the group, never more than its # Games or than a division can
 * have. A division with no teams is left out, and keeps its number.
 */
export function autoCalculate(
  divisions: readonly AskingDivision[],
  typedId: string
): Record<string, number> {
  return equalShares(divisions, typedId, interleagueLimit)
}

/** What a group's numbers come to, in words. */
export interface BalanceMessage {
  text: string
  /** Something to mend, rather than a note of who plays a game less. */
  warning: boolean
}

/** "1 game", "2 interleague games". */
const counted = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? '' : 's'}`

const capitalized = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1)

/** Why a division can't be built: more interleague games than games. */
export function overGames({
  name,
  games,
  interleague
}: Pick<AskingDivision, 'name' | 'games' | 'interleague'>): string | undefined {
  if (interleague <= games) return undefined
  return `${name}: ${counted(interleague, 'interleague game')} ${interleague === 1 ? 'is' : 'are'} more than its ${counted(games, 'game')}. Raise its # Games, or lower its # Interleague.`
}

/**
 * A group's one message: that a division asks for more interleague games than
 * games, or than the others can give, with the nearest numbers that work; or
 * how many of its teams play one less. None when every team has its number.
 */
export function balanceMessage(
  divisions: readonly AskingDivision[]
): BalanceMessage | undefined {
  for (const division of divisions) {
    const over = overGames(division)
    if (over != null) return { text: over, warning: true }
  }
  const shortfall = groupShortfall(divisions)
  if (shortfall == null) return undefined
  const { division, short, given, nearest } = shortfall
  const { name, teams, interleague } = division
  const others = divisions.filter(({ id }) => id !== division.id)
  const other = others.length === 1 ? others[0] : undefined
  const they = other?.name ?? 'the other divisions'
  const has = other == null ? 'have' : 'has'
  const asks = `${name} asks for ${counted(asksOf(division), 'interleague game')}, but ${they} ${has}`
  if (given === 0)
    return {
      warning: true,
      text: others.some(each => each.teams > 0)
        ? `${asks} none yet. Give ${other == null ? 'them' : 'it'} interleague games too.`
        : `${asks} no teams yet.`
    }
  // What the other of two would be given for this one's number to work.
  const share =
    other == null
      ? undefined
      : equalShares(divisions, division.id, () => Infinity)[other.id]
  const raised =
    other != null &&
    share != null &&
    share > other.interleague &&
    share <= interleagueLimit(other)
      ? `raise ${other.name} to ${share}`
      : undefined
  if (nearest === 0)
    return {
      warning: true,
      text: `${asks} only ${given} to give. ${capitalized(raised ?? `raise ${other?.name ?? 'the others'}`)}.`
    }
  if (short > teams) {
    const or =
      other == null
        ? ', or raise the others'
        : raised == null
          ? ''
          : `, or ${raised}`
    return {
      warning: true,
      text: `${asks} only ${given} to give. Its teams would average about ${nearest}. Set ${name} to ${nearest}${or}.`
    }
  }
  return {
    warning: 2 * short > teams,
    text: `${name}: ${short} of its ${counted(teams, 'team')} will play ${counted(interleague - 1, 'interleague game')} instead of ${interleague}.`
  }
}

/** The run as one league's divisions read it: its own times on each field. */
export function leagueInput(input: EngineInput, league: number): EngineInput {
  return {
    ...input,
    fields: input.fields.flatMap(field => {
      if (field.availabilityByLeague == null) return [field]
      const availability = field.availabilityByLeague[league]
      return availability == null ? [] : [{ ...field, availability }]
    })
  }
}

/** One division's teams playing in the run, and its fields' open time. */
interface Member {
  division: EngineDivision
  teams: string[]
  windows: DivisionWindow[]
  /** How many on-grid slots it has on each date it has any. */
  gridOn: Map<string, number>
}

/** The starts a division's games may take. */
interface Candidates extends Member {
  slots: Slot[]
  grid: Slot[]
}

/**
 * The most columns the engine's model of a run can have, counted as
 * `buildModel` (native/scheduler/Model.cpp) counts them: a column for each
 * pair of a division's teams in each of its candidate slots, and for each
 * home team and visitor of a group's divisions that ask for crossovers in
 * each of the home division's on-grid slots. What already holds the fields and
 * teams is left out, so a run with bookings builds a smaller model.
 */
export function runColumns(input: EngineInput): number {
  return totalColumns(finishSteps(columnSpecsSteps(input)))
}

/** The columns one division's own games, or one group's crossovers, can have. */
export interface ColumnSpec {
  kind: 'division' | 'group'
  id: string
  columns: number
}

export function totalColumns(specs: ColumnSpec[]): number {
  return specs.reduce((sum, { columns }) => sum + columns, 0)
}

/**
 * `runColumns`, for each division and group of the run, in steps a server can
 * answer others between. The on-grid starts are counted first, from the open
 * windows alone. They are some of a division's candidate slots and all of a
 * group's, so when they alone come to more than `limit` columns the whole
 * count does too, and theirs is the answer: a run far too large is never
 * counted slot by slot.
 */
export function* columnSpecsSteps(
  input: EngineInput,
  limit = Infinity
): Generator<void, ColumnSpec[]> {
  const active = input.teamIds == null ? null : new Set(input.teamIds)
  const members: Member[] = []
  for (const division of input.divisions) {
    const windows = yield* divisionWindowsSteps(
      leagueInput(input, division.league ?? 0),
      division
    )
    const gridOn = new Map<string, number>()
    for (const window of windows) {
      const starts = gridStarts(window, division.settings)
      gridOn.set(window.date, (gridOn.get(window.date) ?? 0) + starts)
    }
    members.push({
      division,
      teams: division.participants.filter(team => active?.has(team) ?? true),
      windows,
      gridOn
    })
  }
  const groups: ColumnSpec[] = []
  for (const group of input.groups ?? []) {
    // A division that asks for no crossover hosts none and visits no other.
    const run = members.filter(
      ({ division: { id } }) =>
        group.divisionIds.includes(id) && group.interleagueGames[id] > 0
    )
    if (run.length < 2) continue
    let columns = 0
    for (const home of run) {
      yield
      for (const away of run)
        if (away !== home) columns += home.teams.length * visits(home, away)
    }
    groups.push({ kind: 'group', id: group.id, columns })
  }
  const least = [
    ...members.map(each =>
      divisionSpec(
        each,
        [...each.gridOn.values()].reduce((sum, starts) => sum + starts, 0)
      )
    ),
    ...groups
  ]
  if (totalColumns(least) > limit) return least

  const clock = new LocalClock()
  const run: Candidates[] = []
  for (const member of members) {
    const { slots } = yield* divisionSlotsSteps(
      leagueInput(input, member.division.league ?? 0),
      member.division,
      clock,
      member.windows
    )
    run.push({ ...member, slots, grid: slots.filter(slot => slot.onGrid) })
  }
  const divisions: ColumnSpec[] = []
  for (const each of run)
    divisions.push(
      divisionSpec(each, yield* candidateCountSteps(each, run, input))
    )
  return [...divisions, ...groups]
}

/** A column for each pair of a division's teams at each of its starts. */
function divisionSpec({ division, teams }: Member, starts: number): ColumnSpec {
  return {
    kind: 'division',
    id: division.id,
    columns: ((teams.length * (teams.length - 1)) / 2) * starts
  }
}

/** How many slots are looked through between two steps. */
const SLOTS_A_STEP = 256

const at = (fieldId: string, start: number): string => `${fieldId} ${start}`

/**
 * A division's candidate slots (Model.cpp `addCandidates`): its on-grid ones,
 * and those starting right after another division's on a field both use, or
 * after any of its games when the two share a head coach.
 */
function* candidateCountSteps(
  own: Candidates,
  run: Candidates[],
  input: EngineInput
): Generator<void, number> {
  const { settings } = own.division
  const starts = new Set(own.slots.map(slot => at(slot.fieldId, slot.start)))
  const fields = new Set(own.slots.map(slot => slot.fieldId))
  const switches = new Map(
    input.fields.map(field => [field.id, field.switchMinutes])
  )
  const coachesOf = (teams: string[]): string[] =>
    teams.flatMap(team => input.headCoaches?.[team] ?? [])
  const coaches = new Set(coachesOf(own.teams))
  const chosen = new Set(own.grid.map(slot => at(slot.fieldId, slot.start)))
  const choose = (key: string): void => {
    if (starts.has(key)) chosen.add(key)
  }
  for (const other of run) {
    if (other === own) continue
    const shares = coachesOf(other.teams).some(coach => coaches.has(coach))
    for (const [index, slot] of other.grid.entries()) {
      if (index % SLOTS_A_STEP === 0) yield
      if (fields.has(slot.fieldId)) {
        const change =
          slot.size === settings.fieldSize
            ? 0
            : (switches.get(slot.fieldId) ?? 0)
        choose(
          at(
            slot.fieldId,
            slot.end + (settings.bufferMinutes + change) * MINUTE
          )
        )
      }
      if (shares) for (const field of fields) choose(at(field, slot.end))
    }
  }
  return chosen.size
}

/**
 * Every pairing of a visitor with an on-grid slot on a day its own division
 * plays (`playDaysOf`, native/scheduler/Context.cpp).
 */
function visits(home: Member, away: Member): number {
  const { startsOn, endsOn, blackouts, windows } = away.division.settings
  const closed = new Set(blackouts)
  let slots = 0
  for (const [date, starts] of home.gridOn)
    if (
      date >= startsOn &&
      date <= endsOn &&
      !closed.has(date) &&
      periodOn(windows, date) != null
    )
      slots += starts
  const visitors = away.teams.filter(
    team => !home.division.participants.includes(team)
  ).length
  return slots * visitors
}
