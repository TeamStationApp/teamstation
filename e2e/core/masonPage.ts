import { randomUUID } from 'node:crypto'

import type { MaestroDevice } from './maestro'

/**
 * A page reader built only on a Mason device's `evalBrowserScript`, so it
 * works on any Mason browser: a mesh browser with no puppeteer page as well
 * as a local daemon's Chromium. It reads; it never acts on the UI, which is
 * the Mason steps' job.
 */
export interface MasonPage {
  /**
   * Runs `fn` in the page with `args` and answers what it answered.
   * `fn` is a function or arrow expression that closes over nothing and
   * takes and answers JSON values, as with puppeteer's `page.evaluate`.
   * As there, `fn` may instead be a string, an expression the page evaluates
   * and whose value it answers: it is sent as `() => (<expression>)`.
   */
  evaluate: {
    (expression: string): Promise<unknown>
    <A extends unknown[], R>(
      fn: (...args: A) => R,
      ...args: A
    ): Promise<Awaited<R>>
  }
  /**
   * Evaluates `predicate` with `args` until it answers a truthy value, and
   * answers that value. An evaluation that throws, as one may while the page
   * navigates, counts as not yet. Running out throws a `WaitTimeout`.
   */
  waitFor: <A extends unknown[], R>(
    predicate: (...args: A) => R,
    options?: { timeout?: number; pollMs?: number },
    ...args: A
  ) => Promise<Awaited<R>>
  /** The page's address (`location.href`). */
  url: () => Promise<string>
  /** Reloads the page, even at an address with a fragment, and waits until the new document is complete. */
  reload: () => Promise<void>
}

/** A device that runs a script in its page: a Mason browser's `m`. */
export interface ScriptDevice {
  evalBrowserScript: (step: {
    script: string
    timeout?: number
  }) => Promise<unknown>
}

export interface MasonPageDeps {
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** `evaluate`'s bound, in ms (EVALUATE_TIMEOUT_MS). */
  evaluateTimeoutMs?: number
  /** The least one `waitFor` poll gets, in ms (POLL_FLOOR_MS). */
  pollFloorMs?: number
}

const WAIT_TIMEOUT_MS = 30000
const WAIT_POLL_MS = 250
// How long one evaluation may take before web gives up on it: `evaluate`'s bound, and the least a `waitFor` poll gets, so a poll started near the deadline still has time for Mason's round trip.
export const EVALUATE_TIMEOUT_MS = 60000
const POLL_FLOOR_MS = 5000

/** An evaluation the page did not answer within its bound. */
class Unanswered extends Error {}

/**
 * A `waitFor` that ran out. With no `lastError` its last poll answered: the
 * page worked and the condition stayed false, which is a check that failed.
 * With one, that poll threw, or the page never answered it: the test breaking.
 */
export class WaitTimeout extends Error {
  readonly lastError: unknown

  constructor(message: string, lastError?: unknown) {
    super(message)
    this.lastError = lastError
  }
}

/** Whether `error` is a `waitFor` that ran out. */
export function isWaitTimeout(error: unknown): error is WaitTimeout {
  return error instanceof WaitTimeout
}

/**
 * What `read` answers, given `bound` as Mason's own step timeout, so a script
 * the page never answers does not hold the device; raced here as well, so the
 * caller hears of it: an `Unanswered` naming `helper`.
 */
export async function answeredWithin<T>(
  helper: string,
  bound: number,
  read: (timeout: number) => Promise<T>
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      read(bound),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new Unanswered(
              `${helper}: the page did not answer within ${bound} ms`
            )
          )
        }, bound)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** What JavaScript's `if` takes for true, of a JSON value. */
