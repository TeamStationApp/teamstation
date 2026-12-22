import NativeScheduler from '../../app/scheduling/NativeScheduler'
import type { PracticeResult } from '../practicePreviews'
import type { BuildSession } from '../schedulePreviews'
import type { PracticeInput } from './buildPractices'
import { buildNativePractices } from './nativeDevice'

/** Practices on this phone, each week solved by its `NativeScheduler`. */
export async function buildDevicePractices(
  input: PracticeInput,
  session?: BuildSession
): Promise<PracticeResult> {
  return await buildNativePractices(NativeScheduler ?? null, input, session)
}
