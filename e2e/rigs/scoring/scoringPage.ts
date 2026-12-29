import type { Emulation } from '../../core/browserCdp'
import { type ConsoleEntry, parseConsoleLogs } from '../../core/invariants'
import { NETWORK_LOG_GAP, pageFor as puppeteerPage } from '../../core/masonGap'
import type { MasonPage } from '../../core/masonPage'
import { emulationGap } from '../../core/meshSession'
import { BlockedError } from '../../core/result'
import type { WebSession } from '../../core/spec'
import type { Page } from '../../core/web'
import {
  type FieldDriver,
  installSceneProbe,
  maestroDriver
} from '../fieldPointer'
import { scriptLiteral } from '../pageScript'

/**
 * The scoring rigs' browser: a session, and the page they read. A row that
 * asks for nothing more reads through Mason (`session.web`), so it runs on
 * any Mason browser, a mesh browser among them. A row that asks for what
 * Mason cannot do yet (`emulationGap`: the request log, a script before the
 * page's own) reads the puppeteer page, as before, and a mesh browser is
 * Blocked before it is leased, naming the gap.
 */

/** What a row may ask of the scoring rigs' browser, on top of its window. */
export interface WatchOptions {
  /**
   * Keeps the page's request log (`unexpected`, `stray`, `saves`, `writes`).
   * Only a row that asserts on it asks.
   */
  observeNetwork?: Emulation['observeNetwork']
  /**
   * Accounts for every write of the game's pages from inside them, and for
   * the stored game while they load (`gameWrites.ts`), on any Mason browser:
   * what a row that says "no unexpected write" asks instead. `'bodies'` keeps
   * each write's body as well. The row settles them on its scorer's `game`.
   */
  watchWrites?: boolean | 'bodies'
}

const REACH = 10000
const POLL_MS = 100

/** Set by the page's own React hook (`FIELD_SCENE_PROBE`) or by `findScene`. */
const SCENE_ROOTS = 'qaRoots'

/**
 * Finds the field's three.js state in a page already loaded, and keeps it on
 * `window.qaRoots` in the shape the scene readers walk (`THREE_STATE`). The
 * renderer hands each mesh it draws to a list, and a mesh leads up to its
 * scene and the store that holds the camera and renderer: the next drawn
 * frame's first mesh is enough, and the list's `push` is put back at once.
 * The field draws only when something changes, so one at rest is asked for a
 * frame by a one-pixel change of its canvas's box, undone when it has drawn.
 *
 * Runs in the page. With no field there it leaves no root, as the hook does;
 * a drawn field it cannot read fails, never reading as an empty one.
 */
export async function findScene(reachMs: number): Promise<void> {
  const page = window as any
  // The hook was there before the page: it keeps the roots itself.
  if (page.qaSceneFound !== true) {
    if (page.qaRoots != null) return
    page.qaSceneFound = true
    page.qaRoots = []
  }
  const canvas = document.querySelector<HTMLCanvasElement>(
    '[aria-label="Baseball field"] canvas'
  )
  const known: Array<{ canvas: unknown }> = page.qaRoots
  if (known.some(root => root.canvas === canvas)) return
  page.qaRoots = []
  if (canvas == null) return
  const store = await new Promise<any>(resolve => {
    const lists = Array.prototype as any
    const push = lists.push
    const box = canvas.parentElement!
    const height = box.style.height
    const timers: number[] = []
    const finish = (found: unknown): void => {
      if (lists.push === watched) lists.push = push
      for (const timer of timers) window.clearTimeout(timer)
      box.style.height = height
      resolve(found)
    }
    function watched(this: unknown[], ...items: any[]): number {
      const length = push.apply(this, items)
      let at = items[0] == null ? null : items[0].object
      if (at == null) return length
      while (at.parent != null) at = at.parent
      if (at.isScene === true && at.__r3f != null) {
        const root = at.__r3f.root
        if (root.getState().gl.domElement === canvas) finish(root)
      }
      return length
    }
    lists.push = watched
    timers[0] = window.setTimeout(() => {
      box.style.height = 'calc(100% - 1px)'
    }, 100)
    timers[1] = window.setTimeout(() => {
      finish(undefined)
    }, reachMs)
  })
  if (store != null)
    page.qaRoots = [{ canvas, current: { memoizedProps: { value: store } } }]
  else if (canvas.getAttribute('data-field-ready') === 'true')
    throw new Error('The field drew no frame to read its scene from')
}

/** `source`, a page function, run once the scene it reads has been found. */
function withScene(source: string): string {
  return source.includes(SCENE_ROOTS)
    ? `async (...args) => { await (${findScene.toString()})(${REACH}); return await (${source})(...args) }`
    : source
}

