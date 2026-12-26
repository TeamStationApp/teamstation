import {
  buildPracticeSteps,
  type PracticeInput,
  practiceWeekJson,
  type PracticeWeekDone
} from '../common/practiceScheduler/buildPractices'
import type { PracticeResult } from '../common/practiceScheduler/types'
import { readPracticeWeek } from '../common/practiceScheduler/wire'
import { loadAddon, type SolverAddon } from '../common/scheduler/engine'

let addon: SolverAddon | undefined

/** The Node addon's solver of one practice week. */
export function solvePracticeWeek(request: string): string {
  return (addon ??= loadAddon()).solvePracticeWeek(request)
}

/**
 * Builds the practices as a device does, through the Node addon and with no
 * time limit, in one call; `solves`, when given, gets each week's count.
 */
export function buildPractices(
  input: PracticeInput,
  solves: number[] = []
): PracticeResult {
  const steps = buildPracticeSteps(input)
  let done: PracticeWeekDone | undefined
  for (;;) {
    const step = steps.next(done)
    done = undefined
    if (step.done === true) return step.value
    if (typeof step.value !== 'object') continue
    const answer = readPracticeWeek(
      solvePracticeWeek(
        practiceWeekJson(step.value.request, { limitMs: 3_600_000 })
      )
    )
    solves.push(answer.solves)
    done = { ...answer, stopped: false }
  }
}
