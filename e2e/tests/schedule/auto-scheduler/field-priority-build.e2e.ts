import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSetup } from '../../../../src/common/divisionScheduling'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  apiGet,
  bodyText,
  BUILDING,
  buildLog,
  LIMIT_REACHED,
  PREVIEW_OPEN,
  previewRequested,
  RESULT,
  WATCH_PAGE
} from '../../../rigs/schedule/autoScheduler'
import { api } from '../../../rigs/schedule/divisionStages'
import { DESKTOP, tapUncovered } from '../../../rigs/schedule/schedulerSteps'

/**
 * A game build gives each field to the divisions with the higher numbers for
 * it, without losing a game: on the `pilot-practices` league Juniors get F1
 * and AA F2; where F1 is too small for two divisions that want it, the lower
 * number's games go on to the next field; and a table of twenty different
 * numbers takes six solves more. A build that reaches its time limit before
 * every field is given pauses there and asks: going on loses nothing, and
 * using the schedule is asked once and said in the log.
 */

const WORLD = 'pilot-practices'
const PASS = 'Applying field priorities…'
const NOT_FINISHED = 'Field priorities not finished'
/** What the window asks about while a level's fields are being given. */
const GIVING_FIELDS =
  /^After \d+:\d\d all ([\d,]+) possible games are placed, but the solver hasn’t finished giving fields to the divisions with the higher numbers\.$/m
/** A shortfall the build had no time to explain. */
const UNEXPLAINED = 'Not proven optimal: stopped at the time limit.'

/**
 * Keeps the time limit each build of the page ran with: the one the server
 * sent, or the one the scenario keeps in the page for its later builds.
 */
const KEEP_LIMITS = `
  window.__solverLimits = []
  const fetchBefore = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const response = await fetchBefore(input, init)
    const { pathname } = new URL(String(input && input.url ? input.url : input), location.href)
    if (/\\/schedule-previews\\/preparations$/.test(pathname) && response.ok) {
      const body = await response.clone().json()
      body.solverLimitMs = Number(localStorage.getItem('e2e-limit')) || body.solverLimitMs
      window.__solverLimits.push(body.solverLimitMs)
      return new Response(JSON.stringify(body), {
        status: response.status,
        headers: response.headers
      })
    }
    return response
  }
`

interface World {
  ctx: HarnessContext
  web: WebSession
  ids: Record<string, string>
  /** The timing log's lines, each build's added as it ends. */
  lines: string[]
}

type Ranks = Record<string, Record<string, number>>

const schedulerUrl = ({ ctx, ids }: World): string =>
  `${ctx.stack.origin}/groups/league/${encodeURIComponent(ids.league)}/scheduler`

async function setup({ web, ids }: World): Promise<ScheduleSetup> {
  return await api<ScheduleSetup>(
    web,
    'GET',
    `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`
  )
}

/** Gives the divisions these numbers for games, by division and field name. */
async function store(world: World, ranks: Ranks): Promise<void> {
  const { ids, web } = world
  for (const { id, name, settings } of (await setup(world)).divisions)
    await api(
      web,
      'PUT',
      `/divisions/${encodeURIComponent(id)}/schedule-settings`,
      {
        ...settings,
        fieldRanks: Object.fromEntries(
          Object.entries(ranks[name] ?? {}).map(([field, rank]) => [
            ids[field],
            rank
          ])
        )
      }
    )
}

interface Built {
  games: number
  /** Games by division and field: `Juniors@f1`. */
  on: Record<string, number>
  log: string[]
  /** What the window asked at each time limit, in order. */
  asked: string[]
  /** The build’s clock at its last line, in seconds. */
  seconds: number
  limitMs: number
}

type Answer = 'Continue processing' | 'Use this schedule'

/** Adds a build to the timing log, which a check that fails later keeps. */
function record(
  { ctx, lines }: World,
  heading: string,
  log: readonly string[]
): void {
  lines.push(heading, ...log.map(line => `  ${line}`))
  writeFileSync(
    ctx.artifact('field-priority-build.log'),
    [...lines, ''].join('\n')
  )
}

/**
 * Waits for the build to ask at its time limit or to open its preview: the
 * window's words, or null once the preview is open.
 */