/** A page function whose source is `source`, for `MasonPage` to send. */
export function sent(source: string): (...args: any[]) => any {
  const fn = (): undefined => undefined
  fn.toString = () => source
  return fn
}

/** The source of what puppeteer's `evaluate` takes: a function, or an expression. */
function sourceOf(script: unknown): string {
  return typeof script === 'function'
    ? script.toString()
    : `() => (${String(script)})`
}

/** Keeps the element a page function answers on the page, and answers its place there. */
const KEEP = `const keep = node => {
    if (window.qaKept == null) window.qaKept = []
    const at = window.qaKept.indexOf(node)
    return at === -1 ? window.qaKept.push(node) : at + 1
  }`

/** The members of a puppeteer page that Mason has no way to answer, and why. */
const GAPS: Record<string, string | undefined> = {
  on: NETWORK_LOG_GAP,
  off: NETWORK_LOG_GAP,
  waitForRequest: NETWORK_LOG_GAP,
  waitForResponse: NETWORK_LOG_GAP,
  evaluateOnNewDocument: emulationGap({ beforeLoad: 'a script' })
}

/**
 * The reading half of a puppeteer `Page` over Mason's page reader, with
 * puppeteer's meanings: what the scoring rigs and their specs read with.
 * Anything else a page has is Blocked, naming the Mason gap behind it.
 */
export function readerPage(web: MasonPage): Page {
  let defaultTimeout = 30000
  // The elements handed out, by their place on the page, to hand back in.
  const places = new WeakMap<object, number>()
  const evaluate = async (
    script: unknown,
    ...args: unknown[]
  ): Promise<any> => {
    const kept = args.map(arg =>
      typeof arg === 'object' && arg != null ? (places.get(arg) ?? 0) : 0
    )
    const source = withScene(sourceOf(script))
    if (kept.every(place => place === 0))
      return await web.evaluate(sent(source), ...args)
    return await web.evaluate(
      sent(
        `(kept, ...args) => (${source})(...args.map((arg, i) => kept[i] === 0 ? arg : window.qaKept[kept[i] - 1]))`
      ),
      kept,
      ...args.map((arg, i) => (kept[i] === 0 ? arg : null))
    )
  }
  const waitFor = async (
    source: string,
    timeout: number | undefined,
    args: unknown[],
    pollMs = POLL_MS
  ): Promise<any> =>
    await web.waitFor(
      sent(withScene(source)),
      { timeout: timeout ?? defaultTimeout, pollMs },
      ...args
    )
  const handle = (place: number): unknown => {
    const element = {
      evaluate: async (fn: unknown, ...args: unknown[]) =>
        await evaluate(fn, element, ...args),
      boundingBox: async () =>
        await evaluate((node: Element) => {
          const r = node.getBoundingClientRect()
          return r.width === 0 && r.height === 0
            ? null
            : { x: r.x, y: r.y, width: r.width, height: r.height }
        }, element),
      // The page lets go of it when it goes: nothing to release here.
      dispose: async () => undefined
    }
    places.set(element, place)
    return element
  }
  const page: Record<string, unknown> = {
    evaluate,
    setDefaultTimeout: (timeout: number) => {
      defaultTimeout = timeout
    },
    waitForFunction: async (
      script: unknown,
      options: { timeout?: number; polling?: number | string } = {},
      ...args: unknown[]
    ) => {
      const value = await waitFor(
        sourceOf(script),
        options.timeout,
        args,
        typeof options.polling === 'number' ? options.polling : POLL_MS
      )
      return { jsonValue: async () => value }
    },
    waitForSelector: async (
      css: string,
      options: { visible?: boolean; hidden?: boolean; timeout?: number } = {}
    ) => {
      const state =
        options.hidden === true
          ? 'hidden'
          : options.visible === true
            ? 'visible'
            : 'present'
      const kept = (await waitFor(
        `(css, state) => {
  ${KEEP}
  const node = document.querySelector(css)
  if (node == null) return state === 'hidden'
  if (state === 'present') return keep(node)
  const r = node.getBoundingClientRect()
  const seen = !['hidden', 'collapse'].includes(getComputedStyle(node).visibility) && r.width > 0 && r.height > 0
  return state === 'hidden' ? !seen : seen && keep(node)
}`,
        options.timeout,
        [css, state]
      ).catch((error: unknown) => {
        throw new Error(
          `Waiting for selector ${scriptLiteral(css)} (${state}) failed: ${String(error)}`
        )
      })) as number | true
      return kept === true ? null : handle(kept)
    },
    $: async (css: string) => {
      const kept = (await evaluate(
        sent(`css => {
  ${KEEP}
  const node = document.querySelector(css)
  return node == null ? null : keep(node)
}`),
        css
      )) as number | null
      return kept == null ? null : handle(kept)
    },
    $eval: async (css: string, fn: unknown, ...args: unknown[]) =>
      await evaluate(
        sent(`(css, ...args) => {
  const node = document.querySelector(css)
  if (node == null) throw new Error('failed to find element matching selector ' + css)
  return (${sourceOf(fn)})(node, ...args)
}`),
        css,
        ...args
      ),
    $$eval: async (css: string, fn: unknown, ...args: unknown[]) =>
      await evaluate(
        sent(
          `(css, ...args) => (${sourceOf(fn)})(Array.from(document.querySelectorAll(css)), ...args)`
        ),
        css,
        ...args
      ),
    reload: async () => {
      await web.reload()
      return null
    }
  }
  return new Proxy(page, {
    get(target, name) {
      // `then`, so awaiting the page is no read of it; symbols, so printing it is none.
      if (typeof name === 'symbol' || name === 'then' || name in target)
        return Reflect.get(target, name)
      throw new BlockedError(
        GAPS[name] ??
          `runner:needs-mason-browser: the row uses the puppeteer page's ${name}, which the scoring rigs' Mason page does not have`
      )
    }
  }) as unknown as Page
}

