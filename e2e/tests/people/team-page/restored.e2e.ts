import { expect } from 'chai'

import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import {
  absent,
  apiAs,
  contains,
  fill,
  openWeb,
  tap,
  tokenOf,
  type WebPage
} from '../../../rigs/people/pageSteps'

/**
 * The restored team page on the web: Home's game pills at phone widths, the
 * team's five sections and its gear-only management with Back and Forward,
 * every address that reaches the page, the standings' placeholder key, the
 * public page a visitor sees, a narrow window, a new team landing on it, and
 * a declined proposal kept behind the gear. Each scenario seeds its own
 * `team-restoration` world and signs its league admin in.
 */

const WORLD = 'team-restoration'
const WIDE = { width: 1440, height: 1000 }
const TABS = ['Videos', 'Schedule', 'Team', 'Stats', 'Chats', 'Orgs']
const MEMBERS_ONLY =
  'You need to be a member of this team to see individual player stats.'

interface Restored {
  world: FixtureManifest
  ids: Record<string, string>
  hawks: string
  /** Demo Hawks' row on Home: team, division and record. */
  homeRow: string
  web: WebPage
  api: (
    account: FixtureAccount,
    method: string,
    path: string,
    body?: unknown
  ) => ReturnType<typeof apiAs>
}

/** Seeds the world and signs its admin in on a window of `size`. */
async function restored(ctx: HarnessContext, size = WIDE): Promise<Restored> {
  const world = await ctx.fixture(WORLD)
  const web = await openWeb(ctx, size, 'admin')
  await contains(web.page, 'YOUR TEAMS')
  const tokens = new Map<string, string>()
  const { ids } = world
  return {
    world,
    ids,
    hawks: ids.teamAName,
    homeRow: `${ids.teamAName}, ${ids.divisionAName} · 2–1–1`,
    web,
    api: async (account, method, path, body) => {
      let token = tokens.get(account.email)
      if (token == null) {
        token = await tokenOf(web.origin, account)
        tokens.set(account.email, token)
      }
      return await apiAs(web.origin, token, method, path, body)
    }
  }
}

/** The page's section tabs, in order. */
async function tabsOf(web: WebPage): Promise<Array<string | null>> {
  return await web.page.evaluate(() =>
    [
      ...document.querySelectorAll('[aria-label="Team sections"] [role="tab"]')
    ].map(n => n.textContent)
  )
}

/**
 * The restored team shell: its sections, named for `team`, loaded, with the
 * five tabs and no old shortcuts.
 */
async function shell(web: WebPage, team: string): Promise<void> {
  await web.page.waitForSelector('[aria-label="Team sections"]', {
    timeout: 15000
  })
  await contains(web.page, team)
  await web.page.waitForFunction(() => {
    const text = document.body.textContent
    if (text === null) return true
    return !text.includes('Loading…')
  })
  expect(await tabsOf(web)).deep.equals(TABS)
  await absent(web.page, 'Open team videos and stats')
  await absent(web.page, 'Create Game')
}

/** Home's Watch and Box Score keep their whole labels at 360 and 375 pixels. */
async function homePills(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx)
  const { web } = r
  const recent = await r.api(
    r.world.accounts.admin,
    'GET',
    '/events?played=1&limit=1'
  )
  const rows = recent.json() as Array<Record<string, unknown>>
  expect(rows).length(1)
  // Home shows a game started less than three days ago: an hour ago.
  await web.m.mockNetwork({
    url: '*/api/v1/events*played=1*',
    response: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([
        {
          ...rows[0],
          videoCount: 1,
          startAt: new Date(Date.now() - 60 * 60 * 1000).toISOString()
        }
      ])
    }
  })
  for (const width of [360, 375]) {
    await web.session.resize({ width, height: 874 })
    await web.visit('/')
    await contains(web.page, 'Box Score')
    await web.page.evaluate(async () => await document.fonts.ready)
    const labels = await web.page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .filter(
          node =>
            node.textContent !== null &&
            /(?:Watch|Box Score)$/.test(node.textContent)
        )
        .map(node => {
          const label = [...node.querySelectorAll<HTMLElement>('*')].find(
            child =>
              child.children.length === 0 &&
              (child.textContent === 'Watch' ||
                child.textContent === 'Box Score')
          )!
          const range = document.createRange()
          range.selectNodeContents(label)
          return {
            label: label.textContent,
            text: range.getBoundingClientRect().width,
            available: label.getBoundingClientRect().width,
            left: node.getBoundingClientRect().left,
            right: node.getBoundingClientRect().right
          }
        })
    )
    await ctx.checkpoint(`home-pills-${width}`, {
      expect: [{ text: 'Watch' }, { text: 'Box Score' }],
      readBack: async () => {
        expect(labels).length(2)
        for (const label of labels) {
          expect(label.text, `${width}px ${label.label}`).at.most(
            label.available + 1
          )
          expect(label.left).at.least(0)
          expect(label.right).at.most(width)
        }
      }
    })
  }
}

