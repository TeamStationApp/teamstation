import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { exists, waitForCss } from '../../../core/webReads'
import { overlayScrollbars } from '../../../rigs/motionSession'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  apiAs,
  contains,
  type Division,
  divisionOf,
  gameRow,
  holding,
  pathMatches,
  pathOf,
  rows,
  scrollTo,
  signedIn,
  tap,
  visit,
  WORLD
} from './divisionWeb'

/**
 * A division reads Division everywhere a person meets it, on the
 * `division-refinements` world, in a browser at 1280×800:
 *
 * - `league-to-game` (E1): the admin's Home has a Divisions section, the
 *   search field asks for divisions, Demo League A's page has a Divisions
 *   tab beside its Seasons, and Demo Regular's screen reads Division (a
 *   golden); the thin season's tab, pills and hero row say "season". Its
 *   schedule, one of its final games, its standings and its stats show the
 *   world's rows, and the app asked the API for nothing that is not there.
 *   Its staff chat opens, and is a division chat. The 1.x address of the
 *   division opens the same screen at its new address. With nobody to offer,
 *   Add Existing Player on Demo Hawks' Coach screen and Demo Comets' Add
 *   Player say there are no players on their teams, division or league. The
 *   1.x API path tells the app to update while the new one answers.
 *
 * Each of the screens the rename's before frames show is saved as an after
 * frame in the same state: Home, the empty search field on Discover, the
 * League page's Divisions tab, the division's Standings tab, and the two
 * empty lists of players to add.
 */

const SIZE = { width: 1280, height: 800 }

/** The search field's placeholder. */
const SEARCH_PLACEHOLDER = 'Search leagues, divisions, teams and people'

/**
 * The 1.x name of a division, wherever a person reads it; less the time
 * spans that keep the word: the standings' pill and the scheduler's counts.
 */
const OLD_WORD = /\bseasons?\b/gi
const TIME_SPANS = /\b(?:in|regular)-season\b/gi

/**
 * The thin season's own elements, which say "season" in its 2.0 meaning: the
 * League page's Seasons tab, and each `Open season …` row or pill (the
 * Divisions tab's season pills, the division hero's season row).
 */
const SEASON_ELEMENTS =
  '[role="tab"][aria-label="Seasons"], [aria-label^="Open season "]'

/**
 * Team, division and league tiles, and faces, which the app tints by id
 * (`teamTile.ts`): the world's ids are new each run, so a golden leaves them
 * out. Every one drawn: maestro-d masks one element a selector finds.
 */
const EMBLEMS = [{ css: '[data-testid="emblem"]', every: true }]

/** What a list of players to add says when it has nobody to offer. */
const NO_CANDIDATES =
  'No players on your teams, division or league yet. Type three letters to search all players.'

/** No element's text holds the old word. */
const NO_OLD_WORD = { text: holding('season'), absent: true }

/** The world's names, which carry its nonce: marked by `markNames`. */
const NAMES = [{ css: '[data-e2e-mask="name"]', every: true }]
/** The random slug on a hero card, as `stableGolden` masks it. */
const SLUGS = [{ css: '[data-testid="hero-slug"]', every: true }]

/** `path` and nothing else, as a pattern for `pathMatches`. */
function exactly(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
}

/** Each of the world's team ids, with its name. */
function teamNames(s: Division): Map<string, string> {
  const named = new Map<string, string>()
  for (const [key, name] of Object.entries(s.names)) {
    const id = s.ids[key]
    if (id != null) named.set(id, name)
  }
  return named
}

/**
 * What the screen says in the old word: its text, labels and placeholders,
 * less the thin season's own elements, whole. Each shown one's text is cut
 * from the page's text once, so a second "Seasons" elsewhere still counts;
 * neither its attributes nor its descendants' are read.
 */
