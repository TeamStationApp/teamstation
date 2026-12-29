import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import puppeteer, { type Browser, type Page } from 'puppeteer'

import { BlockedError } from './result'

export type BrowserPage = Page

/** The CDP calls emulation needs, so a unit test can stand in for a browser. */
export interface CdpPage {
  evaluateOnNewDocument: (script: string) => Promise<unknown>
  emulateTimezone: (zone: string) => Promise<unknown>
  emulateMediaFeatures: (
    features: Array<{ name: string; value: string }>
  ) => Promise<unknown>
  setViewport: (viewport: {
    width: number
    height: number
    hasTouch: boolean
    isMobile: boolean
  }) => Promise<unknown>
}

export interface Emulation {
  /** Pins `Date` to this instant before any page script runs. */
  clock?: string
  timeZone?: string
  reducedMotion?: boolean
  touch?: { width: number; height: number }
  /**
   * Lays the page out as a phone's, at every size it takes: scrollbars lie
   * over the page and take no width. For a row whose layout a desktop's
   * scrollbar would change; the page's pixels can differ, so a row with
   * reference pictures does not ask for it lightly. The CDP path's `touch`
   * does this by itself.
   */
  phoneLayout?: boolean
  /** A script that stands in for hardware the browser lacks, before any page script. */
  beforeLoad?: string
  /** Opens a browser that plays H.264, which maestro-d's own Chromium cannot. */
  h264?: boolean
  /**
   * The scenario asserts on what the browser sent or received, through
   * `WebSession.network`: a Mason browser without the log is then Blocked.
   * `'bodies'` keeps response bodies too, for a scenario that parses one:
   * they cost the shared browser memory.
   */
  observeNetwork?: boolean | 'bodies'
  /**
   * The widest size this session will be resized to, when that is larger than
   * the size it opens at: the window opens this large and the page is shrunk to
   * the opening size (a `mason` before 2.15.0 checks a `point` tap against the opening window;
   * see `browserWindowSize`). Mason's screenshots, and so goldens and AI checks,
   * capture the whole window, so a capture is wrong only while the page is
   * narrower than the window: no golden or AI frame check may run while the
   * page is shrunk. Checkpoints taken once it is back at the widest size are
   * right.
   */
  widest?: { width: number; height: number }
}

/**
 * The browser maestro-d starts: its own Chromium, or Chrome for real video.
 * That Chrome is TS_E2E_H264_CHROME where it is set (a droplet's Google
 * Chrome: puppeteer's Chrome for Testing on Linux plays no H.264), else
 * puppeteer's.
 */
export async function browserFor(
  emulation: Emulation,
  chrome: () => string | Promise<string> = async () =>
    process.env.TS_E2E_H264_CHROME ?? (await puppeteer.executablePath())
): Promise<string> {
  if (emulation.h264 !== true) return 'chromium'
  const path = await chrome()
  if (!existsSync(path)) {
    throw new BlockedError(
      `no browser with H.264 at ${path}: run \`npx puppeteer browsers install chrome\``
    )
  }
  return path
}

export function clockScript(instant: string): string {
  const at = JSON.stringify(new Date(instant).getTime())
  return `(() => {
    const real = Date
    const fixed = ${at}
    class Pinned extends real {
      constructor(...args) { args.length === 0 ? super(fixed) : super(...args) }
      static now() { return fixed }
    }
    window.Date = Pinned
  })()`
}

/** What maestro-d cannot do. Tests still drive the UI through maestro-d. */
export async function applyEmulation(
  page: CdpPage,
  emulation: Emulation
): Promise<void> {
  if (emulation.clock != null) {
    await page.evaluateOnNewDocument(clockScript(emulation.clock))
  }
  if (emulation.beforeLoad != null) {
    await page.evaluateOnNewDocument(emulation.beforeLoad)
  }
  if (emulation.timeZone != null) await page.emulateTimezone(emulation.timeZone)
  if (emulation.reducedMotion === true) {
    await page.emulateMediaFeatures([
      { name: 'prefers-reduced-motion', value: 'reduce' }
    ])
  }
  if (emulation.touch != null) {
    await page.setViewport({
      width: emulation.touch.width,
      height: emulation.touch.height,
      hasTouch: true,
      isMobile: true
    })
  }
}

/** The CDP session a resize sends on, so a unit test can stand in for a browser. */
export interface ResizeSession {
  send: (
    method: 'Emulation.setDeviceMetricsOverride',
    params: {
      width: number
      height: number
      deviceScaleFactor: number
      mobile: boolean
    }
  ) => Promise<unknown>
}

/** A page a resize can open its CDP session on. */
export interface ResizablePage {
  createCDPSession: () => Promise<ResizeSession>
}

/** The size `resizeViewport` sets; the scale defaults to 1 and `mobile` to false. */
export interface ViewportSize {
  width: number
  height: number
  deviceScaleFactor?: number
  mobile?: boolean
}

