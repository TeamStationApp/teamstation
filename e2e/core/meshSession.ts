import type { Emulation } from './browserCdp'
import type { PermissionBrowser } from './browserPermission'
import { browserClassOf } from './goldens'
import type { MaestroDevice } from './maestro'
import { masonCommand, masonGap } from './masonGap'
import { answeredWithin, EVALUATE_TIMEOUT_MS } from './masonPage'
import { logPosition } from './networkLog'
import { BlockedError, isAssertion } from './result'
import { brokenRead } from './webReads'

/**
 * The runner's browsers for one row, leased from the Mason mesh
 * (`e2e/runner/meshBrowsers.mjs` browserPool): `lease()` answers the next
 * one, the first being the browser the runner leased before the scenario.
 */
export interface MasonBrowsers {
  features: string[]
  lease: () => Promise<LeasedBrowser>
}

/** One leased mesh browser: its qualified id, its Chrome version, and its lease's release. */
export interface LeasedBrowser {
  id: string
  version: string
  /** The features the leased browser itself carries, not only those its need asked for. */
  features?: string[]
  release: () => Promise<void>
}

/** Whether the runner's `live.browser` is the mesh's pool rather than a local daemon's client. */
export function isMasonBrowsers(value: unknown): value is MasonBrowsers {
  return (
    value != null &&
    typeof (value as Partial<MasonBrowsers>).lease === 'function' &&
    Array.isArray((value as Partial<MasonBrowsers>).features)
  )
}

/** The Blocked reason's prefix for a spec a Mason browser cannot serve yet (runner/meshBrowsers.mjs BROWSER_GAP). */
export const BROWSER_GAP = 'runner:needs-mason-browser'

/**
 * The Mason gap behind each emulation a Mason browser cannot yet apply,
 * by the key the spec passes: each was CDP's through puppeteer. `timeZone`,
 * `touch` and `reducedMotion` are not here: a mesh browser is set to each
 * after the attach through Mason's `setDeviceEmulation` (`emulateZone`,
 * `emulateTouch`, `emulateMedia`), then read back. Nor is `observeNetwork`:
 * Mason logs without being asked, and `probeNetworkLog` checks that it does.
 * Nor is `widest`: Mason checks a point against the page's present size, so a
 * page that will grow opens at the size asked for.
 */
const EMULATION_GAPS: Partial<Record<keyof Emulation, [string, string]>> = {
  clock: ['browser-init-script', 'mason#80: no script runs before a page'],
  beforeLoad: ['browser-init-script', 'mason#80: no script runs before a page']
}

/** The Blocked reason for the first emulation a Mason browser cannot apply, or undefined when it can apply them all (`h264`: a mesh browser is Chrome, which plays it). */
export function emulationGap(emulation: Emulation): string | undefined {
  for (const [key, gap] of Object.entries(EMULATION_GAPS)) {
    const value = emulation[key as keyof Emulation]
    if (value == null || value === false || gap == null) continue
    return masonGap(gap[0], `${gap[1]} (ctx.browser ${key})`)
  }
  return undefined
}

/** Whether the row asks for the browser's network log, which it asserts on. */
export function observesNetwork(
  asked: Pick<Emulation, 'observeNetwork'>
): boolean {
  return asked.observeNetwork != null && asked.observeNetwork !== false
}

/** What an attach adds so that Mason's network log keeps response bodies: only when the spec asked for them. */
export function networkLogExtra(emulation: Emulation): {
  networkLog?: { bodies: true }
} {
  return emulation.observeNetwork === 'bodies'
    ? { networkLog: { bodies: true } }
    : {}
}

/**
 * Reads the log's position once (Mason 2.14.1, mason#77), so a row that
 * asserts on the log never runs on a browser that keeps none: a client or
 * node without the step is a `browser-network-log` Blocked, any other error
 * passes through.
 */
export async function probeNetworkLog(m: MaestroDevice): Promise<void> {
  await masonCommand(
    'browser-network-log',
    { commands: ['getNetworkLog'] },
    async () => await logPosition(m)
  )
}