async function oldWords(web: WebSession): Promise<string[]> {
  const shown = await web.web.evaluate((exempt: string) => {
    let text = document.body.innerText
    for (const node of Array.from(document.querySelectorAll(exempt))) {
      // An exempt element inside another is cut with it.
      const parent = node.parentElement
      if (parent !== null && parent.closest(exempt) !== null) continue
      if (node.getClientRects().length === 0) continue
      const own = (node as HTMLElement).innerText
      const at = own === '' ? -1 : text.indexOf(own)
      if (at >= 0) text = text.slice(0, at) + text.slice(at + own.length)
    }
    const parts = [text]
    for (const node of Array.from(
      document.querySelectorAll('[aria-label], [placeholder], [title]')
    )) {
      if (node.closest(exempt) !== null) continue
      for (const name of ['aria-label', 'placeholder', 'title']) {
        const value = node.getAttribute(name)
        if (value !== null) parts.push(value)
      }
    }
    return parts.join('\n')
  }, SEASON_ELEMENTS)
  const text = String(shown).replace(TIME_SPANS, '')
  return Array.from(text.matchAll(OLD_WORD), match => {
    const at = match.index ?? 0
    return text.slice(Math.max(0, at - 40), at + 40)
  })
}

/** Nothing on the screen names a division by its old word. */
async function readsDivision(web: WebSession, where: string): Promise<void> {
  const found = await oldWords(web)
  expect(
    found,
    `${where} still names the old word: ${JSON.stringify(found)}`
  ).deep.equals([])
}

/**
 * The texts of the section tabs (the tab list labelled `list`) on the screen
 * on top, and which is selected, once that screen is on top: while a push
 * slides, its screens are incoming and outgoing, and neither is on top. A
 * section's own pills (Standings' In-Season) are tabs too, in a list of
 * their own, and are not read.
 */
async function tabsOnTop(
  web: WebSession,
  list: string
): Promise<{ names: string[]; selected: string[] }> {
  await web.web.waitFor(
    (label: string) =>
      Array.from(
        document.querySelectorAll('[data-scene-role="top"] [role="tablist"]')
      ).some(
        node =>
          node.getAttribute('aria-label') === label &&
          node.querySelector('[role="tab"]') !== null
      ),
    { timeout: 15000 },
    list
  )
  return await web.web.evaluate((label: string) => {
    const names: string[] = []
    const selected: string[] = []
    const tablist = Array.from(
      document.querySelectorAll('[data-scene-role="top"] [role="tablist"]')
    ).find(node => node.getAttribute('aria-label') === label)
    if (tablist === undefined) return { names, selected }
    for (const node of Array.from(tablist.querySelectorAll('[role="tab"]'))) {
      const name = String(node.textContent).trim()
      names.push(name)
      if (node.getAttribute('aria-selected') === 'true') selected.push(name)
    }
    return { names, selected }
  }, list)
}

/**
 * Marks, through maestro-d, every element whose own text carries the
 * world's nonce, so a golden leaves the names out; `unmarkNames` clears the
 * marks. The marks change nothing that is drawn.
 */
async function markNames(web: WebSession, nonce: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const nonce = ${scriptLiteral(nonce)}
      for (const node of document.querySelectorAll('body *'))
        if (Array.from(node.childNodes).some(child =>
          child.nodeType === 3 && String(child.textContent).includes(nonce)))
          node.setAttribute('data-e2e-mask', 'name')`
  })
}

async function unmarkNames(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `for (const n of document.querySelectorAll('[data-e2e-mask]')) n.removeAttribute('data-e2e-mask')`
  })
}

/** Closes the sheet titled `title` by its own Cancel, through maestro-d. */
async function cancelSheet(web: WebSession, title: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const heading = Array.from(document.querySelectorAll('[role="heading"]'))
        .find(n => String(n.textContent).trim() === ${scriptLiteral(title)})
      const cancel = heading && heading.parentElement &&
        heading.parentElement.querySelector('[role="button"][aria-label="Cancel"]')
      if (cancel) cancel.setAttribute('data-e2e-tap', 'sheet')`
  })
  try {
    await web.m.tapOn({ css: '[data-e2e-tap="sheet"]', timeout: 15000 })
  } finally {
    await web.m.evalBrowserScript({
      script: `for (const n of document.querySelectorAll('[data-e2e-tap]')) n.removeAttribute('data-e2e-tap')`
    })
  }
}

/** The schedule rows on the screen on top: their labels and what they show. */
async function scheduleRows(
  web: WebSession
): Promise<Array<{ label: string; text: string }>> {
  return await web.web.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '[data-scene-role="top"] [data-testid="schedule-display-row"]'
      )
    ).map(row => ({
      label: String(row.getAttribute('aria-label')),
      text: String(row.textContent)
    }))
  )
}

