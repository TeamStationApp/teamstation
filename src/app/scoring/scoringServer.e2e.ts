import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import puppeteer, {
  type Browser,
  type BrowserContext,
  type HTTPRequest,
  type Page
} from 'puppeteer'

import { browserCoverageCollector } from '../../../e2e/rigs/browserCoverage'
import { placeFielder, setTrajectory } from '../../../e2e/rigs/fieldPointer'
import {
  dropRunner,
  installSceneProbe,
  puppeteerDriver
} from '../../../e2e/rigs/fieldPointerLegacy'
import type { GameDetail, RosterEntry } from '../../common/api'
import {
  dictatedAction,
  type ScoringAction
} from '../../common/scoring/actions'
import { comparablePlay } from '../../common/scoring/comparable'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import { freshGame } from '../../common/scoring/rules'
import {
  applyAction,
  type EventStore,
  ScoringSession,
  type StoredGame
} from '../../common/scoring/session'
import {
  type FielderRef,
  type GameSetup,
  type GameState,
  type Position,
  POSITIONS
} from '../../common/scoring/state'
import { makeDatabase } from '../../server/db/database'
import { serverConfig } from '../../server/serverConfig'
import { ensureGumboId } from '../../server/users/insertUser'
import { signInTestAccount } from '../../test/passwordFixtures'
import { teamsOf } from './developmentSession'

/**
 * The scoring screen against the running API, with nothing intercepted: every
 * play it scores is posted to the server, read back, and checked in the
 * database.
 *
 *   TS_SCORER_PASSWORD=… TS_VIEWER_PASSWORD=… \
 *     node_modules/.bin/mocha -r sucrase/register --extension ts \
 *     --timeout 120000 src/app/scoring/scoringServer.e2e.ts
 *
 * Needs the API (`npm start`), the web app built against it (`npm run
 * start.web`, `TS_API_BASE_URL` pointing at the API), a scorer made with
 * `npm run seed`, and `npm run scoring-game` for fresh games.
 *
 * With TS_BROWSER_COVERAGE_OUT, every page counts its JS coverage, written
 * there as istanbul JSON once the file's tests end. The counts map back
 * through `dist/`, so that run serves the production build:
 * `npm run build.web`, then `TS_API_PROXY=http://127.0.0.1:9100 node
 * scripts/serveDist.mjs 8080`.
 */
const APP = process.env.TS_SCORING_TEST_URL ?? 'http://127.0.0.1:8080'
const coverageOut = process.env.TS_BROWSER_COVERAGE_OUT
const coverage =
  coverageOut == null || coverageOut === ''
    ? null
    : browserCoverageCollector(new URL(APP).origin)
const API = process.env.TS_API_TEST_URL ?? 'http://127.0.0.1:9100/api/v1'
const DATABASE = process.env.TS_E2E_DATABASE ?? 'AppDb_scoringCore'
const SCORER = {
  email: process.env.TS_SCORER_EMAIL ?? 'scoring@teamstation.local',
  password: process.env.TS_SCORER_PASSWORD ?? ''
}
const VIEWER = {
  email: process.env.TS_VIEWER_EMAIL ?? 'viewer@teamstation.local',
  password: process.env.TS_VIEWER_PASSWORD ?? ''
}

interface Fixture {
  games: string[]
  away: number[]
  home: number[]
}
async function scoringGame(games = 1): Promise<Fixture> {
  const out = execFileSync(
    'npm',
    [
      'run',
      '--silent',
      'scoring-game',
      '--',
      VIEWER.email,
      VIEWER.password,
      '--games',
      String(games)
    ],
    { encoding: 'utf8' }
  )
  const value = (key: string): string[] =>
    out
      .split('\n')
      .filter(line => line.startsWith(`${key}=`))
      .map(line => line.slice(key.length + 1))
  const made = value('GAME_ID')
  // Give the scorer the division role and link its fixture teams to their
  // managing division. Participation alone does not grant scoring access.
  for (const game of made)
    sql(
      `UPDATE teams t SET league_id = s.league_id
       FROM games g JOIN divisions s ON s.id = g.division_id
       WHERE g.id = '${game}' AND t.id IN (g.away_team_id, g.home_team_id);
       INSERT INTO division_team_parents (team_id, division_id)
       SELECT st.team_id, st.division_id FROM division_teams st
       JOIN games g ON g.division_id = st.division_id
       WHERE g.id = '${game}' AND st.team_id IN (g.away_team_id, g.home_team_id)
       ON CONFLICT DO NOTHING;
       INSERT INTO scope_roles (id, user_id, scope_type, scope_id, role)
       SELECT 'rol_e2e' || md5(random()::text), e.user_id, 'division', g.division_id, 'scorekeeper'
       FROM games g, user_emails e
       WHERE g.id = '${game}' AND e.email = '${SCORER.email.toLowerCase()}'
       ON CONFLICT DO NOTHING`
    )
  // Fixture accounts now have opaque user IDs. Stored Gumbo credits use
  // their allocated numeric identities, never Number(userId).
  const db = makeDatabase(serverConfig.databaseUrl)
  try {
    return {
      games: made,
      away: await Promise.all(
        value('AWAY')[0]
          .split(',')
          .map(async id => await ensureGumboId(db, id))
      ),
      home: await Promise.all(
        value('HOME')[0]
          .split(',')
          .map(async id => await ensureGumboId(db, id))
      )
    }
  } finally {
    await db.destroy()
  }
}
function sql(query: string): string {
  return execFileSync(
    'psql',
    ['-h', 'localhost', '-p', '5433', '-d', DATABASE, '-tAc', query],
    { encoding: 'utf8' }
  ).trim()
}
async function signIn(who: {
  email: string
  password: string
}): Promise<string> {
  return await signInTestAccount(API, who)
}
interface Stored {
  plays: Array<{ id: string; gumbo: Record<string, unknown> }>
  currentPlay: Record<string, unknown> | null
}
async function stored(token: string, gameId: string): Promise<Stored> {
  const response = await fetch(`${API}/games/${gameId}/events`, {
    headers: { cookie: `ts_session=${encodeURIComponent(token)}` }
  })
  return (await response.json()) as Stored
}

let browser: Browser
let scorer = ''
let viewer = ''