/**
 * Home's team row opens the five-section shell; Manage is the gear's, Back
 * and Forward move through it without saving, a name is saved on its own,
 * and the page comes back on the tab it left.
 */
async function tabsAndBack(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx)
  const { web, hawks } = r
  const { page, m } = web
  await ctx.checkpoint('home-nav-after', { expect: [{ text: r.homeRow }] }, m)
  await tap(web, r.homeRow)
  await shell(web, hawks)
  await ctx.checkpoint('team-home-after', { expect: [{ text: hawks }] }, m)
  for (const tab of ['Schedule', 'Team', 'Stats', 'Videos']) {
    await tap(web, tab, 'tab')
    await shell(web, hawks)
  }
  await tap(web, 'Schedule', 'tab')
  await tap(web, 'Manage')
  await contains(page, 'TEAM MANAGEMENT')
  await ctx.checkpoint(
    'team-settings-after',
    { expect: [{ text: 'TEAM MANAGEMENT' }] },
    m
  )
  await m.back()
  await contains(page, 'SCHEDULE')
  // Maestro has Back but no Forward: the browser's own history goes forward.
  await m.evalBrowserScript({ script: 'window.history.forward(); return true' })
  await contains(page, 'TEAM MANAGEMENT')
  await m.back()
  await shell(web, hawks)
  expect(page.url()).includes('tab=schedule')
  await contains(page, 'SCHEDULE')
  await tap(web, 'Manage')
  await contains(page, 'TEAM MANAGEMENT')
  for (const label of [
    'Add Person to Team',
    'Create Invite Link',
    'Demo City, Demo Region, US'
  ]) {
    await tap(web, label)
    expect(await page.evaluate(() => document.body.textContent)).not.equals('')
    // The child page has an address of its own, which opens it again.
    await m.openLink({ link: page.url() })
    await contains(
      page,
      label === 'Add Person to Team'
        ? 'Add people'
        : label === 'Create Invite Link'
          ? 'Invite Spectators'
          : 'City'
    )
    await m.back()
    await contains(page, 'TEAM MANAGEMENT')
  }
  // Back leaves a typed name unsaved.
  await fill(web, 'Name', 'Demo Canceled Edit')
  await m.back()
  await shell(web, hawks)
  await contains(page, 'SCHEDULE')
  await absent(page, 'Demo Canceled Edit')
  await tap(web, 'Manage')
  await fill(web, 'Name', 'Demo Renamed Hawks')
  await m.tapOn({
    css: '[aria-label="Add picture"], [aria-label="Change picture"]'
  })
  await tap(web, 'Use initials')
  await tap(web, 'Save photo')
  await tap(web, 'Save name')
  await contains(page, 'Name saved')
  await m.back()
  await page.waitForSelector('[aria-label="Team sections"]', {
    timeout: 15000
  })
  await contains(page, 'Demo Renamed Hawks')
  expect(page.url()).includes('tab=schedule')
  await ctx.checkpoint('renamed', {
    expect: [{ text: 'Demo Renamed Hawks' }],
    readBack: async () => {
      // The legacy read `/teams/<id>/public`, which no server route answers
      // (404); the team's public summary is `GET /teams/<id>`, the read the
      // page itself makes.
      const saved = await r.api(
        r.world.accounts.admin,
        'GET',
        `/teams/${r.ids.teamA}`
      )
      expect(saved.status).equals(200)
      expect(saved.text).includes('Demo Renamed Hawks')
    }
  })
  await tap(web, 'Manage')
  await fill(web, 'Name', hawks)
  await tap(web, 'Save name')
  await contains(page, 'Name saved')
  await m.back()
  await shell(web, hawks)
}

