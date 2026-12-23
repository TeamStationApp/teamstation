import type { Emulation } from '../../core/browserCdp'
import type { FixtureManifest } from '../../core/fixtures'
import { HarnessError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import type { HTTPRequest, Page } from '../../core/web'
import type { FieldDriver } from '../fieldPointer'
import { scriptLiteral } from '../pageScript'
import { installRequestWatch, openLines, requestsNow } from '../requestWatch'
import { tapPoint } from '../tapPoint'
import { GameWrites } from './gameWrites'
import {
  fieldDriver,
  openScoringBrowser,
  pageFor,
  sent,
  unwatched,
  type WatchOptions
} from './scoringPage'

/** How a row sees the writes its page has open. It asks for one of them. */
export interface ScorerWatch extends WatchOptions {
  /**
   * Watches the page's requests from inside it (`requestWatch.ts`), on any
   * Mason browser. Only for a row that waits for its own saves once the
   * scoring page is up: a request already under way when `go` has loaded the
   * page is neither counted nor named. A row whose claim covers the page's
   * load, or that reads a status, a body or a frame, needs `observeNetwork`.
   */
  watchRequests?: boolean
}

/** What `watchWrites` needs beside the page: the game, and who reads its stored state. */
export interface WatchedWorld {
  ctx: HarnessContext
  world: FixtureManifest
}

/** The writes a page has sent: how many so far, and those still open. */
interface Writes {
  sent: number
  open: string[]
}

/**
 * The web scoring screen in the runner's own browser, as a scorer works it:
 * every press, drag, key and navigation is a maestro-d command, and the page
 * is only read (where a control is, whether it is still, what the screen
 * says, and, for a row that asks, what it sent).
 */
export interface WebScorer {
  m: any
  page: Page
  session: WebSession
  /**
   * Opens `path` on the stack's web build. With `watchWrites`, the game's
   * page or its scoring screen, both through the game's page, where the watch
   * goes in: the scoring screen is then reached by taps, so all of its life
   * is watched. It fails while the page now open has writes not settled.
   */
  go: (path: string) => Promise<void>
  /** Presses the visible, enabled control labelled `label`, once it is still. */
  click: (label: string) => Promise<void>
  /** Presses the visible control `css` names, once it is still. */
  press: (css: string, what?: string) => Promise<void>
  /** A key, such as `Escape`, `Enter` or `Backspace`. */
  key: (key: string) => Promise<void>
  /** Types `text` into the focused field. */
  type: (text: string) => Promise<void>
  /** The field, driven through maestro-d. */
  field: () => FieldDriver
  /**
   * Writes to the API this page has sent and not had answered; needs
   * `watchRequests` or `observeNetwork`. Under the watch it fails when a
   * request was missed, which shows only once that request has finished:
   * `waitSaved` waits for quiet first.
   */
  writes: () => Promise<number>
  /** Those writes, each as "POST /api/v1/… for 31 s", oldest first. */
  openWrites: () => Promise<string[]>
  /** How many writes it has sent, and those still open. */
  writeLog: () => Promise<Writes>
  /**
   * What the game's pages wrote, and what moved in the stored game; needs
   * `watchWrites`. A row settles each page `go` loads before it loads another
   * or ends.
   */
  readonly game: GameWrites
  /**
   * With `watchWrites`, fails unless the last page's writes were settled: the
   * end of every such row. Without it, nothing.
   */
  finished: () => Promise<void>
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The selector of an enabled control labelled `label`. */
export function enabled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]:not([aria-disabled="true"]):not(:disabled)`
}

type Box = [number, number, number, number] | null

/**
 * The centre of the last visible match of `css` that a pointer at its centre
 * reaches, or null. Scrolled into view first, as a finger would scroll to it.
 */
const LOCATE = `(css) => {
  const all = Array.from(document.querySelectorAll(css)).reverse()
  for (const node of all) {
    if (!node.checkVisibility()) continue
    const r = node.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    const inView = r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth
    if (!inView) return 'scroll'
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    if (!node.contains(document.elementFromPoint(x, y))) {
      // Under something, which may go; or scrolled out of a list of its own.
      for (let box = node.parentElement; box; box = box.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(box)
        const b = box.getBoundingClientRect()
        const scrolls = overflow => overflow === 'auto' || overflow === 'scroll'
        if (scrolls(overflowY) && (y < b.top || y > b.bottom)) return 'scroll'
        if (scrolls(overflowX) && (x < b.left || x > b.right)) return 'scroll'
      }
      return null
    }
    return [r.x, r.y, r.width, r.height]
  }
  return null
}`

/** Finds, waits for and presses a control: the part of `WebScorer` under test. */
export async function pressControl(
  m: any,
  page: Pick<Page, 'evaluate'>,
  css: string,
  what: string,
  timeout = 15000
): Promise<void> {
  const end = Date.now() + timeout
  const locate = async (): Promise<Box | 'scroll'> =>
    (await page.evaluate(`(${LOCATE})(${scriptLiteral(css)})`)) as
      Box | 'scroll'
  let box: Box | 'scroll' = null
  for (let still = 0; still < 3;) {
    if (Date.now() > end) throw new Error(`${what} has no box to press`)
    const next = await locate()
    if (next === 'scroll') {
      await m.evalBrowserScript({
        script: `const all = Array.from(document.querySelectorAll(${scriptLiteral(css)})).filter(n => n.checkVisibility()); all[all.length - 1].scrollIntoView({ block: 'nearest' }); return ''`,
        output: 'scrolled'
      })
      still = 0
      box = null
    } else {
      still =
        next != null && JSON.stringify(next) === JSON.stringify(box)
          ? still + 1
          : 0
      box = next
    }
    await pause(100)
  }
  const [x, y, width, height] = box!
  await m.tapOnPoint(tapPoint({ x: x + width / 2, y: y + height / 2 }))
  // Let a sheet's transition finish before its next control is pressed.
  await pause(350)
}

/** Marks the document a load is about to replace. */
function leavePage(): void {
  ;(window as any).__scorerLeft = true
}

/** Puts the request watch in the page once it is a new one that has its API client. */
const watchLoadedPage = sent(`bodies => {
  if (window.__scorerLeft === true) return false
  if (window.__requestWatch == null) (${installRequestWatch.toString()})(bodies)
  return true
}`)

/**
 * A scorer over an open session: what `openWebScorer` hands back. It reads
 * `page` when given one, else the session's Mason page; the open writes are
 * counted only with `watchRequests` or `watchWrites`, from each `go` on, or
 * `observeNetwork`, on a session opened with it. `watchWrites` needs `watched`,
 * the game's world.
 */
export function webScorer(
  session: WebSession,
  origin: string,
  asked: ScorerWatch & { page?: Page; watched?: WatchedWorld } = {}
): WebScorer {
  const { m } = session
  const watched = asked.observeNetwork === true
  const settles = asked.watchWrites === true || asked.watchWrites === 'bodies'
  const inPage = asked.watchRequests === true || settles
  if (watched && inPage)
    throw new Error(
      'A row relies on observeNetwork or on watchRequests and watchWrites, not both'
    )
  if (settles && asked.watched == null)
    throw new Error('watchWrites needs the world of the game it watches')
  const game = settles
    ? new GameWrites({
        ...asked.watched!,
        web: session.web,
        bodies: asked.watchWrites === 'bodies'
      })
    : undefined
  const page =
    asked.page ?? pageFor(session, watched ? { observeNetwork: true } : {})
  // Each write and when it was sent. A response answers it: puppeteer can
  // hold back requestfinished for a request whose extra-info event never
  // comes, while the response itself has arrived.
  const open = new Map<HTTPRequest, number>()
  let count = 0
  const done = (request: HTTPRequest): void => {
    open.delete(request)
  }
  // Analytics beacons are fire-and-forget and not saves: a slow one must not
  // hold up a wait for the scorer's writes.
  if (watched) {
    page.on('request', request => {
      const url = request.url()
      if (
        request.method() !== 'GET' &&
        url.includes('/api/') &&
        !url.includes('/api/v1/analytics/')
      ) {
        open.set(request, Date.now())
        count++
      }
    })
    page.on('response', response => {
      done(response.request())
    })
    page.on('requestfinished', done)
    page.on('requestfailed', done)
  }
  const writeLog = async (): Promise<Writes> => {
    if (inPage) {
      const requests = await requestsNow(session.web)
      if (requests.unseen.length > 0)
        throw new HarnessError(
          `The page's request watch missed ${requests.unseen.join(', ')}`
        )
      return { sent: requests.writes, open: openLines(requests, true) }
    }
    if (!watched) throw unwatched('its open writes', 'watchRequests or ')
    return {
      sent: count,
      open: [...open.entries()]
        .sort((a, b) => a[1] - b[1])
        .map(([request, sent]) => {
          const url = new URL(request.url())
          const age = Math.round((Date.now() - sent) / 1000)
          return `${request.method()} ${url.pathname} for ${age} s`
        })
    }
  }
  const click = async (label: string): Promise<void> => {
    await pressControl(m, page, enabled(label), label)
  }
  const load = async (path: string, watch: boolean): Promise<void> => {
    if (watch) await session.web.evaluate(leavePage)
    await m.openLink({ link: `${origin}${path}` })
    if (watch)
      await session.web.waitFor(
        watchLoadedPage,
        { timeout: 30000, pollMs: 100 },
        asked.watchWrites === 'bodies'
      )
  }
  return {
    m,
    page,
    session,
    go: async path => {
      if (game == null) {
        await load(path, inPage)
        return
      }
      if (path === '/') {
        // The way to the sign-in, before the game: it is no page of it.
        await game.finished()
        await load(path, false)
        return
      }
      if (path !== game.page && path !== game.score)
        throw new Error(
          `watchWrites watches ${game.page} and its scoring screen, not ${path}`
        )
      await game.leaving()
      await load(game.page, true)
      await game.loaded()
      if (path === game.page) return
      await click('Score')
      await click('Full game scoring')
      await page.waitForFunction(
        `location.pathname === ${scriptLiteral(game.score)}`,
        { timeout: 30000 }
      )
    },
    click,
    press: async (css, what) => {
      await pressControl(m, page, css, what ?? css)
    },
    key: async key => {
      await m.pressKey({ key })
    },
    type: async text => {
      await m.inputText({ text })
    },
    field: () => fieldDriver(m),
    writes: async () => (await writeLog()).open.length,
    openWrites: async () => (await writeLog()).open,
    writeLog,
    get game() {
      if (game == null) throw unwatched("the game's writes", 'watchWrites or ')
      return game
    },
    finished: async () => {
      await game?.finished()
    }
  }
}

