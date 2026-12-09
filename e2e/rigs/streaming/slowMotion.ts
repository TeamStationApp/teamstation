import { BlockedError } from '../../core/result'

/**
 * The slow-motion scenario's gestures and capture
 * (`e2e/tests/streaming/targeted/slow-motion.e2e.ts`): a hold on the
 * player for a duration, then, in some trials, a tap at once after the lift,
 * on a phone leased through Mason, filmed by Mason's screen stream fast
 * enough to see the first frame after the lift.
 */

/** The screen stream's rate: a frame every 17 ms, so a lift's first frame is seen. */
export const SLOW_MOTION_FPS = 60

/** The reason's prefix for an iPhone Mason cannot hold and then tap in one go. */
export const HOLD_TAP_GAP = 'mason-gap:atomic-hold-tap'

export interface Point {
  x: number
  y: number
}

/** One hold and, when given, the tap right after its lift. */
export interface HoldTrial {
  hold: Point
  durationMs: number
  tap: Point | null
}

/** What a batch of steps answers. */
export interface GestureResult {
  passed?: number
  failed?: number
  skipped?: number
  results?: Array<{ type: string; durationMs: number }>
}

/** The slice of the attached Mason device the gestures use. */
export interface GestureDevice {
  run: (steps: Array<Record<string, unknown>>) => Promise<GestureResult>
}

/** A tap that waits for nothing, so it lands at once. */
function tapAt(point: Point): Record<string, unknown> {
  return {
    tapOnPoint: {
      ...point,
      waitToSettleTimeoutMs: 0,
      retryTapIfNoChange: false
    }
  }
}

/**
 * The steps for one trial. iOS: Mason's atomic hold-and-tap, one command
 * that puts the finger down, holds, lifts and taps with no settle between
 * (A9). Android: a stationary swipe, whose endpoints coincide so the finger
 * stays in the same zone for the whole duration, a thirty-second hold
 * included, then the tap.
 */
export function holdSteps(
  platform: 'ios' | 'android',
  trial: HoldTrial
): Array<Record<string, unknown>> {
  if (platform === 'ios') {
    return [
      {
        holdAndTap: {
          ...trial.hold,
          duration: trial.durationMs,
          tap: trial.tap
        }
      }
    ]
  }
  return [
    {
      swipe: {
        startX: trial.hold.x,
        startY: trial.hold.y,
        endX: trial.hold.x,
        endY: trial.hold.y,
        duration: trial.durationMs,
        waitToSettleTimeoutMs: 0
      }
    },
    ...(trial.tap == null ? [] : [tapAt(trial.tap)])
  ]
}

/** Whether `error` says Mason has no such command, not that this one failed. */
function unsupported(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return (
    code === 'UNSUPPORTED' ||
    /UNSUPPORTED|unknown (command|step)|not supported|no such command/i.test(
      String(error instanceof Error ? error.message : error)
    )
  )
}

/**
 * Performs one trial's gestures on the leased phone and checks Mason did
 * every one. On iOS a device without the atomic hold-and-tap is Blocked
 * `mason-gap:atomic-hold-tap`: a hold and a tap sent as two commands settle
 * between them, which is the delay the trial measures.
 */
export async function holdThenTap(
  device: GestureDevice,
  platform: 'ios' | 'android',
  trial: HoldTrial
): Promise<GestureResult> {
  let result: GestureResult
  try {
    result = await device.run(holdSteps(platform, trial))
  } catch (error) {
    if (platform === 'ios' && unsupported(error)) {
      throw new BlockedError(
        `${HOLD_TAP_GAP}: Mason cannot hold and then tap on the iPhone in one command (${String(error)})`
      )
    }
    throw error
  }
  const expected = platform === 'ios' || trial.tap == null ? 1 : 2
  if ((result.failed ?? 0) !== 0) throw new Error('a gesture step failed')
  if ((result.skipped ?? 0) !== 0) throw new Error('Mason skipped a gesture')
  if (result.passed !== expected) {
    throw new Error(
      `Mason did ${String(result.passed)} of the ${expected} gesture steps`
    )
  }
  return result
}
