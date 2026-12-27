/* eslint-disable @typescript-eslint/prefer-optional-chain -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { isWaitTimeout } from '../../../core/masonPage'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss } from '../../../core/webReads'
import { navTabCss } from '../../../rigs/app/navTab'
import { stackControl, stackMedia } from '../../../rigs/media/stackSpace'
import {
  gone,
  selectorLoaded,
  takesTap
} from '../../../rigs/schedule/gameScene'
import {
  absent,
  apiAs,
  chooseDate,
  chooseTime,
  chooseTimezone,
  contains,
  dateOf,
  type Division,
  divisionOf,
  fieldValue,
  fill,
  gameRow,
  holding,
  labelWhere,
  pageText,
  pathMatches,
  pathOf,
  pickDate,
  pickTime,
  pickZone,
  rows,
  scrollTo,
  signedIn,
  storedGame,
  tap,
  visit,
  WORLD,
  worldCounts
} from './divisionWeb'

/**
 * A division's pages, its standings and its game settings, on the
 * `division-refinements` world, in browsers:
 *
 * - `public-scheduled-game`, `public-withdrawn-game`,
 *   `public-replaced-game`, `public-recorded-game`: a signed-out visitor
 *   opens a game from the public division schedule in each state, gets the
 *   restricted game page with no member-only reads, and a recording's
 *   preview asks them to sign in instead of playing.
 * - `home-and-navigation` (B1): the admin's Home lists leagues last, the
 *   navigation reads Home, Videos, Schedule, Search, Search explains
 *   itself, and the league page opens its settings; on a phone, Your Teams
 *   and Discover.
 * - `division-tabs-and-retries` (B2): Home's division opens it, its five tabs
 *   and route correction, Stats and Standings recover from a blocked
 *   request, empty Videos, and a visitor sees no stats.
 * - `pending-navigation` (B2): the division's pending row opens its request;
 *   the global and team schedules show it pending.
 * - `standings` (B3), `teams-and-people` (B4).
 * - `public-proposal-opens`: an accepted division proposal is still pending
 *   for its visiting team, whose administrator opens it from the public
 *   schedule.
 * - `settings-preview-cancel` (B5), `approvals` (B6),
 *   `replacement-accepted` and `replacement-declined-replay` (B7),
 *   `immediate-save`, `team-origin-exhibition` and `host-only-proposal`
 *   (B8): the game settings screen and the approvals it starts.
 *
 * The same pages and settings in the Android app (N1, N2) are
 * `schedule/divisions/android-pages-and-game-settings`, a spec of that
 * surface alone.
 *
 * The server's clock is real: the world moved every legacy date by whole
 * days to the day it was seeded, and the dates typed here move with it.
 * Scenarios that need Demo Eagles outside the division's consent (B6–B8) take
 * them out first, as the legacy module did before B6.
 */

const WIDE = { width: 1440, height: 1000 }
const MEDIUM = { width: 1000, height: 900 }
const PHONE = { width: 390, height: 844 }

/** Seeds the world for a scenario. */
async function seed(ctx: HarnessContext): Promise<Division> {
  return await divisionOf(ctx)
}

/** Demo Eagles leave the division's consent: the opponent must approve now. */
async function eaglesOutside(s: Division): Promise<void> {
  await rows(
    s.ctx,
    'update division_teams set active = false where division_id = $1 and team_id = $2',
    [s.ids.division, s.ids.Eagles]
  )
}

async function openSettings(
  s: Division,
  web: WebSession,
  id: string
): Promise<void> {
  await visit(s.ctx, web, `/games/${id}/settings`)
  await contains(web, 'Swap home and away')
}

/** Replaces the away team `old` with `name`, from the selector that slides up. */
async function choose(
  web: WebSession,
  old: string,
  name: string
): Promise<void> {
  await tap(web, `${old}, Away`)
  await fill(web, 'Search all teams', name)
  // A team already suggested moves when the search is answered.
  await gone(web, '[data-testid="team-suggested"]')
  await takesTap(web, `[aria-label=${JSON.stringify(`Choose ${name}`)}]`)
  await tap(web, `Choose ${name}`)
  await contains(web, name)
}

/** Waits for a button whose label starts `Choose <name>`, and taps it. */
async function chooseListed(web: WebSession, name: string): Promise<void> {
  await web.web.waitFor(
    (start: string) =>
      Array.from(document.querySelectorAll('[role="button"]')).some(n => {
        const label = n.getAttribute('aria-label')
        return label !== null && label.startsWith(start)
      }),
    { timeout: 30000 },
    `Choose ${name}`
  )
  const label = await labelWhere(web, { startsWith: `Choose ${name}` })
  if (label == null) throw new Error(`No choice of ${name}`)
  await takesTap(web, `[aria-label=${JSON.stringify(label)}]`)
  await tap(web, label)
}

/** Scrolls the schedule until every game its header counts is loaded. */
async function allGames(web: WebSession): Promise<void> {
  await web.web.waitFor(
    () => {
      const counted = /(\d+) games?/.exec(document.body.innerText)
      const listed = document.querySelectorAll(
        '[data-scene-role="top"] [data-testid="schedule-display-row"]'
      )
      return counted !== null && listed.length >= Number(counted[1])
    },
    { timeout: 30000, pollMs: 500 }
  )
}

/** Makes a placeholder from the opponent picker: name, place, no picture. */
async function placeholderFromPicker(
  web: WebSession,
  name: string
): Promise<void> {
  // The suggestions push the row down as they arrive.
  await selectorLoaded(web)
  await takesTap(web, '[data-testid="team-create-placeholder"]')
  await tap(
    web,
    'Create Placeholder Team, A team that is not on TeamStation yet'
  )
  await fill(web, 'Team name', name)
  await tap(web, 'Continue')
  await contains(web, 'Demo City')
  await tap(web, 'Continue')
  await tap(web, 'Skip')
}