/** The Blocked reason for a spec that reads the puppeteer page of a Mason browser. */
export function pageGap(specId: string): string {
  return `${BROWSER_GAP}: ${specId} reads the puppeteer page, and a Mason browser has none: the spec waits for its port onto Mason steps`
}

/** The page's drawn size, read in the browser; undefined from a device that runs no script. A page that does not answer within `bound` is an error. */
export async function viewportOf(
  m: any,
  bound = EVALUATE_TIMEOUT_MS
): Promise<{ width: number; height: number } | undefined> {
  if (typeof m?.evalBrowserScript !== 'function') return undefined
  const result = await answeredWithin(
    'viewportOf',
    bound,
    async timeout =>
      (await m.evalBrowserScript({
        script: 'return JSON.stringify([innerWidth, innerHeight])',
        timeout
      })) as { data?: unknown }
  )
  if (typeof result?.data !== 'string') return undefined
  const [width, height] = JSON.parse(result.data) as [number, number]
  return { width, height }
}

/** The page's own time zone, read in the browser; undefined from a device that runs no script or answers no zone. */
export async function zoneOf(m: any): Promise<string | undefined> {
  if (typeof m?.evalBrowserScript !== 'function') return undefined
  const result = (await m.evalBrowserScript({
    script: 'return Intl.DateTimeFormat().resolvedOptions().timeZone'
  })) as { data?: unknown }
  return typeof result?.data === 'string' && result.data !== ''
    ? result.data
    : undefined
}

/** The zone's canonical IANA name as Node's ICU knows it (US/Pacific is America/Los_Angeles); a name it does not know is left as it is. */
function canonicalZone(zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone
    }).resolvedOptions().timeZone
  } catch {
    return zone
  }
}

/** Whether a browser that runs in `runs` serves the zone asked, by any of its IANA names (Chromium answers Asia/Calcutta for Asia/Kolkata). */
export function servesZone(asked: string, runs: string | undefined): boolean {
  return runs != null && canonicalZone(asked) === canonicalZone(runs)
}

/** The Blocked reason for a Mason browser that still runs in another zone than the spec asked after Mason's `setDeviceEmulation` set it. */
export function zoneGap(asked: string, runs: string | undefined): string {
  return masonGap(
    'browser-emulation',
    `setDeviceEmulation did not set the time zone (ctx.browser timeZone: asked ${asked}, the browser runs in ${runs ?? 'an unread zone'})`
  )
}

/** Mason's step that emulates a time zone and touch, among other settings. */
const EMULATION_COMMAND = 'setDeviceEmulation'

/** The start of the reason `emulate` blocks with, before the daemon's error. */
const EMULATION_GAP_PREFIX = masonGap('browser-emulation', '')

/**
 * Sends Mason's `setDeviceEmulation` (Mason 2.13, mason#79) with `value`,
 * held for the rest of the session. A client older than the command has no
 * method for it but passes it on by name (`command`), and the daemon judges
 * it: a daemon or device without it is a `browser-emulation` Blocked, any
 * other error passes through.
 */
async function emulate(
  m: MaestroDevice,
  value: Record<string, unknown>
): Promise<void> {
  await masonCommand(
    'browser-emulation',
    { commands: [EMULATION_COMMAND] },
    async () =>
      typeof m[EMULATION_COMMAND] === 'function'
        ? await m[EMULATION_COMMAND](value)
        : await m.command(EMULATION_COMMAND, value)
  )
}

/** Sets the page's time zone through Mason's `setDeviceEmulation` (`emulate`). */
export async function emulateZone(
  m: MaestroDevice,
  zone: string
): Promise<void> {
  await emulate(m, { timezone: zone })
}

/** The Blocked reason for a mesh browser whose daemon cannot emulate touch. */
export const TOUCH_GAP = masonGap(
  'browser-emulation',
  "mason#79: the mesh browser's daemon has no touch emulation (setDeviceEmulation touch, Mason 2.13)"
)

