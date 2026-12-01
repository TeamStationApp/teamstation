/* eslint-disable @typescript-eslint/prefer-optional-chain -- Serialized page callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { navTab, navTabCss } from '../../../../src/test/navTab.e2e'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { HTTPRequest, HTTPResponse } from '../../../core/web'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  absent,
  apiAs,
  chooseDate,
  chooseTime,
  chooseTimezone,
  contains,
  dateOf,
  dayOf,
  fieldValue,
  fill,
  gameRow,
  holding,
  labelWhere,
  type Names,
  namesOf,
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
  WORLD
} from './seasonWeb'

/**
 * A season's pages, its standings and its game settings, on the
 * `season-refinements` world, in browsers and on the Android app:
 *
 * - `public-scheduled-game`, `public-withdrawn-game`,
 *   `public-replaced-game`, `public-recorded-game`: a signed-out visitor
 *   opens a game from the public season schedule in each state, gets the
 *   restricted game page with no member-only reads, and a recording's
 *   preview asks them to sign in instead of playing.
 * - `home-and-navigation` (B1): the admin's Home lists leagues last, the
 *   navigation reads Home, Videos, Schedule, Search, Search explains
 *   itself, and the league page opens its settings; on a phone, Your Teams
 *   and Discover.
 * - `season-tabs-and-retries` (B2): Home's season opens it, its five tabs
 *   and route correction, Stats and Standings recover from a blocked
 *   request, empty Videos, and a visitor sees no stats.
 * - `pending-navigation` (B2): the season's pending row opens its request;
 *   the global and team schedules show it pending.
 * - `standings` (B3), `teams-and-people` (B4).
 * - `public-proposal-opens`: an accepted season proposal is still pending
 *   for its visiting team, whose administrator opens it from the public
 *   schedule.
 * - `settings-preview-cancel` (B5), `approvals` (B6),
 *   `replacement-accepted` and `replacement-declined-replay` (B7),
 *   `immediate-save`, `team-origin-exhibition` and `host-only-proposal`
 *   (B8): the game settings screen and the approvals it starts.
 * - `android-season-pages` (N1) and `android-game-settings` (N2): the same
 *   pages and settings in the Android app.
 *
 * The server's clock is real: the world moved every legacy date by whole
 * days to the day it was seeded, and the dates typed here move with it.
 * Scenarios that need Demo Eagles outside the season's consent (B6–B8) take
 * them out first, as the legacy module did before B6.
 */

const WIDE = { width: 1440, height: 1000 }
const MEDIUM = { width: 1000, height: 900 }
const PHONE = { width: 390, height: 844 }

interface Season {
  ctx: HarnessContext
  world: FixtureManifest
  ids: Record<string, string>
  names: Names
  /** A legacy calendar day, moved as the world moved its dates. */
  day: (iso: string) => string
  seasonPath: string
}

/** Seeds the world for a scenario of `surface`, refused on any other. */
async function seed(
  ctx: HarnessContext,
  surface: 'web-chromium' | 'android-app' = 'web-chromium'
): Promise<Season> {
  if (ctx.surface !== surface)
    throw new BlockedError(`runs on ${surface}, not ${ctx.surface}`)
  const world = await ctx.fixture(WORLD)
  return {
    ctx,
    world,
    ids: world.ids,
    names: namesOf(world),
    day: iso => dayOf(world, iso),
    seasonPath: `/groups/season/${world.ids.season}`
  }
}

/** Demo Eagles leave the season's consent: the opponent must approve now. */
async function eaglesOutside(s: Season): Promise<void> {
  await rows(
    s.ctx,
    'update season_teams set active = false where season_id = $1 and team_id = $2',
    [s.ids.season, s.ids.Eagles]
  )
}

