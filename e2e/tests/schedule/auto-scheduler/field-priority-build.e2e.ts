import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSetup } from '../../../../src/common/divisionScheduling'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  apiGet,
  buildLog,
  PREVIEW_OPEN,
  previewRequested,
  RESULT,
  WATCH_PAGE
} from '../../../rigs/schedule/autoScheduler'
import { api } from '../../../rigs/schedule/divisionStages'
import { DESKTOP, tapUncovered } from '../../../rigs/schedule/schedulerSteps'

/**
 * A game build gives each field to the divisions with the higher numbers for
 * it, without losing a game: on the `npll-practices` league Juniors get F1
 * and AA F2; where F1 is too small for two divisions that want it, the lower
 * number's games go on to the next field; and a table of twenty different
 * numbers takes six solves more, inside the build's time limit.
 */

const WORLD = 'npll-practices'
const PASS = 'Applying field priorities…'

/** Keeps the time limit the server sent each build of the page. */
const KEEP_LIMITS = `
  window.__solverLimits = []
  const fetchBefore = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const response = await fetchBefore(input, init)
    const { pathname } = new URL(String(input && input.url ? input.url : input), location.href)
    if (/\\/schedule-previews\\/preparations$/.test(pathname) && response.ok) {
      const body = await response.clone().json()
      window.__solverLimits.push(body.solverLimitMs)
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
  /** The build’s clock at its last line, in seconds. */
  seconds: number
  limitMs: number
}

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

/** Builds the league's games and reads the preview's best option. */
async function build(world: World, name: string): Promise<Built> {
  const { web, ids } = world
  await web.m.openLink({ link: schedulerUrl(world) })
  await web.m.tapOn({ text: 'Build schedule', timeout: 30_000 })
  try {
    await web.m.assertVisible({ text: PREVIEW_OPEN, timeout: 240_000 })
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
  const [, minutes, seconds] = /^(\d+):(\d\d)/.exec(log[log.length - 1])!
  const [limitMs] = await web.page.evaluate(
    () => (window as unknown as { __solverLimits: number[] }).__solverLimits
  )
  const built = {
    games: games.length,
    on,
    log,
    seconds: Number(minutes) * 60 + Number(seconds),
    limitMs
  }
  record(
    world,
    `${name}: ${built.games} games in ${built.seconds} s of ${limitMs / 1000} s; ${JSON.stringify(on)}`,
    log
  )
  return built
}

/** How many times the log says each of these steps started. */
const started = (log: readonly string[], words: string): number =>
  log.filter(line => line.endsWith(words)).length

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
  for (const field of ['f1', 'f2', 'mor1', 'mor2']) {
    const first = `[data-testid="rank-${divisions[0].id}-${ids[field]}"]`
    await web.page.waitForSelector(first, { timeout: 30_000 })
    await tapUncovered(web.m, first)
    for (const { id, name } of divisions) {
      await web.page.waitForFunction(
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
    await web.page.keyboard.press('Escape')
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

async function gamesPreferHigher(ctx: HarnessContext): Promise<void> {
  const { ids } = await ctx.fixture(WORLD)
  const web = await ctx.browser(DESKTOP, {
    beforeLoad: WATCH_PAGE + KEEP_LIMITS
  })
  await web.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('admin')
  const world: World = {
    ctx,
    web,
    ids,
    lines: [
      '$ npm run e2e -- run e2e/tests/schedule/auto-scheduler/field-priority-build.e2e.ts --scenario games-prefer-higher --surface web-chromium'
    ]
  }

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
    }
  })

  // F1 holds 48 games: all the Juniors', then Majors' in what is left, and
  // the rest of Majors' on F2, the next of their numbers.
  await store(world, {
    Juniors: { f1: 5, f2: 1 },
    Majors: { f1: 4, f2: 3 }
  })
  const over = await build(world, 'over')
  await ctx.checkpoint('overflow-on-the-next', {
    readBack: async () => {
      expect(over.games).equals(equal.games)
      expect(over.on['Juniors@f1']).equals(of(over, 'Juniors'))
      const majors = over.on['Majors@f1'] ?? 0
      expect(majors).equals(48 - of(over, 'Juniors'))
      expect(over.on['Majors@f2']).equals(of(over, 'Majors') - majors)
    }
  })

  // Twenty different numbers: the count, the booked-over pass, six levels.
  const names = (await setup(world)).divisions.map(division => division.name)
  const twenty: Ranks = Object.fromEntries(
    names.map((name, row) => [
      name,
      Object.fromEntries(
        ['f1', 'f2', 'mor1', 'mor2'].map((field, column) => [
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
      expect(full.log.filter(line => line.includes('Time limit'))).deep.equals(
        []
      )
      expect(full.seconds * 1000).at.most(full.limitMs)
    }
  })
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
  scenarios: { 'games-prefer-higher': gamesPreferHigher }
})
