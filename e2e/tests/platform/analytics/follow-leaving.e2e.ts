import { expect } from 'chai'

import { FLUSH_INTERVAL_MS } from '../../../../src/common/observability/queue'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type StackControl
} from '../../../core/spec'
import { typeInto } from '../../../core/typeInto'
import {
  analyticsRowsWhen,
  queryAnalytics,
  readerToken
} from '../../../rigs/platform/analyticsQuery'
import {
  type AnalyticsRow,
  eventsQuery,
  leakedValues,
  rowsOf,
  WEB_APP
} from '../../../rigs/platform/analyticsRows'

/**
 * A follow and an unfollow made just before leaving the page are each
 * counted once: the second account finds a team on Search, taps its button,
 * and the page goes to Account at the moment of the tap, before the server
 * has answered. The server keeps the change, and the stored rows hold one
 * `follow_changed` for it, with the team and which way it went.
 *
 * The stack's database takes `KEEP_MS` over each change of a follow, so the
 * page is gone before the answer whichever machine serves it. That it was is
 * read as the page goes away: one that got its answer first proves nothing,
 * so each way is tried until it once left in time, and every change made on
 * the way must be counted too.
 */

const SEARCH_FIELD = 'Search leagues, divisions, teams and people'
/** How long the database takes to keep a follow or an unfollow. */
const KEEP_MS = 2000
/** How often each way is tried before the run says it never left in time. */
const TRIES = 3
/** Where the page going away leaves what it knew, for the next page. */
const NOTE = 'e2e-follow-left'

/** What the page knew of its follow request as it went away. */
type Left = 'before the answer' | 'after the answer' | 'after it failed'

/** The properties a change's row holds. */
interface Change {
  id: string
  ty: 'team'
  ok: boolean
}

/** The stack's control routes, or blocked: the checks read its database. */
function control(ctx: HarnessContext): StackControl {
  const found = ctx.stack.control
  if (found == null) throw new BlockedError('this stack has no control routes')
  return found
}

/** What the rows say of the changes `userId` made, oldest first. */
function changesBy(rows: AnalyticsRow[], userId: string): unknown[] {
  return rows
    .filter(row => row.event_name === 'follow_changed')
    .filter(row => row.user_id === userId)
    .map(row => row.properties)
}

/**
 * Makes the page leave for Account as soon as the app has handled the next
 * click, and note as it goes whether the request at `path` was answered.
 * Runs in the page.
 */
function leaveOnTap(path: string, note: string): void {
  sessionStorage.removeItem(note)
  // Caught on its way down: the app's button stops the click going up.
  window.addEventListener(
    'click',
    () => {
      setTimeout(() => {
        location.assign('/account')
      }, 0)
    },
    { capture: true, once: true }
  )
  window.addEventListener('pagehide', () => {
    // A request is listed here only once it has ended; one that failed has
    // no status.
    const ended = performance
      .getEntriesByType('resource')
      .filter(entry => new URL(entry.name).pathname.endsWith(path))
      .map(entry => (entry as PerformanceResourceTiming).responseStatus)
    sessionStorage.setItem(
      note,
      ended.length === 0
        ? 'before the answer'
        : ended.some(status => status > 0)
          ? 'after the answer'
          : 'after it failed'
    )
  })
}

/** Has the stack's database, this scenario's alone, take `KEEP_MS` over each follow kept or removed. */
async function keepFollowsSlowly(ctx: HarnessContext): Promise<void> {
  await control(ctx).sql(
    `create function e2e_slow_follow() returns trigger language plpgsql as $$
      begin
        perform pg_sleep(${KEEP_MS / 1000});
        return null;
      end $$`
  )
  await control(ctx).sql(
    'create trigger e2e_slow_follow after insert or delete on follows for each row execute function e2e_slow_follow()'
  )
}