/**
 * The visiting team's administrator opens their proposal from the shared
 * public schedule, signed in: the row carries the authorized action.
 */
async function openPublicProposal(
  s: Division,
  visitor: WebSession,
  proposalId: string
): Promise<void> {
  const rowName = `${s.names.Visitors} @ ${s.names.Eagles}`
  await visit(s.ctx, visitor, `${s.divisionPath}?tab=schedule&when=upcoming`)
  await contains(visitor, 'Pending approval')
  const projection = await visitor.web.evaluate(async (path: string) => {
    const response = await fetch(path)
    return await response.json()
  }, `/api/v1/divisions/${s.ids.division}`)
  expect(
    (projection.games as Array<{ pendingRequestId?: string }>).some(
      row => row.pendingRequestId === proposalId
    ),
    'the session authorizes the proposal'
  ).equals(true)
  await visitor.web.waitFor(
    (wanted: string) =>
      Array.from(
        document.querySelectorAll(
          '[data-testid="schedule-display-row"][role="button"]'
        )
      ).some(row => {
        const label = row.getAttribute('aria-label')
        return (
          label !== null &&
          label.includes(wanted) &&
          label.includes('Pending approval')
        )
      }),
    { timeout: 15000 },
    rowName
  )
  const label = await labelWhere(visitor, {
    includes: [rowName, 'Pending approval']
  })
  if (label == null) throw new Error('Authorized public proposal row missing')
  await scrollTo(visitor, label)
  await tap(visitor, label)
  await contains(visitor, 'Accept invitation')
  expect(await pathOf(visitor)).equals(`/notifications/${proposalId}`)
}

/** One public game state, opened by a signed-out visitor. */
async function publicGame(
  ctx: HarnessContext,
  state: 'scheduled' | 'withdrawal' | 'replacement' | 'recorded'
): Promise<void> {
  const s = await seed(ctx)
  const game = s.ids.game
  await rows(
    ctx,
    `update games set status = $2, cancellation_reason = $3,
       withdrawn_by_team_id = $4, withdrawn_at = $5 where id = $1`,
    [
      game,
      state === 'recorded'
        ? 'final'
        : state === 'scheduled'
          ? 'scheduled'
          : 'cancelled',
      state === 'withdrawal' || state === 'replacement' ? state : null,
      state === 'withdrawal' ? s.ids.Hawks : null,
      state === 'withdrawal' ? new Date().toISOString() : null
    ]
  )
  const recording = makeId('video')
  // A ready recording of 30 seconds, as the legacy row was, but with its
  // media in the stack's Space: the page asks for its poster, a still cut
  // from it (stills/15.jpg), which a row with no media answers with a 404.
  if (state === 'recorded')
    await stackMedia(stackControl(ctx)).singleFile({
      videoId: recording,
      gameId: game,
      title: 'Demo recording',
      startAt: new Date().toISOString(),
      seconds: 30
    })
  const guest = await ctx.browser(MEDIUM, { observeNetwork: 'bodies' })
  /** The members' reads the page asked for so far: none may be. */
  const privateRequests = async (): Promise<string[]> => {
    const sent = await guest.network.exchanges(
      { url: '/api/v1/' },
      { need: 'sent' }
    )
    expect(sent.length, 'the page asked the API for something').greaterThan(0)
    return sent
      .map(({ path }) => path)
      .filter(path =>
        /\/api\/v1\/(videos\/[^/]+\/playback|games\/[^/]+\/(box-score|scheduling)|events\/[^/]+\/info|teams$|divisions\/[^/]+\/teams$)/.test(
          path
        )
      )
  }
  const failedGameReads = async (): Promise<string[]> => {
    const answered = await guest.network.exchanges({ url: '/api/v1/' })
    return answered.flatMap(({ path, response }) =>
      /\/api\/v1\/(games|videos)\//.test(path) &&
      response != null &&
      response.status >= 400
        ? [`${response.status} ${path}`]
        : []
    )
  }
  await visit(ctx, guest, `${s.divisionPath}?tab=schedule&when=all`)
  const selector = `[data-testid="public-game-${game}"] [role="button"]`
  await waitForCss(guest, selector, { timeout: 30000 })
  const label = await guest.web.evaluate(
    (css: string) => document.querySelector(css)!.getAttribute('aria-label'),
    selector
  )
  if (label == null) throw new Error('Public schedule row has no label')
  await scrollTo(guest, label)
  const since = await guest.network.mark()
  await tap(guest, label)
  const read = await guest.network.waitForResponse(
    {
      url: `/api/v1/games/${game}`,
      where: request =>
        new URL(request.url).pathname === `/api/v1/games/${game}`
    },
    { since, need: 'body' }
  )
  expect(read.response.status).equals(200)
  const detail = guest.network.json(read)
  expect(detail.nonMemberView).equals(true)
  await contains(guest, s.names.Hawks)
  expect(await pathOf(guest)).equals(`/games/${game}`)
  if (state !== 'recorded') {
    await contains(guest, 'Demo Field')
    await contains(guest, 'Sign in to view event information.')
  }
  if (state === 'withdrawal' || state === 'replacement')
    await contains(guest, 'Canceled')
  if (state === 'recorded') {
    expect(
      (detail.videos as Array<{ id: string }>).map(video => video.id)
    ).includes(recording)
    expect(await privateRequests()).deep.equals([])
    expect(await exists(guest, 'video')).equals(false)
    await tap(guest, 'Videos', 'tab')
    await waitForCss(guest, '[data-testid="gameVideoPreview"]')
    // A guest gets a real recording preview, never a playable media element.
    expect(await exists(guest, 'video')).equals(false)
    expect(await exists(guest, '[data-testid="warningSheet"]')).equals(false)
    await tap(guest, 'Play game video')
    await contains(guest, 'Log in / Sign up')
    expect(await exists(guest, '[data-testid="warningSheet"]')).equals(true)
    expect(await exists(guest, 'video')).equals(false)
  }
  await ctx.checkpoint(`public-game-${state}`, {
    expect: [{ text: holding(s.names.Hawks) }],
    readBack: async () => {
      // The paths in the message: chai prints an array of them as Array(n).
      const asked = await privateRequests()
      expect(asked, `member-only reads: ${JSON.stringify(asked)}`).deep.equals(
        []
      )
      const failed = await failedGameReads()
      expect(
        failed,
        `failed game reads: ${JSON.stringify(failed)}`
      ).deep.equals([])
    }
  })
}

