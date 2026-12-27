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
import type { EngineDivision, EngineGroup, EngineInput } from './types'

/**
 * What a run with division groups can be checked for before it is built: how
 * a group's counts work out, and how large the engine's model gets.
 */

/** The most columns the engine takes in a model (`maxColumns`, Engine.h). */
export const MAX_RUN_COLUMNS = 400_000

/** How a group's crossovers add up. */
export interface GroupBalance {
  /**
   * The team that plays one crossover fewer, when the crossovers its teams
   * ask for add up to an odd number: the last of the division with the most
   * teams, of those that ask for crossovers. The engine leaves that team short
   * where the open times allow it.
   */
  odd: { divisionId: string; teamId: string } | null
  /** The divisions that need more crossovers than the others can supply. */
  short: Array<{ divisionId: string; wanted: number; available: number }>
}

/** Balances a group's crossovers over each member division's teams. */
export function groupBalance(
  group: EngineGroup,
  teams: Record<string, readonly string[]>
): GroupBalance {
  const members = group.divisionIds.map(divisionId => ({
    divisionId,
    teamIds: teams[divisionId] ?? [],
    wanted:
      (teams[divisionId] ?? []).length * group.interleagueGames[divisionId]
  }))
  const wanted = members.reduce((sum, member) => sum + member.wanted, 0)
  let odd: GroupBalance['odd'] = null
  if (wanted % 2 !== 0) {
    const largest = members
      .filter(member => member.wanted > 0)
      .reduce((most, each) =>
        each.teamIds.length > most.teamIds.length ? each : most
      )
    odd = {
      divisionId: largest.divisionId,
      teamId: largest.teamIds[largest.teamIds.length - 1]
    }
  }
  const short = members.flatMap(({ divisionId, wanted: own }) =>
    own > wanted - own
      ? [{ divisionId, wanted: own, available: wanted - own }]
      : []
  )
  return { odd, short }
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