/**
 * Turns touch on in the page through Mason's `setDeviceEmulation`
 * (`emulate`), with one touch point, as CDP's own default gives the CDP
 * path: Mason's default of five, beside a Mac Chrome's `Macintosh` user
 * agent, reads to the app as an iPad (`isIosWebKit`, `printsFrames`).
 * Mason's touch is `Emulation.setTouchEmulationEnabled` alone: unlike the
 * CDP path's `hasTouch` and `isMobile`, it emulates no mobile viewport. A daemon or
 * client without it is Blocked `TOUCH_GAP`, naming its error; any other
 * error passes through.
 */
export async function emulateTouch(m: MaestroDevice): Promise<void> {
  try {
    await emulate(m, { touch: { enabled: true, maxTouchPoints: 1 } })
  } catch (error) {
    if (!(error instanceof BlockedError)) throw error
    // emulate's reason is the gap with the daemon's error: the touch gap takes the error alone.
    const said = error.message.startsWith(EMULATION_GAP_PREFIX)
      ? error.message.slice(EMULATION_GAP_PREFIX.length)
      : error.message
    throw new BlockedError(`${TOUCH_GAP}: ${said}`)
  }
}

/** What the page says of touch: its touch points and whether its pointer is coarse. */
export interface TouchRead {
  maxTouchPoints: number
  coarse: boolean
}

/** The page's touch, read in the browser; undefined from a device that runs no script or answers no string. */
export async function touchOf(m: any): Promise<TouchRead | undefined> {
  if (typeof m?.evalBrowserScript !== 'function') return undefined
  const result = (await m.evalBrowserScript({
    script:
      "return JSON.stringify([navigator.maxTouchPoints, matchMedia('(pointer: coarse)').matches])"
  })) as { data?: unknown }
  if (typeof result?.data !== 'string') return undefined
  const [maxTouchPoints, coarse] = JSON.parse(result.data) as [number, boolean]
  return { maxTouchPoints, coarse }
}

/** Whether the page serves touch: touch points and a coarse pointer, the two the app's field reads (`FieldCanvas.tsx`). */
export function servesTouch(read: TouchRead | undefined): read is TouchRead {
  return read != null && read.maxTouchPoints > 0 && read.coarse
}

/** The Blocked reason for a page that still shows no touch after Mason's `setDeviceEmulation` turned it on. */
export function touchGap(read: TouchRead | undefined): string {
  return masonGap(
    'browser-emulation',
    `mason#79: setDeviceEmulation did not turn on touch (ctx.browser touch: maxTouchPoints ${read?.maxTouchPoints ?? 'unread'}, pointer: coarse ${read?.coarse ?? 'unread'})`
  )
}

/** The media features Mason's `setDeviceEmulation` takes, with the values of each. */
export interface MediaFeatures {
  'prefers-reduced-motion'?: 'reduce' | 'no-preference'
  'prefers-contrast'?: 'more' | 'less' | 'custom' | 'no-preference'
  'prefers-color-scheme'?: 'dark' | 'light'
  'forced-colors'?: 'active' | 'none'
}

/**
 * Sets the browser's media features through Mason's `setDeviceEmulation`
 * (`emulate`), then reads each back with `matchMedia`. A feature left out
 * keeps its value. One the page does not match is a `browser-emulation`
 * Blocked naming it.
 */
export async function emulateMedia(
  m: MaestroDevice,
  features: MediaFeatures
): Promise<void> {
  await emulate(m, { mediaFeatures: features })
  const queries = Object.entries(features).map(
    ([name, value]) => `(${name}: ${value})`
  )
  const result = (await m.evalBrowserScript({
    script: `return JSON.stringify(${JSON.stringify(queries)}.filter(query => !matchMedia(query).matches))`
  })) as { data?: unknown }
  const unmet =
    typeof result?.data === 'string'
      ? (JSON.parse(result.data) as string[])
      : queries
  if (unmet.length > 0)
    throw new BlockedError(
      masonGap(
        'browser-emulation',
        `setDeviceEmulation did not set ${unmet.join(', ')}`
      )
    )
}

/** A phone's safe-area insets, in CSS pixels; a side left out is 0. */
export interface SafeAreaInsets {
  top?: number
  right?: number
  bottom?: number
  left?: number
}