/** Every address that reaches the team opens the same shell. */
async function addresses(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx)
  const { web, hawks, ids } = r
  const open = `Open ${hawks}`
  for (const path of [
    `/teams/${ids.teamA}`,
    `/groups/team/${ids.teamA}`,
    `/teams/${ids.teamA}?tab=roster`,
    `/teams/${ids.teamA}?tab=invalid`
  ]) {
    await web.visit(path)
    await shell(web, hawks)
  }
  await web.visit(`/groups/division/${ids.divisionA}?tab=teams`)
  await web.m.scrollUntilVisible({
    element: { css: `[aria-label="${open}"]` },
    centerElement: true,
    timeout: 15000
  })
  await tap(web, open)
  await shell(web, hawks)
  await web.visit(`/groups/division/${ids.divisionA}`)
  await tap(web, open)
  await shell(web, hawks)
  // A league lists no teams: its Divisions tab opens the team's division.
  await web.visit(`/groups/league/${ids.leagueA}?tab=divisions`)
  await tap(web, `Open ${ids.divisionAName}`)
  await web.page.waitForFunction(
    () => location.pathname.includes('/groups/division/'),
    { timeout: 15000 }
  )
  await tap(web, open)
  await shell(web, hawks)
  await web.visit('/discover')
  await fill(web, 'Search leagues, divisions, teams and people', hawks)
  // Search adds the place to a row's label only when another row shares its
  // name (`openLabel`): the legacy's plain "Demo Hawks" did, this world's
  // nonce-named team does not, unless a second seed on the stack matches.
  await web.m.tapOn({
    css: `[aria-label="${open}"], [aria-label="${open}, Demo City, Demo Region"]`,
    timeout: 15000
  })
  await shell(web, hawks)
  await ctx.checkpoint('search-reaches-team', { expect: [{ text: hawks }] })
}

/** The standings mark the placeholder in both filters, and their name column stays put. */
async function standingsKey(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx)
  const { web, ids } = r
  const { page } = web
  const foxes = `[aria-label="Open ${ids.foxesName}"]`
  await web.visit(`/groups/division/${ids.divisionA}`)
  await contains(page, 'PH means placeholder team.')
  await ctx.checkpoint('division-tabs-after', {
    expect: [{ text: 'PH means placeholder team.' }]
  })
  await ctx.checkpoint('standings-ph-after', {
    expect: [{ text: 'PH means placeholder team.' }],
    readBack: async () => {
      expect(
        await page.evaluate(
          () =>
            document.querySelectorAll('[aria-label="Placeholder team"]').length
        )
      ).equals(1)
    }
  })
  const columnX = async (): Promise<number> =>
    await page.evaluate(
      (css: string) => document.querySelector(css)!.getBoundingClientRect().x,
      foxes
    )
  const frozen = await columnX()
  await tap(web, 'Include Exhibitions', 'tab')
  await contains(page, '.625')
  await ctx.checkpoint('standings-exhibitions', {
    expect: [{ text: '.625' }],
    readBack: async () => {
      expect(await columnX()).equals(frozen)
    }
  })
}

/**
 * A visitor's team page: Videos first, the public schedule and directory,
 * Stats for members only, the private address too, and no private list
 * asked for; a placeholder's page has no Manage.
 */
async function publicShell(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture(WORLD)
  const { ids } = world
  // Observed, so the page's requests reach `requests` below.
  const v = await openWeb(ctx, WIDE, undefined, { observeNetwork: true })
  const { page, m } = v
  const requests: string[] = []
  page.on('request', (request: HTTPRequest) => requests.push(request.url()))
  await v.visit(`/groups/team/${ids.teamA}`)
  await contains(page, 'GAME VIDEO LIBRARY')
  await ctx.checkpoint('public-team-after', {
    expect: [{ text: 'GAME VIDEO LIBRARY' }]
  })
  await tap(v, 'Schedule', 'tab')
  await contains(page, 'SCHEDULE AND RESULTS')
  await ctx.checkpoint('public-team-schedule-after', {
    expect: [{ text: 'SCHEDULE AND RESULTS' }]
  })
  await tap(v, 'Team', 'tab')
  await contains(page, 'TEAM INFORMATION')
  await contains(page, 'ADMINS')
  await ctx.checkpoint('public-team-directory-after', {
    expect: [{ text: 'TEAM INFORMATION' }, { text: 'ADMINS' }]
  })
  await tap(v, 'Stats', 'tab')
  await contains(page, MEMBERS_ONLY)
  await ctx.checkpoint('public-team-stats-after', {
    expect: [{ text: MEMBERS_ONLY }],
    readBack: async () => {
      // No private collection: the public game listing says so (`public=1`).
      expect(
        requests.filter(
          url =>
            /\/teams\/[^/]+\/(games|stats|roster|pitching)/.test(url) &&
            new URL(url).searchParams.get('public') !== '1'
        )
      ).deep.equals([])
    }
  })
  await v.visit(`/teams/${ids.teamA}?tab=team`)
  await contains(page, 'TEAM INFORMATION')
  await v.visit(`/groups/team/${ids.foxes}`)
  await tap(v, 'Stats', 'tab')
  await contains(page, MEMBERS_ONLY)
  await absent(page, 'Manage')
  await ctx.checkpoint(
    'placeholder-public',
    { expect: [{ text: MEMBERS_ONLY }, { text: 'Manage', absent: true }] },
    m
  )
}

