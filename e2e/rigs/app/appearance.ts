import assert from 'node:assert/strict'

import { masonCommand } from '../../core/masonGap'
import { BlockedError } from '../../core/result'

export type Scheme = 'dark' | 'light'

/** The Mason commands that read or set a phone's own appearance and text size. */
export interface AppearancePhone {
  assertDarkMode: () => Promise<unknown>
  assertLightMode: () => Promise<unknown>
  setDeviceEmulation: (emulation: {
    mediaFeatures: Record<string, string>
  }) => Promise<unknown>
  resetDeviceEmulation: () => Promise<unknown>
}

const COMMANDS = [
  'assertDarkMode',
  'assertLightMode',
  'setDeviceEmulation',
  'resetDeviceEmulation',
  'setTextSize',
  'resetTextSize'
]

/** Runs `send`, Blocked when Mason cannot read or set this on the phone. */
export async function appearanceCommand<T>(
  send: () => Promise<T> | T
): Promise<T> {
  return await masonCommand('device-appearance', { commands: COMMANDS }, send)
}

/** Mason's read of the phone's appearance given up on, which its set does too. */
const TIMED_OUT = /devicectl device info appearance .*timed out after 20s/

const timedOut = (error: unknown): boolean =>
  TIMED_OUT.test(error instanceof Error ? error.message : String(error))

/**
 * The commands sent once more: a second read or set of the same value changes
 * nothing. A reset only writes, so it never fails on that read.
 */
const SENT_AGAIN = ['assertDarkMode', 'assertLightMode', 'setDeviceEmulation']

/**
 * `phone`, whose appearance commands are sent once more when Mason's read of
 * the appearance timed out, and on no other error. Each retry is given to
 * `degrade` (`ctx.degrade`), so the run's result says so.
 */
export function onceMoreOnTimeout<P extends object>(
  phone: P,
  degrade: (reason: string) => void
): P {
  return new Proxy(phone, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name, target)
      if (typeof value !== 'function') return value
      const send = value.bind(target)
      if (!SENT_AGAIN.includes(String(name))) return send
      return async (...args: unknown[]) => {
        try {
          return await send(...args)
        } catch (error) {
          if (!timedOut(error)) throw error
          const reason = `Mason timed out reading the phone's appearance; ${String(name)} was sent once more`
          console.error(`phone appearance: ${reason}`)
          degrade(reason)
          return await send(...args)
        }
      }
    }
  })
}

/**
 * Prints what the phone read `before` it was changed, once `set`, and
 * `after` it was put back, so a run's output shows the phone was restored.
 */
export function noteReading(
  what: 'scheme' | 'text size',
  when: 'before' | 'set' | 'after',
  value: string
): void {
  console.error(`phone appearance: ${what} ${when}: ${value}`)
}

/**
 * The phone's own appearance, read from the device: `getDeviceEmulation`
 * answers only what this session set. A phone that says neither throws, and
 * so does one Mason timed out on, which says nothing of what it shows.
 */
export async function readScheme(
  phone: Pick<AppearancePhone, 'assertDarkMode' | 'assertLightMode'>
): Promise<Scheme> {
  const dark = await appearanceCommand(
    async () => await phone.assertDarkMode()
  ).then(
    () => true,
    (error: unknown) => {
      if (error instanceof BlockedError || timedOut(error)) throw error
      return false
    }
  )
  if (dark) return 'dark'
  await appearanceCommand(async () => await phone.assertLightMode())
  return 'light'
}

/** Mason cannot set this on the phone, which is as it was. */
export class SetRefused extends BlockedError {}

/** An appearance command that sets something: a refusal is a `SetRefused`. */
export async function setCommand<T>(run: () => Promise<T>): Promise<T> {
  return await appearanceCommand(run).catch((error: unknown) => {
    throw error instanceof BlockedError
      ? new SetRefused(error.message, { cause: error })
      : error
  })
}

