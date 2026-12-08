import { BlockedError } from '../../core/result'

/**
 * A leased phone's link, through Mason 2.0's per-device traffic shaping: the
 * attached device's `setTrafficShape` and `resetTrafficShape` commands, whose
 * calls the Mason master holds for that phone, so nothing here knows an
 * address or a shaper. A phone Mason cannot shape blocks the run with a
 * reason starting `mason-gap:network-shaping`. Every shape is cleared in a
 * `finally` (`whileShaped`), which also clears before it starts, for a run an
 * earlier one left shaped.
 */

/** Mason's traffic-shaping command body. */
export interface TrafficShape {
  mbit?: number
  lossPct?: number
  latencyMs?: number
  jitterMs?: number
  direction?: 'upload' | 'download' | 'both'
}

/** The slice of the attached Mason device the helper uses. */
export interface ShapedDevice {
  setTrafficShape: (shape: TrafficShape) => Promise<unknown>
  resetTrafficShape: () => Promise<unknown>
}

/** Every packet to and from the phone dropped: no network at all. */
export const DROPPED: TrafficShape = { lossPct: 100, direction: 'both' }

/** Every packet held `ms` each way: a link that answers nothing in time. */
export function stalled(ms: number): TrafficShape {
  return { latencyMs: ms, direction: 'both' }
}

/** The stall the scenarios use: well past the app's 10 s request deadline. */
export const STALL_MS = 30000

/** The reason's prefix for a phone Mason cannot shape. */
export const SHAPING_GAP = 'mason-gap:network-shaping'

function unsupported(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return (
    code === 'UNSUPPORTED' ||
    String(error).includes('no traffic shaper is configured')
  )
}

/** Runs one Mason shaping command, turning "cannot shape" into a block. */
async function command(send: () => Promise<unknown>): Promise<void> {
  try {
    await send()
  } catch (error) {
    if (unsupported(error))
      throw new BlockedError(
        `${SHAPING_GAP}: Mason has no traffic shaping for this phone (${String(error)})`
      )
    throw error
  }
}

/** Sets any shape on the phone's link. */
export async function shapeLink(
  m: ShapedDevice,
  shape: TrafficShape
): Promise<void> {
  await command(async () => await m.setTrafficShape(shape))
}

/** Drops the phone's traffic. */
export async function drop(m: ShapedDevice): Promise<void> {
  await shapeLink(m, DROPPED)
}

/** Stalls the phone's traffic, by default for `STALL_MS` each way. */
export async function stall(m: ShapedDevice, ms = STALL_MS): Promise<void> {
  await shapeLink(m, stalled(ms))
}

/** Clears whatever shape the phone has; a phone with none is fine. */
export async function clear(m: ShapedDevice): Promise<void> {
  await command(async () => await m.resetTrafficShape())
}

/**
 * Runs `action` with the phone's link cleared first and cleared again
 * whatever it does, so no run leaves the bench's phone shaped. When the
 * action threw, a failure of that last clear does not hide the action's
 * error (Mason also resets the shape when the session ends).
 */
export async function whileShaped<T>(
  m: ShapedDevice,
  action: () => Promise<T>
): Promise<T> {
  await clear(m)
  let result: T
  try {
    result = await action()
  } catch (error) {
    await clear(m).catch(() => {})
    throw error
  }
  await clear(m)
  return result
}