async function followAndUnfollow(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('observability-funnel')
  const { second } = world.accounts
  const { joinTeam, joinTeamName } = world.ids
  // A stack that cannot answer the query is blocked before anything is done.
  const token = await readerToken(ctx.stack.origin, world.accounts.admin)
  const query = eventsQuery({
    since: new Date(Date.now() - 5000).toISOString(),
    app: WEB_APP
  })
  const { m, web } = await ctx.browser({ width: 1280, height: 800 })
  const isFollowed = async (): Promise<boolean> => {
    const { rows } = await control(ctx).sql(
      "select count(*)::int as n from follows where user_id = $1 and group_type = 'team' and group_id = $2",
      [second.userId, joinTeam]
    )
    return rows[0].n === 1
  }

  await keepFollowsSlowly(ctx)
  await m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn('second')

  const made: Change[] = []
  /** The ways that have left before the answer, by `ok`. */
  const proved = new Set<boolean>()
  // A follow and an unfollow take turns, so each way gets every other change.
  while (proved.size < 2) {
    const ok = !(await isFollowed())
    const way = ok ? 'follow' : 'unfollow'
    const tries = made.filter(change => change.ok === ok).length
    if (!proved.has(ok) && tries === TRIES)
      expect.fail(
        `in ${TRIES} tries the page never left before the ${way} was answered`
      )

    await m.openLink({ link: `${ctx.stack.origin}/discover` })
    await typeInto(m, SEARCH_FIELD, joinTeamName)
    const label = `${ok ? 'Follow' : 'Unfollow'} ${joinTeamName}`
    await m.assertVisible({ text: `^${label}$`, timeout: 15_000 })
    await web.evaluate(leaveOnTap, `/me/follows/team/${joinTeam}`, NOTE)
    await m.tapOn({ text: label })
    const left = (await web.waitFor(
      (note: string) =>
        location.pathname === '/account' && sessionStorage.getItem(note),
      { timeout: 30_000 },
      NOTE
    )) as Left
    await m.assertVisible({
      text: `^Account, ${second.displayName}.*`,
      timeout: 30_000
    })

    const line = `${way}: the page left ${left}`
    await eventually(async () => {
      expect(await isFollowed(), `${line}; the server follows`).equals(ok)
    }, 15_000)
    made.push({ id: joinTeam, ty: 'team', ok })
    let stored: unknown[] = []
    try {
      await analyticsRowsWhen(
        ctx.stack.origin,
        token,
        query,
        rows => {
          stored = changesBy(rows, second.userId)
          expect(stored, `${line}; the follow_changed rows`).deep.equals(made)
        },
        30_000
      )
    } finally {
      console.log(
        `${line}; the server ${ok ? 'follows' : 'no longer follows'} the team; follow_changed rows: ${JSON.stringify(stored)}`
      )
    }
    if (left === 'before the answer') proved.add(ok)
  }

  await ctx.checkpoint('each-counted-once', {
    expect: [{ text: `^Account, ${second.displayName}.*` }],
    readBack: async () => {
      // One more flush, in which a second row for a change would arrive.
      await new Promise(resolve => setTimeout(resolve, 2 * FLUSH_INTERVAL_MS))
      const all = await queryAnalytics(ctx.stack.origin, token, query)
      const rows = rowsOf(all, [second.userId])
      expect(changesBy(rows, second.userId)).deep.equals(made)
      expect(
        rows.filter(
          row =>
            row.event_name === 'api_failed' && row.properties.op === 'follow'
        ),
        'follows reported failed'
      ).deep.equals([])
      expect(
        leakedValues(rows, [joinTeamName, second.email, second.password]),
        'private values stored'
      ).deep.equals([])
    }
  })
}

export default defineHarness({
  id: 'platform/analytics/follow-leaving',
  title:
    'A follow and an unfollow made just before leaving the page are each counted once in the analytics',
  kind: 'e2e',
  covers: [
    'src/common/observability/apiEvents.ts',
    'src/common/observability/analyticsClient.ts',
    'src/app/observability/AnalyticsContext.tsx',
    'src/app/observability/lifecycle.ts'
  ],
  stack: 'isolated',
  fixtures: ['observability-funnel'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'follow-and-unfollow': followAndUnfollow }
})