/** Answers `env(safe-area-inset-*)`, top, right, bottom and left, from an element it adds and removes. */
const READ_INSETS = `const probe = document.createElement('div')
probe.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'
document.documentElement.appendChild(probe)
try {
  const style = getComputedStyle(probe)
  return JSON.stringify([style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(parseFloat))
} finally {
  probe.remove()
}`

/**
 * Sets the insets the page's `env(safe-area-inset-*)` answers through Mason's
 * `setDeviceEmulation` (`emulate`), all four at once, then reads them back.
 * Insets the page does not take are a `browser-emulation` Blocked.
 */
export async function emulateSafeArea(
  m: MaestroDevice,
  { top = 0, right = 0, bottom = 0, left = 0 }: SafeAreaInsets
): Promise<void> {
  await emulate(m, { safeAreaInsets: { top, right, bottom, left } })
  const result = (await m.evalBrowserScript({ script: READ_INSETS })) as {
    data?: unknown
  }
  const asked = JSON.stringify([top, right, bottom, left])
  if (result?.data !== asked)
    throw new BlockedError(
      masonGap(
        'browser-emulation',
        `setDeviceEmulation did not set the safe-area insets (top, right, bottom, left: asked ${asked}, the page reads ${typeof result?.data === 'string' ? result.data : 'nothing'})`
      )
    )
}

/** A page's size in CSS pixels, its device pixels for each (left out, the browser's own), and whether it is laid out as a phone's (`Emulation.phoneLayout`). */
export interface PageSize {
  width: number
  height: number
  deviceScaleFactor?: number
  mobile?: boolean
}

/** Mason's step that sizes a browser's page (Mason 2.15). */
const RESIZE_COMMAND = 'setViewport'

/** What Mason answers when the page kept its old size for the 2 s its step waits; the session then keeps its old viewport too. */
const SIZE_NOT_TAKEN = 'the page did not take the size'

/** The end of that answer when Mason could not read the page at all: it names no size the page kept. */
const UNREAD = 'it is at 0x0'

/** What the step answers when the page's main thread was busy for those 2 s, as a 3D page laying itself out again can be. */
const PAGE_BUSY = [
  UNREAD,
  'context deadline exceeded',
  'the page did not answer',
  'another read or resize of the page is running'
]

/** How long `resizePage` sends the step again to a page that did not take its size. */
const RESIZE_MS = 10_000

/** How long a page that kept its size has to answer the read that proves it is not busy. */
const KEPT_READ_MS = 5_000

function sameSize(a: PageSize, b: PageSize): boolean {
  return a.width === b.width && a.height === b.height
}

/**
 * A resize that broke, as an error `isAssertion` does not count: sizing the
 * page is the test's setup and looks at nothing the app does. Mason's other
 * errors (a browser or daemon lost) pass through as they are.
 */
function brokenResize(error: unknown): unknown {
  return error instanceof Error && isAssertion(error)
    ? brokenRead('resizePage', error)
    : error
}

/** The Blocked reason for a page that is not the size it was given. */
function resizeGap(why: string): string {
  return masonGap('browser-resize', why)
}

/**
 * The Blocked reason of a page that answers another size though Mason's step
 * gave it the one asked for, as a phone's page with content wider than its
 * screen does. A check of the page's own size reads on from this one; a size
 * Mason refused, or has no step for, is a plain `BlockedError`.
 */
export class PageSizeKept extends BlockedError {}

/**
 * Sizes a Mason browser's page through Mason's `setViewport`, which returns
 * once the page has the size: its layout, points, screenshots and media
 * queries follow. What `setDeviceEmulation` set (touch, zone, motion) stays,
 * and the page is laid out as a phone's only when the size says `mobile`:
 * Mason's touch alone does not do that. A page that did not take the size in Mason's
 * own wait, or was too busy to answer, is sent it again for 10 s. After that
 * one that answers and kept another size is Blocked `mason-gap:browser-resize`
 * with Mason's error, and so is a client, daemon or device without the step
 * and a page that answers another size than it was given. One still too busy
 * fails with Mason's words, as any other error does, and as the test breaking
 * (`brokenResize`): that is no gap of Mason's. Mason names the last size it read even when the page has stopped
 * answering since, so its words alone do not tell the two apart.
 */
