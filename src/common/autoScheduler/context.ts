import { divisionZones } from './divisionZones'
import { Occupancy } from './feasibility'
import { divisionTeams, type Matchup } from './matchups'
import {
  dayNumber,
  divisionSlotsSteps,
  type DivisionWindow,
  firstOpenDate,
  type GamePoint,
  LocalClock,
  MINUTE,
  type Slot,
  type Supply
} from './slots'
import { finishSteps } from './steps'
import type {
  EngineDivision,
  EngineField,
  EngineInput,
  FixedGame
} from './types'

/**
 * A division's slots of one field on one date in one part of the day. Every
 * slot of a group scores the same, so the search compares groups and then
 * takes a group's earliest free slot, which keeps games packed.
 */
export interface SlotGroup {
  index: number
  slots: Slot[]
}

/** A fixed game of a division, with where it falls on its field's calendar. */
export interface FixedPoint {
  game: FixedGame
  point: GamePoint
}

/** What the engine knows of one division of the run. */
export interface DivisionContext {
  /** Its position in the run's divisions. */
  index: number
  division: EngineDivision
  /** Its participants: every active team, flagged or not. */
  teams: string[]
  clock: LocalClock
  /**
   * The zone a game on a field is read in: the field's, or, for a field not
   * in the run, the zone of the division's first selected field of its required size.
   */
  zoneOf: (fieldId: string | null) => string
  bufferMs: number
  slots: Slot[]
  groups: SlotGroup[]
  windows: DivisionWindow[]
  supply: Supply
  /** The first and last day it can still get games, on any of its fields. */
  firstDay: number
  lastDay: number
  fixed: FixedPoint[]
  weeklyGames: Array<{ teamIds: string[]; point: GamePoint }>
  /** Per slot, whether the field is free before any new game is placed. */
  fieldFree: Uint8Array
  /** TeamAvailability per team and slot, before placement. Only Free has its low bit set. */
  teamFree: Map<string, Uint8Array>
}

/** The whole run, read once from the input and shared by every search. */
export interface RunContext {
  input: EngineInput
  divisions: DivisionContext[]
  divisionById: Map<string, DivisionContext>
  fieldById: Map<string, EngineField>
  /** The teams of a partial run; null in a full run. */
  active: ReadonlySet<string> | null
  /**
   * The exact matchups to place, those of the run's divisions, when the input
   * names them; null when the engine pairs teams by need.
   */
  required: Matchup[] | null
}

function groupSlots(slots: Slot[]): SlotGroup[] {
  const groups = new Map<string, SlotGroup>()
  for (const slot of slots) {
    const key = `${slot.fieldId}|${slot.date}|${slot.timeOfDay}`
    let group = groups.get(key)
    if (group == null) {
      group = { index: groups.size, slots: [] }
      groups.set(key, group)
    }
    group.slots.push(slot)
  }
  return [...groups.values()]
}

/** Reads the input into the slots, groups and starting occupancy of the run. */
export function buildContext(input: EngineInput): RunContext {
  return finishSteps(buildContextSteps(input))
}

export function* buildContextSteps(
  input: EngineInput
): Generator<void, RunContext> {
  const fieldZones = new Map(
    input.fields.map(field => [field.id, field.availability.timezone])
  )
  const clock = new LocalClock()
  const divisions: DivisionContext[] = []
  for (const [index, division] of input.divisions.entries()) {
    const { slots, windows, supply } = yield* divisionSlotsSteps(
      input,
      division,
      clock
    )
    const zones = divisionZones(input.fields, division.settings)
    const zoneOf = (fieldId: string | null): string =>
      (fieldId == null ? undefined : fieldZones.get(fieldId)) ?? zones[0]
    divisions.push({
      index,
      division,
      teams: divisionTeams(division),
      clock,
      zoneOf,
      bufferMs: division.settings.bufferMinutes * MINUTE,
      slots,
      groups: groupSlots(slots),
      windows,
      supply,
      // The earliest of its fields' first days: today comes sooner east.
      firstDay: Math.min(
        ...zones.map(zone =>
          dayNumber(firstOpenDate(division, input.notBefore, zone))
        )
      ),
      lastDay: dayNumber(division.settings.endsOn),
      fixed: input.fixed
        .filter(game => game.divisionId === division.id)
        .map(game => ({
          game,
          point: clock.pointOf(game.start, zoneOf(game.fieldId))
        })),
      weeklyGames: (
        input.weeklyGames ??
        input.fixed.map(game => ({
          ...game,
          teamIds: [game.homeTeamId, game.awayTeamId]
        }))
      )
        .filter(game => game.divisionId === division.id)
        .map(game => ({
          teamIds: game.teamIds,
          point: clock.pointOf(game.start, zoneOf(game.fieldId))
        })),
      fieldFree: new Uint8Array(slots.length),
      teamFree: new Map()
    })
  }
  const context: RunContext = {
    input,
    divisions,
    divisionById: new Map(
      divisions.map(division => [division.division.id, division])
    ),
    fieldById: new Map(input.fields.map(field => [field.id, field])),
    active: input.teamIds == null ? null : new Set(input.teamIds),
    required:
      input.required?.filter(matchup =>
        divisions.some(division => division.division.id === matchup.divisionId)
      ) ?? null
  }
  const occupancy = new Occupancy(context)
  for (const division of divisions) {
    for (const [i, slot] of division.slots.entries()) {
      if (i % 128 === 0) yield
      division.fieldFree[i] = occupancy.fieldFits(division, slot) ? 1 : 0
    }
    // A required matchup may name a team outside the division's lists.
    const teams = new Set(division.teams)
    for (const matchup of context.required ?? [])
      if (matchup.divisionId === division.division.id) {
        teams.add(matchup.homeTeamId)
        teams.add(matchup.awayTeamId)
      }
    for (const team of teams) {
      const free = new Uint8Array(division.slots.length)
      for (const [i, slot] of division.slots.entries()) {
        if (i % 128 === 0) yield
        free[i] = occupancy.teamAvailability(division, team, slot)
      }
      division.teamFree.set(team, free)
    }
  }
  return context
}

/** How many slots a game between the two teams could take at the start. */
export function openSlots(
  division: DivisionContext,
  homeTeamId: string,
  awayTeamId: string
): number {
  const home = division.teamFree.get(homeTeamId)
  const away = division.teamFree.get(awayTeamId)
  if (home == null || away == null) return 0
  let count = 0
  for (let i = 0; i < division.slots.length; i++)
    count += division.fieldFree[i] & home[i] & away[i]
  return count
}
