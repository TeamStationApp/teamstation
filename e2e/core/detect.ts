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
 * caught. Nor does a red while its stack's forward dropped under it, ended
 * for good or restarted (`forwardDropped` answers why): the red may be the
 * refused forward's, so no ledger row is written and it fails as the
 * harness's, to be run again. A miss (the scenario stayed green under the
 * fault) stands though the forward dropped: no refused client made it, so
 * it is ledgered and exits 1.
 */
export async function detectFault(
  options: RunOptions & { fault: string },
  ledger: string,
  deps: {
    run?: typeof runScenario
    forwardDropped?: () => string | undefined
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
  const dropped = deps.forwardDropped?.()
  if (dropped != null && row.caught) throw new HarnessError(dropped)
  appendLedger(ledger, row)
  return { row, exitCode: row.caught ? 0 : 1, runDir }
}

/**
 * Whether a detect's outcome stands though its stack's forward dropped or
 * ended under it: only a fault the scenario did not catch, which no refused client
 * produced. A catch may be the forward's doing, never a detection.
 */
export const notCaught = (outcome: DetectOutcome): boolean =>
  outcome.exitCode === 1 && !outcome.row.caught