async function askedOrOpen(
  web: WebSession,
  timeoutMs: number
): Promise<string | null> {
  const until = Date.now() + timeoutMs
  for (;;) {
    // The question heads the window; the log keeps a line of each limit.
    const said = await web.web.evaluate(() => {
      const modal = document.querySelector<HTMLElement>(
        '[data-testid="schedule-build-modal"]'
      )
      return modal == null ? null : modal.innerText
    })
    if (said?.startsWith(LIMIT_REACHED) === true) return said
    if (
      said == null &&
      (await bodyText(web)).toLowerCase().includes(PREVIEW_OPEN.toLowerCase())
    )
      return null
    if (Date.now() > until)
      throw new Error('Neither a time limit nor the preview showed')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/** The build's clock at a line of its log, in seconds. */
function clockOf(line: string): number {
  const [, minutes, seconds] = /^(\d+):(\d\d)/.exec(line)!
  return Number(minutes) * 60 + Number(seconds)
}

/**
 * Builds the league's games, answering each time limit with `answer` (going
 * on, unless told otherwise), and reads the preview's best option.
 */
async function build(
  world: World,
  name: string,
  answer: (said: string) => Promise<Answer> = async () => 'Continue processing'
): Promise<Built> {
  const { web, ids } = world
  const asked: string[] = []
  await web.m.openLink({ link: schedulerUrl(world) })
  await web.m.tapOn({ text: 'Build schedule', timeout: 30_000 })
  try {
    for (;;) {
      const said = await askedOrOpen(web, 240_000)
      if (said == null) break
      asked.push(said)
      if (asked.length > 40) throw new Error('The build only ever asks')
      await web.m.tapOn({ text: await answer(said) })
      await web.m.assertVisible({ text: BUILDING, timeout: 10_000 })
    }
  } catch (failure) {
    record(world, `${name}: no preview opened`, await buildLog(web))
    throw failure
  }
  const id = await previewRequested(web, RESULT, 10_000)
  const { status, body } = await apiGet(
    web,
    `/schedule-previews/${encodeURIComponent(id)}`
  )
  expect(status).equals(200)
  const { games } = (body as SchedulePreview).options[0]
  const names = Object.fromEntries(
    Object.entries(ids).map(([name, value]) => [value, name])
  )
  const on: Record<string, number> = {}
  for (const { divisionId, fieldId } of games) {
    const key = `${names[divisionId]}@${names[String(fieldId)]}`
    on[key] = (on[key] ?? 0) + 1
  }
  const log = await buildLog(web)
  const [limitMs] = await web.web.evaluate(
    () => (window as unknown as { __solverLimits: number[] }).__solverLimits
  )
  const built = {
    games: games.length,
    on,
    log,
    asked,
    seconds: clockOf(log[log.length - 1]),
    limitMs
  }
  record(
    world,
    `${name}: ${built.games} games in ${built.seconds} s, asked ${asked.length} times at ${limitMs / 1000} s each; ${JSON.stringify(on)}`,
    log
  )
  return built
}

/** How many times the log says each of these steps started. */
const started = (log: readonly string[], words: string): number =>
  log.filter(line => line.endsWith(words)).length

/** Every pass was finished, and each time limit asked about once. */
function expectFinished({ asked, log }: Built): void {
  expect(log.filter(line => line.includes(LIMIT_REACHED))).lengthOf(
    asked.length
  )
  expect(log.filter(line => line.includes(NOT_FINISHED))).deep.equals([])
}

/**
 * No time limit went by unasked: the last field was given within one limit of
 * the start or of the last question. Read on the build's own clock, so a
 * slower machine is asked more often and passes the same.
 */
function expectAskedInTime({ limitMs, log }: Built): void {
  const limits = log.filter(line => line.includes(LIMIT_REACHED))
  const given = log.filter(line => line.includes('Field priorities applied'))
  const from = limits.length === 0 ? 0 : clockOf(limits[limits.length - 1])
  // A tenth over for a solver step that can't pause.
  expect(clockOf(given[given.length - 1]) - from).at.most(
    (limitMs / 1000) * 1.1
  )
}

const of = (built: Built, division: string): number =>
  Object.entries(built.on)
    .filter(([key]) => key.startsWith(`${division}@`))
    .reduce((sum, [, games]) => sum + games, 0)

/** Types a number for every division on every field, down each column. */
async function typeTable(world: World, ranks: Ranks): Promise<void> {
  const { ctx, web, ids } = world
  const { divisions } = await setup(world)
  await web.m.openLink({
    link: `${schedulerUrl(world)}/ranks/games/${ids.league}`
  })
  const input = (division: string, field: string): string =>
    `[data-testid="rank-${division}-${field}-input"]`
  for (const field of ['f1', 'f2', 'lent1', 'lent2']) {
    const first = `[data-testid="rank-${divisions[0].id}-${ids[field]}"]`
    await waitForCss(web, first, { timeout: 30_000 })
    await tapUncovered(web.m, first)
    for (const { id, name } of divisions) {
      await web.web.waitFor(
        (css: string) => {
          const open = document.querySelector(css)
          return (
            open instanceof HTMLInputElement &&
            document.activeElement === open &&
            open.selectionEnd === open.value.length
          )
        },
        { timeout: 15_000 },
        input(id, ids[field])
      )
      await web.m.inputText({ text: String(ranks[name][field]) })
      await web.m.pressKey({ key: 'ENTER' })
    }
    await web.m.pressKey({ key: 'ESCAPE' })
  }
  // Every number is with the server before the build reads them. One left out
  // is 1: typing 1 there changes nothing.
  for (let tries = 0; ; tries++) {
    const now = await setup(world)
    const saved = now.divisions.every(({ name, settings }) =>
      Object.entries(ranks[name]).every(
        ([field, rank]) => (settings.fieldRanks?.[ids[field]] ?? 1) === rank
      )
    )
    if (saved) break
    if (tries === 40) throw new Error('The numbers typed were not all saved')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  await web.m.takeScreenshot(ctx.artifact('twenty-numbers.png'))
}

async function open(ctx: HarnessContext, scenario: string): Promise<World> {
  const { ids } = await ctx.fixture(WORLD)
  const web = await ctx.browser(DESKTOP, {
    beforeLoad: WATCH_PAGE + KEEP_LIMITS
  })
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('admin')
  return {
    ctx,
    web,
    ids,
    lines: [
      `$ npm run e2e -- run e2e/tests/schedule/auto-scheduler/field-priority-build.e2e.ts --scenario ${scenario} --surface web-chromium`
    ]
  }
}

// F1 holds 48 games: all the Juniors', then Majors' in what is left, and the
// rest of Majors' on F2, the next of their numbers.
const OVER: Ranks = { Juniors: { f1: 5, f2: 1 }, Majors: { f1: 4, f2: 3 } }

function expectOver(over: Built, games: number): void {
  expect(over.games).equals(games)
  expect(over.on['Juniors@f1']).equals(of(over, 'Juniors'))
  const majors = over.on['Majors@f1'] ?? 0
  expect(majors).equals(48 - of(over, 'Juniors'))
  expect(over.on['Majors@f2']).equals(of(over, 'Majors') - majors)
}

async function gamesPreferHigher(ctx: HarnessContext): Promise<void> {
  const world = await open(ctx, 'games-prefer-higher')

  const equal = await build(world, 'equal')
  expect(
    equal.log.filter(line => line.includes('ield priorities'))
  ).deep.equals([])

  // Juniors on F1 and AA on F2, each with room for all its games.
  await store(world, { Juniors: { f1: 5, f2: 1 }, AA: { f1: 1, f2: 5 } })
  const apart = await build(world, 'apart')
  await ctx.checkpoint('each-on-its-field', {
    readBack: async () => {
      expect(apart.games).equals(equal.games)
      expect(apart.on['Juniors@f1']).equals(of(apart, 'Juniors'))
      expect(apart.on['AA@f2']).equals(of(apart, 'AA'))
      // Numbers 5 and 1: two levels.
      expect(started(apart.log, PASS)).equals(2)
      expectFinished(apart)
      expectAskedInTime(apart)
    }
  })

  await store(world, OVER)
  const over = await build(world, 'over')
  await ctx.checkpoint('overflow-on-the-next', {
    readBack: async () => {
      expectOver(over, equal.games)
      expectFinished(over)
      expectAskedInTime(over)
    }
  })

  // Twenty different numbers: the count, the booked-over pass, six levels.
  const names = (await setup(world)).divisions.map(division => division.name)
  const twenty: Ranks = Object.fromEntries(
    names.map((name, row) => [
      name,
      Object.fromEntries(
        ['f1', 'f2', 'lent1', 'lent2'].map((field, column) => [
          field,
          20 - row - 5 * column
        ])
      )
    ])
  )
  await store(world, {})
  await typeTable(world, twenty)
  const full = await build(world, 'full')
  await ctx.checkpoint('twenty-numbers', {
    readBack: async () => {
      expect(full.games).equals(equal.games)
      expect(started(full.log, 'Finding a schedule…')).equals(1)
      expect(started(full.log, 'Booking over other leagues’ time…')).equals(1)
      expect(started(full.log, PASS)).equals(6)
      expectFinished(full)
      expectAskedInTime(full)
    }
  })
}

async function limitInALevel(ctx: HarnessContext): Promise<void> {
  const world = await open(ctx, 'limit-in-a-level')
  const { web } = world
  // A third of what this machine takes to settle the counts, which the first
  // level takes about as long as: the limit comes in the middle of a level.
  const equal = await build(world, 'equal')
  const settled = equal.log.find(line =>
    line.includes('Games per team settled')
  )
  const [, seconds] = /\((\d+\.\d) s\)$/.exec(settled ?? '')!
  const limitMs = Math.round((Number(seconds) * 1000) / 3)
  await web.web.evaluate((ms: number) => {
    localStorage.setItem('e2e-limit', String(ms))
  }, limitMs)
  await store(world, OVER)

  const givingFields = (said: string): boolean => {
    const [, games] = GIVING_FIELDS.exec(said) ?? []
    if (games == null) return false
    expect(Number(games.replace(/,/g, ''))).equals(equal.games)
    return true
  }
  let shown = false
  const on = await build(world, 'gone on', async said => {
    if (givingFields(said) && !shown) {
      shown = true
      await ctx.checkpoint('asks-in-a-level', {
        expect: [
          { text: LIMIT_REACHED },
          { text: 'Continue processing' },
          { text: 'Use this schedule' },
          { text: 'Cancel' }
        ]
      })
      await web.m.takeScreenshot(ctx.artifact('limit-in-a-level.png'))
    }
    return 'Continue processing'
  })
  await ctx.checkpoint('nothing-lost', {
    readBack: async () => {
      expect(on.limitMs).equals(limitMs)
      expect(on.asked.some(givingFields), 'asked in a level').equals(true)
      expectOver(on, equal.games)
      expectFinished(on)
    }
  })

  const used = await build(world, 'used', async said =>
    givingFields(said) ? 'Use this schedule' : 'Continue processing'
  )
  await ctx.checkpoint('used-once', {
    readBack: async () => {
      expect(used.games).equals(equal.games)
      // Asked about no level after it, and none said to be applied.
      expect(used.asked.filter(givingFields)).lengthOf(1)
      expect(givingFields(used.asked[used.asked.length - 1])).equals(true)
      const passes = used.log.filter(line => line.includes('ield priorities '))
      expect(passes[passes.length - 1]).contains(NOT_FINISHED)
      expect(passes.filter(line => line.includes(NOT_FINISHED))).lengthOf(1)
      const page = await bodyText(web)
      expect(page).contains('Why: ')
      expect(page).not.contains(UNEXPLAINED)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('used-in-a-level-preview.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/field-priority-build',
  title:
    'A game build gives each field to the divisions with the higher numbers for it, with as many games',
  kind: 'e2e',
  covers: [
    'native/scheduler/Context.cpp',
    'native/scheduler/Engine.cpp',
    'native/scheduler/Input.cpp',
    'native/scheduler/Model.cpp',
    'native/scheduler/Placement.cpp',
    'src/common/scheduler/wire.ts',
    'src/server/autoScheduler/snapshot.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  exclusive: false,
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'games-prefer-higher': gamesPreferHigher,
    'limit-in-a-level': limitInALevel
  }
})
