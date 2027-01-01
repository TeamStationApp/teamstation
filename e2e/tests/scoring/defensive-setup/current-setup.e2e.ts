import { writeFile } from 'node:fs/promises'

import { expect } from 'chai'

import {
  type DefaultLineups,
  startingSetup,
  teamsOf
} from '../../../../src/app/scoring/developmentSession'
import {
  type Position,
  POSITIONS
} from '../../../../src/app/scoring/scoringTypes'
import { type RosterEntry, TeamStationClient } from '../../../../src/common/api'
import { BASEBALL_GAME_RULES } from '../../../../src/common/gameRules/forGame'
import { shortName } from '../../../../src/common/names'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import { ScoringSession } from '../../../../src/common/scoring/session'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { clearSignInLimits, stackSql } from '../../../rigs/coach/coachApp'
import { playerAt, setTrajectory, tapFielder } from '../../../rigs/fieldPointer'
import { scriptLiteral } from '../../../rigs/pageScript'
import { liveView, scenarioState } from '../../../rigs/scenarioState'
import {
  chooseControlCopy,
  type ControlCopy
} from '../../../rigs/scoring/controlCopy'
import { until } from '../../../rigs/scoring/phoneScorer'
import { fieldDriver, uncaughtErrors } from '../../../rigs/scoring/scoringPage'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * The current defensive scoring setup on the web scorer, in a phone-wide
 * window of the runner's browser, against the stack's API: a fresh
 * `defensive-setup` game (the Owls at the Hawks, ten players a side) whose
 * rosters and default lineups each scenario shapes in the stack's database
 * first. A second device ("the peer") scores into the same game through the
 * API, as another scorer's phone would.
 *
 * Every scenario fails on a page error, but for one kind: an error event sent
 * while a page loads that the browser logs as no exception, such as
 * ResizeObserver's loop notice, goes unseen (`watchErrors`).
 */

/** Each scenario's context, and its world's gumbo and user ids, apart from any other running at once. */
const { state, scenarios } = scenarioState((next: HarnessContext) => ({
  ctx: next,
  current: {
    away: [] as number[],
    home: [] as number[],
    awayUsers: [] as string[],
    homeUsers: [] as string[],
    /**
     * Each side's players as the scorer reads them, in roster order: the
     * roster API's label for this reader. A scorekeeper may read his teams'
     * players in full (`mayViewFullNames`), so the sheets draw "Mike Trout"
     * where the public reads "Mike T"; the field keeps the short one.
     */
    labels: { away: [] as string[], home: [] as string[] }
  }
}))
const ctx = liveView(() => state().ctx)
const current = liveView(() => state().current)

const names = [
  'Mookie Betts',
  'Mike Trout',
  'Shohei Ohtani',
  'Aaron Judge',
  'Bryce Harper',
  'Freddie Freeman',
  'Francisco Lindor',
  'Juan Soto',
  'Bobby Witt',
  'Julio Rodriguez'
]
const roster = (
  side: string,
  count = current[side === 'away' ? 'away' : 'home'].length,
  collisionNames = false
): Array<{
  userId: string
  gumboId: number
  shortName: string
  jersey: string
  positions: string[]
  isPlayer: boolean
  role: string
  section: string
  staffRoles: string[]
  inheritedFrom: null
  bats: string
  throws: string
}> =>
  Array.from({ length: count }, (_, i) => ({
    userId: current[side === 'away' ? 'awayUsers' : 'homeUsers'][i],
    gumboId: current[side === 'away' ? 'away' : 'home'][i],
    shortName:
      collisionNames && side === 'home' && i < 2
        ? ['Luis G', 'Luis G'][i]
        : shortName({ id: i, displayName: names[i] }),
    jersey: collisionNames && side === 'home' && i < 2 ? '' : String(i + 1),
    positions: [POSITIONS[i % 9]],
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null,
    bats: 'right',
    throws: 'right'
  }))
const person = (
  row: ReturnType<typeof roster>[0]
): { gumboId: number; name: string; jersey: string } => ({
  gumboId: row.gumboId,
  name: row.shortName,
  jersey: row.jersey
})
interface Fixture {
  animationsOff?: boolean
  collisionNames?: boolean
  noDefault?: boolean
  awayRoster?: number
  missing?: Position[]
  homeRoster?: number
  awayCount?: number
  homeCount?: number
  nextMissing?: Position[]
  height?: number
}
function defaultLineups(fixture: Fixture): DefaultLineups {
  if (fixture.noDefault === true) return {}
  return Object.fromEntries(
    ['away', 'home'].map(side => {
      const rows = roster(
        side,
        side === 'home'
          ? (fixture.homeRoster ?? 10)
          : (fixture.awayRoster ?? 10),
        fixture.collisionNames
      )
      const count =
        side === 'away' ? (fixture.awayCount ?? 9) : (fixture.homeCount ?? 9)
      const missing =
        side === 'home' ? (fixture.missing ?? []) : (fixture.nextMissing ?? [])
      return [
        side,
        {
          batters: rows.slice(0, count).map(person),
          defense: Object.fromEntries(
            POSITIONS.map((slot, i) => [
              slot,
              missing.includes(slot) || rows[i] == null ? null : person(rows[i])
            ])
          )
        }
      ]
    })
  )
}
type Session = any
interface Rect {
  x: number
  y: number
  width: number
  height: number
}
// DOM probes read the page through maestro-d's evalBrowserScript, and every
// press goes through its browser driver; the stack's API holds the game.
class Page {
  constructor(
    readonly driver: Session,
    private readonly url: string,
    private readonly dispose: () => Promise<void>
  ) {}

  async evaluate<A extends unknown[], T>(
    fn: (...args: A) => T,
    ...args: A
  ): Promise<T> {
    await this.driver.evalBrowserScript({
      script: `return JSON.stringify(await (${fn.toString()})(...${scriptLiteral(args)}))`,
      output: 'probe'
    })
    return JSON.parse((await this.driver.vars()).probe) as T
  }

  async $eval<T>(selector: string, fn: (node: HTMLElement) => T): Promise<T> {
    await this.driver.evalBrowserScript({
      script: `const node=document.querySelector(${scriptLiteral(selector)});if(node==null)throw Error('Missing probe element');return JSON.stringify(await (${fn.toString()})(node))`,
      output: 'probe'
    })
    return JSON.parse((await this.driver.vars()).probe) as T
  }

  async $$eval<T>(
    selector: string,
    fn: (nodes: HTMLElement[]) => T
  ): Promise<T> {
    await this.driver.evalBrowserScript({
      script: `return JSON.stringify(await (${fn.toString()})([...document.querySelectorAll(${scriptLiteral(selector)})]))`,
      output: 'probe'
    })
    return JSON.parse((await this.driver.vars()).probe) as T
  }

