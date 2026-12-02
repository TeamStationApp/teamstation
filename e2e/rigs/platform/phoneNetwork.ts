import { BlockedError } from '../../core/result'

/**
 * A leased phone's link, through maestro-d's traffic shaping: its host calls
 * the shaper its config names for that phone, so nothing here knows an
 * address. A phone its host cannot shape is a bench without the capability,
 * and blocks. Every shape is cleared in a `finally` (`whileShaped`), and a
 * spec that shapes also clears before it starts, for a run an earlier one
 * left shaped.
 */

/** What the offline specs need of the attached maestro-d device. */
export interface ShapedDevice {
  setTrafficShape: (shape: Record<string, unknown>) => Promise<unknown>
  resetTrafficShape: () => Promise<unknown>
}

/** Every packet to and from the phone dropped: no network at all. */
export const DROPPED = { lossPct: 100, direction: 'both' }

/** Every packet held `ms` each way: a link that answers nothing in time. */
export function stalled(ms: number): Record<string, unknown> {
  return { latencyMs: ms, direction: 'both' }
}

/** The stall the scenarios use: well past the app's 10 s request deadline. */
export const STALL_MS = 30000

function unsupported(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return (
    code === 'UNSUPPORTED' ||
    String(error).includes('no traffic shaper is configured')
  )
}

async function shape(
  m: ShapedDevice,
  set: Record<string, unknown>
): Promise<void> {
  try {
    await m.setTrafficShape(set)
  } catch (error) {
    if (unsupported(error))
      throw new BlockedError(
        `this phone's host has no traffic shaper for it: ${String(error)}`
      )
    throw error
  }
}

/** Drops the phone's traffic. */
export async function drop(m: ShapedDevice): Promise<void> {
  await shape(m, DROPPED)
}

/** Stalls the phone's traffic, by default for `STALL_MS` each way. */
export async function stall(m: ShapedDevice, ms = STALL_MS): Promise<void> {
  await shape(m, stalled(ms))
}

/** Clears whatever shape the phone has; a phone with none is fine. */
export async function clear(m: ShapedDevice): Promise<void> {
  try {
    await m.resetTrafficShape()
  } catch (error) {
    if (unsupported(error))
      throw new BlockedError(
        `this phone's host has no traffic shaper for it: ${String(error)}`
      )
    throw error
  }
}

/**
 * Runs `action` with the phone's link cleared first and cleared again
 * whatever it does, so no run leaves the bench's phone shaped.
 */
export async function whileShaped<T>(
  m: ShapedDevice,
  action: () => Promise<T>
): Promise<T> {
  await clear(m)
  try {
    return await action()
  } finally {
    await clear(m)
  }
}
