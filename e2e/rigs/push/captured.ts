import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'

/** One push the stack's push capture took instead of sending it on. */
export interface CapturedPush {
  at: number
  /** `web`, `fcm` or `apns`: the sender it was handed to. */
  via: string
  /** The address it was sent to: an APNs or FCM token, or a Web Push subscription's JSON. */
  to: string
  /** The device registration (`push_registrations.id`) it was for. */
  registrationId: string
  /** What the app reads from it: `chat:<conversation>` or `event:<id>`. */
  tag?: string
  /** What the app reads: the APNs body, or the JSON an FCM or Web Push message carries. */
  payload: unknown
  /**
   * The message as the server built it for its sender
   * (`e2e/faults/pushCapture.ts`): APNs's carries `pushType`, `priority` and
   * `payload`, FCM's `priority` and `data`.
   */
  message?: unknown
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

/**
 * The message the server handed its sender for `push`, as an object (empty
 * when the capture kept none). Not its `payload`, which for APNs is already
 * the body the app reads.
 */
export function pushMessage(
  push: Pick<CapturedPush, 'message'>
): Record<string, any> {
  const { message } = push
  return typeof message === 'object' && message != null
    ? (message as Record<string, any>)
    : {}
}

/**
 * The pushes among `pushes` for the device registration `registration`:
 * the capture's `registrationId` (`e2e/faults/pushCapture.ts`), as `to` is
 * the address, a token or a subscription.
 */
export function pushesTo(
  pushes: CapturedPush[],
  registration: string
): CapturedPush[] {
  return pushes.filter(push => push.registrationId === registration)
}
