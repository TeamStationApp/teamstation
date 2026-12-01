import { chatTag } from '../../src/common/push'
import type { PushLogRecord } from '../../src/server/push/log'
import { type ApiLogLine, ApiLogTail } from './apiLog'

/**
 * The stack's push capture: the server's own log transport
 * (`src/server/push/log.ts`), which writes every push it sends as a JSON line
 * to `push.logFile`, read back by the fault server and answered for under
 * `GET /__e2e/push?since=<ms>`. `stackConfig.ts` sets that file and leaves
 * the server no APNs or FCM keys, so a push goes nowhere else.
 *
 * Each push is kept in memory as `e2e/rigs/push/pushRun.ts` reads it: when
 * the server sent it, the service it was for, the device it was addressed
 * to, its tag, and the payload the app reads from it.
 */

/** The service each platform's push is handed to. */
const VIA: Record<PushLogRecord['platform'], string> = {
  ios: 'apns',
  android: 'fcm',
  web: 'web'
}

export interface CapturedPush {
  /** When the server sent it, in ms. */
  at: number
  /** `apns`, `fcm` or `web`. */
  via: string
  /** The APNs or FCM token, or the Web Push subscription's JSON. */
  to: string
  registrationId: string
  userId: string
  environment: PushLogRecord['environment']
  /** `chat:<conversation>` or `event:<id>`: what the app groups and clears it by. */
  tag?: string
  /** What the app reads: the APNs body, or the JSON an FCM or Web Push message carries. */
  payload: unknown
  /** The message as the server built it for its platform. */
  message: PushLogRecord['message']
}

function parsed(text: unknown): unknown {
  if (typeof text !== 'string') return text
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** A push from one line of the log transport's file, or null for a line that is not one. */
export function capturedPush(line: string): CapturedPush | null {
  let record: PushLogRecord
  try {
    record = JSON.parse(line) as PushLogRecord
  } catch {
    return null
  }
  const at = Date.parse(String(record?.at))
  const message = record?.message as PushLogRecord['message'] | undefined
  if (!Number.isFinite(at) || message == null || VIA[record.platform] == null) {
    return null
  }
  const payload =
    message.platform === 'ios'
      ? message.payload
      : message.platform === 'android'
        ? parsed(message.data?.payload)
        : parsed(message.payload)
  const app = (payload ?? {}) as Record<string, unknown>
  const aps = (app.aps ?? {}) as Record<string, unknown>
  const tag =
    typeof aps['thread-id'] === 'string'
      ? aps['thread-id']
      : typeof app.tag === 'string'
        ? app.tag
        : (app.t === 'chat' || app.t === 'read') && typeof app.c === 'string'
          ? chatTag(app.c)
          : undefined
  return {
    at,
    via: VIA[record.platform],
    to: record.address,
    registrationId: record.registrationId,
    userId: record.userId,
    environment: record.environment,
    ...(tag == null ? {} : { tag }),
    payload,
    message
  }
}

/** The log transport's file, read as it grows, each push parsed once. */
export class PushCapture {
  readonly path: string
  private readonly tail: ApiLogTail
  private readonly read = new WeakMap<ApiLogLine, CapturedPush | null>()

  constructor(path: string, options: { pollMs?: number } = {}) {
    this.path = path
    this.tail = new ApiLogTail(path, {
      pollMs: options.pollMs ?? 1000,
      keep: 20_000
    })
  }

  /**
   * The pushes the server sent at or after `since`, oldest first. A file
   * not written yet holds none: the server makes it with its first push.
   */
  since(since: number): CapturedPush[] {
    let lines: ApiLogLine[]
    try {
      lines = this.tail.since(0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const pushes: CapturedPush[] = []
    for (const line of lines) {
      if (!this.read.has(line)) this.read.set(line, capturedPush(line.text))
      const push = this.read.get(line)
      if (push != null && push.at >= since) pushes.push(push)
    }
    return pushes
  }

  close(): void {
    this.tail.close()
  }
}
