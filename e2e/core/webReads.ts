import { answeredWithin, EVALUATE_TIMEOUT_MS } from './masonPage'
import type { WebSession } from './spec'

/**
 * The generic page readers every area shares. Each read is one Mason
 * `evalBrowserScript` through the session's `web` (`masonPage.ts`), so they
 * work on any Mason browser, a mesh browser with no puppeteer page included.
 * A function sent to the page closes over nothing and uses no `?.` or `??`:
 * sucrase would call a helper the page lacks.
 */

/** What a reader needs of a session: a `WebSession` is one. */
export type Web = Pick<WebSession, 'm' | 'web'>

/**
 * How often a wait reads the page, in ms: a wait costs at most
 * 1 + timeout / 250 Mason calls, and one when its condition already holds.
 */
const POLL_MS = 250

/**
 * Evaluates `source`, a script expression given as a string, in the page and
 * answers its value, null when it has none. A page that does not answer
 * within `timeoutMs` fails the read, as it does `web.evaluate`.
 */
export async function expression<T>(
  web: Web,
  source: string,
  timeoutMs = EVALUATE_TIMEOUT_MS
): Promise<T> {
  let reply: { data: string }
  try {
    reply = await answeredWithin(
      'evalBrowserScript',
      timeoutMs,
      async timeout =>
        await web.m.evalBrowserScript({
          script: `return JSON.stringify((${source}) ?? null)`,
          timeout
        })
    )
  } catch (error) {
    throw brokenRead('expression', error)
  }
  return JSON.parse(reply.data) as T
}

/**
 * Waits until `source`, a script expression given as a string, is truthy in
 * the page. Running out throws a `WaitTimeout`, as `web.waitFor` does.
 */
export async function waitForExpression(
  web: Web,
  source: string,
  options: { timeout?: number } = {}
): Promise<void> {
  const holds = (): unknown => undefined
  // `web` sends a function as its source text: this one's is the expression, so the page evaluates it as script and no `eval` meets its content security policy.
  holds.toString = () => `() => (${source})`
  await web.web.waitFor(holds, {
    pollMs: POLL_MS,
    timeout: options.timeout ?? 30000
  })
}

/**
 * A read of the page that failed, as a plain `Error` naming the helper and
 * the cause: Mason fails a step whose script throws with `COMMAND_FAILED`,
 * which `isAssertion` would count as a failed check, but a read that breaks
 * is the test breaking, as `web.evaluate` reports it.
 */
export function brokenRead(helper: string, error: unknown): Error {
  return new Error(
    `${helper}: ${error instanceof Error ? error.message : String(error)}`
  )
}

/** Whether an element matches `css` now, drawn or not. */
export async function exists(web: Web, css: string): Promise<boolean> {
  return await web.web.evaluate(
    (selector: string) => document.querySelector(selector) !== null,
    css
  )
}

/**
 * Waits for the first element matching `css`: to be in the page; with
 * `visible`, to be drawn as well (a box with an area, and a `visibility`
 * that shows it); with `hidden`, to be missing or not drawn.
 */
export async function waitForCss(
  web: Web,
  css: string,
  options: { visible?: boolean; hidden?: boolean; timeout?: number } = {}
): Promise<void> {
  const state =
    options.hidden === true
      ? 'hidden'
      : options.visible === true
        ? 'visible'
        : 'present'
  await web.web.waitFor(
    (selector: string, wanted: string) => {
      const node = document.querySelector(selector)
      if (wanted === 'present') return node !== null
      let drawn = false
      if (node !== null) {
        const box = node.getBoundingClientRect()
        const { visibility } = getComputedStyle(node)
        drawn =
          box.width > 0 &&
          box.height > 0 &&
          visibility !== 'hidden' &&
          visibility !== 'collapse'
      }
      return drawn === (wanted === 'visible')
    },
    { pollMs: POLL_MS, timeout: options.timeout ?? 30000 },
    css,
    state
  )
}