function truthy(value: unknown): boolean {
  return !(
    value == null ||
    value === false ||
    value === 0 ||
    value === '' ||
    (typeof value === 'number' && Number.isNaN(value))
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Specs load through sucrase, which turns `?.` and `??` into helper calls
 * (`_optionalChain`, `_nullishCoalesce`) the page does not have: a function
 * sent to the page must not use them.
 */
function helperHint(error: unknown): string {
  return /\b_(async)?(optionalChain|nullishCoalesce)\w* is not defined/i.test(
    messageOf(error)
  )
    ? ' (the function passed to web uses ?. or ??, which the spec transform turns into helpers the page lacks: write it without them)'
    : ''
}

/**
 * The source `evaluate` sends for `fn`: a function's own, or an expression as
 * a function answering it, the expression on lines of its own so a trailing
 * `//` comment cannot swallow the closing paren.
 */
function sourceOf(fn: string | ((...args: any[]) => unknown)): string {
  return typeof fn === 'string' ? `() => (\n${fn}\n)` : fn.toString()
}

/** The script `evaluate` sends: `fn`'s source called with the JSON arguments. */
export function evaluateScript(source: string, args: unknown[]): string {
  // A bundler's keep-names transform wraps names in `__name(…)` inside a function's source; the page has no such helper.
  return (
    'const __name = (target) => target;\n' +
    `return JSON.stringify({ value: await (${source})(...${JSON.stringify(args)}) })`
  )
}

export function masonPage(
  m: ScriptDevice | MaestroDevice,
  deps: MasonPageDeps = {}
): MasonPage {
  const sleep =
    deps.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  const now = deps.now ?? Date.now
  const evaluateTimeoutMs = deps.evaluateTimeoutMs ?? EVALUATE_TIMEOUT_MS
  const pollFloorMs = deps.pollFloorMs ?? POLL_FLOOR_MS

  // One evalBrowserScript within `timeout` ms.
  const evaluateWithin = async (
    fn: string | ((...args: any[]) => unknown),
    args: unknown[],
    timeout: number
  ): Promise<any> => {
    let reply: unknown
    try {
      reply = await answeredWithin(
        'web.evaluate',
        Math.max(1, Math.ceil(timeout)),
        async bound =>
          await m.evalBrowserScript({
            script: evaluateScript(sourceOf(fn), args),
            timeout: bound
          })
      )
    } catch (error) {
      if (error instanceof Unanswered) throw error
      throw new Error(`web.evaluate: ${messageOf(error)}${helperHint(error)}`)
    }
    const data = (reply as { data?: unknown } | undefined)?.data
    let parsed: unknown
    try {
      parsed = typeof data === 'string' ? JSON.parse(data) : undefined
    } catch {
      parsed = undefined
    }
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`web.evaluate: the page answered ${JSON.stringify(data)}`)
    }
    return (parsed as { value?: any }).value
  }
  const evaluate = (async (
    fn: string | ((...args: any[]) => unknown),
    ...args: unknown[]
  ) =>
    await evaluateWithin(
      fn,
      typeof fn === 'string' ? [] : args,
      evaluateTimeoutMs
    )) as MasonPage['evaluate']

  async function waitFor<A extends unknown[], R>(
    predicate: (...args: A) => R,
    options?: { timeout?: number; pollMs?: number },
    ...args: A
  ): Promise<Awaited<R>> {
    const timeout = options?.timeout ?? WAIT_TIMEOUT_MS
    const pollMs = options?.pollMs ?? WAIT_POLL_MS
    const deadline = now() + timeout
    // The latest error any poll gave, for the message, and the error the wait ended on: the last poll's own, or, when the last poll went unanswered, the earlier one.
    let lastError: unknown
    let pollError: unknown
    for (;;) {
      // Each evaluation gets the time left, but at least POLL_FLOOR_MS: a predicate the page never answers (a stalled fetch) ends near the deadline.
      try {
        const value = await evaluateWithin(
          predicate,
          args,
          Math.max(pollFloorMs, deadline - now())
        )
        if (truthy(value)) return value
        pollError = undefined
      } catch (error) {
        // An unanswered last poll keeps the error an earlier poll gave, which says more.
        if (!(error instanceof Unanswered && lastError != null))
          lastError = error
        pollError = lastError
        if (error instanceof Unanswered) break
      }
      const left = deadline - now()
      if (left <= 0) break
      await sleep(Math.min(pollMs, left))
    }
    const last =
      lastError == null ? '' : ` (last error: ${messageOf(lastError)})`
    throw new WaitTimeout(
      `web.waitFor: ${predicate.toString()} was not true within ${timeout} ms${last}`,
      pollError
    )
  }

  return {
    evaluate,
    waitFor,
    url: async () => await evaluate(() => location.href),
    reload: async () => {
      // Never openLink the current address: a navigation to it is a same-document one when it has a fragment, and reloads nothing.
      const token = randomUUID()
      await evaluate((marker: string) => {
        ;(window as any).__masonReload = marker
        // Scheduled, so the script answers before the page unloads.
        setTimeout(() => {
          location.reload()
        }, 0)
      }, token)
      await waitFor(
        (marker: string) =>
          (window as any).__masonReload !== marker &&
          document.readyState === 'complete',
        undefined,
        token
      )
    }
  }
}
