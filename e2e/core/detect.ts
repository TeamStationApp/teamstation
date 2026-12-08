import { detectRow } from './detectRow'
import { appendLedger, type DetectRow } from './ledger'
import { HarnessError } from './result'
import { type RunOptions, runScenario } from './run'

export { caughtByLayer } from './detectRow'

export interface DetectOutcome {
  row: DetectRow
  exitCode: number
  runDir: string
}

/**
 * Passes only when the scenario goes red under the fault. A run that could not start,
 * a known failure, or a test that only crashed proves nothing, so none counts as
 * caught. Nor does one whose stack's forward ended for good under it
 * (`forwardEnded` answers why): its red may be the refused forward's, so no
 * ledger row is written and it fails as the harness's.
 */
export async function detectFault(
  options: RunOptions & { fault: string },
  ledger: string,
  deps: {
    run?: typeof runScenario
    forwardEnded?: () => string | undefined
  } = {}
): Promise<DetectOutcome> {
  const { result, runDir, exitCode } = await (deps.run ?? runScenario)({
    ...options,
    seat: undefined
  })
  const row = detectRow(result, {
    scenario: options.id,
    surface: options.surface,
    fault: options.fault
  })
  if (result.status === 'blocked' || result.status === 'harness-error') {
    return { row, exitCode, runDir }
  }
  const ended = deps.forwardEnded?.()
  if (ended != null) throw new HarnessError(ended)
  appendLedger(ledger, row)
  return { row, exitCode: row.caught ? 0 : 1, runDir }
}

/**
 * Whether a detect's outcome stands though its stack's forward ended under
 * it: only a fault the scenario did not catch, which no refused client
 * produced. A catch may be the forward's doing, never a detection.
 */
export const notCaught = (outcome: DetectOutcome): boolean =>
  outcome.exitCode === 1 && !outcome.row.caught
