/* The functions sent to the page are transpiled by sucrase, which turns
   ?. and ?? into helpers the page does not have: they must not use them. */
import type { MasonPage } from '../core/masonPage'
import { BlockedError, HarnessError } from '../core/result'
import type { HarnessContext } from '../core/spec'
import {
  installRequestWatch,
  openLines,
  type PageRequests,
  requestsNow
} from './requestWatch'
import {
  type Rosters,
  rostersOn,
  SCORER,
  unexpectedWrite,
  WORLD
} from './scoring/port/rosters-and-defense'
import { openScoringBrowser } from './scoring/scoringPage'
import { enabled } from './scoring/webScorer'

/**
 * What the scoring screen sends, for a row on a browser whose network Mason
 * cannot log (mason#77): the page's own request watch (`requestWatch.ts`),
 * put in on the game page. The way on to the scoring screen is taps, with no
 * document load, so the watch is there for the screen's whole life.
 */

/** Page code: lists every request the watch sees start, from now on. */
function listRequests(): void {
  const state = (window as any).__requestWatch
  const { open } = state
  const push = open.push
  state.sent = []
  open.push = (request: any) => {
    state.sent.push({ method: request.method, url: request.url })
    return push.call(open, request)
  }
}

/** Waits for the page at `path` to be drawn, then watches its requests. */
export async function watchPage(web: MasonPage, path: string): Promise<void> {
  await web.waitFor(
    (path: string) =>
      location.pathname.startsWith(path) &&
      document.querySelector(
        '[aria-label="Score"], [aria-label="Box score"], canvas[data-field-ready="true"]'
      ) != null,
    { timeout: 30000 },
    path
  )
  await web.evaluate(installRequestWatch)
  await web.evaluate(listRequests)
}

/**
 * Every save has been answered: no write to the API has been outstanding or
 * started for half a second. A request to the API that the watch missed
 * fails it, as does a document load that removed the watch. `at` names the
 * wait in a failure. Answers the requests as they stood at the end.
 */
export async function savesAnswered(
  web: MasonPage,
  at: string,
  timeout = 30000
): Promise<PageRequests> {
  const end = Date.now() + timeout
  let requests = await requestsNow(web)
  for (let quiet = 0; quiet < 5;) {
    if (Date.now() > end) {
      const others = openLines(requests, false)
      throw new Error(
        `${at}: saves outstanding after ${timeout / 1000} s: ${openLines(requests, true).join(', ')}; other requests open: ${others.length === 0 ? 'none' : others.join(', ')}`
      )
    }
    await new Promise(resolve => setTimeout(resolve, 100))
    const { writes } = requests
    requests = await requestsNow(web)
    quiet =
      openLines(requests, true).length === 0 && requests.writes === writes
        ? quiet + 1
        : 0
  }
  if (requests.unseen.length > 0)
    throw new HarnessError(
      `${at}: the page's request watch missed ${requests.unseen.join(', ')}`
    )
  return requests
}

/**
 * The writes sent since `watchPage` that the scoring screen makes only by
 * mistake (`unexpectedWrite`), each as "POST /api/v1/…", once every save has
 * been answered.
 */
export async function unexpectedWrites(web: MasonPage): Promise<string[]> {
  const { started } = await savesAnswered(web, 'unexpectedWrites')
  if (started === 0)
    throw new HarnessError('the request watch saw the scoring screen send none')
  const sent = await web.evaluate(
    () =>
      (window as any).__requestWatch.sent as Array<{
        method: string
        url: string
      }>
  )
  return sent
    .map(({ method, url }) => ({ method, path: new URL(url).pathname }))
    .filter(({ method, path }) => unexpectedWrite(method, path))
    .map(({ method, path }) => `${method} ${path}`)
}

/**
 * The scorer's browser at `size` on the `scoring-field` world's scoring
 * screen, as `openRosters` opens it, but reached from the game page by taps
 * and watched from there: `unexpectedWrites(r.web.web)` reads what it sent.
 * It signs in at `size` itself, as a Mason browser takes no new size once it
 * is open (mason#68).
 */
export async function openWatchedRosters(
  ctx: HarnessContext,
  size: { width: number; height: number }
): Promise<Rosters> {
  const world = await ctx.fixture(WORLD)
  const { control, origin } = ctx.stack
  if (control == null)
    throw new BlockedError('this stack has no rateLimits control')
  // Each browser signs the scorer in afresh: sign-ins are rate limited.
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  const { session, page } = await openScoringBrowser(ctx, size)
  page.setDefaultTimeout(15000)
  await session.m.openLink({ link: `${origin}/` })
  await ctx.signIn(SCORER, session.m)
  const r = rostersOn({ ctx, world, web: session, page })
  const path = `/games/${world.ids.game}`
  await session.m.openLink({ link: `${origin}${path}` })
  await watchPage(session.web, path)
  await r.tap('Score')
  await r.tap('Full game scoring')
  await r.shown(enabled('Open scoring menu'), 30000)
  return r
}
