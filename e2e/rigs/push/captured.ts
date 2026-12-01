import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'

/** One push the stack's push capture took instead of sending it on. */
export interface CapturedPush {
  at: number
  /** `web`, `fcm` or `apns`: the sender it was handed to. */
  via: string
  /** The device registration (`push_registrations.id`) it was addressed to. */
  to: string
  /** What the app reads from it: `chat:<conversation>` or `event:<id>`. */
  tag?: string
  payload: unknown
}

/**
 * The pushes the stack's `push-capture` service took since `since`, in the
 * order it took them. A spec declares `push-capture`, so a stack without it
 * never reaches here; one without control routes blocks the scenario.
 */
export async function capturedPushes(
  ctx: Pick<HarnessContext, 'stack'>,
  since: number
): Promise<CapturedPush[]> {
  const control = ctx.stack.control
  if (control == null) {
    throw new BlockedError('this stack has no control routes for push-capture')
  }
  const reply = (await control.push(since)) as { pushes?: CapturedPush[] }
  return reply.pushes ?? []
}

/**
 * What a captured push tells the device, as an object: a web push's payload
 * is the JSON text its service worker reads, and an FCM or APNs message
 * carries it as `payload` (or as `data`, FCM's own field).
 */
export function pushBody(
  push: Pick<CapturedPush, 'payload'>
): Record<string, any> {
  const read = (value: unknown): Record<string, any> | undefined => {
    if (typeof value === 'string') {
      try {
        const parsed: unknown = JSON.parse(value)
        return typeof parsed === 'object' && parsed != null
          ? (parsed as Record<string, any>)
          : undefined
      } catch (error) {
        if (error instanceof SyntaxError) return undefined
        throw error
      }
    }
    if (typeof value !== 'object' || value == null) return undefined
    const object = value as Record<string, unknown>
    if (typeof object.t === 'string') return object as Record<string, any>
    return read(object.payload) ?? read(object.data)
  }
  return read(push.payload) ?? {}
}

/** The pushes among `pushes` addressed to the registration `to`. */
export function pushesTo(pushes: CapturedPush[], to: string): CapturedPush[] {
  return pushes.filter(push => push.to === to)
}