/**
 * Sets the phone's own settings through Mason, which puts back what the
 * phone had on `putBack` and at the end of the session.
 */
export async function emulate(
  phone: Pick<AppearancePhone, 'setDeviceEmulation'>,
  mediaFeatures: Record<string, string>
): Promise<void> {
  await setCommand(
    async () => await phone.setDeviceEmulation({ mediaFeatures })
  )
}

/** Puts back everything `emulate` changed. */
export async function putBack(
  phone: Pick<AppearancePhone, 'resetDeviceEmulation'>
): Promise<void> {
  await appearanceCommand(async () => await phone.resetDeviceEmulation())
}

/**
 * Puts the phone back, and fails unless it reads `before` again. Mason reads
 * and sets only light or dark: a phone on Automatic is left fixed at the one
 * it showed, so set it to a fixed appearance before a run.
 */
export async function putSchemeBack(
  phone: AppearancePhone,
  before: Scheme
): Promise<Scheme> {
  await putBack(phone)
  const after = await readScheme(phone)
  noteReading('scheme', 'after', after)
  assert.equal(after, before, 'the phone is back in the appearance it had')
  return after
}

/** How a failed restore is told, and what it means for the run. */
interface RestoreWords {
  /** What failed, in the output's words. */
  failed?: string
  /** The error's text, where the output must not show it as it is. */
  text?: (error: unknown) => string
  /** False when it leaves no setting changed, so a Blocked run stays so. */
  leavesChange?: boolean
}

/** Bringing the app back once its phone's settings are: a failure changes none. */
export const APP_BACK: RestoreWords = {
  failed: 'the app was not brought back',
  leavesChange: false
}

/** Adds `restoring` to `error` as its cause, or at the end of its chain of causes. */
function addCause(error: unknown, restoring: unknown): void {
  const seen = new Set<unknown>()
  let last = error
  while (
    last instanceof Error &&
    last.cause instanceof Error &&
    last !== restoring &&
    !seen.has(last)
  ) {
    seen.add(last)
    last = last.cause
  }
  if (!(last instanceof Error) || last === restoring) return
  last.cause =
    last.cause == null
      ? restoring
      : new AggregateError(
          [last.cause, restoring],
          'an earlier cause, and the restore'
        )
}

/** A refusal the harness, or the chat fixture, ends a run Blocked for. */
const isBlocked = (error: unknown): boolean =>
  error instanceof BlockedError ||
  (error instanceof Error && error.name === 'Chat2Blocked')

/**
 * The error a run ends with when its restore failed, after `work` failed or
 * passed. The run's own error stands, with the restore's among its causes and
 * in the output, since a result shows no cause. A phone left changed is never
 * Blocked, which reads as harmless: only one that refused to be set at all,
 * and then refused the reset, is.
 */
export function restoreFailed(
  work: { error: unknown } | undefined,
  restoring: unknown,
  {
    failed = 'the phone was not put back',
    text = String,
    leavesChange = true
  }: RestoreWords = {}
): unknown {
  const told = `${failed}: ${text(restoring)}`
  if (work == null)
    return leavesChange && isBlocked(restoring)
      ? new Error(told, { cause: restoring })
      : restoring
  console.error(told)
  addCause(work.error, restoring)
  const unchanged = work.error instanceof SetRefused && isBlocked(restoring)
  return leavesChange && isBlocked(work.error) && !unchanged
    ? new Error(`${told}; the run was Blocked: ${text(work.error)}`, {
        cause: work.error
      })
    : work.error
}

/** Runs `work`, then `restore` however the work went; `restoreFailed` says how both failing ends. */
export async function withRestore(
  work: () => Promise<void>,
  restore: () => Promise<void>,
  words?: RestoreWords
): Promise<void> {
  let failure: { error: unknown } | undefined
  try {
    await work()
  } catch (error) {
    failure = { error }
  }
  try {
    await restore()
  } catch (error) {
    throw restoreFailed(failure, error, words)
  }
  if (failure != null) throw failure.error
}
