import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { DetectRow } from './ledger'
import { isWaitTimeout } from './masonPage'
import type { Shortfall } from './shortfalls'

/** A scenario's outcome. Inconclusive is never read as a pass. */
export type Status =
  | 'passed'
  | 'passed-degraded'
  | 'failed'
  | 'quarantined'
  | 'blocked'
  | 'harness-error'
  | 'needs-review'
  | 'unbaselined'

const EXIT_CODES: Record<Status, number> = {
  passed: 0,
  'passed-degraded': 0,
  failed: 1,
  quarantined: 1,
  blocked: 2,
  'harness-error': 3,
  'needs-review': 4,
  unbaselined: 4
}

export function exitCodeFor(status: Status): number {
  return EXIT_CODES[status]
}

export interface RunResult {
  scenario: string
  surface: string
  ref: string
  deviceClass: string
  status: Status
  reason?: string
  durationMs: number
  costUsd: number
  degradations: string[]
  /** What the run ran against: only fixture data can make a golden. */
  target?: { kind: string; seat?: string }
  /** Set on a fault run, whose captures can never become goldens. */
  fault?: string
  checkpoints: unknown[]
  /** What ended the scenario: a check that failed, or the test itself breaking. */
  failureKind?: 'assertion' | 'crash'
  /** Set when a picture or sound check (`VideoCheckError`) ended the scenario. */
  failureLayer?: 'video'
  /** The API's 5xx during a scenario that failed, whatever stopped it. */
  serverErrors?: unknown[]
  /** A seat's server errors no running scenario can claim, for the night's report. */
  unattributedServerErrors?: unknown[]
  /** How many times the scenario ran, when a retry was needed: a flaky pass shows. */
  attempts?: number
  /**
   * Under `runScenario`: the goldens whose screens differ or that have none,
   * by key, each with its candidate in `<runDir>/goldens-out/`.
   */
  goldens?: { differs: string[]; missing: string[] }
  /** Under `runScenario` with a fault: the fault-detection row for the ledger. */
  detect?: DetectRow
  /**
   * Under `runScenario`: the tools the scenario ran that Mason does not give
   * it, which the runner reports as its Mason shortfalls.
   */
  shortfalls?: Shortfall[]
}

export function writeResult(runDir: string, result: RunResult): string {
  mkdirSync(runDir, { recursive: true })
  const path = join(runDir, 'result.json')
  writeFileSync(path, JSON.stringify(result, null, 2) + '\n')
  return path
}

/** Thrown for a need the run cannot meet: exit 2, never a failure of the app. */
export class BlockedError extends Error {}

/** Thrown when the harness itself breaks: exit 3, never a failure of the app. */
export class HarnessError extends Error {}

/**
 * A page condition that never came: puppeteer's `waitForFunction` ("Waiting
 * failed: 20000ms exceeded") or `waitForSelector` ("Waiting for selector `…`
 * failed: …") timing out. A navigation timeout ("Navigation timeout of …")
 * is the network's, not an observation, and is left out.
 */
const PAGE_WAIT_TIMEOUT = /^Waiting (failed|for selector .* failed)/

/** Whether `error` is a page condition that never came (`PAGE_WAIT_TIMEOUT`). */
export function isPageWaitTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.name === 'TimeoutError' &&
    PAGE_WAIT_TIMEOUT.test(error.message)
  )
}

/**
 * A check that failed, as opposed to the test itself breaking: an
 * assertion, maestro-d's or Mason's refusal of a step, a checkpoint, or a
 * page condition the test waited for that never came (puppeteer's wait, or
 * `web.waitFor` whose last poll answered), which is as much an observation
 * as an assertVisible that fails. A crash under a fault goes red
 * without proving any layer saw it.
 */
export function isAssertion(error: Error): boolean {
  return (
    error.name === 'AssertionError' ||
    error.name === 'MaestroError' ||
    // Mason's refusal of a step (an element not found, an assertion step that
    // failed), as maestro-d's was; its other codes are the device or daemon.
    (error.name === 'MasonError' &&
      (error as Error & { code?: unknown }).code === 'COMMAND_FAILED') ||
    error.message.startsWith('Checkpoint "') ||
    isPageWaitTimeout(error) ||
    (isWaitTimeout(error) && error.lastError === undefined)
  )
}