export async function resizePage(
  m: MaestroDevice,
  size: PageSize,
  {
    clock = Date.now,
    pause = async () => await new Promise(resolve => setTimeout(resolve, 100)),
    keptReadMs = KEPT_READ_MS
  }: {
    clock?: () => number
    pause?: () => Promise<unknown>
    keptReadMs?: number
  } = {}
): Promise<void> {
  const value = {
    width: size.width,
    height: size.height,
    ...(size.deviceScaleFactor == null
      ? {}
      : { deviceScaleFactor: size.deviceScaleFactor }),
    ...(size.mobile === true ? { mobile: true } : {})
  }
  const until = clock() + RESIZE_MS
  for (;;) {
    try {
      await masonCommand(
        'browser-resize',
        { commands: [RESIZE_COMMAND] },
        async () =>
          typeof m[RESIZE_COMMAND] === 'function'
            ? await m[RESIZE_COMMAND](value)
            : await m.command(RESIZE_COMMAND, value)
      )
      break
    } catch (error) {
      if (error instanceof BlockedError) throw error
      const said = error instanceof Error ? error.message : String(error)
      const busy = PAGE_BUSY.some(words => said.includes(words))
      const kept = said.includes(SIZE_NOT_TAKEN) && !said.includes(UNREAD)
      if (!kept && !busy) throw brokenResize(error)
      if (clock() >= until) {
        const now = kept
          ? await viewportOf(m, keptReadMs).catch(() => undefined)
          : undefined
        if (now == null || sameSize(now, size)) throw brokenResize(error)
        throw new BlockedError(resizeGap(said))
      }
      await pause()
    }
  }
  const drawn = await viewportOf(m).catch((error: unknown) => {
    throw brokenResize(error)
  })
  if (drawn != null && !sameSize(drawn, size)) {
    throw new PageSizeKept(
      resizeGap(
        `asked ${size.width}x${size.height}, the page is ${drawn.width}x${drawn.height}`
      )
    )
  }
}

/**
 * Sets a permission through Mason's steps, as `ctx.browserPermission` asks:
 * `granted` grants it to the origin; `prompt` resets the browser's
 * permissions, Mason's only reset, which clears them all, and grants back
 * every other permission this browser was granted. Mason has no step that
 * denies one.
 */
export function masonPermissionBrowser(m: MaestroDevice): PermissionBrowser {
  // What this browser was granted, origin by origin: a reset clears it all.
  const granted = new Map<string, Set<string>>()
  return {
    setPermission: async (origin, ...permissions) => {
      for (const { permission, state } of permissions) {
        const name = permission.name
        if (state === 'granted') {
          await m.grantPermissions({ permissions: [name], origin })
          granted.set(origin, (granted.get(origin) ?? new Set()).add(name))
          continue
        }
        if (state !== 'prompt') throw denyGap(name)
        granted.get(origin)?.delete(name)
        // resetPermissions takes no value: the client refuses one.
        await m.resetPermissions()
        for (const [grantedOrigin, names] of granted)
          if (names.size > 0)
            await m.grantPermissions({
              permissions: [...names],
              origin: grantedOrigin
            })
      }
    }
  }
}

function denyGap(name: string): BlockedError {
  return new BlockedError(
    masonGap(
      'browser-permission-deny',
      `Mason grants and resets a browser permission, and has no step that denies ${name}`
    )
  )
}

/** A Mason browser's golden class: its window and Chrome's major, marked as the mesh's, and `-gpu` for a browser that renders with a GPU. */
export function meshBrowserClass(
  version: string,
  size: { width: number; height: number },
  features: readonly string[] = []
): string {
  // A GPU browser renders apart from a software one: its goldens are its own, whichever need leased it.
  const base = browserClassOf(version, size, 'mesh')
  return features.includes('gpu') ? `${base}-gpu` : base
}