/** The world's teams and requests, for counts no parallel scenario moves. */
async function worldCounts(
  s: Season
): Promise<{ teams: number; requests: number; games: number }> {
  const teamIds = Object.keys(s.names)
    .filter(key => s.ids[key] != null)
    .map(key => s.ids[key])
  const [teams] = await rows(
    s.ctx,
    `select count(*)::int as n from teams
     where id = any($1) or (custodian_type = 'team' and custodian_id = any($1))
       or (custodian_type = 'season' and custodian_id = $2)`,
    [teamIds, s.ids.season]
  )
  const [requests] = await rows(
    s.ctx,
    `select count(*)::int as n from group_requests
     where kind = 'game' and sender_scope_id = any($1)`,
    [[...teamIds, s.ids.season, s.ids.seasonB]]
  )
  const [games] = await rows(
    s.ctx,
    'select count(*)::int as n from games where home_team_id = any($1) or away_team_id = any($1)',
    [teamIds]
  )
  return {
    teams: Number(teams.n),
    requests: Number(requests.n),
    games: Number(games.n)
  }
}

async function openSettings(
  s: Season,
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
  await tap(web, `Choose ${name}`)
  await contains(web, name)
}

/** Waits for a button whose label starts `Choose <name>`, and taps it. */
async function chooseListed(web: WebSession, name: string): Promise<void> {
  await web.page.waitForFunction(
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
  await tap(web, label)
}

/** Scrolls the schedule until every game its header counts is loaded. */
async function allGames(web: WebSession): Promise<void> {
  await web.page.waitForFunction(
    () => {
      const counted = /(\d+) games?/.exec(document.body.innerText)
      const listed = document.querySelectorAll(
        '[data-scene-role="top"] [data-testid="schedule-display-row"]'
      )
      return counted !== null && listed.length >= Number(counted[1])
    },
    { timeout: 30000, polling: 500 }
  )
}

/** Makes a placeholder from the opponent picker: name, place, no picture. */
async function placeholderFromPicker(
  web: WebSession,
  name: string
): Promise<void> {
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
  s: Season,
  visitor: WebSession,
  proposalId: string
): Promise<void> {
  const rowName = `${s.names.Visitors} @ ${s.names.Eagles}`
  await visit(s.ctx, visitor, `${s.seasonPath}?tab=schedule&when=upcoming`)
  await contains(visitor, 'Pending approval')
  const projection = await visitor.page.evaluate(async (path: string) => {
    const response = await fetch(path)
    return await response.json()
  }, `/api/v1/seasons/${s.ids.season}`)
  expect(
    (projection.games as Array<{ pendingRequestId?: string }>).some(
      row => row.pendingRequestId === proposalId
    ),
    'the session authorizes the proposal'
  ).equals(true)
  await visitor.page.waitForFunction(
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
  expect(pathOf(visitor)).equals(`/notifications/${proposalId}`)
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
  if (state === 'recorded')
    await rows(
      ctx,
      `insert into videos (id, game_id, title, kind, status, storage, duration_sec)
       values ($1, $2, 'Demo recording', 'program', 'ready', 'local', 30)`,
      [recording, game]
    )
  const guest = await ctx.browser(MEDIUM, { observeNetwork: true })
  const privateRequests: string[] = []
  const failedGameReads: string[] = []
  guest.page.on('request', (request: HTTPRequest) => {
    const path = new URL(request.url()).pathname
    if (
      /\/api\/v1\/(videos\/[^/]+\/playback|games\/[^/]+\/(box-score|scheduling)|events\/[^/]+\/info|teams$|seasons\/[^/]+\/teams$)/.test(
        path
      )
    )
      privateRequests.push(path)
  })
  guest.page.on('response', (response: HTTPResponse) => {
    const path = new URL(response.url()).pathname
    if (/\/api\/v1\/(games|videos)\//.test(path) && response.status() >= 400)
      failedGameReads.push(`${response.status()} ${path}`)
  })
  await visit(ctx, guest, `${s.seasonPath}?tab=schedule&when=all`)
  const selector = `[data-testid="public-game-${game}"] [role="button"]`
  await guest.page.waitForSelector(selector, { timeout: 30000 })
  const label = await guest.page.$eval(selector, row =>
    row.getAttribute('aria-label')
  )
  if (label == null) throw new Error('Public schedule row has no label')
  await scrollTo(guest, label)
  const read = guest.page.waitForResponse(
    response => new URL(response.url()).pathname === `/api/v1/games/${game}`
  )
  await tap(guest, label)
  const response = await read
  expect(response.status()).equals(200)
  const detail = await response.json()
  expect(detail.nonMemberView).equals(true)
  await contains(guest, s.names.Hawks)
  expect(pathOf(guest)).equals(`/games/${game}`)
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
    expect(privateRequests).deep.equals([])
    expect(await guest.page.$('video')).equals(null)
    await tap(guest, 'Videos', 'tab')
    await guest.page.waitForSelector('[data-testid="gameVideoPreview"]')
    // A guest gets a real recording preview, never a playable media element.
    expect(await guest.page.$('video')).equals(null)
    expect(await guest.page.$('[data-testid="warningSheet"]')).equals(null)
    await tap(guest, 'Play game video')
    await contains(guest, 'Log in / Sign up')
    expect(await guest.page.$('[data-testid="warningSheet"]')).not.equals(null)
    expect(await guest.page.$('video')).equals(null)
  }
  await ctx.checkpoint(`public-game-${state}`, {
    expect: [{ text: holding(s.names.Hawks) }],
    readBack: async () => {
      expect(privateRequests, 'member-only reads').deep.equals([])
      expect(failedGameReads, 'failed game reads').deep.equals([])
    }
  })
}

/** A hierarchy node of the Android app. */
interface Node {
  type?: string
  text?: string
  id?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

function flatten(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/** The Android app, launched fresh on the stack and signed in as the admin. */
async function androidApp(
  ctx: HarnessContext
): Promise<{ m: any; appId: string }> {
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { appId })
  await m.launchApp({ appId, clearState: true })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('admin', m)
  return { m, appId }
}

/** The app's safe band between its header and its tab bar, from the hierarchy. */
function band(nodes: Node[]): {
  top: number
  bottom: number
  width: number
  height: number
} {
  const width = Math.max(
    ...nodes.map(n => (n.bounds == null ? 0 : n.bounds.x + n.bounds.width))
  )
  const height = Math.max(
    ...nodes.map(n => (n.bounds == null ? 0 : n.bounds.y + n.bounds.height))
  )
  const top = Math.max(
    0,
    ...nodes
      .filter(
        n =>
          n.bounds != null &&
          n.bounds.y < height / 4 &&
          (n.text === 'Back' || n.text?.startsWith('Account,') === true)
      )
      .map(n => n.bounds!.y + n.bounds!.height)
  )
  const bottom = Math.min(
    height,
    ...nodes
      .filter(
        n =>
          n.bounds != null &&
          n.bounds.y > height / 2 &&
          ['Home', 'Videos', 'Schedule', 'Search'].includes(n.text ?? '')
      )
      .map(n => n.bounds!.y)
  )
  return { top, bottom, width, height }
}

/** Taps `text` once it sits clear of the header and the tab bar. */
async function nativeTap(m: any, text: string): Promise<void> {
  if (text === 'Search') {
    await m.tapOn({ text, timeout: 15000 })
    return
  }
  try {
    await m.scrollUntilVisible({
      element: { text },
      centerElement: true,
      maxScrolls: 6,
      timeout: 7000
    })
  } catch {
    await m.scrollUntilVisible({
      element: { text },
      centerElement: true,
      direction: 'UP',
      maxScrolls: 20,
      timeout: 15000
    })
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const nodes = flatten(await m.hierarchy())
    const node = nodes.find(n => n.text === text && n.bounds != null)
    if (node?.bounds == null) throw new Error('Native action missing: ' + text)
    const { top, bottom } = band(nodes)
    const center = node.bounds.y + node.bounds.height / 2
    if (center < top + 24) {
      await m.swipe({ start: '50%,35%', end: '50%,75%', duration: 400 })
      continue
    }
    if (center > bottom - 24) {
      await m.swipe({ start: '50%,75%', end: '50%,35%', duration: 400 })
      continue
    }
    await m.tapOn({ text, timeout: 15000 })
    return
  }
  throw new Error('Native action is obscured by navigation: ' + text)
}

/** Types into the field under the heading `label`, then checks it held. */
async function nativeInput(
  m: any,
  label: string,
  value: string
): Promise<void> {
  await m.scrollUntilVisible({
    element: { text: label.toUpperCase() },
    centerElement: true,
    timeout: 15000
  })
  let focused = false
  for (let attempt = 0; attempt < 5; attempt++) {
    const nodes = flatten(await m.hierarchy())
    const heading = nodes.find(
      n => n.text === label.toUpperCase() && n.bounds != null
    )
    const field = nodes
      .filter(
        n =>
          n.type === 'EditText' &&
          n.bounds != null &&
          heading?.bounds != null &&
          n.bounds.y >= heading.bounds.y
      )
      .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
    if (field?.bounds == null) throw new Error('Native field missing: ' + label)
    const { top, bottom, width, height } = band(nodes)
    const center = field.bounds.y + field.bounds.height / 2
    if (center > bottom - 40) {
      await m.swipe({ start: '50%,75%', end: '50%,35%', duration: 400 })
      continue
    }
    if (center < top + 40) {
      await m.swipe({ start: '50%,35%', end: '50%,75%', duration: 400 })
      continue
    }
    await m.tapOn({
      point: `${(100 * (field.bounds.x + field.bounds.width / 2)) / width}%,${(100 * center) / height}%`
    })
    focused = true
    break
  }
  if (!focused) throw new Error('Native field obscured by navigation: ' + label)
  await m.eraseText({ characters: 250 })
  await m.inputText({ text: value })
  const entered = flatten(await m.hierarchy())
  expect(
    entered.some(n => n.type === 'EditText' && n.text === value),
    'Native field retains input: ' + label
  ).equals(true)
  if (entered.some(n => n.id?.includes('inputmethod') === true))
    await m.hideKeyboard()
}

export default defineHarness({
  id: 'schedule/season/pages-and-game-settings',
  title:
    "A season's public and member pages, standings, teams and people, and its games' settings and approvals, on the web and the Android app",
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonPresentation.tsx',
    'src/app/screens/SeasonStandings.tsx',
    'src/app/screens/SeasonScreen.tsx',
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
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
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
      const home = await admin.page.evaluate(() =>
        String(document.body.textContent)
      )
      expect(home.indexOf('YOUR LEAGUES')).greaterThan(home.indexOf('SEASONS'))
      await absent(admin, 'Discover leagues, seasons and teams')
      const navOrder = await admin.page.evaluate(() =>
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
        'Find leagues, seasons, teams and people. Public profiles show location, parent organizations, schedules and results.'
      )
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
    'season-tabs-and-retries': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, '/')
      const seasonLabel = await labelWhere(admin, {
        startsWith: `${s.names.regular},`
      })
      if (seasonLabel == null) throw new Error('Home season action missing')
      await tap(admin, seasonLabel)
      await contains(admin, 'Include Exhibitions')
      await visit(ctx, admin, s.seasonPath)
      await contains(admin, s.names.Foxes)
      const tabs = await admin.page.evaluate(() =>
        Array.from(document.querySelectorAll('[role="tab"]')).map(
          n => n.textContent
        )
      )
      for (const name of ['Standings', 'Schedule', 'Stats', 'Videos', 'Teams'])
        expect(tabs).includes(name)
      await visit(ctx, admin, `/seasons/${s.ids.season}?tab=invalid`)
      await contains(admin, 'Include Exhibitions')
      expect(new URL(admin.page.url()).searchParams.get('tab')).equals(
        'standings'
      )
      await visit(
        ctx,
        admin,
        `/seasons/${s.ids.season}?tab=schedule&when=upcoming`
      )
      await contains(admin, 'Pending approval')
      await tap(admin, 'All', 'tab')
      await contains(admin, '0–7')
      await admin.m.blockNetwork({
        patterns: [`*/api/v1/seasons/${s.ids.season}/stats*`]
      })
      await tap(admin, 'Stats', 'tab')
      await contains(admin, 'Retry stats')
      await admin.m.clearNetworkMocks()
      await tap(admin, 'Retry stats')
      await contains(admin, 'Demo C')
      await tap(admin, 'Videos', 'tab')
      await contains(admin, 'No recorded games here yet.')
      await admin.m.blockNetwork({
        patterns: [
          `*/api/v1/events?season=${encodeURIComponent(s.ids.season)}*`,
          `*/api/v1/seasons/${s.ids.season}/standings*`
        ]
      })
      await visit(ctx, admin, `/seasons/${s.ids.season}?tab=standings`)
      await contains(admin, 'Retry season')
      await contains(admin, 'Retry standings')
      await admin.m.clearNetworkMocks()
      await tap(admin, 'Retry season')
      // Retrying the season removes its error panel and moves the standings
      // retry control: wait for that reflow before finding the second one.
      await admin.page.waitForFunction(
        () => !String(document.body.textContent).includes('Retry season')
      )
      await admin.m.waitForAnimationToEnd()
      await tap(admin, 'Retry standings')
      await contains(admin, '.500')
      await absent(admin, 'Retry season')
      await absent(admin, 'Retry standings')
      const publicView = await ctx.browser(WIDE, { observeNetwork: true })
      const publicRequests: string[] = []
      publicView.page.on('request', (request: HTTPRequest) => {
        publicRequests.push(request.url())
      })
      await visit(ctx, publicView, s.seasonPath)
      await contains(publicView, s.names.regular)
      await absent(publicView, 'BATTING')
      await ctx.checkpoint('public-no-stats', {
        readBack: async () => {
          expect(
            publicRequests.some(url =>
              url.includes(`/seasons/${s.ids.season}/stats`)
            )
          ).equals(false)
        }
      })
    },
    'pending-navigation': async ctx => {
      const s = await seed(ctx)
      const admin = await signedIn(ctx, 'admin', WIDE)
      await visit(ctx, admin, `/seasons/${s.ids.season}`)
      await contains(admin, 'Include Exhibitions')
      await tap(admin, 'Schedule', 'tab')
      await tap(admin, 'Upcoming', 'tab')
      await contains(admin, 'Pending approval')
      const pendingLabel = await labelWhere(admin, {
        includes: [s.names.Visitors, 'Pending approval']
      })
      if (pendingLabel == null) throw new Error('Season pending action missing')
      await scrollTo(admin, pendingLabel)
      await admin.m.waitForAnimationToEnd()
      await tap(admin, pendingLabel)
      await contains(admin, 'Withdraw invitation')
      expect(pathOf(admin)).equals(`/notifications/${s.ids.pending}`)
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
      await visit(ctx, admin, s.seasonPath)
      await contains(admin, s.names.Foxes)
      await contains(admin, '.500')
      const inSeason = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/seasons/${s.ids.season}/standings?includeExhibitions=false`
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
              `/seasons/${s.ids.season}/standings?includeExhibitions=true`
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
      await visit(ctx, admin, s.seasonPath)
      await contains(admin, s.names.Foxes)
      await tap(admin, 'Teams', 'tab')
      await contains(
        admin,
        "These teams are in the season but don't have scheduled games."
      )
      const teamPage = await pageText(admin)
      expect(teamPage.indexOf('EXHIBITION TEAMS')).greaterThan(
        teamPage.indexOf(s.names.Hawks)
      )
      expect(teamPage.indexOf('UNSCHEDULED')).greaterThan(
        teamPage.indexOf(s.names.Visitors)
      )
      expect(teamPage.split(s.names.Hawks).length - 1).equals(1)
      await scrollTo(admin, 'These teams are in the season.*')
      const sticky = await admin.page.evaluate(() => {
        const node = document.querySelector(
          '[data-testid="sticky-season-sections"]'
        )
        const r = node === null ? null : node.getBoundingClientRect()
        return r === null
          ? null
          : { top: r.top, bottom: r.bottom, height: innerHeight }
      })
      expect(sticky?.top).at.least(0)
      expect(sticky?.bottom).lessThan((sticky?.height ?? 0) / 2)
      // The season's people, on its People tab: the league's administrator,
      // inherited and pilled; no Players section, so the child who only
      // plays for the season's Demo Comets is not there.
      await visit(ctx, admin, `/seasons/${s.ids.season}?tab=people`)
      await contains(admin, 'ADMINS')
      await contains(admin, 'League admin')
      await absent(admin, 'PLAYERS')
      await absent(admin, 'Demo CDemo Comets')
      await absent(admin, 'Demo Child Player')
      await ctx.checkpoint('season-people', {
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
          sender: { kind: 'season', id: s.ids.season },
          game: {
            homeTeamId: s.ids.Eagles,
            awayTeamId: s.ids.Visitors,
            seasonId: s.ids.season,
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
      await visit(ctx, admin, `${s.seasonPath}?tab=schedule&when=upcoming`)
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
      await visit(ctx, admin, `/seasons/${s.ids.season}?tab=schedule&when=all`)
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
      await visit(ctx, admin, `/seasons/${s.ids.season}?tab=schedule&when=all`)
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
      await visit(ctx, admin, `/seasons/${s.ids.season}?tab=schedule&when=all`)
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
      await visit(ctx, admin, `${s.seasonPath}?tab=schedule&when=upcoming`)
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
        `insert into games (id, home_team_id, away_team_id, season_id, start_at, venue, status)
         values ($1, $2, $3, $4, $5, 'Demo Decline Field', 'scheduled')`,
        [
          decliningId,
          s.ids.Hawks,
          s.ids.Eagles,
          s.ids.season,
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
        `insert into games (id, home_team_id, away_team_id, season_id, start_at, venue, status)
         values ($1, $2, $3, $4, $5, 'Demo Original', 'scheduled')`,
        [
          saveId,
          s.ids.Hawks,
          s.ids.Comets,
          s.ids.season,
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
      const toast = await admin.page.evaluate(() => {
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
      await admin.page.waitForFunction(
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
      // A team page's game is a scrimmage or exhibition: there is no season
      // to choose, and none is sent.
      await contains(admin, 'always creates a scrimmage/exhibition game')
      await absent(admin, 'Find a season you manage')
      await tap(admin, 'Choose Away Team, Away')
      await fill(admin, 'Search all teams', s.names.Eagles)
      await chooseListed(admin, s.names.Eagles)
      await pickDate(admin, s.day('2026-10-28'))
      await pickTime(admin, '19:00')
      await fill(admin, 'Venue name (optional)', 'Demo Administered Host Field')
      await tap(admin, 'Save')
      await pathMatches(admin, /^\/notifications\//)
      await contains(admin, 'Pending')
      const foreignId = pathOf(admin).split('/').at(-1)!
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
      expect(foreign.terms.game).includes({ seasonId: null, exhibition: true })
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
                'select team_id from season_teams where team_id = $1 and season_id = $2',
                [s.ids.Hawks, s.ids.seasonB]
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
      await visit(ctx, admin, `${s.seasonPath}?tab=schedule&when=upcoming`)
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
      const hostOnlyId = pathOf(admin).split('/').at(-1)!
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
      const publicSeason = await apiAs(
        ctx,
        s.world,
        'visitors',
        'GET',
        `/seasons/${s.ids.season}`
      )
      expect(publicSeason.status).equals(200)
      expect(publicSeason.body.canViewPrivate).equals(false)
      expect(
        (publicSeason.body.games as any[]).find(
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
            seasonId: s.ids.seasonB,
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
    },
    'android-season-pages': async ctx => {
      const s = await seed(ctx, 'android-app')
      const { m, appId } = await androidApp(ctx)
      const open = async (path: string): Promise<void> => {
        await openInApp(m, appId, appLink(path))
      }
      await m.assertVisible({ text: 'Search', timeout: 15000 })
      await navTab(m, 'search')
      await m.assertVisible({ text: 'Discover', timeout: 15000 })
      await open(`/groups/season/${s.ids.season}`)
      await m.assertVisible({ text: 'In-Season', timeout: 15000 })
      await nativeTap(m, 'Schedule')
      await nativeTap(m, 'Upcoming')
      await m.assertVisible({ text: 'Pending approval', timeout: 15000 })
      const pendingAction = flatten(await m.hierarchy()).find(
        n =>
          n.text?.includes(s.names.Visitors) === true &&
          n.text.includes('Pending approval')
      )
      if (pendingAction?.text == null)
        throw new Error('Native pending schedule action is missing')
      await nativeTap(m, pendingAction.text)
      await m.assertVisible({ text: 'Withdraw invitation', timeout: 15000 })
      await open(`/groups/season/${s.ids.season}`)
      await m.assertVisible({ text: 'In-Season', timeout: 15000 })
      await m.swipe({ direction: 'UP', duration: 450 })
      await m.assertVisible({ text: 'Standings', timeout: 15000 })
      await nativeTap(m, 'Include Exhibitions')
      await m.assertVisible({ text: '.625', timeout: 15000 })
      await m.swipe({ direction: 'UP', duration: 450 })
      const docked = flatten(await m.hierarchy()).find(
        n => n.id?.endsWith('sticky-season-sections') === true
      )
      if (docked?.bounds == null)
        throw new Error('Native season strip is missing')
      expect(docked.bounds.y).at.least(250)
      expect(docked.bounds.y).lessThan(400)
      const nameBefore = flatten(await m.hierarchy()).find(
        n => n.text === s.names.Hawks
      )
      expect(nameBefore?.bounds).not.equals(undefined)
      await m.swipe({ direction: 'LEFT', duration: 450 })
      await m.assertVisible({ text: s.names.Hawks, timeout: 15000 })
      const afterTable = flatten(await m.hierarchy())
      const nameAfter = afterTable.find(n => n.text === s.names.Hawks)
      expect(nameAfter?.bounds).not.equals(undefined)
      expect(nameAfter?.bounds?.x).equals(nameBefore?.bounds?.x)
      expect(afterTable.some(n => n.text === 'Away')).equals(true)
      const strip = docked.bounds
      await m.swipe({
        startX: Math.round(strip.x + strip.width * 0.9),
        endX: Math.round(strip.x + strip.width * 0.1),
        startY: Math.round(strip.y + strip.height / 2),
        endY: Math.round(strip.y + strip.height / 2),
        duration: 450
      })
      const teamsTab = flatten(await m.hierarchy()).find(
        n => n.text === 'Teams'
      )
      if (teamsTab?.bounds == null)
        throw new Error('Native Teams tab is missing after horizontal swipe')
      expect(teamsTab.bounds.x + teamsTab.bounds.width).at.most(
        strip.x + strip.width
      )
      await nativeTap(m, 'Teams')
      await m.scrollUntilVisible({
        element: { text: 'EXHIBITION TEAMS' },
        centerElement: true,
        timeout: 15000
      })
      await m.assertVisible({ text: 'EXHIBITION TEAMS', timeout: 15000 })
      await m.scrollUntilVisible({
        element: { text: 'UNSCHEDULED' },
        centerElement: true,
        timeout: 15000
      })
      await ctx.checkpoint(
        'native-team-sections',
        {
          expect: [
            {
              text: "These teams are in the season but don't have scheduled games."
            }
          ]
        },
        m
      )
    },
    'android-game-settings': async ctx => {
      const s = await seed(ctx, 'android-app')
      const started = Date.now()
      const { m, appId } = await androidApp(ctx)
      const open = async (path: string): Promise<void> => {
        await openInApp(m, appId, appLink(path))
      }
      const game = s.ids.game
      await open(`/games/${game}/settings`)
      await m.assertVisible({ text: 'Swap home and away', timeout: 15000 })
      const before = await gameRow(ctx, game)
      await nativeTap(m, 'Swap home and away')
      await nativeTap(m, 'Cancel')
      expect(await gameRow(ctx, game)).deep.equals(before)
      await open(`/games/${game}/settings`)
      await m.scrollUntilVisible({
        element: { text: 'Save' },
        centerElement: true,
        timeout: 15000
      })
      await m.assertVisible({ text: 'Save', timeout: 15000 })
      const count = (await worldCounts(s)).teams
      const preview = `Demo Native Preview ${s.world.nonce}`
      await nativeTap(m, s.names.Eagles)
      await nativeTap(m, 'Create Placeholder Team')
      await nativeInput(m, 'Team name', preview)
      await nativeTap(m, 'Continue')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Cancel')
      expect((await worldCounts(s)).teams).equals(count)
      const opponentName = `Demo Native Opponent ${s.world.nonce}`
      await open(`/games/${game}/settings`)
      await nativeTap(m, s.names.Eagles)
      await nativeTap(m, 'Create Placeholder Team')
      await nativeInput(m, 'Team name', opponentName)
      await nativeTap(m, 'Continue')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Skip')
      await nativeTap(m, 'Save')
      await m.assertVisible({ text: 'Game changes saved', timeout: 15000 })
      await m.assertVisible({ text: opponentName, timeout: 15000 })
      await m.scrollUntilVisible({
        element: { text: 'Event settings' },
        direction: 'UP',
        centerElement: true,
        timeout: 15000
      })
      await m.assertVisible({ text: 'Event settings', timeout: 15000 })
      const placeholder = await rows(
        ctx,
        'select * from teams where name = $1',
        [opponentName]
      )
      expect(placeholder).length(1)
      expect(placeholder[0]).includes({
        kind: 'external',
        custodian_type: 'team',
        custodian_id: s.ids.Hawks
      })
      expect(await gameRow(ctx, game)).includes({
        status: 'cancelled',
        cancellation_reason: 'replacement'
      })
      const [newGame] = await rows(
        ctx,
        'select id from games where away_team_id = $1',
        [placeholder[0].id]
      )
      expect(newGame.id).not.equals(game)
      // The app read the new game: its read is in the API's log.
      const apiLog = ctx.stack.control?.apiLog
      if (apiLog == null)
        throw new BlockedError(
          "waiting on lane 0: the stack's control has no api-log route, which the app's read of the new game is checked in (the legacy proxy counted GET /api/v1/games/<id>)"
        )
      await eventually(async () => {
        const lines = await apiLog(started)
        expect(
          lines.some(line =>
            line.text.includes(`/games/${String(newGame.id)}`)
          ),
          'the app read the new game'
        ).equals(true)
      }, 15000)
      await m.assertNotVisible({ text: 'Game changes saved', timeout: 8000 })
      await open(`/games/${String(newGame.id)}/settings`)
      await nativeTap(m, `Withdraw ${s.names.Hawks} from game`)
      await nativeTap(m, 'Confirm withdrawal')
      await ctx.checkpoint(
        'native-withdrawn',
        {
          expect: [{ text: 'Game changes saved' }],
          readBack: async () => {
            expect(await gameRow(ctx, String(newGame.id))).includes({
              status: 'cancelled',
              cancellation_reason: 'withdrawal',
              withdrawn_by_team_id: s.ids.Hawks
            })
          }
        },
        m
      )
    }
  }
})