async function openAs(
  token: string,
  path: string,
  context?: BrowserContext
): Promise<Page> {
  const page = await (context ?? browser).newPage()
  trackWrites(page)
  await installSceneProbe(page)
  await coverage?.track(page)
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => {
    console.error('Browser error:', error)
  })
  await page.setViewport({ width: 1200, height: 900 })
  await (context ?? browser.defaultBrowserContext()).setCookie({
    name: 'ts_session',
    value: encodeURIComponent(token),
    domain: '127.0.0.1',
    path: '/'
  })
  // A page holding its game's connection open may never fire load.
  await page.goto(`${APP}${path}`, { waitUntil: 'domcontentloaded' })
  return page
}
async function click(page: Page, label: string): Promise<void> {
  const selector = `[aria-label="${label}"]:not([aria-disabled="true"]):not(:disabled)`
  // A control that remounts while it settles (the roster editor does, as a
  // save comes back) leaves no box: it is looked up again.
  for (let attempt = 1; ; attempt++) {
    try {
      await pressOnce(page, label, selector)
      break
    } catch (error) {
      if (attempt === 3 || !String(error).includes('has no box')) throw error
    }
  }
}

async function pressOnce(
  page: Page,
  label: string,
  selector: string
): Promise<void> {
  await page.waitForFunction(
    selector =>
      Array.from(document.querySelectorAll(selector)).some(node =>
        node.checkVisibility()
      ),
    {},
    selector
  )
  for (const match of (await page.$$(selector)).reverse()) {
    if (!(await match.isVisible())) continue
    // A sheet that has just opened takes no press until it has settled, as
    // no finger could press it sooner: the control is pressed where it has
    // rested a moment.
    await match.evaluate(node => {
      node.scrollIntoView({ block: 'nearest' })
    })
    // The slide can sit still below the viewport before its first frame.
    // Wait until a real pointer at the control's center can reach it.
    await page.waitForFunction(
      node => {
        if (!node.isConnected) return true
        const box = node.getBoundingClientRect()
        return node.contains(
          document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2
          )
        )
      },
      {},
      match
    )
    let box = await match.boundingBox()
    for (let still = 0; still < 3;) {
      await new Promise(resolve => setTimeout(resolve, 100))
      const next = await match.boundingBox()
      still = JSON.stringify(next) === JSON.stringify(box) ? still + 1 : 0
      box = next
    }
    if (box == null) throw new Error(`${label} has no box to press`)
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    // Let the sheet transition finish before targeting its next control.
    await new Promise(resolve => setTimeout(resolve, 350))
    return
  }
  // A roster save can remount the visible control between the two queries.
  throw new Error(`${label} has no box to press`)
}

async function waitReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return ball != null && ball.getAttribute('aria-disabled') !== 'true'
    },
    { timeout: 30000 }
  )
}
/**
 * Every save has gone out and come back. The screen hands its log to the
 * session after it paints, so a quiet network comes first: until then the
 * status line can read saved for a play not yet sent.
 */
/** Each page's writes to the API not yet answered. */
const writing = new WeakMap<Page, Set<unknown>>()
function trackWrites(page: Page): void {
  const open = new Set<unknown>()
  writing.set(page, open)
  const done = (request: HTTPRequest): void => {
    open.delete(request)
  }
  page.on('request', request => {
    if (request.method() !== 'GET' && request.url().includes('/api/'))
      open.add(request)
  })
  page.on('requestfinished', done)
  page.on('requestfailed', done)
}
/**
 * Every save has been answered: no write to the API has been outstanding for
 * half a second. Network idle is no measure, since a worker keeps a request
 * open, and the screen shows no status for a save that goes through.
 */