  async $(selector: string): Promise<ElementProbe | null> {
    return (await this.evaluate(
      s => document.querySelector(s) != null,
      selector
    ))
      ? new ElementProbe(this, selector)
      : null
  }

  async $$(selector: string): Promise<ElementProbe[]> {
    const count = await this.evaluate(
      s => document.querySelectorAll(s).length,
      selector
    )
    return Array.from({ length: count }, () => new ElementProbe(this, selector))
  }

  async waitForSelector(
    css: string,
    options: { timeout?: number } = {}
  ): Promise<void> {
    await this.driver.assertVisible({ css, timeout: options.timeout ?? 10000 })
  }

  async waitForFunction<A extends unknown[]>(
    fn: (...args: A) => boolean,
    options: { timeout?: number } = {},
    ...args: A
  ): Promise<void> {
    const until = Date.now() + (options.timeout ?? 10000)
    do {
      if (await this.evaluate(fn, ...args)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    } while (Date.now() < until)
    throw new Error(`Browser condition timed out: ${fn.toString()}`)
  }

  locator(css: string): { click: () => Promise<void> } {
    return {
      click: async () => {
        await this.driver.tapOn({ css, timeout: 10000 })
      }
    }
  }

  readonly mouse = {
    click: async (x: number, y: number): Promise<void> => {
      await this.driver.tapOnPoint(tapPoint({ x, y }))
    }
  }

  async screenshot(options: { path: string }): Promise<void> {
    await this.driver.waitForAnimationToEnd({ timeout: 3000 })
    await writeFile(options.path, await this.driver.screenshot())
  }

  async reload(_options?: { waitUntil: string }): Promise<void> {
    await this.driver.openBrowser({ url: this.url })
    await this.watchErrors()
  }

  /**
   * Keeps this document's errors from now on for `close` to check. Mason's
   * console log, which `close` reads too, has every exception left uncaught
   * in any document, one thrown as it loaded among them. Only an error event
   * during the load that the browser logs as no exception goes unseen, such
   * as ResizeObserver's loop notice.
   */
  async watchErrors(): Promise<void> {
    await this.evaluate(() => {
      const page = window as any
      if (page.__defensiveErrors !== undefined) return true
      page.__defensiveErrors = []
      addEventListener('error', e => {
        if (e.message !== '') page.__defensiveErrors.push(e.message)
      })
      addEventListener('unhandledrejection', e =>
        page.__defensiveErrors.push(String(e.reason))
      )
      return true
    })
  }

  async close(): Promise<void> {
    try {
      const heard = await this.evaluate(() => ({
        errors: (window as any).__defensiveErrors as string[] | undefined
      }))
      // None at all is a page that `watchErrors` never reached.
      expect(heard.errors, 'errors the page heard').deep.equals([])
      expect(
        await uncaughtErrors(this.driver),
        'exceptions left uncaught, from the first page on'
      ).deep.equals([])
    } finally {
      await this.dispose()
    }
  }
}
class ElementProbe {
  constructor(
    private readonly page: Page,
    private readonly selector: string
  ) {}

