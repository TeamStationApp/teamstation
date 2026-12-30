import type { FixtureManifest } from '../../../core/fixtures'
import { emulateMedia } from '../../../core/meshSession'
import { BlockedError } from '../../../core/result'
import type { HarnessContext, WebSession } from '../../../core/spec'
import type { Page } from '../../../core/web'
import type { FieldDriver } from '../../fieldPointer'
import { THREE_STATE } from '../../fieldScene.cjs'
import { scriptLiteral } from '../../pageScript'
import {
  fieldDriver,
  openScoringBrowser,
  type StrayRequests,
  strayRequests,
  type WatchOptions
} from '../scoringPage'
import { enabled, pressControl } from '../webScorer'

/**
 * The web scoring screen of the `scoring-field` world (Owls at Hawks, nine
 * players a side, one scorer who keeps score for both), in the runner's own
 * browser, as the scoring screen's controls-and-layout specs work it. Every
 * press, drag, key and address is a Mason command; the page, its styles
 * and the field's three.js scene are only read.
 */

export interface Size {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** A box as the page lays it out. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
  bottom: number
  right: number
}

export interface OpenOptions extends WatchOptions {
  /** The window; 1200×900 when not given. */
  size?: Size
  /**
   * A phone's touch screen: the page takes touches. Only a local browser's
   * page is laid out as a phone's by it; a row that needs that layout on any
   * browser asks for `phoneLayout`.
   */
  touch?: boolean
  /** Lays the page out as a phone's: `Emulation.phoneLayout`. */
  phoneLayout?: boolean
  /** How the away team's first batter, Jordan K., bats. */
  bats?: 'switch' | 'left' | 'right'
  /** The away team's name, in place of Owls. */
  awayTeamName?: string
}

/** One scorer's scoring screen. */
export interface ScoringScreen {
  ctx: HarnessContext
  m: any
  page: Page
  session: WebSession
  world: FixtureManifest
  /** Writes to the API that are no save, each as `METHOD /path`; needs `observeNetwork`. */
  unexpected: StrayRequests
}

/** The device and page every helper here needs. */
export type Screen = Pick<ScoringScreen, 'm' | 'page'>

/** Whether a request is a write the scoring screen should never send. */
export function unexpectedWrite(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    return false
  if (!path.startsWith('/api/')) return false
  return !(
    (method === 'POST' && path.endsWith('/events')) ||
    path.endsWith('/swap-sides') ||
    path.endsWith('/roster-players') ||
    path.endsWith('/guest-players') ||
    path === '/api/v1/analytics/events'
  )
}

/**
 * A fresh `scoring-field` world, set up as `options` asks, and its game's
 * scoring screen in a new browser, signed in as the scorer through the
 * real password form.
 */
export async function openScoringScreen(
  ctx: HarnessContext,
  options: OpenOptions = {}
): Promise<ScoringScreen> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  const world = await ctx.fixture('scoring-field')
  if (options.bats != null)
    await control.sql('update users set bats = $1 where id = $2', [
      options.bats,
      world.ids.awayUser1
    ])
  if (options.awayTeamName != null)
    await control.sql('update teams set name = $1 where id = $2', [
      options.awayTeamName,
      world.ids.awayTeam
    ])
  const size = options.size ?? { width: 1200, height: 900 }
  const { session, page } = await openScoringBrowser(ctx, size, {
    observeNetwork: options.observeNetwork,
    ...(options.touch === true ? { touch: size } : {}),
    phoneLayout: options.phoneLayout
  })
  const { m } = session
  page.setDefaultTimeout(15000)
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await m.openLink({ link: `${origin}/` })
  await ctx.signIn('scorer', m)
  // Watched from the scoring screen on: the sign-in's own writes are not
  // the scoring screen's.
  const unexpected = strayRequests(
    session,
    options,
    '`unexpected`',
    unexpectedWrite
  )
  await unexpected.begin()
  await m.openLink({ link: `${origin}/games/${world.ids.game}/score` })
  await shown({ m, page }, '[aria-label="Open scoring menu"]', 60000)
  return { ctx, m, page, session, world, unexpected }
}

/** Presses the visible, enabled control labelled `label`, once it is still. */
export async function tap(s: Screen, label: string): Promise<void> {
  await pressControl(s.m, s.page, enabled(label), label)
}

/** Presses the last visible control `css` names, once it is still. */
export async function press(s: Screen, css: string, what = css): Promise<void> {
  await pressControl(s.m, s.page, css, what)
}

/** Waits until `css` is on the page. */
export async function shown(
  s: Screen,
  css: string,
  timeout = 15000
): Promise<void> {
  await s.page.waitForSelector(css, { timeout })
}

/** Waits until nothing `css` names is on the page or shows. */
export async function gone(
  s: Screen,
  css: string,
  timeout = 15000
): Promise<void> {
  await s.page.waitForSelector(css, { hidden: true, timeout })
}

/** Whether `css` names anything on the page now. */
export async function present(s: Screen, css: string): Promise<boolean> {
  return (await s.page.$(css)) != null
}

/** The box of the first element `css` names. */
export async function rect(s: Screen, css: string): Promise<Rect> {
  return await s.page.$eval(css, node => {
    const r = node.getBoundingClientRect()
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      bottom: r.bottom,
      right: r.right
    }
  })
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * What `read` answers once two reads `gapMs` apart agree (`same`), so a
 * box that is still moving is measured where it comes to rest. Fails when
 * it has not stopped by `timeout`.
 */