async function waitSaved(page: Page): Promise<void> {
  const open = writing.get(page)
  if (open == null) throw new Error('waitSaved needs a page from openAs')
  const end = Date.now() + 30000
  for (let quiet = 0; quiet < 5;) {
    if (Date.now() > end) throw new Error('Saves outstanding after 30 s')
    await new Promise(resolve => setTimeout(resolve, 100))
    quiet = open.size === 0 ? quiet + 1 : 0
  }
  await page.waitForFunction(
    () => document.querySelector('[data-testid="scoringSaveStatus"]') == null,
    { timeout: 30000 }
  )
}
async function summary(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const board = document.querySelector('[aria-label*=" balls "]')
    return board == null ? '' : String(board.getAttribute('aria-label'))
  })
}
async function pitch(page: Page, label: string): Promise<void> {
  await waitReady(page)
  await click(page, label)
}
/** A ball in play through the outcome picker, fielded by the pitcher at the angle shown. */
async function chooseHit(page: Page, outcome: string): Promise<void> {
  await waitReady(page)
  await click(page, 'Swing in Play')
  if (['Ground Out', 'Ball Caught', 'Batter Interference'].includes(outcome))
    await click(page, 'Batter Out')
  await click(page, outcome)
  await page.waitForSelector('canvas[data-field-ready="true"]')
  await page.waitForSelector(
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  await placeFielder(puppeteerDriver(page), 'P')
  await setTrajectory(puppeteerDriver(page))
}
/** One frame, so the screen has taken the key before the next one. */
async function frame(page: Page): Promise<void> {
  await page.evaluate(
    async () =>
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
  )
}
/**
 * A ball in play fielded by the player at `slot` among those the field lets
 * the scorer choose (P to RF, in that order), hit at `angle` degrees.
 */
async function hitTo(
  page: Page,
  outcome: string,
  position: Position,
  angle: number
): Promise<void> {
  await waitReady(page)
  await click(page, 'Swing in Play')
  if (['Ground Out', 'Ball Caught'].includes(outcome))
    await click(page, 'Batter Out')
  await click(page, outcome)
  await page.waitForSelector('canvas[data-field-ready="true"]')
  await page.waitForSelector(
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  await placeFielder(puppeteerDriver(page), position)
  await setTrajectory(puppeteerDriver(page), angle)
}
/** Finishes a decided play when the screen leaves it open for correction. */
async function finishAtBat(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return (
        document.querySelector('[aria-label="Finish at-bat"]') != null ||
        (ball != null && ball.getAttribute('aria-disabled') !== 'true')
      )
    },
    { timeout: 30000 }
  )
  if ((await page.$('[aria-label="Finish at-bat"]')) != null)
    await click(page, 'Finish at-bat')
}
/** The next defender in a relay takes the ball, dragged where he fields it. */
async function placeDefender(page: Page, position: Position): Promise<void> {
  // A relay asks for the next defender in the same words each time, so the
  // prompt alone does not show the screen has taken the last one.
  await frame(page)
  await frame(page)
  await placeFielder(puppeteerDriver(page), position)
}
/** The runner headed home is safe, when the screen asks. */
async function decideHome(page: Page): Promise<void> {
  await page.waitForSelector('[aria-label^="Home plate decision"]', {
    timeout: 30000
  })
  await click(page, 'Safe')
}
/** A ground ball the shortstop boots, charged to him. */
async function reachOnError(page: Page): Promise<void> {
  await waitReady(page)
  await click(page, 'Swing in Play')
  await click(page, 'Error')
  await page.waitForSelector('canvas[data-field-ready="true"]')
  await page.waitForSelector(
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  await placeFielder(puppeteerDriver(page), 'SS')
  await setTrajectory(puppeteerDriver(page), -10)
  await page.waitForSelector('[aria-label^="Tap or drag another defender"]', {
    timeout: 30000
  })
  await click(page, 'Finish defensive play')
  await page.waitForSelector('[aria-label^="Error by "]')
  const credits = await page.$$eval('[aria-label^="Error by "]', nodes =>
    nodes.map(node => String(node.getAttribute('aria-label')))
  )
  await click(page, credits.at(-1)!)
}
/**
 * The game page's one Score pill, whether the game is new or being
 * continued, then the Score screen's Full game scoring.
 */
async function openScoring(page: Page): Promise<void> {
  await click(page, 'Score')
  await page.waitForFunction(() => location.pathname.endsWith('/score-game'))
  await click(page, 'Full game scoring')
  await page.waitForFunction(() => location.pathname.endsWith('/score'))
  await page.waitForSelector('canvas[data-field-ready="true"]', {
    timeout: 30000
  })
  if ((await page.$('[aria-label="OK"]')) != null) await click(page, 'OK')
}

describe('scoring into the server', function () {
  this.timeout(180000)
  before(async function () {
    if (SCORER.password === '' || VIEWER.password === '')
      throw new Error('Set TS_SCORER_PASSWORD and TS_VIEWER_PASSWORD')
    scorer = await signIn(SCORER)
    await scoringGame()
    viewer = await signIn(VIEWER)
    browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.TS_CHROME_PATH,
      args: [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader'
      ]
    })
  })
  after(async function () {
    this.timeout(600000)
    if (coverage != null && coverageOut != null)
      await coverage.record(coverageOut)
    await browser?.close()
  })

  it('scenario 1: scores a double play in the browser and saves it with user ids', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    const page = await openAs(scorer, `/games/${gameId}`)
    try {
      await openScoring(page)
      await click(page, 'Open scoring menu')
      await click(page, 'Set Team Rosters')
      await click(page, 'Save Rosters')
      for (let i = 0; i < 4; i++) await pitch(page, 'Ball')
      await waitReady(page)
      await pitch(page, 'Ball')
      await pitch(page, 'Called Strike')
      await pitch(page, 'Swing and Miss')
      // A ground ball to the shortstop: 6 to 4, the runner from first
      // already standing on second, then 4 to 3 for the batter.
      await hitTo(page, 'Ground Out', 'SS', -10)
      await page.waitForSelector(
        '[aria-label^="Tap or drag the next defender, hold a runner"]'
      )
      await placeDefender(page, '2B')
      await page.waitForSelector(
        '[aria-label^="Tap or drag the next defender, hold a runner"]'
      )
      // The throw beat the runner to second, where he stands.
      await frame(page)
      await frame(page)
      await dropRunner(page, 2, 'Out', 'stay')
      await page.waitForSelector(
        '[aria-label^="Tap or drag the next defender, or hit Done"]'
      )
      await placeDefender(page, '1B')
      await click(page, 'Finish defensive play')
      await waitReady(page)
      await waitSaved(page)
      expect(await summary(page)).includes('2 outs')
      const game = await stored(scorer, gameId)
      const [walk, dp] = game.plays.map(row => row.gumbo) as Array<{
        result: { eventType: string }
        matchup: { batter: { id?: number }; pitcher: { id?: number } }
        runners: Array<{
          movement: { isOut: boolean; outNumber?: number; outBase: string }
          details: { runner: { id: number }; movementReason: string | null }
          credits: Array<{ player: { id: number }; credit: string }>
        }>
      }>
      const credits = (runner: number): string[] =>
        dp.runners
          .filter(entry => entry.details.runner.id === runner)
          .flatMap(entry => entry.credits)
          .map(credit => `${credit.credit} ${credit.player.id}`)
      const [, , first, second, short] = fixture.home
      expect(credits(fixture.away[0])).deep.equals([
        `f_assist ${short}`,
        `f_putout ${second}`
      ])
      expect(credits(fixture.away[1])).deep.equals([
        `f_assist ${second}`,
        `f_putout ${first}`
      ])
      // The lead runner is out first, and forced.
      expect(
        dp.runners
          .filter(runner => runner.movement.isOut)
          .map(runner => [
            runner.details.runner.id,
            runner.movement.outNumber,
            runner.movement.outBase,
            runner.details.movementReason
          ])
      ).deep.equals([
        [fixture.away[0], 1, '2B', 'r_force_out'],
        [fixture.away[1], 2, '1B', null]
      ])
      expect(walk.result.eventType).equals('walk')
      expect(dp.result.eventType).equals('grounded_into_double_play')
      expect(dp.runners.filter(runner => runner.movement.isOut)).length(2)
      expect(walk.matchup.batter.id).equals(fixture.away[0])
      expect(dp.matchup.batter.id).equals(fixture.away[1])
      expect(dp.matchup.pitcher.id).equals(fixture.home[0])
      expect(sql(`select status from games where id='${gameId}'`)).equals(
        'inProgress'
      )
    } finally {
      await page.close()
    }
  })

  it('scenario 2: the same play with and without animation makes the same game', async function () {
    const fixture = await scoringGame(2)
    const reads: Stored[] = []
    for (const [index, gameId] of fixture.games.entries()) {
      const context = await browser.createBrowserContext()
      const page = await openAs(scorer, `/games/${gameId}`, context)
      try {
        await openScoring(page)
        if (index === 1) {
          await click(page, 'Open scoring menu')
          await click(page, 'Settings')
          await click(page, 'Toggle play animations')
          await page.waitForSelector(
            '[aria-label="Toggle play animations"]:not(:checked)'
          )
          await page.keyboard.press('Escape')
          await page.waitForSelector('[aria-label="Toggle play animations"]', {
            hidden: true
          })
        }
        await chooseHit(page, 'Single')
        await page.waitForSelector('[aria-label="Time to edit play"]', {
          timeout: 30000
        })
        await click(page, 'Finish at-bat')
        await pitch(page, 'Ball')
        await waitReady(page)
        await waitSaved(page)
        reads.push(await stored(scorer, gameId))
      } finally {
        await page.close()
        await context.close()
      }
    }
    expect(reads[0].plays).length(1)
    expect(reads[0].plays.map(row => comparablePlay(row.gumbo))).deep.equals(
      reads[1].plays.map(row => comparablePlay(row.gumbo))
    )
    expect(comparablePlay(reads[0].currentPlay)).deep.equals(
      comparablePlay(reads[1].currentPlay)
    )
    // Opened again, both screens stand at the same place.
    const reopened: string[] = []
    for (const gameId of fixture.games) {
      const page = await openAs(scorer, `/games/${gameId}`)
      try {
        await openScoring(page)
        await waitReady(page)
        reopened.push(await summary(page))
      } finally {
        await page.close()
      }
    }
    expect(reopened[0]).not.equals('')
    expect(reopened[0]).equals(reopened[1])
  })

  it('scenario 3: a dictated half inning and the same one tapped make the same game', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    const page = await openAs(scorer, `/games/${gameId}`)
    try {
      await openScoring(page)
      // A single to centre.
      await pitch(page, 'Ball')
      await pitch(page, 'Called Strike')
      await hitTo(page, 'Single', 'CF', 15)
      await finishAtBat(page)
      // A strikeout.
      await pitch(page, 'Called Strike')
      await pitch(page, 'Swing and Miss')
      await pitch(page, 'Swing and Miss')
      await finishAtBat(page)
      // Short to first for the batter; the ground out takes the runner to
      // second.
      await hitTo(page, 'Ground Out', 'SS', -10)
      await page.waitForSelector(
        '[aria-label^="Tap or drag the next defender"]'
      )
      await placeDefender(page, '1B')
      await click(page, 'Finish defensive play')
      await finishAtBat(page)
      // A fly to left for the third out.
      await hitTo(page, 'Ball Caught', 'LF', 40)
      await waitReady(page)
      await waitSaved(page)
    } finally {
      await page.close()
    }

    const read = await stored(scorer, gameId)
    const detail = (await (
      await fetch(`${API}/games/${gameId}`, {
        headers: { cookie: `ts_session=${encodeURIComponent(scorer)}` }
      })
    ).json()) as GameDetail
    const first = read.plays[0].gumbo as {
      teamStation: { setupBefore: GameSetup }
    }
    const setup = first.teamStation.setupBefore
    const teams = teamsOf(detail)

    // The fixture numbers the visitors' batters 1–9 by slot and the hosts'
    // fielders 10–18 by position: the same slot or position here is the
    // same player.
    const idOf = new Map<number, number>()
    setup.sides.away.battingOrder.forEach((id, slot) => {
      idOf.set(slot + 1, id)
    })
    POSITIONS.forEach((position, index) => {
      const id = setup.sides.home.defense[position]
      if (id != null) idOf.set(10 + index, id)
    })
    const mapped = <T extends FielderRef>(id: T): T => {
      // A stand-in's position is no fixture id.
      if (typeof id !== 'number') return id
      const found = idOf.get(id) as T | undefined
      if (found == null) throw new Error(`No player for fixture id ${id}`)
      return found
    }
    // Where the scorer's fingers put the ball and the throws: the browser's
    // own actions say; everything else is the fixture's.
    const tappedActions = [
      ...read.plays,
      ...(read.currentPlay == null ? [] : [{ gumbo: read.currentPlay }])
    ].flatMap(
      row =>
        (row.gumbo as { teamStation?: { actions: ScoringAction[] } })
          .teamStation?.actions ?? []
    )
    const placed = tappedActions.filter(
      action =>
        (action.type === 'ballInPlay' && action.location != null) ||
        (action.type === 'runnerMovement' && action.locations != null)
    )
    const script = (
      JSON.parse(
        readFileSync(
          'src/common/scoring/fixtures/halfInning.actions.json',
          'utf8'
        )
      ) as unknown[]
    ).flatMap((entry): ScoringAction[] => {
      const cleaned = dictatedAction(
        String((entry as { type?: unknown }).type),
        entry
      )
      if ('problem' in cleaned) throw new Error(cleaned.problem.message)
      const action = cleaned.action
      // A tapped ground out sends the runner on first to second itself: the
      // script's ground out carries that advance in place of its own.
      if (
        action.type === 'result' &&
        action.eventType === 'field_out' &&
        action.outBy === 'throw'
      )
        return [{ ...action, advance: 'ground' }]
      if (action.type === 'runnerMovement' && action.reason === 'Advance')
        return []
      if (action.type === 'ballInPlay' && action.location != null) {
        const from = placed.shift()
        if (from?.type !== 'ballInPlay') throw new Error('No tapped hit')
        return [
          {
            ...action,
            fielder: mapped(action.fielder!),
            location: from.location
          }
        ]
      }
      if (action.type === 'runnerMovement') {
        const from = action.locations == null ? undefined : placed.shift()
        return [
          {
            ...action,
            runner: mapped(action.runner),
            ...(action.fielders == null
              ? {}
              : { fielders: action.fielders.map(mapped) }),
            ...(from?.type === 'runnerMovement'
              ? {
                  locations: from.locations,
                  runnerLocation: from.runnerLocation
                }
              : {})
          }
        ]
      }
      return [action]
    })
    expect(placed).deep.equals([])

    let dictated: GameState = freshGame(
      gameId,
      teams,
      setup,
      undefined,
      BASEBALL_GAME_RULES
    )
    for (const action of script) {
      const applied = applyAction(dictated, action)
      expect(applied.problems, JSON.stringify(action)).deep.equals([])
      dictated = applied.state
    }
    const store: EventStore = {
      load: async () =>
        ({
          plays: read.plays.map(row => row.gumbo),
          currentPlay: read.currentPlay
        }) as unknown as StoredGame,
      save: async () => {
        throw new Error('read only')
      }
    }
    const tapped = (
      await ScoringSession.open(store, gameId, {
        gamePk: gameId,
        teams,
        setup,
        rules: BASEBALL_GAME_RULES
      })
    ).state
    expect(
      tapped.liveData.plays.allPlays.map(play => play.result.eventType)
    ).deep.equals(['single', 'strikeout', 'field_out', 'field_out'])
    expect(
      tapped.liveData.plays.allPlays.map(play => comparablePlay(play))
    ).deep.equals(
      dictated.liveData.plays.allPlays.map(play => comparablePlay(play))
    )
    expect(tapped.liveData.linescore).deep.equals(dictated.liveData.linescore)
    expect(tapped.liveData.boxscore).deep.equals(dictated.liveData.boxscore)
  })

  it('scenario 4: the game survives a reload in the middle of an at-bat', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    let page = await openAs(scorer, `/games/${gameId}`)
    try {
      await openScoring(page)
      await click(page, 'Open scoring menu')
      await click(page, 'Set Team Rosters')
      await click(page, 'Save Rosters')
      await pitch(page, 'Ball')
      await pitch(page, 'Ball')
      await waitReady(page)
      await waitSaved(page)
      const middle = await stored(scorer, gameId)
      expect(middle.plays).deep.equals([])
      const current = middle.currentPlay as {
        about: { isComplete: boolean; atBatIndex: number }
        playEvents: unknown[]
        teamStation: { actions: Array<{ type: string }> }
      }
      expect(current.about).deep.include({ isComplete: false, atBatIndex: 0 })
      expect(current.playEvents).length(2)
      expect(
        current.teamStation.actions.map(action => action.type)
      ).deep.equals(['lineup', 'pitch', 'pitch'])
      expect(
        sql(`select count(*) from events where "gameId"='${gameId}'`)
      ).equals('0')
      expect(sql(`select status from games where id='${gameId}'`)).equals(
        'inProgress'
      )
      const before = await summary(page)
      await page.close()
      page = await openAs(scorer, `/games/${gameId}`)
      await page.waitForSelector('[aria-label="Score"]')
      expect(await page.$('[aria-label="Continue Scoring"]')).equals(null)
      // The game page keeps a connection open, so its load event can wait
      // for ever: the reload is done once the document is.
      await page.reload({ waitUntil: 'domcontentloaded' })
      await openScoring(page)
      await page.waitForFunction(
        text => document.querySelector(`[aria-label*="${text}"]`) != null,
        {},
        '2 balls 0 strikes 0 outs'
      )
      expect(await summary(page)).equals(before)
      await pitch(page, 'Ball')
      await pitch(page, 'Ball')
      await waitReady(page)
      await waitSaved(page)
      const after = await stored(scorer, gameId)
      expect(after.plays).length(1)
      expect(
        (after.plays[0].gumbo.about as { atBatIndex: number }).atBatIndex
      ).equals(0)
      expect(
        (after.plays[0].gumbo.result as { eventType: string }).eventType
      ).equals('walk')
      expect(
        (after.currentPlay?.about as { atBatIndex: number }).atBatIndex
      ).equals(1)
    } finally {
      await page.close()
    }
  })

  it('scenario 5: offline scoring, a refused scorer, and ending and correcting the game', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    let page = await openAs(scorer, `/games/${gameId}`)
    const context = await browser.createBrowserContext()
    try {
      await openScoring(page)
      await pitch(page, 'Ball')
      await waitReady(page)
      await waitSaved(page)
      await page.setOfflineMode(true)
      await pitch(page, 'Ball')
      await pitch(page, 'Called Strike')
      await pitch(page, 'Swing and Miss')
      await chooseHit(page, 'Single')
      await page.waitForSelector('[aria-label="Time to edit play"]', {
        timeout: 30000
      })
      await click(page, 'Finish at-bat')
      await waitReady(page)
      await page.waitForFunction(
        () => {
          const status = document.querySelector('[data-testid="scoringNotice"]')
          return (
            status != null && String(status.textContent).startsWith('Offline')
          )
        },
        { timeout: 30000 }
      )
      await page.setOfflineMode(false)
      await pitch(page, 'Ball')
      await waitReady(page)
      await waitSaved(page)
      const back = await stored(scorer, gameId)
      expect(
        back.plays.map(
          row => (row.gumbo.result as { eventType: string }).eventType
        )
      ).deep.equals(['single'])
      expect(
        sql(`select count(*) from events where "gameId"='${gameId}'`)
      ).equals('1')

      // Somebody who can see the game and scores for neither team: the game
      // page offers them no Score pill, and the scorer's own address
      // opens read-only.
      const viewing = await openAs(viewer, `/games/${gameId}`, context)
      await viewing.waitForSelector('[aria-label="Box score"]')
      expect(await viewing.$('[aria-label="Score"]')).equals(null)
      await viewing.close()
      const refused = await openAs(viewer, `/games/${gameId}/score`, context)
      await refused.waitForSelector('canvas[data-field-ready="true"]', {
        timeout: 30000
      })
      if ((await refused.$('[aria-label="OK"]')) != null) {
        await click(refused, 'OK')
      }
      await waitReady(refused)
      const unrefused = await summary(refused)
      await click(refused, 'Ball')
      await refused.waitForSelector('[aria-label="Scoring is read-only"]', {
        timeout: 30000
      })
      expect(
        await refused.$eval(
          '[aria-label="Scoring is read-only"]',
          node => node.textContent
        )
      ).includes('Only someone who can score this game may change its plays')
      // The refused pitch is not shown as scored.
      await refused.waitForFunction(
        before => {
          const board = document.querySelector('[aria-label*=" balls "]')
          // eslint-disable-next-line @typescript-eslint/prefer-optional-chain -- Browser evaluation cannot reference generated Sucrase helpers.
          return board != null && board.getAttribute('aria-label') === before
        },
        {},
        unrefused
      )
      // …and read-only takes no more, from the keyboard either.
      expect(
        await refused.$eval('[aria-label="Ball"]', node =>
          node.getAttribute('aria-disabled')
        )
      ).equals('true')
      expect(
        sql(`select count(*) from events where "gameId"='${gameId}'`)
      ).equals('1')

      // Return to the scorer's tab to finish the at-bat and end the game.
      await page.bringToFront()
      await click(page, 'Undo Ball')
      await waitReady(page)
      await click(page, 'Open scoring menu')
      await click(page, 'End Game')
      await click(page, 'Confirm End Game')
      await page.waitForSelector('[aria-label="Game over"]')
      await waitSaved(page)
      expect(sql(`select status from games where id='${gameId}'`)).equals(
        'final'
      )
      expect(
        sql(
          `select "eventType" from events where "gameId"='${gameId}' and "atBatIndex"=9999`
        )
      ).equals('final_score')
      expect(
        sql(`select "currentPlay" is null from games where id='${gameId}'`)
      ).equals('t')
      const final = await summary(page)
      const ball = '[aria-label="Ball"]'
      expect(
        await page.$eval(ball, node =>
          node.matches(':disabled, [aria-disabled="true"]')
        )
      ).equals(true)
      await page.locator(ball).setWaitForEnabled(false).click()
      expect(await summary(page)).equals(final)
      const singleId = sql(
        `select id from events where "gameId"='${gameId}' and "atBatIndex"=0`
      )
      await page.close()

      // Taken up again: undo the end, open the single again, and correct it.
      page = await openAs(scorer, `/games/${gameId}`)
      await openScoring(page)
      await click(page, 'Undo Last play')
      await page.waitForSelector('[aria-label="Game over"]', { hidden: true })
      await waitSaved(page)
      expect(sql(`select status from games where id='${gameId}'`)).equals(
        'inProgress'
      )
      expect(
        sql(
          `select count(*) from events where "gameId"='${gameId}' and "atBatIndex"=9999`
        )
      ).equals('0')
      await click(page, 'Undo Last play')
      // The reopened play waits for the scorer, with no countdown to close it.
      await page.waitForSelector('[aria-label="Finish at-bat"]', {
        timeout: 30000
      })
      expect(await page.$('[aria-label="Time to edit play"]')).equals(null)
      await waitSaved(page)
      expect(
        sql(
          `select "currentPlay"->'about'->>'atBatIndex' from games where id='${gameId}'`
        )
      ).equals('0')
      expect(
        sql(
          `select id from events where "gameId"='${gameId}' and "atBatIndex"=0`
        )
      ).equals(singleId)
      await dropRunner(page, 1, 'Safe')
      await click(page, 'Finish at-bat')
      await waitReady(page)
      await click(page, 'Open scoring menu')
      await click(page, 'End Game')
      await click(page, 'Confirm End Game')
      await page.waitForSelector('[aria-label="Game over"]')
      await waitSaved(page)
      expect(
        sql(`select status||' '||ingest_status from games where id='${gameId}'`)
      ).equals('final ok')
      expect(
        sql(
          `select id from events where "gameId"='${gameId}' and "atBatIndex"=0`
        )
      ).equals(singleId)
      const corrected = sql(
        `select gumbo->'runners'->-1->'movement'->>'end' from events where id='${singleId}'`
      )
      expect(['2B', '3B', 'score']).includes(corrected)
      expect(
        sql(
          `select count(*) from events where "gameId"='${gameId}' and "atBatIndex"=9999`
        )
      ).equals('1')
    } finally {
      await page.close()
      await context.close()
    }
  })

  it('scenario 6: a half scored in the browser builds stat lines from Gumbo runners', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    const [b1, b2, b3, b4, b5] = fixture.away
    const pitcher = fixture.home[0]
    const page = await openAs(scorer, `/games/${gameId}`)
    try {
      await openScoring(page)
      await click(page, 'Open scoring menu')
      await click(page, 'Set Team Rosters')
      await click(page, 'Save Rosters')
      // A single.
      await pitch(page, 'Ball')
      await hitTo(page, 'Single', 'CF', 15)
      await finishAtBat(page)
      // A steal of second, then a double that scores him.
      await pitch(page, 'Ball')
      await waitReady(page)
      await dropRunner(page, 1, 'Safe')
      await click(page, 'Steal')
      await waitReady(page)
      await hitTo(page, 'Double', 'RF', 20)
      await decideHome(page)
      await finishAtBat(page)
      // A wild pitch takes the runner to third, and a strikeout.
      await pitch(page, 'Ball')
      await waitReady(page)
      await dropRunner(page, 2, 'Safe')
      await click(page, 'Wild Pitch')
      // The ball just pitched was the wild pitch.
      await click(page, 'Use previous pitch as wild pitch')
      await waitReady(page)
      await pitch(page, 'Called Strike')
      await pitch(page, 'Swing and Miss')
      await pitch(page, 'Swing and Miss')
      await finishAtBat(page)
      // The shortstop's error, and the runner from third scores on it.
      await reachOnError(page)
      await decideHome(page)
      await finishAtBat(page)
      // A ground-out, and the half ends there.
      await hitTo(page, 'Ground Out', 'SS', -10)
      await page.waitForSelector(
        '[aria-label^="Tap or drag the next defender"]'
      )
      await placeDefender(page, '1B')
      await click(page, 'Finish defensive play')
      await finishAtBat(page)
      await waitReady(page)
      await click(page, 'Open scoring menu')
      await click(page, 'End Half Inning')
      await click(page, 'Confirm End Half Inning')
      await waitReady(page)
      await waitSaved(page)
      expect(await summary(page)).includes('Bottom')
    } finally {
      await page.close()
    }

    // The stored runners are Gumbo's: named bases and MLB's reasons.
    const runners = JSON.parse(
      sql(
        `select json_agg(r order by e."atBatIndex") from events e, jsonb_array_elements(e.gumbo->'runners') r where e."gameId"='${gameId}'`
      )
    ) as Array<{
      movement: { start: string | null; end: string | null }
      details: {
        runner: { id: number }
        eventType: string
        movementReason: string | null
        earned: boolean
        rbi: boolean
      }
    }>
    const line = (runner: (typeof runners)[number]): string =>
      [
        runner.details.runner.id,
        runner.movement.start,
        runner.movement.end,
        runner.details.eventType,
        runner.details.movementReason
      ].join(' ')
    expect(runners.map(line)).includes.members([
      `${b1} 1B 2B stolen_base_2b r_stolen_base_2b`,
      `${b1} 2B score double r_adv_play`,
      `${b2} 2B 3B wild_pitch r_adv_play`,
      `${b2} 3B score field_error r_adv_play`
    ])
    for (const runner of runners) {
      expect([null, '1B', '2B', '3B']).includes(runner.movement.start)
      expect([null, '1B', '2B', '3B', 'score']).includes(runner.movement.end)
    }

    // The stats builder builds the game, and every figure is the scorer's.
    let status = ''
    for (let i = 0; i < 60 && status !== 'built'; i++) {
      status = sql(
        `select status from game_stats_state where game_id='${gameId}'`
      )
      if (status !== 'built')
        await new Promise(resolve => setTimeout(resolve, 1000))
    }
    expect(status).equals('built')
    const figures = (gumboId: number): string =>
      sql(
        `select concat_ws(' ', pa, ab, h, doubles, r, rbi, sb, k, pitch_bf, pitch_outs, pitch_k, pitch_r, pitch_er) from game_player_stats where game_id='${gameId}' and gumbo_id=${gumboId}`
      )
    // pa ab h 2b r rbi sb k | bf outs k r er
    expect(figures(b1)).equals('1 1 1 0 1 0 1 0 0 0 0 0 0')
    expect(figures(b2)).equals('1 1 1 1 1 1 0 0 0 0 0 0 0')
    expect(figures(b3)).equals('1 1 0 0 0 0 0 1 0 0 0 0 0')
    expect(figures(b4)).equals('1 1 0 0 0 0 0 0 0 0 0 0 0')
    expect(figures(b5)).equals('1 1 0 0 0 0 0 0 0 0 0 0 0')
    // Two runs off the starter: the error's unearned.
    expect(figures(pitcher)).equals('0 0 0 0 0 0 0 0 5 2 1 2 1')
  })

  it('scenario 7: pitches and actions are stored in Gumbo shape, and undone to what was stored', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    const page = await openAs(scorer, `/games/${gameId}`)
    let before: Stored | null = null
    let scored: Stored | null = null
    let undone: Stored | null = null
    try {
      await openScoring(page)
      await click(page, 'Open scoring menu')
      await click(page, 'Set Team Rosters')
      await click(page, 'Save Rosters')
      // A dropped third strike, and the batter makes first.
      await pitch(page, 'Called Strike')
      await pitch(page, 'Swing and Miss')
      await waitReady(page)
      await click(page, 'More')
      await click(page, 'Dropped Third Strike')
      await page.waitForSelector('[aria-label^="Runner decision for "]', {
        timeout: 30000
      })
      await click(page, 'Safe')
      await finishAtBat(page)
      // Ball, called strike, foul, then the batter is hit.
      await pitch(page, 'Ball')
      await pitch(page, 'Called Strike')
      await pitch(page, 'Foul Ball')
      await waitReady(page)
      await click(page, 'More')
      await click(page, 'Hit by Pitch')
      await waitReady(page)
      await waitSaved(page)
      before = await stored(scorer, gameId)
      // A balk, then an intentional walk.
      await click(page, 'More')
      await click(page, 'Balk')
      await waitReady(page)
      await click(page, 'More')
      await click(page, 'Intentional Walk')
      await waitReady(page)
      await waitSaved(page)
      scored = await stored(scorer, gameId)
      expect(
        sql(
          `select string_agg("eventType", ',' order by "atBatIndex") from events where "gameId"='${gameId}'`
        )
      ).equals('strikeout,hit_by_pitch,intent_walk')
      // Both undone.
      for (let i = 0; i < 2; i++) {
        await page.locator('[aria-label^="Undo "]').click()
        await waitReady(page)
      }
      await waitSaved(page)
      undone = await stored(scorer, gameId)
    } finally {
      await page.close()
    }

    interface Event {
      index: number
      isPitch: boolean
      isBaseRunningPlay?: boolean
      pitchNumber?: number
      details: Record<string, unknown>
      count: { balls: number; strikes: number; outs: number }
    }
    interface Play {
      about: { atBatIndex: number }
      result: { eventType: string }
      playEvents: Event[]
      runners: Array<{
        movement: { start: string | null; end: string | null }
      }>
      pitchIndex: number[]
      actionIndex: number[]
      runnerIndex: number[]
    }
    const plays = (from: Stored): Play[] =>
      from.plays
        .map(row => row.gumbo as unknown as Play)
        .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
    const pitches = (play: Play): string[] =>
      play.playEvents
        .filter(event => event.isPitch)
        .map(
          event =>
            `${String(event.details.code)} ${event.count.balls}-${event.count.strikes} ${event.count.outs}`
        )
    const [dropped, hit, balked] = plays(scored)
    expect(dropped.result.eventType).equals('strikeout')
    expect(pitches(dropped)).deep.equals(['C 0-1 0', 'S 0-2 0', 'S 0-3 0'])
    expect(dropped.playEvents[2].details).deep.include({
      call: { code: 'S', description: 'Swinging Strike' },
      isInPlay: false,
      isStrike: true,
      isOut: false
    })
    expect(dropped.runners[0].movement).deep.include({ start: null, end: '1B' })
    expect(hit.result.eventType).equals('hit_by_pitch')
    expect(pitches(hit)).deep.equals([
      'B 1-0 0',
      'C 1-1 0',
      'F 1-2 0',
      'H 1-2 0'
    ])
    expect(hit.playEvents.map(event => event.pitchNumber)).deep.equals([
      1, 2, 3, 4
    ])
    expect(hit).deep.include({ pitchIndex: [0, 1, 2, 3], actionIndex: [] })
    expect(balked.result.eventType).equals('intent_walk')
    expect(balked.pitchIndex).deep.equals([])
    const [balk, walk] = balked.playEvents
    expect(balk.isBaseRunningPlay).equals(true)
    expect(balk.details).deep.include({
      event: 'Balk',
      eventType: 'balk',
      isScoringPlay: false,
      isOut: false,
      hasReview: false
    })
    expect(String(balk.details.description)).matches(
      /^Balk by [^.]+\. [^.]+ to 2nd\. [^.]+ to 3rd\.$/
    )
    expect(walk.isBaseRunningPlay).equals(undefined)
    expect(walk.details).deep.include({ eventType: 'intent_walk' })
    // Nobody on first, so nobody is forced along.
    expect(String(walk.details.description)).matches(
      /^[^.]+ is walked intentionally\.$/
    )
    console.log(`      balk: ${String(balk.details.description)}`)
    console.log(`      walk: ${String(walk.details.description)}`)

    // Undoing the walk and the balk leaves what was stored before them.
    expect(plays(undone).map(play => comparablePlay(play))).deep.equals(
      plays(before).map(play => comparablePlay(play))
    )
    expect(comparablePlay(undone.currentPlay)).deep.equals(
      comparablePlay(before.currentPlay)
    )
    expect(
      sql(`select count(*) from events where "gameId"='${gameId}'`)
    ).equals('2')
  })

  it('scenario 8: substitutions are stored as feed actions, and do not hold the game open', async function () {
    const fixture = await scoringGame()
    const gameId = fixture.games[0]
    const page = await openAs(scorer, `/games/${gameId}`)
    /** A persisted team player created on the side the roster sheet shows. */
    const createPlayer = async (
      first: string,
      last: string
    ): Promise<RosterEntry> => {
      await click(page, 'Create Player')
      await page.locator('[aria-label="First Name"]').fill(first)
      await page.locator('[aria-label="Last Name"]').fill(last)
      const response = page.waitForResponse(
        response =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/roster-players')
      )
      await click(page, 'Create Player')
      await page.waitForSelector('[aria-label="First Name"]', { hidden: true })
      const created = await response
      expect(created.status()).equals(201)
      return (await created.json()) as RosterEntry
    }
    const menuItemDisabled = async (label: string): Promise<boolean> =>
      await page.$eval(
        `[aria-label="${label}"]`,
        node => node.getAttribute('aria-disabled') === 'true'
      )
    const publicLabel = (entry: RosterEntry): string =>
      entry.compactName ?? entry.shortName
    let starter = ''
    let dueBatter = ''
    let pinchPlayer!: RosterEntry
    let reliefPlayer!: RosterEntry
    try {
      await openScoring(page)
      await click(page, 'Open scoring menu')
      await click(page, 'Set Team Rosters')
      await click(page, 'Save Rosters')
      // One pitch to the leadoff man.
      await pitch(page, 'Ball')
      await waitReady(page)
      const board = await summary(page)
      dueBatter = /Batter (.+?) (left|right) handed/.exec(board)![1]
      starter = / · Pitcher (.+?)(?: · |$)/.exec(board)![1]
      // A pinch hitter for him, and a new pitcher, saved together.
      await click(page, 'Open scoring menu')
      await click(page, 'Set Team Rosters')
      pinchPlayer = await createPlayer('Mookie', 'Betts')
      // After the first pitch a bench player dropped on a lineup row
      // replaces the man there: held, then dropped on the batter due.
      await click(page, 'Lineup')
      const bench = (await (await page.waitForSelector(
        `[aria-label="Add ${publicLabel(pinchPlayer)} to Lineup"]`
      ))!.boundingBox())!
      const due = (await (await page.waitForSelector(
        `[aria-label="Reorder ${dueBatter}"]`
      ))!.boundingBox())!
      await page.mouse.move(
        bench.x + bench.width / 2,
        bench.y + bench.height / 2
      )
      await page.mouse.down()
      await new Promise(resolve => setTimeout(resolve, 700))
      await page.mouse.move(due.x + due.width / 2, due.y + due.height / 2, {
        steps: 20
      })
      await new Promise(resolve => setTimeout(resolve, 200))
      await page.mouse.up()
      // In the browser, so no optional chaining: the test's compiler would
      // call a helper the page does not have.
      await page.waitForFunction(
        label => {
          const first = document.querySelector('[aria-label^="Reorder "]')
          return first === null
            ? false
            : first.getAttribute('aria-label') === `Reorder ${label}`
        },
        {},
        publicLabel(pinchPlayer)
      )
      await click(page, 'Home Team')
      // Players are made on the roster, and pitch from the defense.
      await click(page, 'Roster')
      reliefPlayer = await createPlayer('Mariano', 'Rivera')
      await click(page, 'Defense')
      // Held, then dragged onto the mound.
      const from = await page.waitForSelector(
        `[aria-label="${publicLabel(reliefPlayer)}"]`
      )
      await from!.scrollIntoView()
      const start = (await from!.boundingBox())!
      const mound = (await (await page.$(
        '[data-roster-target="defense-P"]'
      ))!.boundingBox())!
      await page.mouse.move(
        start.x + start.width / 2,
        start.y + start.height / 2
      )
      await page.mouse.down()
      await new Promise(resolve => setTimeout(resolve, 700))
      await page.mouse.move(
        mound.x + mound.width / 2,
        mound.y + mound.height / 2,
        { steps: 12 }
      )
      await page.mouse.up()
      await page.waitForFunction(() => {
        const mound = document.querySelector('[data-roster-target="defense-P"]')
        return mound === null
          ? false
          : String(mound.textContent).includes('Mariano')
      })
      await click(page, 'Save Rosters')
      await waitReady(page)
      const changed = await summary(page)
      expect(changed).includes(`Batter ${publicLabel(pinchPlayer)}`)
      expect(changed).includes(`Pitcher ${publicLabel(reliefPlayer)}`)
      // He walks, in the count his man left.
      for (let i = 0; i < 3; i++) await pitch(page, 'Ball')
      await finishAtBat(page)
      await waitReady(page)
      // End Game is available with a pitch in the next appearance.
      await pitch(page, 'Ball')
      await waitReady(page)
      await click(page, 'Open scoring menu')
      expect(await menuItemDisabled('End Game')).equals(false)
      await click(page, 'Dismiss scoring menu')
      // Undo the pitch so the stored book ends with the walk.
      await page.locator('[aria-label^="Undo "]').click()
      await waitReady(page)
      await waitSaved(page)
      await click(page, 'Open scoring menu')
      expect(await menuItemDisabled('End Game')).equals(false)
      await click(page, 'End Game')
      await click(page, 'Confirm End Game')
      await page.waitForSelector('[aria-label="Game over"]')
      await waitSaved(page)
    } finally {
      await page.close()
    }

    expect(sql(`select status from games where id='${gameId}'`)).equals('final')
    expect(
      sql(
        `select string_agg("eventType", ',' order by "atBatIndex") from events where "gameId"='${gameId}'`
      )
    ).equals('walk,final_score')
    interface Event {
      isPitch: boolean
      isSubstitution?: boolean
      details: Record<string, unknown>
      count: { balls: number; strikes: number }
      player: { id?: number; fullName: string }
      position?: Record<string, unknown>
      battingOrder?: string
      replacedPlayer?: { id?: number; fullName: string }
    }
    // As a reader is served it: kept without names, named from the
    // accounts by their public labels.
    const play = (await stored(scorer, gameId)).plays.find(
      row =>
        (row.gumbo as { about: { atBatIndex: number } }).about.atBatIndex === 0
    )!.gumbo as {
      playEvents: Event[]
      matchup: Record<string, unknown>
      actionIndex: number[]
    }
    const events = play.playEvents.map(event =>
      event.isPitch
        ? `pitch ${String(event.details.code)} ${event.count.balls}-${event.count.strikes}`
        : `${String(event.details.eventType)} ${event.count.balls}-${event.count.strikes}`
    )
    expect(events).deep.equals([
      'pitch B 1-0',
      'pitching_substitution 1-0',
      'offensive_substitution 1-0',
      'pitch B 2-0',
      'pitch B 3-0',
      'pitch B 4-0'
    ])
    expect(play.actionIndex).deep.equals([1, 2])
    const [pitching, pinch] = play.playEvents.slice(1, 3)
    // A served play names its players by gumbo id and public label: the
    // roster entry reads the scorer their full name, and that label beside it.
    expect(pitching).deep.include({
      isSubstitution: true,
      player: { id: reliefPlayer.gumboId, fullName: publicLabel(reliefPlayer) },
      position: {
        code: '1',
        name: 'Pitcher',
        type: 'Pitcher',
        abbreviation: 'P'
      }
    })
    expect(pitching).not.have.property('battingOrder')
    expect(pitching).not.have.property('replacedPlayer')
    // The starter is a fixture player with no account (`Host 01`). The
    // board draws him as its reader may read him, in full or short; the feed
    // names him as it does on his own first pitch, and so must the change.
    expect(play.playEvents[0].player.id).equals(fixture.home[0])
    const starterLabel = play.playEvents[0].player.fullName
    expect(starterLabel, 'the starter on the first pitch').match(/^Host /)
    expect(starter, "the board's starter").match(/^Host /)
    expect(pitching.details).deep.include({
      event: 'Pitching Substitution',
      description: `Pitching Change: ${publicLabel(reliefPlayer)} replaces ${starterLabel}.`
    })
    expect(pinch).deep.include({
      isSubstitution: true,
      player: { id: pinchPlayer.gumboId, fullName: publicLabel(pinchPlayer) },
      battingOrder: '101'
    })
    expect(pinch.position).deep.include({ code: '11', abbreviation: 'PH' })
    // The batter he replaces is a fixture player too (`Visitor 01`), named as
    // the feed names him, whatever form the board drew him in.
    expect(pinch.replacedPlayer!.id).equals(fixture.away[0])
    const replaced = pinch.replacedPlayer!.fullName
    expect(replaced, 'the replaced batter').match(/^Visitor /)
    expect(dueBatter, "the board's batter").match(/^Visitor /)
    expect(pinch.details).deep.include({
      event: 'Offensive Substitution',
      description: `Offensive Substitution: Pinch-hitter ${publicLabel(pinchPlayer)} replaces ${replaced}.`
    })
    // The reliever was created with a right arm, so the hand is known.
    expect(play.matchup).deep.include({
      batter: { id: pinchPlayer.gumboId, fullName: publicLabel(pinchPlayer) },
      pitcher: {
        id: reliefPlayer.gumboId,
        fullName: publicLabel(reliefPlayer)
      },
      pitchHand: { code: 'R', description: 'Right' }
    })
    console.log(`      pitching: ${String(pitching.details.description)}`)
    console.log(`      pinch: ${String(pinch.details.description)}`)
  })
})
