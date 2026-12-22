import type { PracticeResult } from '../practicePreviews'
import type { BuildSession } from '../schedulePreviews'
import { NO_NATIVE_SCHEDULER } from '../scheduler/nativeEngine'
import { EngineFailureError } from '../scheduler/wire'
import { type PracticeInput, runPracticeBuild } from './buildPractices'

/** The part of `NativeScheduler` a practice build uses. */
export interface NativePracticeModule {
  solvePracticeWeek: (request: string) => object
}

/**
 * Practices on iOS and Android: the calendars on the JavaScript thread, in
 * short turns, and each week solved by the `NativeScheduler` TurboModule on a
 * thread of its own, which the session's abort stops. `device.native.ts`
 * passes the module; an app built without it has no solver.
 */
export async function buildNativePractices(
  native: NativePracticeModule | null,
  input: PracticeInput,
  session: BuildSession = {}
): Promise<PracticeResult> {
  if (native == null)
    throw new EngineFailureError('noSolver', NO_NATIVE_SCHEDULER.message)
  const { signal } = session
  return await runPracticeBuild(
    input,
    async request => {
      const handle = native.solvePracticeWeek(request) as {
        promise: Promise<string>
        cancel: () => void
      }
      signal?.addEventListener('abort', handle.cancel, { once: true })
      try {
        return await handle.promise
      } finally {
        signal?.removeEventListener('abort', handle.cancel)
      }
    },
    session
  )
}
