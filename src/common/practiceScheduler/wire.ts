import { type EngineFailure, EngineFailureError } from '../scheduler/wire'

/**
 * One week of a practice build as the C++ model solves it
 * (native/scheduler/PracticeModel.h): the slots its teams may take, with every
 * calendar already applied (`buildPractices.ts`), and which it chose. The
 * web's worker, the phones' `NativeScheduler` and the tests' Node addon all
 * take the request as JSON and answer JSON.
 */

/**
 * A slot: its field, its start and end instants, how many more teams it
 * takes, 1 when a published practice of its division already holds it, 1 when
 * it is over another league's booking, and its priority level (0 the highest;
 * -1 for a number that competes with none).
 */
export type WireSlot = [
  field: number,
  start: number,
  end: number,
  room: number,
  joined: 0 | 1,
  soft: 0 | 1,
  level: number
]

/**
 * What a team still wants in one part of the week, and each slot it may take,
 * in the week's order; the lists beside `slots` are as long as it.
 */
export interface WireDemand {
  team: number
  /** -1 for a team whose head coach holds nothing apart. */
  coach: number
  wanted: number
  slots: number[]
  /** The local day each slot takes, once for each zone of its divisions. */
  days: number[][]
  /** How far each slot is from the team's preferred times: 0 is in them. */
  preference: number[]
  /** What each slot costs the team's usual one, or its rotation. */
  habit: number[]
}

export interface PracticeWeekRequest {
  slots: WireSlot[]
  /** In the week's turn: of two teams that tie, the earlier is placed. */
  demands: WireDemand[]
  levels: number
  limitMs: number
  /** Where a week stopped at its limit carries on, from its last answer. */
  stage?: number
  start?: number[][]
}

export interface PracticeWeekAnswer {
  /** For each demand, the indexes in its `slots` of those it takes. */
  chosen: number[][]
  /** The first stage not settled. */
  stage: number
  /** Stopped at its time limit with the best it had. */
  limited: boolean
  /**
   * How many models it solved: at most ten, one for each stage. A week
   * carried on past its limit solves the stage it stopped in again.
   */
  solves: number
}

/** A week's answer; a failure is thrown as an `EngineFailureError`. */
export function readPracticeWeek(text: string): PracticeWeekAnswer {
  const answer = JSON.parse(text) as
    | ({ kind: 'practices' } & PracticeWeekAnswer)
    | { kind: 'failure'; failure: EngineFailure; message: string }
  if (answer.kind === 'failure')
    throw new EngineFailureError(answer.failure, answer.message)
  const { chosen, stage, limited, solves } = answer
  return { chosen, stage, limited, solves }
}
