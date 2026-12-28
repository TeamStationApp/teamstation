import { masonCannot } from './masonCannot'
import { BlockedError } from './result'
import type { WebSession } from './spec'

/**
 * The reason a row is Blocked on a capability the driver (Mason) lacks:
 * `mason-gap:<capability>: <why>`. The runner's `runner.shortfalls` and a
 * sweep's `summary.json` total Blocked rows by the capability this prefix
 * names, so every driver-gap reason is built here.
 */
export function masonGap(capability: string, why: string): string {
  return `mason-gap:${capability}: ${why}`
}

/**
 * Runs `send`, the Mason device commands named in `commands`. When it throws
 * and `masonCannot` reads the error as Mason lacking one of those commands
 * (or as one of the site's own `also` refusals), the row is Blocked on
 * `capability`; any other error passes through untouched.
 */
export async function masonCommand<T>(
  capability: string,
  options: { commands: readonly string[]; also?: readonly RegExp[] },
  send: () => Promise<T> | T
): Promise<T> {
  try {
    return await send()
  } catch (error) {
    if (masonCannot(error, options))
      throw new BlockedError(masonGap(capability, String(error)))
    throw error
  }
}

/** What the mason#77 gaps wait for: the fix is merged, and in no release. */
export const NETWORK_LOG_WAITS =
  'merged after Mason 2.14.0: it waits for the next Mason release'

/** mason#77: the page's requests, responses and WebSocket frames. */
export const NETWORK_LOG_GAP = masonGap(
  'browser-network-log',
  `mason#77: no log of the page's requests, responses and WebSocket frames (${NETWORK_LOG_WAITS})`
)

/** mason#77: a tab the page opens. */
export const TAB_LOG_GAP = masonGap(
  'browser-network-log',
  `mason#77: no log of the tabs a page opens (${NETWORK_LOG_WAITS})`
)

/** mason#78: holding a request and releasing it (CDP `Fetch`). */
export const REQUEST_HOLD_GAP = masonGap(
  'browser-request-hold',
  'mason#78: no step holds a request and releases it'
)

/** mason#78: the accessibility tree (CDP `Accessibility.getFullAXTree`). */
export const ACCESSIBILITY_GAP = masonGap(
  'browser-accessibility',
  'mason#78: no read of the accessibility tree'
)

/** mason#149: reduced transparency, which is not one of the media features Mason's `setDeviceEmulation` takes. */
export const REDUCED_TRANSPARENCY_GAP = masonGap(
  'browser-emulation',
  'mason#149: setDeviceEmulation takes no prefers-reduced-transparency'
)

/** mason#118: a script inside a cross-origin (sandboxed) frame. */
export const FRAME_SCRIPT_GAP = masonGap(
  'browser-frame-script',
  'mason#118: no Mason step runs a script inside a cross-origin frame'
)

/** mason#81: delivering a push to the page's service worker and tapping its notification. */
export const PUSH_DELIVERY_GAP = masonGap(
  'browser-push',
  "mason#81: no step delivers a push message to the page's service worker or clicks its notification"
)

/** mason#83: the page's JavaScript coverage (CDP `Profiler`). */
export const COVERAGE_GAP = masonGap(
  'browser-coverage',
  "mason#83: no read of the page's JavaScript coverage"
)

/** `checkMotion` (`core/motion.ts`): the page's frames, each with its time (CDP `Page.startScreencast`), beside its sampler. */
export const MOTION_FRAMES_GAP = masonGap(
  'browser-screencast',
  "no step gives a page's frames with the time of each, which checkMotion reads"
)

/** A browser's renderer and heap memory (CDP `SystemInfo`, `Performance`), for the Chrome memory sampler. */
export const CHROME_MEMORY_GAP = masonGap(
  'browser-memory',
  "no Mason step reads a browser's renderer and heap memory"
)

/** The workers a page runs, each with its script's address (puppeteer's `page.workers()`). */
export const WORKER_LIST_GAP = masonGap(
  'browser-worker-list',
  "no step lists a page's running workers"
)

/**
 * The session's puppeteer page, for a read Mason cannot serve yet. A mesh
 * browser has none: its getter throws a `BlockedError`
 * (`runner:needs-mason-browser`), and the row is Blocked on `gap`, the Mason
 * gap the read waits on, instead. Any other error passes through untouched.
 */
export function pageFor(
  session: Pick<WebSession, 'page'>,
  gap: string
): WebSession['page'] {
  try {
    return session.page
  } catch (error) {
    if (error instanceof BlockedError) throw new BlockedError(gap)
    throw error
  }
}