/** What reads an open session: its Mason page, unless `asked` needs puppeteer's. */
export function pageFor(session: WebSession, asked: Emulation = {}): Page {
  if (emulationGap(asked) != null) return session.page
  return watchesNetwork(asked)
    ? puppeteerPage(session, NETWORK_LOG_GAP)
    : readerPage(session.web)
}

/** Whether the rig listens to the page's requests, which it does on puppeteer's page. */
function watchesNetwork(asked: Emulation): boolean {
  return asked.observeNetwork != null && asked.observeNetwork !== false
}

/** The field, driven through Mason, its scene found by whatever reads it. */
export function fieldDriver(m: any): FieldDriver {
  const driver = maestroDriver(m)
  return {
    ...driver,
    evaluate: async <T>(expression: string) =>
      await driver.evaluate<T>(
        expression.includes(SCENE_ROOTS)
          ? `await (${withScene(`() => (${expression})`)})()`
          : expression
      )
  }
}

/**
 * A browser of `size` for the scoring screen, and the page the rigs read.
 * With nothing asked it opens on any Mason browser. The scene probe goes in
 * ahead of a puppeteer page's own scripts; a Mason page's scene is found
 * when it is first read.
 */
export async function openScoringBrowser(
  ctx: {
    browser: (
      size: { width: number; height: number },
      emulation?: Emulation
    ) => Promise<WebSession>
  },
  size: { width: number; height: number },
  { watchWrites: _inPage, ...asked }: Emulation & WatchOptions = {}
): Promise<{ session: WebSession; page: Page }> {
  const session = await ctx.browser(
    size,
    Object.fromEntries(
      Object.entries(asked).filter(([, value]) => value !== undefined)
    )
  )
  const page = pageFor(session, asked)
  if (emulationGap(asked) != null || watchesNetwork(asked))
    await installSceneProbe(page)
  return { session, page }
}

/** A list the request log fills, for `observeNetwork`; without it, every read of it is Blocked. */
export function requestList<T>(asked: WatchOptions, what: string): T[] {
  if (asked.observeNetwork === true) return []
  return new Proxy<T[]>([], {
    get() {
      throw unwatched(what)
    }
  })
}

/** The most console entries Mason keeps; past it the oldest are gone. */
const CONSOLE_KEPT = 10000

/** Every exception the page has left uncaught, from Mason's console log. */
export async function uncaughtErrors(m: any): Promise<string[]> {
  const { data } = await m.getConsoleLogs({ output: 'pageErrors' })
  // No log is not an empty one: a row asserts that nothing is in it.
  if (data == null) throw new Error('Mason answered no console log')
  const entries: ConsoleEntry[] = parseConsoleLogs(data)
  if (entries.length >= CONSOLE_KEPT)
    throw new Error(
      `The console log is full (${entries.length} entries): its oldest errors may be gone`
    )
  return entries
    .filter(entry => entry.level === 'exception')
    .map(entry => String(entry.message))
}

/** Why a row that never asked for the request log cannot read `what`. */
export function unwatched(what: string, other = ''): BlockedError {
  return new BlockedError(
    `${NETWORK_LOG_GAP}; the row reads ${what} and did not ask for ${other}observeNetwork`
  )
}
