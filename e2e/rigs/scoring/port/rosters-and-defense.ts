import type { Emulation } from '../../../core/browserCdp'
import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import type { HarnessContext, WebSession } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import type { Page } from '../../../core/web'
import { fieldRef } from '../../appFieldIds'
import { scriptLiteral } from '../../pageScript'
import {
  openScoringBrowser,
  pageFor,
  requestList,
  type WatchOptions
} from '../scoringPage'
import { enabled, pressControl, type WebScorer, webScorer } from '../webScorer'

/**
 * The scoring screen's roster editor, defense, overrides and sheets in the
 * runner's own browser, on the `scoring-field` world: Owls at Hawks, nine
 * players a side, one scorer who keeps score for both. Every press, drag,
 * scroll and key is a Mason command; the page is only read (where a
 * control is, what it reads, how it is drawn). Page functions use no `?.` or
 * `??`: sucrase would call a helper the page lacks.
 */

export const WORLD = 'scoring-field'

/** The sign-in role of the world's scorer. */
export const SCORER = 'scorer'

export interface Point {
  x: number
  y: number
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export type PointerType = 'mouse' | 'touch'

/** The roster sheet's tabs. */
export type RosterTab = 'Roster' | 'Lineup' | 'Defense'

/** A theme colour, `#rrggbb` or `#rrggbbaa`, as computed style reads it. */
export function cssColor(hex: string): string {
  const [r, g, b, a] = [1, 3, 5, 7].map(i => parseInt(hex.slice(i, i + 2), 16))
  return Number.isNaN(a)
    ? `rgb(${r}, ${g}, ${b})`
    : `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`
}

/**
 * Whether a request is a write the scoring screen makes only by mistake: a
 * write to the API that is not a play, a side swap, a roster or a guest, or
 * an analytics beacon.
 */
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

const KEYS: Record<string, string> = {
  ArrowDown: 'arrow_down',
  ArrowUp: 'arrow_up',
  Space: 'space',
  Enter: 'enter',
  Escape: 'escape',
  Home: 'home',
  End: 'end'
}

/** Mason's name for a key as the page reads it (`ArrowDown`, `Space`). */
export function keyName(key: string): string {
  const name = KEYS[key]
  if (name == null) throw new Error(`No Mason name for the key ${key}`)
  return name
}

/** The middle of a box. */
export function centre(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/** Whether two boxes overlap by more than a hair. */
export function overlaps(a: Box, b: Box): boolean {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  )
}

export interface WaitOptions {
  timeout?: number
  polling?: number | 'raf'
}

/** The scorer's browser on the world's game, and the steps the specs share. */
export interface Rosters {
  ctx: HarnessContext
  world: FixtureManifest
  web: WebSession
  m: any
  page: Page
  /** Writes the page sent that the screen makes only by mistake; needs `observeNetwork`. */
  unexpected: string[]
  /** What opens the game's pages, and with `watchWrites` accounts for their writes. */
  scorer: WebScorer
  /** A player's gumbo id, as `data-roster-player` holds it: `away1` … `home9`. */
  player: (side: 'away' | 'home', n: number) => string
  /** Presses the visible, enabled control labelled `label`, once it is still. */
  tap: (label: string) => Promise<void>
  /** Presses the visible control `css` names, once it is still. */
  press: (css: string, what?: string) => Promise<void>
  /** A key, as the page names it (`Enter`, `ArrowDown`, `Space`). */
  key: (key: string) => Promise<void>
  /**
   * Types `text` into the field labelled `field` through `typeIntoField`,
   * which taps it by the id the app gives it (`fieldRef`), types and reads
   * it back.
   */
  type: (field: string, text: string) => Promise<void>
  /** Reads the page. */
  read: <T>(
    fn: (...args: any[]) => T | Promise<T>,
    ...args: unknown[]
  ) => Promise<T>
  /** Waits until `fn` is true on the page, or fails saying `what`. */
  until: (
    what: string,
    fn: (...args: any[]) => unknown,
    args?: unknown[],
    options?: WaitOptions
  ) => Promise<unknown>
  /** Waits until an element `css` names is on the page. */
  shown: (css: string, timeout?: number) => Promise<void>
  /** Waits until nothing `css` names is visible on the page. */
  gone: (css: string, timeout?: number) => Promise<void>
  /** The box of the first element `css` names. */
  box: (css: string) => Promise<Box>
  /** Waits until the first element `css` names has stopped moving, and answers its box. */
  still: (css: string) => Promise<Box>
  /** Waits until no animation is running on the page. */
  idle: () => Promise<void>
  /** The scoring menu's item `label`. */
  menu: (label: string) => Promise<void>
  /** Opens the roster sheet, on `tab` when given. */
  rosters: (tab?: RosterTab) => Promise<void>
  /** Presses at `at` and holds, with a mouse or a finger. */
  down: (at: Point, type?: PointerType) => Promise<void>
  /** Moves the held press to `to`, in `steps` even steps. */
  move: (to: Point, steps?: number) => Promise<void>
  /** Lets the held press go. */
  up: () => Promise<void>
  /**
   * Scrolls the scroller under `at` by `ticks` hundred pixels at a time,
   * through Mason's script, until `done` is true on the page.
   * Mason's browser has no wheel to aim (`scrollAt` is the desktop's).
   */
  wheel: (
    what: string,
    at: Point,
    ticks: number,
    done: (...args: any[]) => boolean,
    args?: unknown[]
  ) => Promise<void>
  /** States, through a checkpoint on the browser, what `check` asserts. */
  check: (id: string, check: () => Promise<void>) => Promise<void>
  /** Keeps the screen as `<name>.png` in the run directory. */
  shot: (name: string) => Promise<void>
}

/** The page functions' and the device's parts a `Rosters` is made from. */
export interface RostersParts {
  ctx: HarnessContext
  world: FixtureManifest
  web: WebSession
  /** What the session was opened with: `observeNetwork` keeps `unexpected`. */
  asked?: Emulation & WatchOptions
  /** The page as it is read: the session's own for `asked` unless given. */
  page?: Page
  /** A wait between looks for a page that has not settled; 100 ms by default. */
  pause?: (ms: number) => Promise<void>
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The steps over an open session: what `openRosters` hands back. */
export function rostersOn({
  ctx,
  world,
  web,
  asked = {},
  page = pageFor(web, asked),
  pause = sleep
}: RostersParts): Rosters {
  const { m } = web
  const unexpected = requestList<string>(asked, '`unexpected`')
  if (asked.observeNetwork === true)
    page.on('request', request => {
      const url = new URL(request.url())
      if (unexpectedWrite(request.method(), url.pathname))
        unexpected.push(`${request.method()} ${url.pathname}`)
    })
  let held: PointerType | undefined
  const until: Rosters['until'] = async (what, fn, args = [], options = {}) => {
    try {
      return await page.waitForFunction(
        fn as never,
        { timeout: options.timeout ?? 15000, polling: options.polling ?? 100 },
        ...(args as never[])
      )
    } catch (error) {
      throw new Error(`Timed out waiting for ${what}: ${String(error)}`)
    }
  }
  const read: Rosters['read'] = async (fn, ...args) =>
    await page.evaluate(fn as never, ...(args as never[]))
  const box = async (css: string): Promise<Box> => {
    const found = await read((selector: string) => {
      const node = document.querySelector(selector)
      if (node == null) return null
      const r = node.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }, css)
    if (found == null) throw new Error(`Nothing on the page is ${css}`)
    return found
  }
  const reveal = async (css: string): Promise<void> => {
    await m.evalBrowserScript({ script: revealScript(css), output: 'revealed' })
  }
  const rosters: Rosters = {
    ctx,
    world,
    web,
    m,
    page,
    unexpected,
    scorer: webScorer(web, ctx.stack.origin, {
      page,
      watchWrites: asked.watchWrites,
      watched: { ctx, world }
    }),
    player: (side, n) => {
      const id = world.ids[`${side}${n}`]
      if (id == null) throw new Error(`The world has no ${side}${n}`)
      return id
    },
    tap: async label => {
      await reveal(enabled(label))
      await pressControl(m, page, enabled(label), label)
    },
    press: async (css, what) => {
      await reveal(css)
      await pressControl(m, page, css, what ?? css)
    },
    key: async key => {
      await m.pressKey({ key: keyName(key) })
    },
    type: async (field, text) => {
      await typeIntoField(m, fieldRef(field), text)
    },
    read,
    until,
    shown: async (css, timeout) => {
      await until(
        `${css} on the page`,
        (selector: string) => document.querySelector(selector) != null,
        [css],
        { timeout }
      )
    },
    gone: async (css, timeout) => {
      await until(
        `${css} to go`,
        (selector: string) =>
          Array.from(document.querySelectorAll(selector)).every(node => {
            const r = node.getBoundingClientRect()
            return (
              !node.checkVisibility({ visibilityProperty: true }) ||
              r.width === 0 ||
              r.height === 0
            )
          }),
        [css],
        { timeout }
      )
    },
    box,
    still: async css => {
      const end = Date.now() + 15000
      let last = await box(css)
      for (let same = 0; same < 3;) {
        if (Date.now() > end) throw new Error(`${css} never stopped moving`)
        await pause(100)
        const next = await box(css)
        same =
          Math.abs(next.x - last.x) < 0.5 &&
          Math.abs(next.y - last.y) < 0.5 &&
          Math.abs(next.width - last.width) < 0.5 &&
          Math.abs(next.height - last.height) < 0.5
            ? same + 1
            : 0
        last = next
      }
      return last
    },
    idle: async () => {
      await until('the page to stop animating', () =>
        document
          .getAnimations()
          .every(animation => animation.playState !== 'running')
      )
    },
    menu: async label => {
      await rosters.tap('Open scoring menu')
      await rosters.tap(label)
    },
    rosters: async tab => {
      await rosters.menu('Set Team Rosters')
      await rosters.shown('[aria-label="Save Rosters"]')
      if (tab != null) await rosters.tap(tab)
    },
    down: async (at, type = 'mouse') => {
      held = type
      await m.pointerDown({
        x: Math.round(at.x),
        y: Math.round(at.y),
        pointerType: type
      })
    },
    move: async (to, steps = 1) => {
      if (held == null) throw new Error('No press is held to move')
      await m.pointerMove({
        x: Math.round(to.x),
        y: Math.round(to.y),
        pointerType: held,
        steps
      })
    },
    up: async () => {
      if (held == null) throw new Error('No press is held to let go')
      const type = held
      held = undefined
      await m.pointerUp({ pointerType: type })
    },
    wheel: async (what, at, ticks, done, args = []) => {
      const end = Date.now() + 15000
      for (;;) {
        if ((await read(done as never, ...args)) === true) return
        if (Date.now() > end) throw new Error(`The scroll never ${what}`)
        await m.evalBrowserScript({
          script: scrollScript(at, ticks * 100),
          output: 'scrolled'
        })
        await pause(100)
      }
    },
    check: async (id, check) => {
      await ctx.checkpoint(id, { readBack: check }, m)
    },
    shot: async name => {
      await m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
    }
  }
  return rosters
}

/** The window the scorer signs in at: `size`, at least a phone's height tall. */
export function signInSize(size: { width: number; height: number }): {
  width: number
  height: number
} {
  return { width: size.width, height: Math.max(size.height, 844) }
}

/**
 * A script for Mason's `evalBrowserScript` that scrolls the nearest
 * scroller under `at` (or the page) by `dy` pixels, as the old test set
 * `scrollTop` itself; answers the scroller's new `scrollTop`.
 */
export function scrollScript(at: Point, dy: number): string {
  return `
    let node = document.elementFromPoint(${Math.round(at.x)}, ${Math.round(at.y)})
    while (node !== null && node !== document.body) {
      const style = getComputedStyle(node)
      if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(style.overflowY)) break
      node = node.parentElement
    }
    const scroller = node === null || node === document.body
      ? document.scrollingElement || document.documentElement
      : node
    scroller.scrollBy(0, ${Math.round(dy)})
    return String(scroller.scrollTop)`
}

/**
 * A script for Mason's `evalBrowserScript` that brings the last visible
 * match of `css` to the middle of its scroller when something drawn over it
 * (a sheet's footer) or the window's edge hides its centre, as the old test's
 * locator click scrolled to it; answers whether it moved it.
 */
export function revealScript(css: string): string {
  return `
    const all = Array.from(document.querySelectorAll(${scriptLiteral(css)})).filter(n => n.checkVisibility())
    const node = all[all.length - 1]
    if (node === undefined) return 'absent'
    const r = node.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) return 'absent'
    const x = r.x + r.width / 2
    const y = r.y + r.height / 2
    const inView = x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight
    if (inView && node.contains(document.elementFromPoint(x, y))) return 'clear'
    node.scrollIntoView({ block: 'center' })
    return 'revealed'`
}

/**
 * Seeds the `scoring-field` world, opens the runner's browser at `size`
 * (with `emulation`, `observeNetwork` among it for a row that asserts on
 * `unexpected`), signs the scorer in through the password form, and
 * opens the world's game on the scoring screen. `prepare` runs on the seeded
 * world before the page opens, for state the page reads as it loads.
 */
export async function openRosters(
  ctx: HarnessContext,
  size: { width: number; height: number },
  emulation: Emulation & WatchOptions = {},
  prepare?: (world: FixtureManifest) => Promise<void>
): Promise<Rosters> {
  const world = await ctx.fixture(WORLD)
  if (prepare != null) await prepare(world)
  return await openOn(ctx, world, size, emulation)
}

/** A second browser on a world the scenario already seeded, as `openRosters` opens one. */
export async function openOn(
  ctx: HarnessContext,
  world: FixtureManifest,
  size: { width: number; height: number },
  emulation: Emulation & WatchOptions = {}
): Promise<Rosters> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no rateLimits control')
  // Each browser signs the scorer in afresh: sign-ins are rate limited.
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  // The sign-in form is laid out for a whole phone: a short window signs in
  // at a phone's height and is then sized as the scenario asks.
  const signIn = signInSize(size)
  const { session: web, page } = await openScoringBrowser(
    ctx,
    signIn,
    emulation
  )
  page.setDefaultTimeout(15000)
  await web.m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn(SCORER, web.m)
  if (signIn.height !== size.height) await web.resize(size)
  // Writes are watched from the scoring screen on: the sign-in's are its own.
  const rosters = rostersOn({ ctx, world, web, asked: emulation, page })
  await rosters.scorer.go(`/games/${world.ids.game}/score`)
  await rosters.shown(enabled('Open scoring menu'), 30000)
  return rosters
}

/**
 * A page script, run before the app's, that counts the light haptics the
 * page asks for: each `navigator.vibrate` pattern goes on
 * `window.gestureHaptics` before the browser's own vibration takes it.
 * `window.gestureHapticsRecorded` says whether the browser vibrates at all;
 * where it does not, nothing is counted.
 */
export const HAPTICS_RECORDER = `(() => {
  window.gestureHaptics = []
  const original = typeof navigator.vibrate === 'function' ? navigator.vibrate.bind(navigator) : undefined
  window.gestureHapticsRecorded = original != null
  if (original == null) return
  Object.defineProperty(navigator, 'vibrate', {
    configurable: true,
    value: pattern => {
      window.gestureHaptics.push(pattern)
      return original(pattern)
    }
  })
})()`

/** The CDP session each page's safe-area override is held on. */
const insetSessions = new WeakMap<object, unknown>()

/**
 * Emulates a phone's safe-area insets on the browser, as it emulates the
 * window's size: Chromium's `Emulation.setSafeAreaInsetsOverride`, which no
 * Mason command sets. Nothing on the page is pressed or changed: the
 * page reads the insets through CSS `env()`, as on a phone. The session is
 * kept, since Chromium drops an override when its session detaches.
 */
export async function emulateSafeArea(
  r: Pick<Rosters, 'page'>,
  insets: { top?: number; bottom?: number; left?: number; right?: number }
): Promise<void> {
  const session = await r.page.createCDPSession()
  insetSessions.set(r.page, session)
  const send = session.send.bind(session) as (
    method: string,
    params: unknown
  ) => Promise<unknown>
  await send('Emulation.setSafeAreaInsetsOverride', { insets })
}

/** Runs one SQL statement on the stack's database, to set the world up. */
export async function seedSql(
  ctx: HarnessContext,
  text: string,
  values: unknown[]
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  await control.sql(text, values)
}

/** Waits until the first element `css` names has the keyboard's focus. */
export async function focused(r: Rosters, css: string): Promise<void> {
  await r.until(
    `${css} focused`,
    (selector: string) =>
      document.activeElement === document.querySelector(selector),
    [css]
  )
}

/**
 * The placeholder sheet: Create Player on the roster, then Create
 * Placeholder Player. The other tabs stay drawn, hidden.
 */
export async function openPlaceholderSheet(r: Rosters): Promise<void> {
  const shown = async (label: string): Promise<boolean> =>
    await r.read((name: string) => {
      const node = document.querySelector(`[aria-label="${name}"]`)
      if (node == null) return false
      const box = node.getBoundingClientRect()
      return (
        node.checkVisibility({ visibilityProperty: true }) &&
        box.width > 0 &&
        box.height > 0
      )
    }, label)
  if (!(await shown('First Name')) && !(await shown('Create Player')))
    await r.tap('Roster')
  if (!(await shown('First Name'))) {
    await r.tap('Create Player')
    await r.shown('[aria-label="First Name"]')
  }
  await r.tap('Create Placeholder Player')
  await r.shown('[aria-label="Number of placeholder players"]')
}

/**
 * Makes `count` placeholder players: the count chosen from the keyboard
 * (Home for one, End for sixteen) once a press on the chosen row has
 * focused the list, then Create, which closes the player sheet too.
 */
export async function addPlaceholders(
  r: Rosters,
  count: 1 | 16
): Promise<void> {
  await openPlaceholderSheet(r)
  await r.shown('[role="dialog"] [aria-label="Number of placeholder players"]')
  await r.press(
    '[aria-label^="Player count "][aria-selected="true"]',
    'the chosen placeholder count'
  )
  await focused(r, '[aria-label="Number of placeholder players"]')
  await r.key(count === 16 ? 'End' : 'Home')
  await r.shown(`[aria-label="Player count ${count}"][aria-selected="true"]`)
  await r.tap('Create')
  await r.gone('[aria-label="Number of placeholder players"]')
  // Making placeholders closes the player sheet; Escape is only for one
  // still open, since on the roster it would close the editor.
  const open = await r.read(
    () => document.querySelector('[aria-label="First Name"]') != null
  )
  if (open) await r.key('Escape')
  await r.gone('[aria-label="First Name"]')
}
