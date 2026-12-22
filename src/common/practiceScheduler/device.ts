import type { PracticeResult } from '../practicePreviews'
import type { BuildSession } from '../schedulePreviews'
import { loadAddon, type SolverAddon } from '../scheduler/engine'
import { type PracticeInput, runPracticeBuild } from './buildPractices'

let loaded: SolverAddon | undefined

/**
 * Practices in Node, for tests and scripts: each week solved by the addon, on
 * this thread. A phone has `device.native.ts`, the browser `device.web.ts`.
 */
export async function buildDevicePractices(
  input: PracticeInput,
  session?: BuildSession
): Promise<PracticeResult> {
  const addon = (loaded ??= loadAddon())
  return await runPracticeBuild(
    input,
    request => addon.solvePracticeWeek(request),
    session
  )
}