export async function steady<T>(
  read: () => Promise<T>,
  what: string,
  same: (a: T, b: T) => boolean = (a, b) =>
    JSON.stringify(a) === JSON.stringify(b),
  timeout = 10000,
  gapMs = 150
): Promise<T> {
  const end = Date.now() + timeout
  let last = await read()
  for (;;) {
    await pause(gapMs)
    const next = await read()
    if (same(last, next)) return next
    if (Date.now() > end) throw new Error(`${what} never came to rest`)
    last = next
  }
}

/** Whether two boxes lie within half a pixel of each other. */
export function sameRect(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  )
}

/** The box of `css` once it has stopped moving. */
export async function restingRect(s: Screen, css: string): Promise<Rect> {
  return await steady(async () => await rect(s, css), css, sameRect)
}

/**
 * Checks that `check` holds the whole of the next `ms`, asked every
 * `stepMs`: a state that must stay as it is, not one waited for.
 */
export async function holds(
  check: () => Promise<void>,
  ms: number,
  stepMs = 250
): Promise<void> {
  const end = Date.now() + ms
  for (;;) {
    await check()
    if (Date.now() >= end) return
    await pause(Math.min(stepMs, Math.max(0, end - Date.now())))
  }
}

/**
 * Resizes the window and waits until the page has laid itself out at the
 * new size: its width read back, then two frames drawn at it.
 */
export async function resize(
  s: Pick<ScoringScreen, 'page' | 'session'>,
  size: Size
): Promise<void> {
  await s.session.resize(size)
  await s.page.waitForFunction(
    `window.innerWidth === ${size.width} && window.innerHeight === ${size.height}`
  )
  await s.page.evaluate(
    'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))'
  )
}

/** The browser's motion setting, as a person sets it on their device. */
export async function reducedMotion(s: Screen, on: boolean): Promise<void> {
  await emulateMedia(s.m, {
    'prefers-reduced-motion': on ? 'reduce' : 'no-preference'
  })
}

/** The value of `body`, run in the page with the field's three.js state in scope. */
export async function scene<T>(s: Screen, body: string): Promise<T> {
  return (await s.page.evaluate(
    `(() => { ${THREE_STATE}; if (three == null) throw new Error('No field scene: install the scene probe'); ${body} })()`
  )) as T
}

/**
 * `expression` read in every frame the page draws for `ms`, as a list:
 * what an animation does over time.
 */
export async function frames<T>(
  s: Screen,
  expression: string,
  ms: number
): Promise<T[]> {
  return (await s.page.evaluate(`(async () => {
    const values = []
    const start = performance.now()
    while (performance.now() - start < ${ms}) {
      await new Promise(requestAnimationFrame)
      values.push(${expression})
    }
    return values
  })()`)) as T[]
}

/** The computed opacity of the first element `css` names. */
export function opacityOf(css: string): string {
  return `Number(getComputedStyle(document.querySelector(${scriptLiteral(css)})).opacity)`
}

/** The field, driven through Mason. */
export function field(s: Screen): FieldDriver {
  return fieldDriver(s.m)
}

/** Waits until the field has drawn. */
export async function fieldReady(s: Screen): Promise<void> {
  await shown(s, 'canvas[data-field-ready="true"]', 30000)
}

/** A press held at `at` until `release`: a mouse button, or a finger. */
export async function hold(
  s: Screen,
  at: Point,
  pointerType: 'mouse' | 'touch' = 'mouse'
): Promise<void> {
  await s.m.pointerDown({
    x: Math.round(at.x),
    y: Math.round(at.y),
    ...(pointerType === 'touch' ? { pointerType } : {})
  })
}

/** Moves the held press to `to`, in `steps` even moves. */
export async function moveTo(s: Screen, to: Point, steps = 1): Promise<void> {
  await s.m.pointerMove({
    x: Math.round(to.x),
    y: Math.round(to.y),
    steps
  })
}

/** Lets the held press go where it is. */
export async function release(s: Screen): Promise<void> {
  await s.m.pointerUp({})
}

/** A picture of the screen, kept with the run. */
export async function shot(
  s: Pick<ScoringScreen, 'ctx' | 'm'>,
  name: string
): Promise<void> {
  await s.m.takeScreenshot({ path: s.ctx.artifact(`${name}.png`) })
}

/**
 * Puts players on bases through the scoring menu's Overrides, each base
 * chosen and its player picked, then applies it.
 */
export async function overrideBases(
  s: Screen,
  bases: Array<['First base' | 'Second base' | 'Third base', string]>
): Promise<void> {
  await tap(s, 'Open scoring menu')
  // Overrides waits for the screen to settle (the field still loading).
  await shown(s, enabled('Overrides'), 90000)
  await tap(s, 'Overrides')
  for (const [base, player] of bases) {
    await tap(s, base)
    await shown(s, `[aria-label^="Choose ${base} "]`)
    const label = `Choose ${base} ${player}`
    // Numbered players' choices end in their number, "… #6".
    await press(
      s,
      `[aria-label="${label}"]:not([aria-disabled="true"]), [aria-label^="${label} #"]:not([aria-disabled="true"])`,
      label
    )
  }
  await tap(s, 'Apply Override')
}

/** The hit guide's bearing and where its marker lands on the ground. */
export async function readGuide(
  s: Screen
): Promise<{ bearing: number; x: number; z: number }> {
  return await scene(
    s,
    `const arc = three.scene.getObjectByName('ball-arc')
    const target = arc.getObjectByName('destination-marker').position
    return { bearing: Number(arc.userData.bearing), x: target.x, z: target.z }`
  )
}

/** Where ground point (x, z), `y` up, draws on the page, through the field's camera. */
export async function projected(
  s: Screen,
  x: number,
  y: number,
  z: number
): Promise<Point> {
  const [px, py] = await scene<[number, number]>(
    s,
    `return project(${x}, ${y}, ${z})`
  )
  return { x: px, y: py }
}