/** A narrow window: the team's hero and tabs, and the pending game on its schedule. */
async function narrow(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx, { width: 390, height: 844 })
  const { web } = r
  await tap(web, r.homeRow)
  await contains(web.page, 'GAME VIDEO LIBRARY')
  await tap(web, 'Schedule', 'tab')
  await contains(web.page, 'Pending approval')
  await ctx.checkpoint('narrow-pending', {
    expect: [{ text: 'Pending approval' }]
  })
}

/** A team just created opens on the restored team page. */
async function creationLands(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx)
  const { web } = r
  const { page, m } = web
  await web.visit('/')
  await tap(web, 'Create Team')
  await fill(web, 'Team name', 'Demo Created Team')
  await tap(web, 'Continue')
  await tap(web, 'Location not set, Add a city')
  // The legacy searched Google for Austin, Texas; the stack's Places
  // stand-in answers every city search with Springfield, Illinois.
  await fill(web, 'City', 'Springfield')
  await m.tapOn({ css: '[aria-label^="Choose Springfield,"]', timeout: 15000 })
  await contains(page, 'Save to use Springfield')
  await tap(web, 'Save')
  await contains(page, 'Springfield, Illinois')
  await tap(web, 'Continue')
  await tap(web, 'Use initials')
  await tap(web, 'Continue')
  await tap(web, 'Create Team')
  await contains(page, 'Demo Created Team')
  await page.waitForSelector('[aria-label="Team sections"]')
  // In no league and no division yet, it has no Orgs tab.
  expect(await tabsOf(web)).deep.equals(TABS.filter(tab => tab !== 'Orgs'))
  await absent(page, 'Open team videos and stats')
  await absent(page, 'Create Game')
  await ctx.checkpoint('created-team', {
    expect: [{ text: 'Demo Created Team' }]
  })
}

/**
 * A declined proposal leaves the schedule and stays behind the gear, where
 * it opens its request and is deleted.
 */
async function declinedBehindGear(ctx: HarnessContext): Promise<void> {
  const r = await restored(ctx)
  const { web, hawks, ids } = r
  const { page, m } = web
  await web.visit(`/teams/${ids.teamA}?tab=schedule`)
  await shell(web, hawks)
  await contains(page, 'Pending approval')
  const declined = await r.api(
    r.world.accounts.visitorsAdmin,
    'POST',
    `/game-requests/${ids.pendingId}/decline`,
    {}
  )
  expect(declined.status, declined.text).equals(200)
  // The page reads again on its scope's change notices; a fresh read shows
  // the declined row gone.
  await web.visit(`/teams/${ids.teamA}?tab=schedule`)
  await shell(web, hawks)
  await page.waitForFunction(
    () => !document.body.innerText.includes('Pending approval')
  )
  expect(page.url()).includes('tab=schedule')
  await tap(web, 'Manage')
  await contains(page, 'Delete declined entry')
  await tap(web, 'Open game proposal')
  await page.waitForFunction(
    (expected: string) => window.location.pathname === expected,
    { timeout: 15000 },
    `/notifications/${ids.pendingId}`
  )
  expect(new URL(page.url()).pathname).equals(`/notifications/${ids.pendingId}`)
  await contains(page, 'Declined')
  await m.back()
  await contains(page, 'Delete declined entry')
  await tap(web, 'Delete declined entry')
  await page.waitForFunction(() => {
    const text = document.body.textContent
    return text !== null && !text.includes('Delete declined entry')
  })
  await ctx.checkpoint('declined-deleted', {
    expect: [{ text: 'Delete declined entry', absent: true }],
    readBack: async () => {
      const proposals = await r.api(
        r.world.accounts.admin,
        'GET',
        `/game-requests?scopeKind=team&scopeId=${encodeURIComponent(ids.teamA)}`
      )
      expect(proposals.json()).deep.equals([])
    }
  })
}

export default defineHarness({
  id: 'people/team-page/restored',
  title:
    'The restored team page: sections, gear-only management, every address, standings key and the public shell',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PublicTeamContent.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/DivisionStandings.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/ManagementCard.tsx',
    'src/server/groups/publicSummary.ts',
    'src/server/schedule/gameApprovals.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'home-pills': homePills,
    'tabs-and-back': tabsAndBack,
    addresses,
    'standings-key': standingsKey,
    'public-shell': publicShell,
    narrow,
    'creation-lands': creationLands,
    'declined-behind-gear': declinedBehindGear
  }
})
