import {
  practiceWeekSteps,
  SlotHolds
} from '../practiceScheduler/practiceCandidates'
import type { PracticeInput } from '../practiceScheduler/types'
import { finishSteps } from './steps'
import type { EngineInput } from './types'

/**
 * How long a device's solver may run before it asks whether to go on, from
 * how much its build has to place. Every pass of a build draws on this one
 * limit.
 */

const LEAST_MS = 60_000
const MOST_MS = 600_000
const BASE_MS = 30_000
const PER_GAME_MS = 500
const PER_PRACTICE_MS = 250

const limitOf = (placing: number, eachMs: number): number =>
  Math.min(MOST_MS, Math.max(LEAST_MS, BASE_MS + eachMs * placing))

/**
 * The new games a build has to place: each division's games (half its teams'
 * counts, as each game is two teams') less those already fixed, and the
 * matchups it must place. A fixed exhibition game counts toward no total.
 */
export function gamesToPlace(
  input: Pick<EngineInput, 'divisions' | 'fixed' | 'required'>
): number {
  const fixed = new Map<string, number>()
  for (const game of input.fixed)
    if (!game.exhibition)
      fixed.set(game.divisionId, (fixed.get(game.divisionId) ?? 0) + 1)
  return input.divisions.reduce(
    (sum, { id, participants, settings }) =>
      sum +
      Math.max(
        0,
        Math.ceil((participants.length * settings.regularGames) / 2) -
          (fixed.get(id) ?? 0)
      ),
    input.required?.length ?? 0
  )
}

export function gameSolverLimitMs(games: number): number {
  return limitOf(games, PER_GAME_MS)
}

/**
 * The practices a build has to place: what each team wants each week its
 * division's date windows still hold, less those already scheduled.
 */
export function practicesToPlace(input: PracticeInput): number {
  // The weeks alone: with no fields and no hours, none of their times.
  const weeks = finishSteps(
    practiceWeekSteps(
      {
        ...input,
        fields: [],
        divisions: input.divisions.map(division => ({
          ...division,
          settings: {
            ...division.settings,
            blocks: division.settings.blocks.map(block => ({
              ...block,
              hours: []
            }))
          }
        }))
      },
      new SlotHolds()
    )
  )
  let practices = 0
  for (const { division, scheduled, wanted } of weeks)
    for (const team of division.teamIds)
      practices += Math.max(0, wanted - (scheduled.get(team) ?? 0))
  return practices
}

export function practiceSolverLimitMs(practices: number): number {
  return limitOf(practices, PER_PRACTICE_MS)
}