  async boundingBox(): Promise<Rect> {
    return await this.page.$eval(this.selector, node => {
      const r = node.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
  }
}
interface Opened {
  page: Page
  /** The API's answers of 500 and above to this page: none is expected. */
  unexpected: () => Promise<string[]>
  peer: (actions: ScoringAction[]) => Promise<ScoringSession['state']>
  /** A player another device created on `side`, as the API keeps him. */
  created: (
    side: 'away' | 'home',
    body: { firstName: string; lastName: string; jersey: string }
  ) => Promise<RosterEntry>
  savedPlays: () => Promise<number>
  saves: () => Promise<string[]>
  /** A player's name on `side` as the scorer reads it, from the roster now. */
  label: (side: 'away' | 'home', gumboId: number) => Promise<string>
}

/**
 * A fresh game shaped as `fixture` says, open on the scoring screen of the
 * world's scorer.
 */
async function open(fixture: Fixture = {}): Promise<Opened> {
  const world = await ctx.fixture('defensive-setup')
  const ids = world.ids
  current.away = ids.away.split(',').map(Number)
  current.home = ids.home.split(',').map(Number)
  current.awayUsers = ids.awayUsers.split(',')
  current.homeUsers = ids.homeUsers.split(',')
  const teamOf = { away: ids.awayTeam, home: ids.homeTeam }
  // The rosters: fewer players where the fixture asks, by taking the last
  // ones off.
  for (const side of ['away', 'home'] as const) {
    const count = side === 'home' ? fixture.homeRoster : fixture.awayRoster
    if (count == null || count >= 10) continue
    const users = current[side === 'away' ? 'awayUsers' : 'homeUsers']
    await stackSql(
      ctx,
      'delete from memberships where team_id = $1 and user_id = any($2)',
      [teamOf[side], users.slice(count)]
    )
    current[side] = current[side].slice(0, count)
    current[side === 'away' ? 'awayUsers' : 'homeUsers'] = users.slice(0, count)
  }
  // Two home players the server names alike, with no jersey: alike in
  // full too, since the scorer reads his teams' players in full.
  if (fixture.collisionNames === true) {
    for (const i of [0, 1]) {
      await stackSql(
        ctx,
        "update users set display_name = 'Luis Garcia', first_name = 'Luis', last_name = 'Garcia' where id = $1",
        [current.homeUsers[i]]
      )
      await stackSql(
        ctx,
        'update memberships set jersey = null where team_id = $1 and user_id = $2',
        [teamOf.home, current.homeUsers[i]]
      )
    }
  }
  // Each team's default lineup, as the server keeps it: who bats and who
  // fields where, by gumbo id.
  const defaults = defaultLineups(fixture)
  for (const side of ['away', 'home'] as const) {
    const lineup = defaults[side]
    const value =
      lineup == null
        ? null
        : {
            lineup: {
              batters: lineup.batters.map(({ gumboId, jersey }) => ({
                gumboId,
                jersey
              })),
              defense: Object.fromEntries(
                Object.entries(lineup.defense).map(([slot, held]) => [
                  slot,
                  held == null
                    ? null
                    : { gumboId: held.gumboId, jersey: held.jersey }
                ])
              )
            },
            fromGameId: null,
            setAt: new Date().toISOString()
          }
    await stackSql(
      ctx,
      'update teams set default_lineup = $2::jsonb where id = $1',
      [teamOf[side], value == null ? null : JSON.stringify(value)]
    )
  }
  await clearSignInLimits(ctx)
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const baseUrl = `${ctx.stack.origin}/api/v1`
  // The test's own reads wait on the stack's answer: the app's 10 s deadline
  // is for a phone's screen, and past it a busy stack read as offline.
  const api = new TeamStationClient({
    baseUrl,
    token: await signInTestAccount(baseUrl, world.accounts.scorer),
    requestDeadlineMs: 2 ** 31 - 1
  })
  const label = async (
    side: 'away' | 'home',
    gumboId: number
  ): Promise<string> => {
    const row = (await api.roster(teamOf[side])).find(
      entry => entry.gumboId === gumboId
    )
    if (row == null) throw new Error(`No ${side} roster row for ${gumboId}`)
    return row.shortName
  }
  for (const side of ['away', 'home'] as const) {
    const rows = await api.roster(teamOf[side])
    current.labels[side] = current[side].map(gumboId => {
      const row = rows.find(entry => entry.gumboId === gumboId)
      if (row == null) throw new Error(`No ${side} roster row for ${gumboId}`)
      return row.shortName
    })
  }
  const peerSaves: string[] = []
  const gameId = ids.game
  const peer = async (
    actions: ScoringAction[]
  ): Promise<ScoringSession['state']> => {
    const detail = await api.game(gameId)
    const [away, home] = await Promise.all([
      api.roster(detail.awayTeamId),
      api.roster(detail.homeTeamId)
    ])
    const other = await ScoringSession.open(
      {
        load: async id => await api.gameEvents(id),
        save: async (id, change, handoff) => {
          const kept = await api.saveGameEvents(id, change, handoff)
          peerSaves.push(
            `peer: ${actions.map(action => action.type).join(',')}`
          )
          return kept
        }
      },
      gameId,
      {
        gamePk: gameId,
        teams: teamsOf(detail),
        setup: startingSetup(detail, away, home, defaults, false),
        rules: BASEBALL_GAME_RULES
      },
      { requireCurrentSetup: true }
    )
    for (const action of actions)
      expect(other.apply(action).problems).deep.equals([])
    await other.flush()
    return other.state
  }
  // A short window signs in at the full height and shrinks after: at 520
  // the tab bar lies over the form's Sign in button, which the shared
  // sign-in taps when Enter has not reached the home yet.
  const height = fixture.height ?? 844
  const session = await ctx.browser(
    { width: 390, height: 844 },
    { observeNetwork: true }
  )
  const { network } = session
  // The API's answers of 500 and more, read when it is called.
  const unexpected = async (): Promise<string[]> => {
    const asked = await network.exchanges({ url: '/api/' })
    expect(asked.length, 'the page’s API requests were seen').greaterThan(0)
    return asked
      .filter(({ response }) => response != null && response.status >= 500)
      .map(({ method, path }) => `${method} ${path}`)
  }
  // Every save so far: the peer's, then the page's own with their answers.
  const saves = async (): Promise<string[]> => [
    ...peerSaves,
    ...(await network.exchanges({ url: '/events', method: 'POST' }))
      .filter(
        ({ path, response }) =>
          path.startsWith('/api/') &&
          path.endsWith('/events') &&
          response != null
      )
      .map(({ response }) => `page: ${response?.status}`)
  ]
  const url = `${ctx.stack.origin}/games/${gameId}/score`
  const page = new Page(session.m, url, async () => {
    await session.close()
  })
  try {
    await page.driver.openLink({ link: `${ctx.stack.origin}/` })
    await ctx.signIn('scorer', page.driver)
    // The scorer's preferences, which the origin keeps for the scoring screen
    // to read as it opens.
    if (fixture.animationsOff === true)
      await page.evaluate(
        (key, value) => {
          localStorage.setItem(key, value)
          return true
        },
        `teamstation:scoring:${ids.scorerGumbo}:switch-hitter`,
        JSON.stringify({ help: false, shown: 0, animations: false })
      )
    if (height !== 844) await session.resize({ width: 390, height })
    await page.driver.openLink({ link: url })
    await page.watchErrors()
    await page.waitForSelector('canvas[data-field-ready="true"]', {
      timeout: 30000
    })
    return {
      page,
      unexpected,
      peer,
      created: async (side, body) =>
        // As the app's Create Player sends him: no positions, bats right.
        await api.createRosterPlayer(teamOf[side], {
          ...body,
          positions: [],
          bats: 'right',
          throws: 'right'
        }),
      savedPlays: async () => (await api.gameEvents(gameId)).plays.length,
      saves,
      label
    }
  } catch (error) {
    await page.close().catch(() => undefined)
    throw error
  }
}

/**
 * Clicks the control `label` once it is at rest. `playing` is for a control
 * over a play being shown: its players and countdown move to the end, so the
 * page itself never rests, and a wait for that would outlast the countdown.
 */
async function click(
  page: Page,
  label: string,
  { playing = false }: { playing?: boolean } = {}
): Promise<void> {
  const selector = `[aria-label="${label}"]:not([aria-disabled="true"]):not(:disabled)`
  const opening =
    label === 'Create Player' &&
    (await page.$('[aria-label="First Name"]')) == null
  await page.waitForSelector(selector)
  // The control can leave between the wait and a measure: a re-render
  // after a peer's save, or a button that is briefly disabled while its
  // sheet settles. Each measure then waits for it again, and a control
  // that stays gone fails by its label, not inside the page script.
  const present = async (): Promise<void> => {
    try {
      await page.waitForSelector(selector)
    } catch (error) {
      throw new Error(`${label} left the page before it was clicked`, {
        cause: error
      })
    }
  }
  // Where it comes to rest: a sheet slides up into place, and a tap at its
  // first position lands below the screen.
  const centre = async (): Promise<{ x: number; y: number } | null> =>
    await page.evaluate(s => {
      const nodes = document.querySelectorAll(s)
      if (nodes.length === 0) return null
      const box = nodes[nodes.length - 1].getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }, selector)
  // At rest for 300 ms: a sheet that has not started its slide measures the
  // same twice in a row, and a tap then lands where the slide moves it from.
  let point = await centre()
  let still = 0
  for (let tries = 0; tries < 40; tries++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    const next = await centre()
    if (next == null) {
      await present()
      point = null
      still = 0
      continue
    }
    still = next.x === point?.x && next.y === point?.y ? still + 1 : 0
    point = next
    if (still >= 3) break
  }
  // Then the copy a scorer's tap goes to (chooseControlCopy): one on the
  // screen that a tap reaches, else the one that shows scrolled into view and
  // measured again. A copy a sheet keeps mounted off the screen is never
  // tapped: the device driver refuses a `point` tap outside the window, where
  // an `{ x, y }` tap went unchecked to a spot that held nothing.
  const copies = async (): Promise<ControlCopy[]> =>
    await page.evaluate(
      s =>
        [...document.querySelectorAll(s)].map(node => {
          const box = node.getBoundingClientRect()
          const x = box.x + box.width / 2
          const y = box.y + box.height / 2
          const onScreen = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
          const hit = onScreen ? document.elementFromPoint(x, y) : null
          return {
            x,
            y,
            onScreen,
            reached: hit !== null && (hit === node || node.contains(hit)),
            shows: box.width > 0 && box.height > 0 && node.checkVisibility()
          }
        }),
      selector
    )
  let target: { x: number; y: number } | null = null
  let found: ControlCopy[] = []
  for (let tries = 0; target == null && tries < 4; tries++) {
    // A sheet's slide up can stand still in the runner's browser until a
    // frame is painted, its control measured below the screen though it
    // shows on it: the driver's wait for the animation paints it to rest.
    if (!playing) await page.driver.waitForAnimationToEnd({ timeout: 3000 })
    found = await copies()
    if (found.length === 0) {
      await present()
      continue
    }
    const choice = chooseControlCopy(found)
    if (choice == null) break
    if ('tap' in choice) target = choice.tap
    else
      await page.evaluate(
        // As a scorer scrolls: only a container a finger can scroll (its
        // overflow auto or scroll, with more to show) moves, never one that
        // clips (scrollIntoView moves those too, and shifts the whole app).
        // The probe answers in JSON, so the script answers something. A copy
        // gone since it was measured scrolls nothing: the next try measures
        // again.
        (s, index) => {
          const node = [...document.querySelectorAll(s)][index]
          if (node == null) return false
          // The page itself scrolls under a finger only while neither the
          // body nor the root locks it (the scoring screen sets the body's
          // overflow hidden).
          const locked = (axis: 'overflowX' | 'overflowY'): boolean =>
            [document.body, document.documentElement].some(each =>
              /hidden|clip/.test(getComputedStyle(each)[axis])
            )
          for (
            let box = node.parentElement;
            box != null;
            box = box.parentElement
          ) {
            const style = getComputedStyle(box)
            const page = box === document.scrollingElement
            const down =
              (page
                ? !locked('overflowY')
                : /auto|scroll/.test(style.overflowY)) &&
              box.scrollHeight > box.clientHeight
            const across =
              (page
                ? !locked('overflowX')
                : /auto|scroll/.test(style.overflowX)) &&
              box.scrollWidth > box.clientWidth
            if (!down && !across) continue
            const outer = page
              ? { top: 0, left: 0, height: innerHeight, width: innerWidth }
              : box.getBoundingClientRect()
            const inner = node.getBoundingClientRect()
            if (down)
              box.scrollTop +=
                inner.top + inner.height / 2 - (outer.top + outer.height / 2)
            if (across)
              box.scrollLeft +=
                inner.left + inner.width / 2 - (outer.left + outer.width / 2)
          }
          return true
        },
        selector,
        choice.scroll
      )
  }
  if (target == null) {
    // The screen as it stood, for whoever reads the failure.
    await page
      .screenshot({
        path: ctx.artifact(`unreachable-${label.replace(/\W+/g, '-')}.png`)
      })
      .catch(() => undefined)
    throw new Error(
      `${label} shows on no copy a tap reaches: ${JSON.stringify(found)}`
    )
  }
  await page.mouse.click(target.x, target.y)
  if (opening) await page.waitForSelector('[aria-label="First Name"]')
}

/** Clicks the defensive roster card of this player, whatever it reads. */
async function clickPlayer(page: Page, id: number): Promise<void> {
  const selector = `[data-testid="Defensive player ${id}"]:not([aria-disabled="true"])`
  await page.waitForSelector(selector)
  const point = await page.evaluate(s => {
    const box = document.querySelector(s)!.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }, selector)
  await page.mouse.click(point.x, point.y)
}

/**
 * Waits, up to 15 s, for the server to hold no pending play: the screen's
 * close of a reopened third out has been saved. Best effort: the caller
 * goes on either way, and a sheet closed by a late close is opened again.
 */
async function settledClose(peer: Opened['peer']): Promise<void> {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if ((await peer([])).pending == null) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/**
 * Opens Set Lineup on the home side, adds `names` and saves them. The sheet
 * can close under the taps, its draft with it, when the read behind it finds
 * the game not editable yet (refreshSetup in ScoringScreen.tsx): then it is
 * opened again and filled from the start, up to three times. A sheet still
 * open when a step fails is a real failure.
 */
async function setLineup(page: Page, names: string[]): Promise<void> {
  const editor = '[aria-label="Save Rosters"]'
  for (let attempt = 1; ; attempt++) {
    try {
      await page.waitForSelector('[aria-label="Set Lineup"]')
      await click(page, 'Set Lineup')
      await page.waitForSelector(
        '[aria-label="Home Team"][aria-selected="true"]'
      )
      for (const name of names) await click(page, `Add ${name} to Lineup`)
      await click(page, 'Save Rosters')
      // Saved, the editor closes and the lineup warning goes with it; a
      // sheet closed under the save leaves the warning up.
      await page.waitForFunction(
        (sheet: string) =>
          document.querySelector(sheet) == null &&
          document.querySelector('[aria-label="Set Lineup"]') == null,
        {},
        editor
      )
      return
    } catch (error) {
      if (attempt >= 3 || (await page.$(editor)) != null) throw error
    }
  }
}

/**
 * Presses Finish at-bat, and proves the press closed the play. The countdown
 * closes it too, so the page notes the press as it lands: the time that was
 * left, and how long the play then stayed open.
 */
async function finishAtBat(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as any
    w.__finish = { leftMs: null, closedMs: null }
    addEventListener(
      'click',
      event => {
        const pressed = (event.target as Element).closest(
          '[aria-label="Finish at-bat"]'
        )
        const bar = document.querySelector('[aria-label="Time to edit play"]')
        if (pressed == null || bar == null || w.__finish.leftMs !== null) return
        const line = bar.getBoundingClientRect().width
        const left = bar.firstElementChild!.getBoundingClientRect().width
        const max = Number(bar.getAttribute('aria-valuemax')) * 1000
        w.__finish.leftMs = (left / line) * max
        const at = performance.now()
        const look = (): void => {
          const open = document.querySelector(
            '[aria-label="Finish at-bat"]:not([aria-disabled="true"]):not(:disabled)'
          )
          if (open == null) w.__finish.closedMs = performance.now() - at
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      },
      true
    )
    return true
  })
  await click(page, 'Finish at-bat', { playing: true })
  await page.waitForFunction(() => (window as any).__finish.closedMs !== null)
  const { leftMs, closedMs } = await page.evaluate(
    () =>
      (window as any).__finish as {
        leftMs: number
        closedMs: number
      }
  )
  expect(closedMs, `the play closed by the press, ${leftMs} ms left`).lessThan(
    leftMs / 2
  )
}

async function text(page: Page): Promise<string> {
  return await page.evaluate(() => document.body.innerText)
}
/** Waits for words to have left the page: a prompt dismissed fades out first. */
async function textGone(page: Page, words: string): Promise<void> {
  await page.waitForFunction(
    (words: string) => !document.body.innerText.includes(words),
    {},
    words
  )
}
async function picture(page: Page, name: string): Promise<void> {
  // React Native Web slides its modal after layout; capture the painted state.
  await new Promise(resolve => setTimeout(resolve, 650))
  await page.screenshot({ path: ctx.artifact(`${name}-after.png`) })
}
async function tapField(page: Page, slot: Position): Promise<void> {
  // A filled pitcher has no nameplate. Tap his torso above the mound.
  const [x, y] = await playerAt(fieldDriver(page.driver), slot, 5)
  await page.mouse.click(x, y)
}
async function tapSlot(page: Page, slot: Position): Promise<void> {
  await tapField(page, slot)
  await page.waitForSelector('[role="dialog"] [aria-label="Defensive roster"]')
  await page.waitForFunction(() => {
    const node = document.querySelector('[aria-label="Defensive roster"]')
    if (node == null) return false
    const box = node.getBoundingClientRect()
    return box.y >= 0 && box.bottom <= window.innerHeight
  })
}
/** Waits for the field to draw `name` as the catcher. */
async function catching(page: Page, name: string): Promise<void> {
  await page.waitForFunction(
    name =>
      document.querySelector(`[data-position="C"][aria-label="${name}"]`) !=
      null,
    {},
    name
  )
}
/** Assigns `side`'s player at `index` of its roster, by his row's label. */
async function choose(
  page: Page,
  position: Position,
  index: number,
  side: 'away' | 'home' = 'home'
): Promise<void> {
  await click(
    page,
    `Assign ${position} #${index + 1} ${current.labels[side][index]}`
  )
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Defensive roster"]') == null
  )
  await page.waitForFunction(
    slot => document.querySelector(`[data-nameplate="empty-${slot}"]`) == null,
    {},
    position
  )
}

export default defineHarness({
  id: 'scoring/defensive-setup/current-setup',
  title:
    'The scoring screen sets up the current defence and lineup before a pitch',
  kind: 'e2e',
  covers: [
    'src/app/scoring/**',
    'src/app/field/**',
    'src/common/scoring/session.ts'
  ],
  stack: 'isolated',
  fixtures: ['defensive-setup'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: the Mac's Chrome, with its GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 40,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: scenarios({
    // E1 assigns all nine visible squares and updates then dismisses the missing defense warning.
    'missing-defense-squares': async scenario => {
      const { page, unexpected } = await open({ missing: [...POSITIONS] })
      try {
        await page.waitForSelector('[data-nameplate="empty-P"]')
        await picture(page, 'missing-defense')
        expect(
          await page.$eval('[aria-label="Ball"]', el =>
            el.getAttribute('aria-disabled')
          )
        ).equals('true')
        const boxes = await page.$$eval('[data-nameplate^="empty-"]', nodes =>
          nodes.map(node => {
            const r = node.getBoundingClientRect()
            const css = getComputedStyle(node)
            return {
              x: r.x,
              y: r.y,
              width: r.width,
              height: r.height,
              border: css.borderStyle,
              text: node.textContent
            }
          })
        )
        expect(boxes).has.length(9)
        for (const box of boxes) {
          expect(box.width).equals(48)
          expect(box.height).equals(48)
          expect(box.x).at.least(0)
          expect(box.x + box.width).at.most(390)
          expect(box.y).at.least(0)
          expect(box.border).equals('dashed')
        }
        for (const [index, slot] of POSITIONS.entries()) {
          await tapSlot(page, slot)
          await choose(page, slot, index)
          await page.waitForFunction(
            s =>
              document.querySelector(`[data-nameplate="empty-${s}"]`) == null,
            {},
            slot
          )
          // Only a pitcher is waited for: the rest may stay empty.
          await textGone(page, 'Assign a pitcher')
        }
        expect(await text(page)).not.includes('Assign a pitcher')
        await picture(page, 'complete-defense')
        await click(page, 'Ball')
        await page.waitForSelector('[aria-label*="1 balls"]')
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E2 replaces assigned P with C and saves the vacated position, bench fill and Undo.
    'replace-pitcher': async scenario => {
      const { page, unexpected } = await open()
      try {
        await tapSlot(page, 'P')
        await picture(page, 'defensive-roster')
        expect(await page.$$('[aria-label^="Assign P "]')).has.length(10)
        await choose(page, 'P', 1)
        await page.waitForSelector('[data-nameplate="empty-C"]')
        // A stand-in plays the vacated catcher's spot: scoring goes on.
        expect(await text(page)).not.includes('Assign a pitcher')
        await picture(page, 'remaining-defense')
        await tapSlot(page, 'C')
        await choose(page, 'C', 9)
        await new Promise(resolve => setTimeout(resolve, 150))
        await page.reload()
        await page.waitForSelector('canvas[data-field-ready="true"]')
        expect(await page.$('[data-nameplate="empty-C"]')).equals(null)
        await page.waitForFunction(
          name => document.body.innerText.includes(name),
          {},
          roster('home')[9].shortName
        )
        await tapSlot(page, 'C')
        await choose(page, 'C', 0)
        await catching(page, roster('home')[0].shortName)
        await click(page, 'Undo Set team roster')
        await catching(page, roster('home')[9].shortName)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E3 creates quantity placeholders from the roster, keeps two columns and the footer visible at 844px.
    'placeholders-844': async scenario => {
      const height: number = 844
      const { page, unexpected } = await open({
        missing: [...POSITIONS],
        homeRoster: 8,
        height
      })
      try {
        await tapSlot(page, 'P')
        await picture(
          page,
          height === 844
            ? 'empty-position-roster'
            : 'empty-position-roster-short'
        )
        const layout = await page.$$eval('[aria-label^="Assign P "]', nodes =>
          nodes.slice(0, 4).map(node => {
            const r = node.getBoundingClientRect()
            return { x: r.x, y: r.y, width: r.width, height: r.height }
          })
        )
        expect(layout[0].y).equals(layout[1].y)
        expect(layout[0].x).lessThan(layout[1].x)
        const sheet = (await page.$('[data-testid="Scoring sheet"]'))!
        expect((await sheet.boundingBox()).height).closeTo((height * 2) / 3, 2)
        await click(page, 'Create Player')
        await click(page, 'Create Placeholder Player')
        await page.waitForSelector(
          '[aria-label="Number of placeholder players"]'
        )
        if (height === 844) await picture(page, 'placeholder-picker')
        await click(page, 'Player count 2')
        await page.waitForSelector(
          '[aria-label="Player count 2"][aria-selected="true"]'
        )
        await click(page, 'Create')
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[aria-label^="Assign P "]').length === 10
        )
        expect(await page.$('[aria-label="Create Player"]')).not.equals(null)
        await page.driver.scrollUntilVisible({
          element: { css: '[aria-label="Assign P HAWKS A"]' },
          direction: 'DOWN'
        })
        await click(page, 'Assign P HAWKS A')
        await page.waitForFunction(
          () => document.querySelector('[data-nameplate="empty-P"]') == null
        )
        await page.waitForSelector('[data-nameplate="empty-C"]')
        await tapSlot(page, 'P')
        expect(await page.$('[aria-label="Create Player"]')).not.equals(null)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E3 creates quantity placeholders from the roster, keeps two columns and the footer visible at 520px.
    'placeholders-520': async scenario => {
      const height: number = 520
      const { page, unexpected } = await open({
        missing: [...POSITIONS],
        homeRoster: 8,
        height
      })
      try {
        await tapSlot(page, 'P')
        await picture(
          page,
          height === 844
            ? 'empty-position-roster'
            : 'empty-position-roster-short'
        )
        const layout = await page.$$eval('[aria-label^="Assign P "]', nodes =>
          nodes.slice(0, 4).map(node => {
            const r = node.getBoundingClientRect()
            return { x: r.x, y: r.y, width: r.width, height: r.height }
          })
        )
        expect(layout[0].y).equals(layout[1].y)
        expect(layout[0].x).lessThan(layout[1].x)
        const sheet = (await page.$('[data-testid="Scoring sheet"]'))!
        expect((await sheet.boundingBox()).height).closeTo((height * 2) / 3, 2)
        await click(page, 'Create Player')
        await click(page, 'Create Placeholder Player')
        await page.waitForSelector(
          '[aria-label="Number of placeholder players"]'
        )
        if (height === 844) await picture(page, 'placeholder-picker')
        await click(page, 'Player count 2')
        await page.waitForSelector(
          '[aria-label="Player count 2"][aria-selected="true"]'
        )
        await click(page, 'Create')
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[aria-label^="Assign P "]').length === 10
        )
        expect(await page.$('[aria-label="Create Player"]')).not.equals(null)
        await page.driver.scrollUntilVisible({
          element: { css: '[aria-label="Assign P HAWKS A"]' },
          direction: 'DOWN'
        })
        await click(page, 'Assign P HAWKS A')
        await page.waitForFunction(
          () => document.querySelector('[data-nameplate="empty-P"]') == null
        )
        await page.waitForSelector('[data-nameplate="empty-C"]')
        await tapSlot(page, 'P')
        expect(await page.$('[aria-label="Create Player"]')).not.equals(null)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E4 shows exact zero/eight warnings, targets the current batting lineup and accepts partial only.
    'lineup-warnings': async scenario => {
      for (const count of [0, 1, 8, 9]) {
        const { page, unexpected } = await open({ awayCount: count })
        try {
          if (count === 9)
            expect(await text(page)).not.includes(
              'Insufficient batting lineup.'
            )
          else {
            expect(
              await page.$eval('[aria-label="Ball"]', el =>
                el.getAttribute('aria-disabled')
              )
            ).equals('true')
            expect(await text(page)).includes('Insufficient batting lineup.')
            expect(await text(page)).includes(
              count === 0
                ? 'No players in lineup'
                : count === 1
                  ? 'Only one player in lineup'
                  : 'Only eight players in lineup'
            )
            if (count === 0 || count === 8)
              await picture(
                page,
                count === 0 ? 'empty-lineup' : 'partial-lineup'
              )
            expect(await page.$('[aria-label="Accept Lineup"]')).to.satisfy(
              (node: unknown) => (count === 0 ? node === null : node != null)
            )
            await click(page, 'Set Lineup')
            await page.waitForSelector(
              '[aria-label="Away Team"][aria-selected="true"]'
            )
            expect(
              await page.$('[aria-label="Away Team"][aria-selected="true"]')
            ).not.equals(null)
            expect(
              await page.$('[aria-label="Lineup"][aria-selected="true"]')
            ).not.equals(null)
            if (count === 0) {
              await click(page, `Add ${current.labels.away[0]} to Lineup`)
              await click(page, 'Save Rosters')
              expect(await text(page)).includes('Only one player in lineup')
            } else {
              await click(page, 'Back')
              await page.waitForFunction(
                () =>
                  document.querySelector('[aria-label="Save Rosters"]') == null
              )
            }
            await click(page, 'Accept Lineup')
            await textGone(page, 'Insufficient batting lineup.')
            await click(page, 'Ball')
            await page.waitForSelector('[aria-label*="1 balls"]')
          }
          expect(await unexpected()).deep.equals([])
        } finally {
          await page.close()
        }
      }
    },
    // E5 evaluates only current half and routes newly current home lineup correctly.
    'current-half-only': async scenario => {
      const { page, unexpected } = await open({
        homeCount: 8,
        nextMissing: ['P']
      })
      try {
        expect(await text(page)).not.includes('Assign a pitcher')
        expect(await text(page)).not.includes('Insufficient batting lineup.')
        await click(page, 'Open scoring menu')
        await click(page, 'End Half Inning')
        await click(page, 'Confirm End Half Inning')
        await page.waitForSelector('[data-nameplate="empty-P"]')
        expect(await text(page)).includes('Assign a pitcher')
        await tapSlot(page, 'P')
        // The bottom half: the away side fields.
        await choose(page, 'P', 1, 'away')
        await page.waitForSelector('[aria-label="Set Lineup"]')
        expect(await text(page)).includes('Only eight players in lineup')
        await click(page, 'Set Lineup')
        await page.waitForSelector(
          '[aria-label="Home Team"][aria-selected="true"]'
        )
        expect(
          await page.$('[aria-label="Home Team"][aria-selected="true"]')
        ).not.equals(null)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E6 active-play defender picking keeps its scoring meaning.
    'active-play-defender': async scenario => {
      const { page, unexpected, savedPlays } = await open()
      try {
        await click(page, 'Swing in Play')
        await click(page, 'Single')
        // In a play, a tapped defender takes the ball where he stands.
        const field = fieldDriver(page.driver)
        await tapFielder(field, 'SS')
        expect(await page.$('[aria-label="Defensive roster"]')).equals(null)
        await setTrajectory(field)
        await page.waitForSelector('[aria-label="Time to edit play"]', {
          timeout: 30000
        })
        await finishAtBat(page)
        await until(
          async () => (await savedPlays()) === 1,
          'The server never held the finished play'
        )
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E7 normal scoring entry keeps actual empty/eight-player rosters and offers placeholder creation.
    'empty-rosters': async scenario => {
      for (const count of [0, 8]) {
        const { page, unexpected } = await open({
          noDefault: true,
          homeRoster: count
        })
        try {
          await page.waitForSelector('[data-nameplate="empty-RF"]')
          await tapSlot(page, 'RF')
          expect(await page.$$('[aria-label^="Assign RF "]')).has.length(count)
          expect(await page.$('[aria-label="Create Player"]')).not.equals(null)
          await click(page, 'Create Player')
          await click(page, 'Create Placeholder Player')
          await click(page, 'Player count 2')
          await click(page, 'Create')
          await page.waitForFunction(
            n =>
              document.querySelectorAll('[aria-label^="Assign RF "]').length ===
              n,
            {},
            count + 2
          )
          await click(page, 'Assign RF HAWKS A')
          await page.waitForFunction(
            () => document.querySelector('[data-nameplate="empty-RF"]') == null
          )
          await new Promise(resolve => setTimeout(resolve, 150))
          await page.reload()
          await page.waitForSelector('canvas[data-field-ready="true"]')
          await tapSlot(page, count === 0 ? 'P' : 'RF')
          expect(await page.$$('[aria-label^="Assign "]')).has.length.at.least(
            count + 2
          )
          expect(await unexpected()).deep.equals([])
        } finally {
          await page.close()
        }
      }
      const { page, unexpected } = await open({
        noDefault: true,
        awayRoster: 0,
        homeRoster: 9
      })
      try {
        expect(await text(page)).includes('No players in lineup')
        expect(await page.$('[aria-label="Accept Lineup"]')).equals(null)
        expect(
          await page.$eval('[aria-label="Ball"]', el =>
            el.getAttribute('aria-disabled')
          )
        ).equals('true')
        await click(page, 'Set Lineup')
        await page.waitForSelector(
          '[aria-label="Away Team"][aria-selected="true"]'
        )
        expect(
          await page.$('[aria-label="Away Team"][aria-selected="true"]')
        ).not.equals(null)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E8 cancels a scoring setup drag and still accepts a subsequent tap.
    'cancelled-drag': async scenario => {
      const { page, unexpected } = await open({ missing: [...POSITIONS] })
      try {
        await page.waitForSelector('[data-nameplate="empty-P"]')
        const square = (await page.$('[data-nameplate="empty-P"]'))!
        await new Promise(resolve => setTimeout(resolve, 300))
        const box = await square.boundingBox()
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        await page.driver.swipe({
          startX: x,
          startY: y,
          endX: x + 32,
          endY: y,
          duration: 500
        })
        await new Promise(resolve => setTimeout(resolve, 300))
        expect(await page.$('[aria-label="Defensive roster"]')).equals(null)
        await tapSlot(page, 'P')
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E9 preserves peer-saved pitches through warning and field roster mutations.
    'peer-pitches-kept': async scenario => {
      for (const route of ['lineup', 'defender'] as const) {
        const { page, peer, unexpected, saves } = await open({ awayCount: 8 })
        try {
          if (route === 'defender') await tapSlot(page, 'P')
          await peer([
            { type: 'pitch', call: 'B' },
            { type: 'pitch', call: 'B' }
          ])
          if (route === 'lineup') {
            await click(page, 'Set Lineup')
            // Save Rosters lights for a change: the ninth batter.
            const add = `Add ${current.labels.away[8]} to Lineup`
            await click(page, add)
            // A clean editor is drawn again as the peer's pitches come in: a
            // tap as it is replaced lands on the one going, and the scorer taps
            // again.
            const nine = async (): Promise<boolean> =>
              await page
                .waitForFunction(
                  () =>
                    document.querySelectorAll(
                      '[data-roster-target^="lineup-"][data-roster-player]'
                    ).length === 9,
                  { timeout: 1500 }
                )
                .then(
                  () => true,
                  () => false
                )
            if (
              !(await nine()) &&
              (await page.$(`[aria-label="${add}"]`)) != null
            )
              await click(page, add)
            try {
              await click(page, 'Save Rosters')
            } catch (error) {
              // What the sheet showed, and every save, when it did not light.
              const sheet = await page.evaluate(() => ({
                save: [
                  ...document.querySelectorAll('[aria-label="Save Rosters"]')
                ].map(n => ({
                  disabled: n.getAttribute('aria-disabled'),
                  rect: (({ x, y, width, height }) => [x, y, width, height])(
                    n.getBoundingClientRect()
                  )
                })),
                lineup: [
                  ...document.querySelectorAll(
                    '[data-roster-target^="lineup-"]'
                  )
                ].map(n => n.textContent),
                alerts: [...document.querySelectorAll('[role="alert"]')].map(
                  n => n.textContent
                ),
                viewport: [innerWidth, innerHeight]
              }))
              throw new Error(
                `Save Rosters: ${JSON.stringify({ sheet, saves: await saves() }, undefined, 1)}`,
                { cause: error }
              )
            }
          } else await choose(page, 'P', 1)
          await page.waitForSelector('[aria-label*="2 balls"]')
          // What was saved here reached the game beside the peer's pitches.
          await until(async () => {
            const { away, home } = (await peer([])).liveData.boxscore.teams
            return route === 'lineup'
              ? away.battingOrder.length === 9
              : home.defense.P === current.home[1]
          }, `The ${route} change never reached the game`)
          await new Promise(resolve => setTimeout(resolve, 150))
          await page.reload({ waitUntil: 'domcontentloaded' })
          await page.waitForSelector('[aria-label*="2 balls"]')
          expect(await unexpected()).deep.equals([])
        } finally {
          await page.close()
        }
      }
      const { page, peer, unexpected, created, saves, label } = await open({
        homeRoster: 8
      })
      try {
        await tapSlot(page, 'RF')
        await click(page, 'Create Player')
        await click(page, 'Create Placeholder Player')
        await click(page, 'Player count 2')
        // The peer creates his player first: a game adds only a player who
        // exists (develop b9f65cb37).
        const julio = await created('home', {
          firstName: 'Julio',
          lastName: 'Rodriguez',
          jersey: '10'
        })
        const added = await peer([
          {
            type: 'lineup',
            kind: 'addPlayer',
            side: 'home',
            player: julio.gumboId!,
            name: 'Julio Rodriguez',
            jersey: '10'
          }
        ])
        await peer([
          {
            type: 'lineup',
            kind: 'position',
            side: 'home',
            position: 'RF',
            player: added.liveData.boxscore.teams.home.players.at(-1)!
          },
          { type: 'pitch', call: 'B' },
          { type: 'pitch', call: 'B' }
        ])
        await click(page, 'Create')
        await page.waitForSelector('[aria-label*="2 balls"]')
        // The eight on the roster, the two placeholders made here and the
        // peer's Julio Rodriguez.
        // The game has acknowledged both provisional guests and the peer's player.
        const julioRow = `Assign RF #10 ${await label('home', julio.gumboId!)}`
        await page.waitForFunction(
          julioLabel => {
            const rows = Array.from(
              document.querySelectorAll('[aria-label^="Assign RF "]')
            ).map(node => node.getAttribute('aria-label'))
            return (
              rows.length === 11 &&
              rows.includes('Assign RF HAWKS A') &&
              rows.includes('Assign RF HAWKS B') &&
              rows.includes(julioLabel)
            )
          },
          {},
          julioRow
        )
        const choices = await page.$$eval('[aria-label^="Assign RF "]', nodes =>
          nodes.map(node => node.getAttribute('aria-label'))
        )
        expect(
          choices,
          JSON.stringify({ choices, saves: await saves() }, undefined, 1)
        ).has.length(11)
        expect(await page.$('[aria-label="Create Player"]')).not.equals(null)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E10 closes the third strikeout before the next missing pitcher blocks another pitch.
    'third-strikeout-closes': async scenario => {
      const { page, unexpected, savedPlays } = await open({
        nextMissing: ['P'],
        animationsOff: true
      })
      try {
        for (let i = 0; i < 9; i++) await click(page, 'Called Strike')
        await page.waitForSelector('[aria-label*="Bottom 1st"]')
        await page.waitForSelector('[data-nameplate="empty-P"]')
        expect(await text(page)).includes('Assign a pitcher')
        expect(
          await page.$eval('[aria-label="Ball"]', el =>
            el.getAttribute('aria-disabled')
          )
        ).equals('true')
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="scoringSaveStatus"]') == null
        )
        // The badge can clear between two saves: wait for the server to hold
        // all three half-inning plays, then prove a reload keeps them.
        let saved = 0
        await until(
          async () => (saved = await savedPlays()) >= 3,
          'The server never held the three strikeout plays',
          20000
        )
        expect(saved).equals(3)
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.waitForSelector('[aria-label*="Bottom 1st"]')
        expect(await savedPlays()).equals(3)
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    },
    // E11 blocks completed-game entry and peer completion during player creation.
    'completed-game-blocks': async scenario => {
      for (const opening of ['completed', 'peer completion']) {
        const { page, peer, unexpected } = await open()
        try {
          if (opening === 'peer completion') {
            await tapSlot(page, 'P')
            await click(page, 'Create Player')
            await page.driver.inputText({
              css: 'input[aria-label="First Name"]',
              text: 'Mookie'
            })
          }
          await peer([{ type: 'gameFlow', kind: 'endGame' }])
          if (opening === 'completed') await page.reload()
          // A live completion dismisses the form while the scorer is typing.
          await page.waitForSelector('[aria-label="Game over"]')
          await tapField(page, 'P')
          expect(
            await page.$('[aria-label="Defensive roster"]'),
            `${opening}: the defensive roster after Game over`
          ).equals(null)
          expect(
            await page.$('[aria-label="First Name"]'),
            `${opening}: player entry after Game over`
          ).equals(null)
          expect(
            (await peer([])).liveData.boxscore.teams.home.players
          ).has.length(10)
          expect(await unexpected()).deep.equals([])
        } finally {
          await page.close()
        }
      }
    },
    // E12 repairs the current defense and lineup after reopening a saved third out.
    'reopened-third-out': async scenario => {
      for (const problem of ['defense', 'empty lineup', 'partial lineup']) {
        const count = problem === 'empty lineup' ? 0 : 8
        const { page, peer, unexpected, savedPlays } = await open({
          animationsOff: true,
          ...(problem === 'defense'
            ? { nextMissing: ['P'] }
            : { homeCount: count })
        })
        try {
          // The peer saves the deciding pitch without a screen to close it.
          await peer(
            Array.from({ length: 9 }, () => ({ type: 'pitch', call: 'C' }))
          )
          await page.reload()
          await page.waitForSelector('[aria-label*="Bottom 1st"]')
          // "Bottom 1st" is the screen's own close of the third out, drawn
          // before it is saved. A setup sheet opened meanwhile reads the
          // game behind it, finds the play still waiting on the server and
          // closes, draft and all (refreshSetup in ScoringScreen.tsx). Let
          // the close reach the server first; a sheet that closes anyway is
          // opened again by setLineup below.
          await settledClose(peer)
          if (problem === 'defense') {
            await page.waitForSelector('[data-nameplate="empty-P"]')
            await tapSlot(page, 'P')
            await page.waitForSelector('[aria-label="Defensive roster"]')
            const rows = (await page.$$('[aria-label^="Assign P "]')).length
            await click(page, 'Create Player')
            await click(page, 'Create Placeholder Player')
            await click(page, 'Create')
            await page.waitForSelector('[aria-label="Defensive roster"]')
            await page.waitForFunction(
              n =>
                document.querySelectorAll('[aria-label^="Assign P "]')
                  .length === n,
              {},
              rows + 1
            )
            // The bottom half: the away side fields.
            await choose(page, 'P', 1, 'away')
          } else {
            await setLineup(page, current.labels.home.slice(count, 9))
          }
          await page.waitForFunction(() => {
            const button = document.querySelector('[aria-label="Ball"]')
            return (
              button != null && button.getAttribute('aria-disabled') !== 'true'
            )
          })
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="scoringSaveStatus"]') ==
              null
          )
          // The field updates optimistically. Reopen only after its queued roster
          // edit has reached the game other devices can read.
          const deadline = Date.now() + 10000
          let persisted = await peer([])
          const setupSaved = (): boolean =>
            persisted.pending == null &&
            (problem === 'defense'
              ? persisted.liveData.boxscore.teams.away.defense.P != null
              : persisted.liveData.boxscore.teams.home.battingOrder.length ===
                9)
          while (!setupSaved() && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 100))
            persisted = await peer([])
          }
          expect(
            setupSaved(),
            'the repaired setup is saved for another scorer'
          ).equals(true)
          expect(persisted.pending).equals(null)
          expect(persisted.liveData.linescore.isTopInning).equals(false)
          expect(await savedPlays()).equals(3)
          await page.reload()
          await page.waitForSelector('[aria-label*="Bottom 1st"]')
          expect(await text(page)).not.includes('Assign a pitcher')
          expect(await text(page)).not.includes('Insufficient batting lineup.')
          await click(page, 'Ball')
          await page.waitForSelector('[aria-label*="1 balls"]')
          expect(await unexpected()).deep.equals([])
        } finally {
          await page.close()
        }
      }
    },
    // E13 draws two server roster players who share a short name and a blank jersey the same, and assigns each by his own row.
    'shared-short-names': async scenario => {
      const { page, peer, unexpected } = await open({
        collisionNames: true,
        missing: ['P', 'C']
      })
      try {
        await tapSlot(page, 'P')
        const shared = current.labels.home[0]
        expect(current.labels.home[1]).equals(shared)
        expect(await page.$$(`[aria-label="Assign P ${shared}"]`)).length(2)
        await clickPlayer(page, current.home[0])
        await page.waitForFunction(
          () => document.querySelector('[data-nameplate="empty-P"]') == null
        )
        await tapSlot(page, 'C')
        await clickPlayer(page, current.home[1])
        await page.waitForFunction(
          () => document.querySelector('[data-nameplate="empty-C"]') == null
        )
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="scoringSaveStatus"]') == null
        )
        const team = (await peer([])).liveData.boxscore.teams.home
        expect(team.defense.P).equals(current.home[0])
        expect(team.defense.C).equals(current.home[1])
        expect(await unexpected()).deep.equals([])
      } finally {
        await page.close()
      }
    }
  })
})