const resizeSessions = new WeakMap<ResizablePage, Promise<ResizeSession>>()

/**
 * Resizes the page by setting its device metrics and nothing else. Use it, not
 * Puppeteer's `page.setViewport`, on a browser maestro-d drives.
 *
 * `page.setViewport` also sends `Emulation.setTouchEmulationEnabled`. When touch
 * emulation is turned off, Chromium falls back to the pointer and hover types its
 * browser process detected. A headless Linux droplet has no input device, so that
 * is none, and it replaces the mouse that maestro-d's `--blink-settings` set.
 * `(pointer: fine)` and `(hover: hover)` stop matching, and the app takes its
 * touch forms: Enter in the composer types a newline, and hover controls such as
 * Reply go away. Touch emulation a caller turned on stays on.
 *
 * Every resize of a page goes through one CDP session, opened on the first and
 * kept until the browser disconnects. Chromium drops a session's override when
 * that session detaches, and the page then goes to the window's own size (780x493
 * on a droplet), not back to the size maestro-d set.
 */
export async function resizeViewport(
  page: ResizablePage,
  size: ViewportSize
): Promise<void> {
  let session = resizeSessions.get(page)
  if (session == null) {
    session = page.createCDPSession()
    resizeSessions.set(page, session)
  }
  await (
    await session
  ).send('Emulation.setDeviceMetricsOverride', {
    width: size.width,
    height: size.height,
    deviceScaleFactor: size.deviceScaleFactor ?? 1,
    mobile: size.mobile ?? false
  })
}

/**
 * The `windowSize` a local browser opens at. A `mason` before 2.15.0 checks
 * a `point` tapOnPoint against the window it opened, not the size a later
 * `resizeViewport` set, so a tap after growing past that window is refused
 * ("x coordinate N out of screen bounds"; `tapResized` taps such a point as
 * `{ x, y }`, which Mason does not check). The runner takes the machine's own `mason`, so a
 * session that will grow names its widest size (`Emulation.widest`), opens at
 * that window, and
 * `openAtRequestedSize` shrinks the page to the size it asked for, so the
 * session only ever shrinks inside Mason's bounds. Without `widest` the window
 * is the requested size, as before.
 */
export function browserWindowSize(
  size: { width: number; height: number },
  emulation: Emulation = {}
): string {
  const widest = emulation.widest ?? size
  const width = Math.max(size.width, widest.width)
  const height = Math.max(size.height, widest.height)
  return `${width}x${height}`
}

/**
 * Sets a freshly opened page to the size its scenario asked for, inside the
 * larger window `browserWindowSize` opened for `Emulation.widest`
 * (a `mason` before 2.15.0 checks a `point` tap against the window it
 * opened), or lays it out as a phone's for `Emulation.phoneLayout`. Nothing
 * to do without either; a touch session already has its size from
 * `applyEmulation`.
 */
export async function openAtRequestedSize(
  page: ResizablePage,
  size: { width: number; height: number },
  emulation: Emulation = {}
): Promise<void> {
  const mobile = emulation.phoneLayout === true
  if (emulation.touch != null || (emulation.widest == null && !mobile)) return
  await resizeViewport(page, { ...size, mobile })
}

/**
 * A `WebSession.resize` built on `resizeViewport`. A touch session
 * (`Emulation.touch`) and a phone's layout (`Emulation.phoneLayout`) stay
 * mobile.
 */
export function deviceMetricsResizer(
  page: ResizablePage,
  emulation: Emulation = {}
): (size: { width: number; height: number }) => Promise<void> {
  return async size => {
    await resizeViewport(page, {
      ...size,
      mobile: emulation.touch != null || emulation.phoneLayout === true
    })
  }
}

/** Connects to the Chromium maestro-d started, read from its profile directory. */
export async function connectToMaestroChromium(
  profile: string,
  targetUrl: string,
  observeNetwork = false
): Promise<{ browser: Browser; page: Page }> {
  const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8')
    .trim()
    .split('\n')
  const browser = await puppeteer.connect({
    browserWSEndpoint: `ws://127.0.0.1:${port}${path}`,
    defaultViewport: null,
    // Keep response bodies out of the read-only observer unless a scenario needs them.
    networkEnabled: observeNetwork
  })
  const page = (await browser.pages()).find(p => p.url() === targetUrl)
  if (page == null) throw new Error(`No browser target at ${targetUrl}`)
  return { browser, page }
}

/**
 * puppeteer's own Chrome on this machine, for a job that drives a headless
 * browser of its own (`motion-check` on a Mason test machine). This file and
 * `web.ts` are the only ones that reach puppeteer (`no-puppeteer`).
 */
/* c8 ignore start: launches a real Chrome. */
export const localChrome = {
  executablePath: async (): Promise<string> => await puppeteer.executablePath(),
  launch: async (options: {
    headless: boolean
    args: string[]
  }): Promise<Browser> => await puppeteer.launch(options)
}
/* c8 ignore stop */
