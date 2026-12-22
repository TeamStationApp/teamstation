// The Anthropic key the model tests (`*.models.ts`) ask the real model with,
// and the tokens they spend. The key is the `anthropic` testing secret the
// end-to-end runner hands over, read only through its handover
// (`e2e/core/settings.ts`): run them as
//
//   npm run -s e2e -- exec --secret-names anthropic -- npm run test.models -- <files>
//
// Nothing else is read: no config file, no environment variable of their own.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import {
  type HandedSettings,
  hasSecret,
  loadSettings,
  readSecret
} from '../../e2e/core/settings'

/** What a model test run without the handover is told; it fails, never skips. */
export const NO_MODEL_KEY =
  "No anthropic secret in the runner's handover: run under npm run e2e -- exec --secret-names anthropic"

/** The tokens the model answers used, as the usage file holds them. */
export interface ModelUsage {
  input: number
  output: number
}

/**
 * The handed `anthropic` secret. Throws without it, so a suite run outside
 * the runner fails (an exit 0 there would read `passed`). The first call
 * also starts counting the process's model usage (`countModelUsage`).
 */
export function modelApiKey(settings: HandedSettings = loadSettings()): string {
  if (!hasSecret(settings, 'anthropic')) throw new Error(NO_MODEL_KEY)
  countModelUsage()
  return readSecret(settings, 'anthropic')
}

/** The usage file's total, zero when it is absent or unreadable. */
export function readModelUsage(file: string): ModelUsage {
  if (!existsSync(file)) return { input: 0, output: 0 }
  try {
    const read = JSON.parse(readFileSync(file, 'utf8')) as Partial<ModelUsage>
    return {
      input: typeof read.input === 'number' ? read.input : 0,
      output: typeof read.output === 'number' ? read.output : 0
    }
  } catch {
    return { input: 0, output: 0 }
  }
}

/**
 * One Anthropic answer's `usage`, its input counting the cached and
 * cache-written tokens too; null for a body with none.
 */
export function usageOf(body: unknown): ModelUsage | null {
  const usage = (body as { usage?: Record<string, unknown> } | null)?.usage
  if (usage == null || typeof usage !== 'object') return null
  const count = (name: string): number =>
    typeof usage[name] === 'number' ? usage[name] : 0
  return {
    input:
      count('input_tokens') +
      count('cache_creation_input_tokens') +
      count('cache_read_input_tokens'),
    output: count('output_tokens')
  }
}

const COUNTING = Symbol.for('teamstation.modelUsage')

/**
 * Wraps `target.fetch` once so each answer's `usage` is added to the file
 * `TS_MODEL_USAGE` names (`scripts/testModels.mjs` sets it per run). Without
 * that variable nothing is wrapped.
 */
export function countModelUsage(
  file: string | undefined = process.env.TS_MODEL_USAGE,
  target: { fetch: typeof fetch } = globalThis
): void {
  if (file == null || file === '') return
  const marked = target as unknown as Record<symbol, boolean>
  if (marked[COUNTING]) return
  marked[COUNTING] = true
  const inner = target.fetch.bind(target)
  target.fetch = async (input, init) => {
    const response = await inner(input, init)
    try {
      const used = usageOf(JSON.parse(await response.clone().text()))
      if (used != null) {
        const total = readModelUsage(file)
        writeFileSync(
          file,
          JSON.stringify({
            input: total.input + used.input,
            output: total.output + used.output
          })
        )
      }
    } catch {
      // Not JSON: nothing to count.
    }
    return response
  }
}