export default defineHarness({
  id: 'schedule/divisions/pages-and-game-settings',
  title:
    "A division's public and member pages, standings, teams and people, and its games' settings and approvals, on the web",
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/DivisionStandings.tsx',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/EventSettingsScreen.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/PlaceholderTeamForm.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/server/schedule/gameApprovals.ts',
    'src/server/routes/gameApprovals.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: ['socket-drop', 'wrong-data'],
  manual: false,
  scenarios: {
    'public-scheduled-game': async ctx => {
      await publicGame(ctx, 'scheduled')
    },
    'public-withdrawn-game': async ctx => {
      await publicGame(ctx, 'withdrawal')
    },
    'public-replaced-game': async ctx => {
      await publicGame(ctx, 'replacement')
    },
    'public-recorded-game': async ctx => {
      await publicGame(ctx, 'recorded')
    },
    'home-and-navigation': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await contains(admin, 'YOUR LEAGUES')
      const home = await admin.web.evaluate(() =>
        String(document.body.textContent)
      )
      expect(home.indexOf('YOUR LEAGUES')).greaterThan(
        home.indexOf('DIVISIONS')
      )
      await absent(admin, 'Discover leagues, divisions and teams')
      const navOrder = await admin.web.evaluate(() =>
        Array.from(document.querySelectorAll('[aria-label]'))
          .map(n => n.getAttribute('aria-label'))
          .filter(
            n =>
              n !== null && ['Home', 'Videos', 'Schedule', 'Search'].includes(n)
          )
      )
      expect(navOrder).deep.equals(['Home', 'Videos', 'Schedule', 'Search'])
      await scrollTo(admin, 'YOUR LEAGUES')
      await admin.m.tapOn({ css: navTabCss('search') })
      // The Search tab finds every kind; only Home's "find something to
      // follow" opens it with the following hint.
      await contains(
        admin,
        'Find leagues, divisions, teams and people. Public profiles show location, parent organizations, schedules and results.'
      )
      // Search answers over its socket: the admin's own league comes back.
      await fill(
        admin,
        'Search leagues, divisions, teams and people',
        s.names.leagueA
      )
      await contains(admin, s.names.leagueA)
      await visit(ctx, admin, `/groups/league/${s.ids.league}`)
      await contains(admin, s.names.leagueA)
      await tap(admin, 'League settings')
      await contains(admin, 'Save name')
      const mobile = await signedIn(ctx, 'admin', PHONE)
      await contains(mobile, 'YOUR TEAMS')
      await mobile.m.tapOn({ css: navTabCss('search') })
      await ctx.checkpoint(
        'phone-discover',
        { expect: [{ text: holding('Discover') }] },
        mobile.m
      )
    },
    'division-tabs-and-retries': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, '/')
      // Demo Regular's season shares its name, so its row has no second
      // line: its label is the name alone.
      await waitForCss(
        admin,
        `[role="button"][aria-label=${JSON.stringify(s.names.regular)}]`,
        { timeout: 15000 }
      )
      await tap(admin, s.names.regular)
      await contains(admin, 'Include Exhibitions')
      await visit(ctx, admin, s.divisionPath)
      await contains(admin, s.names.Foxes)
      const tabs = await admin.web.evaluate(() =>
        Array.from(document.querySelectorAll('[role="tab"]')).map(
          n => n.textContent
        )
      )
      for (const name of ['Standings', 'Schedule', 'Stats', 'Videos', 'Teams'])
        expect(tabs).includes(name)
      await visit(ctx, admin, `/divisions/${s.ids.division}?tab=invalid`)
      await contains(admin, 'Include Exhibitions')
      expect(new URL(await admin.web.url()).searchParams.get('tab')).equals(
        'standings'
      )
      await visit(
        ctx,
        admin,
        `/divisions/${s.ids.division}?tab=schedule&when=upcoming`
      )
      await contains(admin, 'Pending approval')
      await tap(admin, 'All', 'tab')
      await contains(admin, '0–7')
      await admin.m.blockNetwork({
        patterns: [`*/api/v1/divisions/${s.ids.division}/stats*`]
      })
      await tap(admin, 'Stats', 'tab')
      await contains(admin, 'Retry stats')
      await admin.m.clearNetworkMocks()
      await tap(admin, 'Retry stats')
      await contains(admin, 'Demo C')
      await tap(admin, 'Videos', 'tab')
      await contains(admin, 'No recorded games here yet.')
      // "Retry division" stands for the division's own reads (DivisionPresentation:
      // `shownError`, the division's teams or the list on show). Its games
      // cannot raise it on the web: a first page of a schedule read with no
      // signal answers from what CachingClient stored, an empty page when
      // nothing was (`storedAnswer` / `chainOf`), never an error. The
      // division's teams (`/divisions/:id/teams`, no stored document) fail as
      // they are blocked. A fresh browser, its reads blocked before it signs
      // in, has nothing of the division kept.
      const fresh = await ctx.browser(WIDE, { observeNetwork: true })
      await fresh.m.openLink({ link: ctx.stack.origin })
      await fresh.m.blockNetwork({
        patterns: [
          `*/api/v1/divisions/${s.ids.division}/teams*`,
          `*/api/v1/events?division=${encodeURIComponent(s.ids.division)}*`,
          `*/api/v1/divisions/${s.ids.division}/standings*`
        ]
      })
      await ctx.signIn('admin', fresh.m)
      await visit(ctx, fresh, `/divisions/${s.ids.division}?tab=standings`)
      await contains(fresh, 'Retry division').catch(async (error: unknown) => {
        // Which reads the block failed, to tell a block that missed from a
        // read the app answered another way.
        const sent = await fresh.network.exchanges({ url: '/api/v1/' })
        const failedReads = sent
          .filter(({ failed }) => failed != null)
          .map(({ path, failed }) => `${path} ${String(failed?.errorText)}`)
        throw new Error(
          `${String(error)}\nfailed requests: ${JSON.stringify(failedReads)}`
        )
      })
      await contains(fresh, 'Retry standings')
      await fresh.m.clearNetworkMocks()
      await tap(fresh, 'Retry division')
      // Retrying the division removes its error panel and moves the standings
      // retry control: wait for that reflow before finding the second one.
      await fresh.web
        .waitFor(
          () => !String(document.body.textContent).includes('Retry division'),
          { timeout: 30000 }
        )
        .catch((error: unknown) => {
          // A page that never answered is the test breaking, as it came.
          if (!isWaitTimeout(error) || error.lastError !== undefined)
            throw error
          expect.fail(`"Retry division" stayed after its tap: ${String(error)}`)
        })
      await fresh.m.waitForAnimationToEnd()
      await tap(fresh, 'Retry standings')
      await contains(fresh, '.500')
      await absent(fresh, 'Retry division')
      // It fades out as the standings it fetched come in.
      await fresh.m.waitForAnimationToEnd()
      await absent(fresh, 'Retry standings')
      const publicView = await ctx.browser(WIDE, { observeNetwork: true })
      await visit(ctx, publicView, s.divisionPath)
      await contains(publicView, s.names.regular)
      await absent(publicView, 'BATTING')
      await ctx.checkpoint('public-no-stats', {
        readBack: async () => {
          const asked = await publicView.network.exchanges(
            { url: '/api/v1/divisions/' },
            { need: 'sent' }
          )
          expect(asked.length, 'its reads were seen').greaterThan(0)
          expect(
            asked.some(({ path }) =>
              path.includes(`/divisions/${s.ids.division}/stats`)
            )
          ).equals(false)
        }
      })
    },
    'pending-navigation': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, `/divisions/${s.ids.division}`)
      await contains(admin, 'Include Exhibitions')
      await tap(admin, 'Schedule', 'tab')
      await tap(admin, 'Upcoming', 'tab')
      await contains(admin, 'Pending approval')
      const pendingLabel = await labelWhere(admin, {
        includes: [s.names.Visitors, 'Pending approval']
      })
      if (pendingLabel == null)
        throw new Error('Division pending action missing')
      await scrollTo(admin, pendingLabel)
      await admin.m.waitForAnimationToEnd()
      await tap(admin, pendingLabel)
      await contains(admin, 'Withdraw invitation')
      expect(await pathOf(admin)).equals(`/notifications/${s.ids.pending}`)
      await visit(ctx, admin, '/schedule?when=upcoming')
      await contains(admin, 'Pending approval')
      await visit(ctx, admin, `/teams/${s.ids.Hawks}?tab=schedule`)
      await ctx.checkpoint('team-schedule-pending', {
        expect: [{ text: holding('Pending approval'), timeout: 30000 }]
      })
    },
    standings: async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, s.divisionPath)
      await contains(admin, s.names.Foxes)
      await contains(admin, '.500')
      const inSeason = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/divisions/${s.ids.division}/standings?includeExhibitions=false`
      )
      expect(
        (inSeason.body as any[]).find(row => row.teamId === s.ids.Hawks)
      ).deep.includes({
        w: 1,
        l: 1,
        t: 1,
        winningPct: 0.5,
        gamesBehind: 1,
        runsFor: 10,
        runsAgainst: 12,
        runDifferential: -2,
        streak: 'L1'
      })
      await tap(admin, 'Include Exhibitions', 'tab')
      await ctx.checkpoint('standings-with-exhibitions', {
        expect: [{ text: holding('.625') }],
        readBack: async () => {
          const overall = (
            await apiAs(
              ctx,
              s.world,
              'admin',
              'GET',
              `/divisions/${s.ids.division}/standings?includeExhibitions=true`
            )
          ).body as any[]
          expect(overall.find(row => row.teamId === s.ids.Hawks)).deep.includes(
            {
              w: 2,
              l: 1,
              t: 1,
              winningPct: 0.625,
              gamesBehind: 0.5,
              runsFor: 17,
              runsAgainst: 12,
              runDifferential: 5,
              streak: 'W1'
            }
          )
          expect(overall.find(row => row.teamId === s.ids.Foxes)).includes({
            teamKind: 'external',
            played: 1
          })
        }
      })
    },
    'teams-and-people': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, s.divisionPath)
      await contains(admin, s.names.Foxes)
      await tap(admin, 'Teams', 'tab')
      await contains(
        admin,
        "These teams are in the division but don't have scheduled games."
      )
      const teamPage = await pageText(admin)
      expect(teamPage.indexOf('EXHIBITION TEAMS')).greaterThan(
        teamPage.indexOf(s.names.Hawks)
      )
      expect(teamPage.indexOf('UNSCHEDULED')).greaterThan(
        teamPage.indexOf(s.names.Visitors)
      )
      expect(teamPage.split(s.names.Hawks).length - 1).equals(1)
      await scrollTo(admin, 'These teams are in the division.*')
      const sticky = await admin.web.evaluate(() => {
        const node = document.querySelector(
          '[data-testid="sticky-division-sections"]'
        )
        const r = node === null ? null : node.getBoundingClientRect()
        return r === null
          ? null
          : { top: r.top, bottom: r.bottom, height: innerHeight }
      })
      expect(sticky?.top).at.least(0)
      expect(sticky?.bottom).lessThan((sticky?.height ?? 0) / 2)
      // The division's people, on its People tab: the league's administrator,
      // inherited and pilled; no Players section, so the child who only
      // plays for the division's Demo Comets is not there.
      await visit(ctx, admin, `/divisions/${s.ids.division}?tab=people`)
      await contains(admin, 'ADMINS')
      await contains(admin, 'League admin')
      await absent(admin, 'PLAYERS')
      await absent(admin, 'Demo CDemo Comets')
      await absent(admin, 'Demo Child Player')
      await ctx.checkpoint('division-people', {
        expect: [{ text: holding('League admin') }]
      })
    },
    'public-proposal-opens': async ctx => {
      const s = await seed(ctx)
      const proposal = await apiAs(
        ctx,
        s.world,
        'admin',
        'POST',
        '/game-requests',
        {
          sender: { kind: 'division', id: s.ids.division },
          game: {
            homeTeamId: s.ids.Eagles,
            awayTeamId: s.ids.Visitors,
            divisionId: s.ids.division,
            startAt: dateOf(s.world, '2026-10-29T19:00:00Z').toISOString(),
            venue: 'Demo Host-only Field',
            status: 'scheduled'
          },
          idempotencyKey: `public-schedule-proposal-${s.world.nonce}`
        }
      )
      expect(proposal.status).equals(201)
      const proposalId = (proposal.body as { id: string }).id
      expect(
        (
          await apiAs(
            ctx,
            s.world,
            'opponent',
            'POST',
            `/game-requests/${proposalId}/accept`,
            {}
          )
        ).status
      ).equals(200)
      const visitor = await signedIn(ctx, 'visitors', MEDIUM)
      await openPublicProposal(s, visitor, proposalId)
      await ctx.checkpoint('proposal-opened', {
        expect: [{ text: 'Accept invitation' }]
      })
    },
    'settings-preview-cancel': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, `/games/${s.ids.game}`)
      await admin.m.assertVisible({ text: 'Event settings', timeout: 15000 })
      await tap(admin, 'Event settings')
      await contains(admin, 'Game Settings')
      const before = await gameRow(ctx, s.ids.game)
      await tap(admin, 'Swap home and away')
      await pickDate(admin, s.day('2026-10-24'))
      await pickTime(admin, '16:45')
      await pickZone(admin, 'America/Los_Angeles')
      await fill(admin, 'Venue name (optional)', 'Preview only field')
      await tap(admin, 'Cancel')
      expect(await gameRow(ctx, s.ids.game)).deep.equals(before)
      await openSettings(s, admin, s.ids.managedGame)
      const preview = `Demo Preview Opponent ${s.world.nonce}`
      const count = (await worldCounts(s)).teams
      await tap(admin, `${s.names.Comets}, Away`)
      await contains(admin, s.names.Unscheduled)
      await placeholderFromPicker(admin, preview)
      await contains(admin, preview)
      await tap(admin, 'Cancel')
      await ctx.checkpoint('nothing-saved', {
        readBack: async () => {
          expect((await worldCounts(s)).teams).equals(count)
          const named = await rows(
            ctx,
            'select id from teams where name = $1',
            [preview]
          )
          expect(named).deep.equals([])
        }
      })
    },
    approvals: async ctx => {
      const s = await seed(ctx)
      await eaglesOutside(s)
      const admin = await signedIn(ctx, 'admin', WIDE)
      const opponent = await signedIn(ctx, 'opponent', WIDE)
      const visitors = await signedIn(ctx, 'visitors', WIDE)
      await openSettings(s, admin, s.ids.managedGame)
      await choose(admin, s.names.Comets, s.names.Visitors)
      await contains(
        admin,
        `An administrator, coach or assistant of ${s.names.Visitors} must approve changes.`
      )
      await tap(admin, 'Save')
      await contains(admin, 'Game proposal sent')
      const [retained] = await rows(
        ctx,
        `select id from group_requests where game_id = $1 and status = 'pending'`,
        [s.ids.managedGame]
      )
      expect(retained, 'the pending change').not.equals(undefined)
      expect((await gameRow(ctx, s.ids.managedGame)).away_team_id).equals(
        s.ids.Comets
      )
      await visit(ctx, admin, `${s.divisionPath}?tab=schedule&when=upcoming`)
      await contains(admin, 'Pending approval')
      await visit(ctx, visitors, `/notifications/${retained.id}`)
      await contains(visitors, s.names.Visitors)
      await tap(visitors, 'Accept invitation')
      await contains(visitors, 'Accepted')
      expect((await gameRow(ctx, s.ids.managedGame)).away_team_id).equals(
        s.ids.Visitors
      )
      const finalId = s.ids.hawksEagles
      await openSettings(s, admin, finalId)
      await fill(admin, 'Venue name (optional)', 'Demo Proposed Final Field')
      await tap(admin, 'Save')
      await contains(admin, 'Game proposal sent')
      const [finalProposal] = await rows(
        ctx,
        `select id from group_requests where game_id = $1 and status = 'pending'`,
        [finalId]
      )
      await visit(
        ctx,
        admin,
        `/divisions/${s.ids.division}?tab=schedule&when=all`
      )
      await scrollTo(
        admin,
        `.*${s.names.Eagles}.*${s.names.Hawks}.*Pending approval.*`
      )
      await contains(admin, 'Pending approval')
      await allGames(admin)
      await absent(admin, '2–5')
      await visit(ctx, opponent, `/notifications/${finalProposal.id}`)
      await tap(opponent, 'Decline invitation')
      await contains(opponent, 'Declined')
      await visit(
        ctx,
        admin,
        `/divisions/${s.ids.division}?tab=schedule&when=all`
      )
      await scrollTo(admin, '2–5')
      await contains(admin, '2–5')
      await openSettings(s, admin, finalId)
      await fill(admin, 'Venue name (optional)', 'Demo Expiring Final Field')
      await tap(admin, 'Save')
      await contains(admin, 'Game proposal sent')
      const [expiring] = await rows(
        ctx,
        `select id from group_requests where game_id = $1 and status = 'pending'`,
        [finalId]
      )
      await rows(
        ctx,
        'update group_requests set sent_at = $2, expires_at = $3 where id = $1',
        [
          expiring.id,
          dateOf(s.world, '2026-09-01T19:00:00Z').toISOString(),
          dateOf(s.world, '2026-09-08T19:00:00Z').toISOString()
        ]
      )
      await visit(
        ctx,
        admin,
        `/divisions/${s.ids.division}?tab=schedule&when=all`
      )
      await scrollTo(admin, '2–5')
      await ctx.checkpoint(
        'expired-shows-score',
        {
          expect: [{ text: holding('2–5') }],
          readBack: async () => {
            expect((await gameRow(ctx, finalId)).venue).equals('Demo Field')
          }
        },
        admin.m
      )
    },
    'replacement-accepted': async ctx => {
      const s = await seed(ctx)
      await eaglesOutside(s)
      const admin = await signedIn(ctx, 'admin', WIDE)
      const opponent = await signedIn(ctx, 'opponent', WIDE)
      const visitors = await signedIn(ctx, 'visitors', WIDE)
      await openSettings(s, admin, s.ids.game)
      await choose(admin, s.names.Eagles, s.names.Visitors)
      await tap(admin, 'Save')
      await contains(admin, 'Game proposal sent')
      const pending = await rows(
        ctx,
        `select id, terms from group_requests where kind = 'game' and status = 'pending'
         and terms->>'replacesGameId' = $1`,
        [s.ids.game]
      )
      expect(pending).length(1)
      const request = pending[0]
      expect(await gameRow(ctx, s.ids.game)).includes({
        status: 'cancelled',
        cancellation_reason: 'replacement'
      })
      await visit(ctx, admin, `${s.divisionPath}?tab=schedule&when=upcoming`)
      await contains(admin, 'Pending approval')
      await contains(admin, 'Canceled')
      await visit(ctx, opponent, '/notifications?history=1')
      await tap(opponent, 'History')
      await contains(opponent, 'Game canceled after an opponent change')
      await visit(ctx, visitors, `/notifications/${request.id}`)
      await tap(visitors, 'Accept invitation')
      await contains(visitors, 'Accepted')
      await ctx.checkpoint('replacement-accepted', {
        readBack: async () => {
          const [accepted] = await rows(
            ctx,
            'select game_id from group_requests where id = $1',
            [request.id]
          )
          expect(accepted.game_id).equals(request.terms.proposedGameId)
          expect(accepted.game_id).not.equals(s.ids.game)
          expect((await gameRow(ctx, s.ids.game)).status).equals('cancelled')
        }
      })
    },
    'replacement-declined-replay': async ctx => {
      const s = await seed(ctx)
      await eaglesOutside(s)
      const admin = await signedIn(ctx, 'admin', WIDE)
      const visitors = await signedIn(ctx, 'visitors', WIDE)
      const decliningId = makeId('game')
      await rows(
        ctx,
        `insert into games (id, home_team_id, away_team_id, division_id, start_at, venue, status)
         values ($1, $2, $3, $4, $5, 'Demo Decline Field', 'scheduled')`,
        [
          decliningId,
          s.ids.Hawks,
          s.ids.Eagles,
          s.ids.division,
          dateOf(s.world, '2026-10-21T18:00:00Z').toISOString()
        ]
      )
      await openSettings(s, admin, decliningId)
      await choose(admin, s.names.Eagles, s.names.Visitors)
      await tap(admin, 'Save')
      await contains(admin, 'Game proposal sent')
      const [declined] = await rows(
        ctx,
        `select * from group_requests where kind = 'game' and status = 'pending'
         and terms->>'replacesGameId' = $1`,
        [decliningId]
      )
      const [key] = await rows(
        ctx,
        `select key from creation_idempotency where response->>'id' = $1`,
        [declined.id]
      )
      const { gameVersion, materialGame } =
        await import('../../../../src/server/schedule/gameApprovals')
      const old = await gameRow(ctx, decliningId)
      const stored = storedGame(old)
      const replayPayload = {
        sender: {
          kind: declined.sender_scope_type,
          id: declined.sender_scope_id
        },
        game: declined.terms.game,
        gameId: decliningId,
        expected: gameVersion({
          ...materialGame(stored),
          status: 'scheduled'
        }),
        initiatingTeamId: declined.initiating_team_id,
        idempotencyKey: key.key
      }
      const replay = await apiAs(
        ctx,
        s.world,
        'admin',
        'POST',
        '/game-requests',
        replayPayload
      )
      expect(replay.status).equals(201)
      expect(replay.body.id).equals(declined.id)
      await visit(ctx, visitors, `/notifications/${declined.id}`)
      await tap(visitors, 'Decline invitation')
      await contains(visitors, 'Declined')
      const proposalCount = (await worldCounts(s)).requests
      const closedReplay = await apiAs(
        ctx,
        s.world,
        'admin',
        'POST',
        '/game-requests',
        replayPayload
      )
      expect(closedReplay.status).equals(201)
      expect(closedReplay.body).includes({
        id: declined.id,
        status: 'declined'
      })
      await ctx.checkpoint('declined-replacement', {
        readBack: async () => {
          expect((await worldCounts(s)).requests).equals(proposalCount)
          expect((await gameRow(ctx, decliningId)).status).equals('cancelled')
          expect(
            await rows(ctx, 'select id from games where id = $1', [
              declined.terms.proposedGameId
            ])
          ).length(0)
        }
      })
    },
    'immediate-save': async ctx => {
      const s = await seed(ctx)
      await eaglesOutside(s)
      const admin = await signedIn(ctx, 'admin', WIDE)
      const saveId = makeId('game')
      await rows(
        ctx,
        `insert into games (id, home_team_id, away_team_id, division_id, start_at, venue, status)
         values ($1, $2, $3, $4, $5, 'Demo Original', 'scheduled')`,
        [
          saveId,
          s.ids.Hawks,
          s.ids.Comets,
          s.ids.division,
          dateOf(s.world, '2026-10-22T18:00:00Z').toISOString()
        ]
      )
      const saved = `Demo Saved Opponent ${s.world.nonce}`
      await openSettings(s, admin, saveId)
      await tap(admin, `${s.names.Comets}, Away`)
      await contains(admin, s.names.Unscheduled)
      await placeholderFromPicker(admin, saved)
      const day = s.day('2026-10-22')
      await chooseDate(admin, 'Date', day)
      await chooseTime(admin, 'Start time', '20:15')
      await chooseTimezone(admin, 'America/Los_Angeles')
      await tap(admin, 'Exhibition', 'switch')
      await tap(admin, 'Save')
      await contains(admin, 'Game changes saved')
      const toast = await admin.web.evaluate(() => {
        const node = Array.from(
          document.querySelectorAll('[role="alert"]')
        ).find(
          n =>
            n.textContent !== null &&
            n.textContent.startsWith('Game changes saved:')
        )
        if (node === undefined) return null
        const r = node.getBoundingClientRect()
        return {
          color: getComputedStyle(node).color,
          background:
            node.parentElement === null
              ? ''
              : getComputedStyle(node.parentElement).backgroundColor,
          bottom: r.bottom,
          height: innerHeight
        }
      })
      expect(toast?.color).equals('rgb(255, 255, 255)')
      expect(toast?.background).equals('rgba(23, 105, 210, 0.82)')
      expect(toast?.bottom).lessThan(toast?.height ?? 0)
      const created = await rows(ctx, 'select * from teams where name = $1', [
        saved
      ])
      expect(created).length(1)
      expect(created[0]).includes({
        kind: 'external',
        custodian_type: 'team',
        custodian_id: s.ids.Comets
      })
      const after = await gameRow(ctx, saveId)
      expect(after.away_team_id).equals(created[0].id)
      expect(after).includes({
        timezone: 'America/Los_Angeles',
        exhibition: true
      })
      expect(
        new Date(after.start_at).toLocaleString('sv-SE', {
          timeZone: 'America/Los_Angeles'
        })
      ).equals(`${day} 20:15:00`)
      await admin.web.waitFor(
        () => !String(document.body.textContent).includes('Game changes saved'),
        { timeout: 8000 }
      )
      await openSettings(s, admin, saveId)
      await fill(admin, 'Venue name (optional)', 'Recoverable draft')
      await rows(
        ctx,
        `update games set venue = 'Another committed field' where id = $1`,
        [saveId]
      )
      await tap(admin, 'Save')
      await contains(admin, 'Review the current game')
      await absent(admin, 'Game changes saved')
      expect(await fieldValue(admin, 'Venue name (optional)')).equals(
        'Recoverable draft'
      )
      await tap(admin, 'Cancel')
      await openSettings(s, admin, saveId)
      await tap(admin, `Withdraw ${s.names.Hawks}`)
      await tap(admin, 'Confirm withdrawal')
      await ctx.checkpoint('withdrawn', {
        expect: [{ text: holding('Game changes saved') }],
        readBack: async () => {
          expect(await gameRow(ctx, saveId)).includes({
            status: 'cancelled',
            cancellation_reason: 'withdrawal',
            withdrawn_by_team_id: s.ids.Hawks
          })
        }
      })
    },
    'team-origin-exhibition': async ctx => {
      const s = await seed(ctx)
      await eaglesOutside(s)
      const admin = await signedIn(ctx, 'admin', WIDE)
      const opponent = await signedIn(ctx, 'opponent', WIDE)
      await visit(ctx, admin, `/teams/${s.ids.Hawks}?tab=schedule`)
      await scrollTo(admin, 'Add Game')
      await tap(admin, 'Add Game')
      // A team page's game is a scrimmage or exhibition: there is no division
      // to choose, and none is sent.
      await contains(admin, 'always creates a scrimmage/exhibition game')
      await absent(admin, 'Find a division you manage')
      await tap(admin, 'Choose Away Team, Away')
      await fill(admin, 'Search all teams', s.names.Eagles)
      await chooseListed(admin, s.names.Eagles)
      await pickDate(admin, s.day('2026-10-28'))
      await pickTime(admin, '19:00')
      await fill(admin, 'Venue name (optional)', 'Demo Administered Host Field')
      await tap(admin, 'Save')
      await pathMatches(admin, /^\/notifications\//)
      await contains(admin, 'Pending')
      const foreignId = (await pathOf(admin)).split('/').at(-1)!
      const [foreign] = await rows(
        ctx,
        'select * from group_requests where id = $1',
        [foreignId]
      )
      expect(foreign).includes({
        sender_scope_type: 'team',
        sender_scope_id: s.ids.Hawks,
        initiating_team_id: s.ids.Hawks,
        status: 'pending'
      })
      expect(foreign.terms.game).includes({
        divisionId: null,
        exhibition: true
      })
      await visit(ctx, opponent, `/notifications/${foreignId}`)
      await tap(opponent, 'Accept invitation')
      await ctx.checkpoint(
        'exhibition-accepted',
        {
          expect: [{ text: holding('Accepted') }],
          readBack: async () => {
            expect(
              await rows(
                ctx,
                'select team_id from division_teams where team_id = $1 and division_id = $2',
                [s.ids.Hawks, s.ids.divisionB]
              )
            ).length(0)
          }
        },
        opponent.m
      )
    },
    'host-only-proposal': async ctx => {
      const s = await seed(ctx)
      await eaglesOutside(s)
      const admin = await signedIn(ctx, 'admin', WIDE)
      const opponent = await signedIn(ctx, 'opponent', WIDE)
      const visitors = await signedIn(ctx, 'visitors', WIDE)
      await visit(ctx, admin, `${s.divisionPath}?tab=schedule&when=upcoming`)
      await tap(admin, 'Create Game')
      await tap(admin, 'Choose Home Team, Home')
      await fill(admin, 'Search all teams', s.names.Eagles)
      await chooseListed(admin, s.names.Eagles)
      await tap(admin, 'Choose Away Team, Away')
      await fill(admin, 'Search all teams', s.names.Visitors)
      await chooseListed(admin, s.names.Visitors)
      await pickDate(admin, s.day('2026-10-29'))
      await pickTime(admin, '19:00')
      await fill(admin, 'Venue name (optional)', 'Demo Host-only Field')
      await tap(admin, 'Save')
      await pathMatches(admin, /^\/notifications\//)
      await contains(admin, 'Pending')
      const hostOnlyId = (await pathOf(admin)).split('/').at(-1)!
      const sides = await rows(
        ctx,
        'select scope_type, approved_by from group_request_sides where request_id = $1',
        [hostOnlyId]
      )
      expect(sides).length(2)
      expect(
        sides.every(
          side => side.scope_type === 'team' && side.approved_by === null
        )
      ).equals(true)
      await absent(admin, 'Accept invitation')
      expect(
        (
          await apiAs(
            ctx,
            s.world,
            'admin',
            'POST',
            `/game-requests/${hostOnlyId}/accept`,
            {}
          )
        ).status
      ).equals(403)
      await visit(ctx, opponent, `/notifications/${hostOnlyId}`)
      await tap(opponent, 'Accept invitation')
      await contains(opponent, 'Pending')
      const publicDivision = await apiAs(
        ctx,
        s.world,
        'visitors',
        'GET',
        `/divisions/${s.ids.division}`
      )
      expect(publicDivision.status).equals(200)
      expect(publicDivision.body.canViewPrivate).equals(false)
      expect(
        (publicDivision.body.games as any[]).find(
          row => row.pendingRequestId === hostOnlyId
        )
      ).not.equals(undefined)
      await openPublicProposal(s, visitors, hostOnlyId)
      await tap(visitors, 'Accept invitation')
      await contains(visitors, 'Accepted')
      const [published] = await rows(
        ctx,
        'select game_id from group_requests where id = $1',
        [hostOnlyId]
      )
      if (published?.game_id == null)
        throw new Error('Accepted host-only proposal has no published game')
      const gameId = String(published.game_id)
      await visit(ctx, admin, `/games/${gameId}?tab=watch`)
      await contains(admin, 'No videos')
      await admin.m.assertNotVisible({ text: 'Event settings' })
      const counts = await worldCounts(s)
      const unauthorizedPlacement = await apiAs(
        ctx,
        s.world,
        'admin',
        'POST',
        '/game-requests',
        {
          sender: { kind: 'team', id: s.ids.Hawks },
          game: {
            homeTeamId: s.ids.Hawks,
            awayTeamId: s.ids.Comets,
            divisionId: s.ids.divisionB,
            startAt: dateOf(s.world, '2026-10-30T19:00:00Z').toISOString(),
            venue: 'Demo Unauthorized Host',
            status: 'scheduled'
          },
          idempotencyKey: `browser-host-placement-denied-${s.world.nonce}`
        }
      )
      expect(unauthorizedPlacement.status).equals(403)
      const { gameVersion, materialGame } =
        await import('../../../../src/server/schedule/gameApprovals')
      const current = await gameRow(ctx, gameId)
      const material = materialGame(storedGame(current))
      const unauthorizedEdit = await apiAs(
        ctx,
        s.world,
        'admin',
        'POST',
        '/game-requests',
        {
          sender: { kind: 'team', id: s.ids.Hawks },
          gameId,
          expected: gameVersion(material),
          game: {
            ...material,
            homeTeamId: s.ids.Hawks,
            awayTeamId: s.ids.Comets
          },
          idempotencyKey: `browser-proposed-owner-edit-denied-${s.world.nonce}`
        }
      )
      expect(unauthorizedEdit.status).equals(403)
      await ctx.checkpoint(
        'authority-held',
        {
          readBack: async () => {
            expect((await gameRow(ctx, gameId)).status).equals('scheduled')
            const after = await worldCounts(s)
            expect(after.requests).equals(counts.requests)
            expect(after.games).equals(counts.games)
          }
        },
        admin.m
      )
    }
  }
})