/**
 * The stack's web build in a browser at `size`, signed in as `role` of a
 * world the scenario seeded, through the real password form. A row that
 * waits for its saves asks for `watchRequests`; one that says what its pages
 * wrote, for `watchWrites`, with the game's `world`; one that needs the
 * page's requests from its load on, or their answers, for `observeNetwork`.
 */
export async function openWebScorer(
  ctx: HarnessContext,
  role: string,
  size = { width: 1200, height: 900 },
  {
    watchRequests,
    watchWrites,
    world,
    ...asked
  }: Emulation & ScorerWatch & { world?: FixtureManifest } = {}
): Promise<WebScorer> {
  const { session, page } = await openScoringBrowser(ctx, size, asked)
  page.setDefaultTimeout(15000)
  const scorer = webScorer(session, ctx.stack.origin, {
    page,
    observeNetwork: asked.observeNetwork,
    watchRequests,
    watchWrites,
    watched: world == null ? undefined : { ctx, world }
  })
  // The sign-in's page is no scoring page: nothing on it is watched.
  await session.m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn(role, session.m)
  return scorer
}

/**
 * Runs `work` on an open game, then fails unless the writes of its last page
 * were settled: for a rig that opens a game without a `with…` of its own.
 */
export async function accounted<T extends { scorer: WebScorer }>(
  game: T,
  work: (game: T) => Promise<void>
): Promise<void> {
  await work(game)
  await game.scorer.finished()
}

/**
 * No write has been outstanding or sent for half a second, and the screen
 * shows no save. A write the watch missed fails it, never reading as none.
 */
export async function waitSaved(scorer: WebScorer): Promise<void> {
  const end = Date.now() + 30000
  let last = await scorer.writeLog()
  for (let quiet = 0; quiet < 5;) {
    if (Date.now() > end)
      throw new Error(`Saves outstanding after 30 s: ${last.open.join(', ')}`)
    await pause(100)
    const next = await scorer.writeLog()
    quiet = next.open.length === 0 && next.sent === last.sent ? quiet + 1 : 0
    last = next
  }
  await scorer.page.waitForFunction(
    () => document.querySelector('[aria-label="Save status"]') == null,
    { timeout: 30000 }
  )
}