/** The standings' team names on the screen on top, in their order. */
async function standingsShown(
  web: WebSession,
  teams: ReadonlySet<string>
): Promise<string[]> {
  const labels = await web.web.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '[data-scene-role="top"] [role="button"][aria-label^="Open "]'
      )
    ).map(node => String(node.getAttribute('aria-label')).slice(5))
  )
  return [...new Set(labels.filter(name => teams.has(name)))]
}

/** A request the API answered, as one line of its log (`requestLogs`). */
interface LoggedRequest {
  E?: string
  U?: string
  P?: { status?: number; rp?: string; mt?: string }
}

/** The line's request when it is one the API answered 404. */
function notFound(text: string): LoggedRequest | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  try {
    const row = JSON.parse(text.slice(start)) as LoggedRequest
    return row.E === 'request_completed' && row.P?.status === 404
      ? row
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether the app asked the API, as one of the world's people, for anything
 * that is not there since the scenario began: a renamed route it still calls
 * by the old one answers 404. The stack's log is shared with the sweep's
 * other scenarios, so only this world's people's requests count. A stack
 * whose control has no API log degrades the run once, saying so.
 */
function notFoundCheck(
  ctx: HarnessContext,
  s: Division,
  since: number
): () => Promise<void> {
  let degraded = false
  const degrade = (): void => {
    if (degraded) return
    degraded = true
    ctx.degrade('no API log on this stack: the 404 check did not run')
  }
  const people = new Set(
    Object.values(s.world.accounts).map(account => account.userId)
  )
  return async () => {
    const read = ctx.stack.control?.apiLog
    if (read == null) {
      degrade()
      return
    }
    let lines: Array<{ at: number; text: string }>
    try {
      lines = await read(since)
    } catch (error) {
      // A fault server that reads no API log answers its route with 501.
      if (!/ with 501\b/.test(String(error))) throw error
      degrade()
      return
    }
    const missing = lines.flatMap(line => {
      const request = notFound(line.text)
      return request?.U != null && people.has(request.U)
        ? [`${String(request.P?.mt)} ${String(request.P?.rp)}`]
        : []
    })
    expect(
      missing,
      `the API answered 404: ${JSON.stringify(missing)}`
    ).deep.equals([])
  }
}

/** A conversation as `GET /chat/conversations` lists it. */
interface Conversation {
  id: string
  kind: string
  title: string | null
  scope: { type: string; id: string } | null
}

/** The division's staff chat in the admin's list, as the app reads it. */
async function staffChat(s: Division): Promise<Conversation> {
  const reply = await apiAs(
    s.ctx,
    s.world,
    'admin',
    'GET',
    '/chat/conversations'
  )
  expect(reply.status, JSON.stringify(reply.body)).equals(200)
  const chat = (reply.body as Conversation[]).find(
    row =>
      row.kind === 'divisionStaff' &&
      row.scope?.type === 'division' &&
      row.scope.id === s.ids.division
  )
  expect(chat, "the division's staff chat").not.equals(undefined)
  return chat!
}

/** What `read` answers once it stops throwing, for state the server writes shortly. */
async function settled<T>(
  read: () => Promise<T>,
  timeoutMs: number
): Promise<T> {
  let value: T | undefined
  await eventually(async () => {
    value = await read()
  }, timeoutMs)
  return value!
}

async function leagueToGame(ctx: HarnessContext): Promise<void> {
  const started = Date.now()
  const s = await divisionOf(ctx)
  const { names, ids } = s
  const noneMissing = notFoundCheck(ctx, s, started)
  const teams = teamNames(s)
  // The 1.x address and API path of Demo Regular.
  const oldPath = `/seasons/${ids.division}`

  // Chat asks for an age first, and the app reads its chat list once, at
  // sign-in: the admin is an adult by their own word, and the division's
  // chats are there (the server makes them from its roles) before they sign in.
  await rows(
    ctx,
    `update users set is_adult = true, age_source = 'self', age_set_at = now()
     where id = $1`,
    [s.world.accounts.admin.userId]
  )
  const staff = await settled(async () => await staffChat(s), 30000)
  const web = await signedIn(ctx, 'admin', SIZE)

  // Home, where its Divisions section is.
  await web.m.scrollUntilVisible({
    element: { text: 'DIVISIONS' },
    timeout: 15000
  })
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('home-divisions', {
    expect: [{ text: 'DIVISIONS' }, { text: holding(names.regular) }]
  })
  await web.m.takeScreenshot(ctx.artifact('home-divisions-after.png'))
  await readsDivision(web, 'Home')

  // Discover, its search field empty.
  await web.m.tapOn({ id: navTabId('search') })
  await waitForCss(web, `input[placeholder="${SEARCH_PLACEHOLDER}"]`, {
    timeout: 15000
  })
  const fields = await web.web.evaluate(() =>
    Array.from(document.querySelectorAll('input')).map(input => ({
      placeholder: input.getAttribute('placeholder'),
      value: input.value
    }))
  )
  expect(fields).deep.includes({ placeholder: SEARCH_PLACEHOLDER, value: '' })
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('search-placeholder', {
    expect: [{ text: 'Discover' }]
  })
  await web.m.takeScreenshot(ctx.artifact('search-placeholder-after.png'))
  await readsDivision(web, 'Discover')

  // Back to Home, and Demo League A from it, on its Divisions tab: the page
  // opens on its Seasons tab.
  await web.m.tapOn({ id: navTabId('home') })
  await scrollTo(web, names.leagueA)
  await tap(web, names.leagueA)
  await pathMatches(web, exactly(`/groups/league/${ids.league}`))
  await tap(web, 'Divisions', 'tab')
  // The row's open action is named only in its label, never in its text.
  await waitForCss(
    web,
    `[role="button"][aria-label=${JSON.stringify(`Open ${names.regular}`)}]`,
    { timeout: 30000 }
  )
  const leagueTabs = await tabsOnTop(web, 'League sections')
  expect(leagueTabs.names).includes('Divisions')
  expect(leagueTabs.selected).deep.equals(['Divisions'])
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('league-divisions-tab', {
    expect: [{ text: 'Divisions' }, { text: holding(names.regular) }],
    readBack: async () => {
      const league = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/leagues/${ids.league}`
      )
      expect(league.status).equals(200)
      expect(
        (league.body.children as Array<Record<string, unknown>>).map(
          ({ id, kind, name }) => ({ id, kind, name })
        )
      ).deep.includes({
        id: ids.division,
        kind: 'division',
        name: names.regular
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('league-divisions-tab-after.png'))
  await readsDivision(web, "Demo League A's page")

  // Demo Regular, from the league, on its Standings tab.
  await tap(web, `Open ${names.regular}`)
  await pathMatches(web, exactly(s.divisionPath))
  await contains(web, '.500')
  const divisionTabs = await tabsOnTop(web, 'Division sections')
  for (const name of ['Standings', 'Schedule', 'Stats', 'Teams', 'Chats'])
    expect(divisionTabs.names).includes(name)
  expect(divisionTabs.selected).deep.equals(['Standings'])
  expect(
    await exists(web, '[role="tablist"][aria-label="Division sections"]')
  ).equals(true)
  await readsDivision(web, "Demo Regular's screen")
  await web.m.waitForAnimationToEnd()
  await markNames(web, s.world.nonce)
  try {
    // Browsers differ in whether a scrollbar takes width, and one that does
    // moves the whole page.
    await overlayScrollbars(web, async () => {
      await ctx.checkpoint('division-screen', {
        expect: [
          { text: holding(names.regular) },
          { text: 'Division settings' },
          { text: 'Standings' }
        ],
        golden: { mask: [...EMBLEMS, ...NAMES, ...SLUGS] }
      })
    })
    await web.m.takeScreenshot(ctx.artifact('division-screen-after.png'))
  } finally {
    await unmarkNames(web)
  }

  // Its schedule: the six results, as they are stored.
  await tap(web, 'Schedule', 'tab')
  await web.web.waitFor(
    () =>
      document.querySelectorAll(
        '[data-scene-role="top"] [data-testid="schedule-display-row"]'
      ).length >= 6,
    { timeout: 30000 }
  )
  const shownGames = await scheduleRows(web)
  await ctx.checkpoint('division-schedule', {
    expect: [{ text: holding(names.Owls) }],
    readBack: async () => {
      const finals = await rows(
        ctx,
        `select home_team_id, away_team_id, home_score, away_score from games
         where division_id = $1 and status = 'final'`,
        [ids.division]
      )
      expect(finals).length(6)
      for (const game of finals) {
        const home = String(teams.get(game.home_team_id))
        const away = String(teams.get(game.away_team_id))
        const score = `${game.away_score}–${game.home_score}`
        expect(
          shownGames.some(
            row =>
              row.label.includes(home) &&
              row.label.includes(away) &&
              row.text.includes(score)
          ),
          `${away} at ${home}, ${score}, among ${JSON.stringify(shownGames)}`
        ).equals(true)
      }
      await noneMissing()
    }
  })

  // One of its final games, Demo Owls' home game against Demo Comets.
  const owlsComets = shownGames.find(
    row => row.label.includes(names.Owls) && row.label.includes(names.Comets)
  )
  expect(owlsComets, 'a row for Demo Owls and Demo Comets').not.equals(
    undefined
  )
  await scrollTo(web, owlsComets!.label)
  await tap(web, owlsComets!.label)
  await pathMatches(web, exactly(`/games/${ids.owlsComets}`))
  await ctx.checkpoint('game-page', {
    expect: [{ text: holding(names.Owls) }, { text: holding(names.Comets) }],
    readBack: async () => {
      expect(await gameRow(ctx, ids.owlsComets)).includes({
        status: 'final',
        home_team_id: ids.Owls,
        away_team_id: ids.Comets,
        home_score: 2,
        away_score: 7,
        division_id: ids.division
      })
      await noneMissing()
    }
  })

  // Back to the division, its standings in the order they are stored.
  await web.m.back()
  await pathMatches(web, exactly(s.divisionPath))
  await tap(web, 'Standings', 'tab')
  await contains(web, '.500')
  const standings = await standingsShown(web, new Set(teams.values()))
  await ctx.checkpoint('division-standings', {
    expect: [{ text: holding(names.Comets) }],
    readBack: async () => {
      const stored = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/divisions/${ids.division}/standings?includeExhibitions=false`
      )
      expect(stored.status).equals(200)
      // The world's other teams (its unplayed ones) are not E1's to name:
      // the screen and the stored order are compared over the teams it does.
      const order = (stored.body as Array<{ teamId: string }>)
        .map(row => teams.get(row.teamId))
        .filter((name): name is string => name != null)
      // Demo Comets won both of theirs: first, whatever the ties below.
      expect(order[0]).equals(names.Comets)
      expect(standings).deep.equals(order)
      await noneMissing()
    }
  })

  // Its stats: the child's box score line.
  await tap(web, 'Stats', 'tab')
  const stats = await apiAs(
    ctx,
    s.world,
    'admin',
    'GET',
    `/divisions/${ids.division}/stats`
  )
  expect(stats.status).equals(200)
  const line = (
    stats.body.batting as Array<Record<string, unknown> & { shortName: string }>
  ).find(row => row.pa === 4 && row.ab === 3 && row.h === 2)
  expect(line, "the world's child's batting line").not.equals(undefined)
  const shortName = line!.shortName
  await contains(web, shortName)
  await ctx.checkpoint('division-stats', {
    expect: [{ text: holding(shortName) }],
    readBack: async () => {
      expect(stats.body.divisionId).equals(ids.division)
      expect(line).includes({ doubles: 1, bb: 1 })
      const [stored] = await rows(
        ctx,
        `select pa, ab, h from game_player_stats
         where game_id = $1
           and gumbo_id = (select gumbo_id from gumbo_ids where user_id = $2)`,
        [ids.hawksEagles, s.world.accounts.child.userId]
      )
      expect(stored).includes({ pa: 4, ab: 3, h: 2 })
      await noneMissing()
    }
  })

  // Its staff chat, from its Chats tab.
  const title = `${names.regular} - ${names.leagueA} Staff`
  await tap(web, 'Chats', 'tab')
  await web.m.tapOn({ id: `entity-chat-${staff.id}`, timeout: 30000 })
  await pathMatches(web, exactly(`/chat/${staff.id}`))
  await dismissNotificationAskOn(web.m)
  await ctx.checkpoint('division-chat', {
    expect: [{ text: holding(title) }],
    readBack: async () => {
      // As the app reads it, naming the newer chat kinds it reads.
      const listed = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        '/chat/conversations'
      )
      expect(listed.status).equals(200)
      const opened = (listed.body as Conversation[]).find(
        row => row.id === staff.id
      )
      expect(opened, 'the opened chat in the list').not.equals(undefined)
      expect(opened).deep.include({
        kind: 'divisionStaff',
        scope: { type: 'division', id: ids.division },
        title
      })
    }
  })

  // The 1.x address opens the division at its new address.
  await visit(ctx, web, oldPath)
  await pathMatches(web, exactly(`/divisions/${ids.division}`))
  await ctx.checkpoint('old-link', {
    expect: [{ text: holding(names.regular) }],
    readBack: async () => {
      expect(await pathOf(web)).equals(`/divisions/${ids.division}`)
    }
  })

  // Lists of players to add, with nobody to offer. The admin plays for Demo
  // Account Team, so every list offers him; from here he only manages it.
  // Demo Comets' one player, the child, is in their game with Demo Hawks.
  await rows(
    ctx,
    'update memberships set is_player = false where user_id = $1 and team_id = $2',
    [s.world.accounts.admin.userId, ids.accountTeam]
  )
  const candidates = async (query: string): Promise<void> => {
    const offered = await apiAs(ctx, s.world, 'admin', 'GET', `/users?${query}`)
    expect(offered.status).equals(200)
    expect(offered.body, 'the players offered').deep.equals([])
  }

  // Demo Hawks' Coach screen on their scheduled game with Demo Comets.
  // It opens on the box score: the roster is its own tab. The sheet is taller
  // than the window, so its frame is taken as it opens, at the top, its
  // search field below the fold.
  await visit(ctx, web, `/games/${ids.managedGame}/coach/${ids.Hawks}`)
  await tap(web, 'Roster', 'tab')
  await waitForCss(
    web,
    '[role="tab"][aria-label="Roster"][aria-selected="true"]',
    { timeout: 15000 }
  )
  await web.m.tapOn({
    text: 'Add Existing Player',
    role: 'button',
    timeout: 30000
  })
  await contains(web, NO_CANDIDATES)
  await readsDivision(web, 'Add Existing Player')
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('existing-player-empty', {
    expect: [{ text: holding(NO_CANDIDATES) }, NO_OLD_WORD],
    readBack: async () => {
      await candidates(`forTeam=${ids.Hawks}&forGame=${ids.managedGame}`)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('existing-player-empty-after.png'))
  await cancelSheet(web, 'Add Existing Player')
  await web.web.waitFor(
    (text: string) => !document.body.innerText.includes(text),
    { timeout: 15000 },
    NO_CANDIDATES
  )

  // Demo Comets' Add Player, from their settings.
  await visit(ctx, web, `/groups/team/${ids.Comets}/settings/add-player`)
  await contains(web, NO_CANDIDATES)
  await readsDivision(web, 'Add Player')
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('add-player-empty', {
    expect: [{ text: holding(NO_CANDIDATES) }, NO_OLD_WORD],
    readBack: async () => {
      await candidates(`forTeam=${ids.Comets}`)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('add-player-empty-after.png'))

  // The 1.x API path tells the app to update; the new one answers. Asked in
  // the last checkpoint's read-back, after its invariants have looked: the
  // stack's proxy counts every 5xx naming the world's ids as the API failing,
  // and this 503 is the answer asked for.
  await ctx.checkpoint('legacy-api', {
    readBack: async () => {
      const log: string[] = []
      const ask = async (
        path: string
      ): Promise<{ status: number; body: any }> => {
        const reply = await apiAs(ctx, s.world, 'admin', 'GET', path)
        log.push(
          `$ GET /api/v1${path}`,
          String(reply.status),
          JSON.stringify(reply.body, null, 2),
          ''
        )
        return reply
      }
      const old = await ask(oldPath)
      const current = await ask(`/divisions/${ids.division}`)
      writeFileSync(
        ctx.artifact('legacy-seasons-update-required.log'),
        log.join('\n')
      )
      expect(old.status).equals(503)
      expect(old.body).deep.include({
        code: 'unavailable',
        details: { reason: 'updateRequired' }
      })
      expect(current.status).equals(200)
      expect(current.body.group).include({
        id: ids.division,
        kind: 'division',
        name: names.regular
      })
    }
  })
}

export default defineHarness({
  id: 'schedule/divisions/renamed',
  title:
    'A division reads Division from Home, Search and its league to its pages, games, chat and old addresses, on the web',
  kind: 'e2e',
  covers: [
    'src/server/routes/legacySeasons.ts',
    'src/server/routes/divisions.ts',
    'src/app/screens/DivisionScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/DivisionStandings.tsx',
    'src/app/navigation/routes.ts',
    'src/app/navigation/useAddressBar.ts',
    'src/app/chat/entityChats.ts'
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
  minutes: 8,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'league-to-game': leagueToGame
  }
})
