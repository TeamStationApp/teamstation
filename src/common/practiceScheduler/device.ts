import type { PracticeResult } from '../practicePreviews'
import { buildPractices, type PracticeInput } from './buildPractices'

/** Mobile and other JavaScript runtimes place the practices on the JavaScript thread. */
export async function buildDevicePractices(
  input: PracticeInput,
  signal?: AbortSignal
): Promise<PracticeResult> {
  // Let the view paint the progress dialog and let a cancellation that is already queued run.
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  if (signal?.aborted === true) throw new Error('Practice build canceled')
  return buildPractices(input)
}
