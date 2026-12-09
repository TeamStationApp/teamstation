import { BlockedError } from '../../../core/result'
import type { SoakSampler } from '../soakRun'
import type { MemorySample } from './sample'

/**
 * Memory on a leased phone, tablet or TV, through Mason: the attached
 * device samples the app's memory (`startSampler`/`stopSampler`, kind
 * `memory`, bytes) beside the run, and hands the samples in when it stops.
 * A device Mason cannot sample is Blocked `mason-gap:memory-profiling`, so
 * that device's memory verdict is blocked, never passed.
 */

/** The reason's prefix for a device whose memory Mason does not sample. */
export const MEMORY_GAP = 'mason-gap:memory-profiling'

/** How often the device samples, in milliseconds. */
export const MEMORY_INTERVAL_MS = 10_000

/** The slice of the attached Mason device the sampler uses. */
export interface MemoryDevice {
  startSampler: (options: {
    kind: 'memory'
    appId: string
    intervalMs: number
  }) => Promise<unknown>
  stopSampler: (options: { kind: 'memory' }) => Promise<unknown>
}

interface SamplerAnswer {
  samples?: Array<{ atMs?: unknown; value?: unknown }>
}

function unsupported(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'UNSUPPORTED' || /\bUNSUPPORTED\b/.test(String(error))
}

/** Runs one sampler command, turning "cannot sample" into a block. */
async function command<T>(role: string, send: () => Promise<T>): Promise<T> {
  try {
    return await send()
  } catch (error) {
    if (unsupported(error)) {
      throw new BlockedError(
        `${MEMORY_GAP}: Mason cannot sample ${role}'s memory (${String(error)})`
      )
    }
    throw error
  }
}

/** A sampler's answer as samples, each `atMs` after `startMs`; a reading that is not a number is left out. */
export function memorySamples(
  answer: unknown,
  options: { role: string; appId: string; startMs: number }
): MemorySample[] {
  const body = ((answer as { data?: unknown } | null)?.data ??
    answer) as SamplerAnswer | null
  const out: MemorySample[] = []
  for (const sample of body?.samples ?? []) {
    if (typeof sample.atMs !== 'number' || typeof sample.value !== 'number')
      continue
    out.push({
      device: options.role,
      process: options.appId,
      atMs: options.startMs + sample.atMs,
      bytes: sample.value
    })
  }
  return out
}

export function masonMemorySampler(
  role: string,
  device: MemoryDevice,
  appId: string,
  now: () => number = Date.now
): SoakSampler {
  let startMs: number | undefined
  return {
    name: `${role}-memory`,
    start: async () => {
      await command(role, async () => {
        await device.startSampler({
          kind: 'memory',
          appId,
          intervalMs: MEMORY_INTERVAL_MS
        })
      })
      startMs = now()
    },
    stop: async () => {
      // A sampler that never started has nothing to hand in.
      if (startMs == null) return []
      const from = startMs
      startMs = undefined
      const answer = await command(
        role,
        async () => await device.stopSampler({ kind: 'memory' })
      )
      return memorySamples(answer, { role, appId, startMs: from })
    }
  }
}
