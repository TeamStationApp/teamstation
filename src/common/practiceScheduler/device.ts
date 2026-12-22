import type { PracticeResult } from '../practicePreviews'
import type { BuildSession } from '../schedulePreviews'
import { buildPracticeSteps, type PracticeInput } from './buildPractices'

/** Mobile and other JavaScript runtimes place the practices on the JavaScript thread. */
export async function buildDevicePractices(
  input: PracticeInput,
  { signal }: BuildSession = {}
): Promise<PracticeResult> {
  const steps = buildPracticeSteps(input)
  for (;;) {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    if (signal?.aborted === true) throw new Error('Practice build canceled')
    const until = Date.now() + 8
    for (let i = 0; i < 64; i++) {
      const step = steps.next()
      if (step.done === true) return step.value
      if (Date.now() >= until) break
    }
  }
}
