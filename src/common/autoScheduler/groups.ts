import { divisionSlots, LocalClock, MINUTE, type Slot } from './slots'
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
   * The team that plays one crossover fewer, when the group's teams times
   * their crossovers is odd: the last of the division with the most teams.
   * The engine leaves that team short where the open times allow it.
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
    teamIds: teams[divisionId] ?? []
  }))
  const count = members.reduce((sum, { teamIds }) => sum + teamIds.length, 0)
  const wanted = count * group.interleagueGames
  let odd: GroupBalance['odd'] = null
  if (wanted % 2 !== 0) {
    const largest = members.reduce((most, each) =>
      each.teamIds.length > most.teamIds.length ? each : most
    )
    odd = {
      divisionId: largest.divisionId,
      teamId: largest.teamIds[largest.teamIds.length - 1]
    }
  }
  const short = members.flatMap(({ divisionId, teamIds }) => {
    const own = teamIds.length * group.interleagueGames
    return own > wanted - own
      ? [{ divisionId, wanted: own, available: wanted - own }]
      : []
  })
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

/** One division's teams playing in the run, and the starts its games may take. */
interface Candidates {
  division: EngineDivision
  teams: string[]
  slots: Slot[]
  grid: Slot[]
}

/**
 * The most columns the engine's model of a run can have, counted as
 * `buildModel` (native/scheduler/Model.cpp) counts them: a column for each
 * pair of a division's teams in each of its candidate slots, and for each
 * home team and visitor of a group in each of the home division's on-grid
 * slots. What already holds the fields and teams is left out, so a run with
 * bookings builds a smaller model.
 */
export function runColumns(input: EngineInput): number {
  return columnSpecs(input).reduce((sum, { columns }) => sum + columns, 0)
}

/** The columns one division's own games, or one group's crossovers, can have. */
export interface ColumnSpec {
  kind: 'division' | 'group'
  id: string
  columns: number
}

/** `runColumns`, for each division and group of the run. */
export function columnSpecs(input: EngineInput): ColumnSpec[] {
  const clock = new LocalClock()
  const active = input.teamIds == null ? null : new Set(input.teamIds)
  const run = input.divisions.map((division): Candidates => {
    const { slots } = divisionSlots(
      leagueInput(input, division.league ?? 0),
      division,
      clock
    )
    return {
      division,
      teams: division.participants.filter(team => active?.has(team) ?? true),
      slots,
      grid: slots.filter(slot => slot.onGrid)
    }
  })
  const specs = run.map((each): ColumnSpec => ({
    kind: 'division',
    id: each.division.id,
    columns:
      ((each.teams.length * (each.teams.length - 1)) / 2) *
      candidateCount(each, run, input)
  }))
  for (const group of input.groups ?? []) {
    if (group.interleagueGames === 0) continue
    let columns = 0
    const members = run.filter(each =>
      group.divisionIds.includes(each.division.id)
    )
    for (const home of members)
      for (const away of members)
        if (away !== home) columns += home.teams.length * visits(home, away)
    specs.push({ kind: 'group', id: group.id, columns })
  }
  return specs
}

const at = (fieldId: string, start: number): string => `${fieldId} ${start}`

/**
 * A division's candidate slots (Model.cpp `addCandidates`): its on-grid ones,
 * and those starting right after another division's on a field both use, or
 * after any of its games when the two share a head coach.
 */
function candidateCount(
  own: Candidates,
  run: Candidates[],
  input: EngineInput
): number {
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
    for (const slot of other.grid) {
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

/** Every pairing of a visitor with an on-grid slot on a day its own division plays. */
function visits(home: Candidates, away: Candidates): number {
  const { startsOn, endsOn, blackouts } = away.division.settings
  const closed = new Set(blackouts)
  const days = home.grid.filter(
    ({ date }) => date >= startsOn && date <= endsOn && !closed.has(date)
  ).length
  const visitors = away.teams.filter(
    team => !home.division.participants.includes(team)
  ).length
  return days * visitors
}
