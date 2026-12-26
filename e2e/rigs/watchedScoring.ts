import type { MasonPage } from '../core/masonPage'
import { BlockedError, HarnessError } from '../core/result'
import type { HarnessContext } from '../core/spec'
import { openLines, type PageRequests, requestsNow } from './requestWatch'
import {
  type Rosters,
  rostersOn,
  SCORER,
  WORLD
} from './scoring/port/rosters-and-defense'
import { openScoringBrowser } from './scoring/scoringPage'
import { enabled } from './scoring/webScorer'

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
 * The scorer's browser at `size` on the `scoring-field` world's scoring
 * screen, as `openRosters` opens it with `watchWrites`: reached from the
 * game page by taps and watched from there, for `r.scorer.game.settle`. It
 * signs in at `size` itself, as a Mason browser takes no new size once it is
 * open (mason#68).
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
  const r = rostersOn({
    ctx,
    world,
    web: session,
    page,
    asked: { watchWrites: true }
  })
  await r.scorer.go(`/games/${world.ids.game}/score`)
  await r.shown(enabled('Open scoring menu'), 30000)
  return r
}
