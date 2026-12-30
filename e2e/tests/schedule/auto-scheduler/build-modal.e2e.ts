import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { pageFor, WORKER_LIST_GAP } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  motion,
  motionClean,
  type Session,
  sessionOf
} from '../../../rigs/motionSession'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  apiGet,
  bodyText,
  BUILDING,
  buildLog,
  CONTINUING,
  countsShown,
  DISCARD,
  expectExactCounts,
  expectGoesOn,
  FINISHING,
  firstShown,
  LIMIT_REACHED,
  MODULE,
  NO_SOLVER,
  openScheduler,
  phaseTimingsText,
  PREPARATIONS,
  PREVIEW_OPEN,
  previewRequested,
  requested,
  RESULT,
  SHORT_DIVISION_LINES,
  USING_FIRST,
  WATCH_PAGE,
  watchLastLine,
  WORKER
} from '../../../rigs/schedule/autoScheduler'
import { polled } from '../../../rigs/schedule/schedulerSteps'
import { EMBLEMS } from '../../../rigs/tessWeb'

/**
 * A schedule build on the web shows in a modal: a log of each step and the
 * solver's progress, with Cancel, which discards the preparation. In the
 * `packed-league-limit` world (the packed league with a 3 s solver limit)
 * the build stops at its limit and the admin goes on, or uses the best
 * schedule found, and the log goes on in sight with the running step last. A
 * browser without WebAssembly is told it can't build.
 * After a build the Auto-Scheduler offers the previous preview, and the
 * packed league's 338 games publish in seconds. In the `pilot-practices`
 * world, whose Lent2 another league owns and books, the log names each pass
 * of a game build and of a practice build, whose time limits the server
 * sizes to what each has to place; and with Reduce Motion on, a time limit's
 * question and a failure come and go with no part of the modal moving.
 */

const COMMAND = (scenario: string): string =>
  `npm run e2e -- run e2e/tests/schedule/auto-scheduler/build-modal.e2e.ts --scenario ${scenario} --surface web-chromium`

/** The world's solver limit, which a server with `testSettings` sends. */
const WORLD_LIMIT_MS = 3000

/**
 * A stack's server runs without `testSettings`, so it sends every build the
 * limit for its workload and ignores the world's 3 s. This stands in for that
 * setting: it gives the page's build the world's limit, and keeps what the
 * server sent where the scenario can read it.
 */
const WORLD_LIMIT = `
  window.__solverLimits = []
  const fetchBefore = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const response = await fetchBefore(input, init)
    const url = new URL(String(input && input.url ? input.url : input), location.href)
    if (!/\\/schedule-previews\\/preparations$/.test(url.pathname) || !response.ok)
      return response
    const body = await response.json()
    window.__solverLimits.push(body.solverLimitMs)
    body.solverLimitMs = ${scriptLiteral(WORLD_LIMIT_MS)}
    return new Response(JSON.stringify(body), {
      status: response.status,
      headers: response.headers
    })
  }
`

/** The limits the server sent the page's builds, before the stand-in. */
async function sentLimits(web: WebSession): Promise<number[]> {
  return await web.web.evaluate(
    () => (window as unknown as { __solverLimits: number[] }).__solverLimits
  )
}

/**
 * Keeps the time limit the server sent each build of the page, games then
 * practices, and holds each finished build's upload until the scenario lets
 * it go, so the modal can be read with its last pass done.
 */
const HOLD_RESULTS = `
  window.__solverLimits = []
  window.__letGo = () => undefined
  const fetchBefore = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const { pathname } = new URL(String(input && input.url ? input.url : input), location.href)
    if (/-previews\\/[^/]+\\/result$/.test(pathname))
      await new Promise(resolve => { window.__letGo = resolve })
    const response = await fetchBefore(input, init)
    if (/-previews\\/preparations$/.test(pathname) && response.ok) {
      const body = await response.clone().json()
      window.__solverLimits.push(
        body.solverLimitMs === undefined ? body.input.solverLimitMs : body.solverLimitMs
      )
    }
    return response
  }
`

/**
 * Holds the page's next preparation once `window.__failNext` is on, and has
 * it fail when the scenario says so, so that the modal is seen to say it.
 */
const FAIL_NEXT = `
  window.__fail = () => undefined
  const fetchUnfailed = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const { pathname } = new URL(String(input && input.url ? input.url : input), location.href)
    if (window.__failNext !== true || !/-previews\\/preparations$/.test(pathname))
      return await fetchUnfailed(input, init)
    window.__failNext = false
    await new Promise(resolve => { window.__fail = resolve })
    return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })
  }
`

/** Lets the held upload go, and waits for the preview it opens. */
async function letResultGo(web: WebSession, path: string): Promise<void> {
  await web.web.evaluate(() => {
    ;(window as unknown as { __letGo: () => void }).__letGo()
  })
  await web.web.waitFor(
    (wanted: string) => location.pathname.includes(wanted),
    { timeout: 60_000 },
    path
  )
}

/** Waits for a line of the build's full log that holds `text`. */
async function logged(
  web: WebSession,
  text: string,
  timeoutMs: number
): Promise<void> {
  await eventually(async () => {
    const log = await buildLog(web)
    if (!log.some(line => line.includes(text)))
      throw new Error(`No "${text}" line yet: ${log.join(' | ')}`)
  }, timeoutMs)
  // Its words fade in over the line's old ones, and the box scrolls to it.
  await new Promise(resolve => setTimeout(resolve, 600))
}

/** The words of each log line among `wanted`, without times, in order. */
function passes(log: readonly string[], wanted: readonly string[]): string[] {
  return log
    .map(line =>
      line.replace(/^\d+:\d\d {2}/, '').replace(/ \([\d.]+ s\)$/, '')
    )
    .filter(line => wanted.includes(line))
}

/** The modal's title once a build has failed. */
const FAILED = 'The schedule couldn’t be built'

/** The log's lines, which a clock ticks and new ones scroll: not the card's motion. */
const LOG_LINES = [/\d+:\d\d\s/]

/** The size of the proving screenshots, as the ones before were taken. */
const PROOF_SIZE = { width: 1280, height: 900 }

/** How long publishing the packed league's 338 games may take on a stack. */
const PUBLISH_BOUND_MS = 10_000

const TIME_LIMIT_LINE = 'Why: Not proven optimal: stopped at the time limit.'

/** A limit with no schedule found yet. */
const NONE_YET = 'hasn’t found a schedule yet'

/** The line under the title when such a limit is used. */
const AWAITING_FIRST =
  'Waiting for the solver’s first schedule, which will be used as soon as it is found. If none is found within another time limit, the build stops.'

/** The modal's title, or null while no modal shows. */
async function modalTitle(web: WebSession): Promise<string | null> {
  return await web.web.evaluate(() => {
    const heading = document.querySelector(
      '[data-testid="schedule-build-modal"] [role="heading"]'
    )
    return heading == null ? null : (heading as HTMLElement).innerText
  })
}

/** The modal's text, line by line. */
async function modalText(web: WebSession): Promise<string[]> {
  return await web.web.evaluate(() => {
    const modal = document.querySelector('[data-testid="schedule-build-modal"]')
    return modal == null ? [] : (modal as HTMLElement).innerText.split('\n')
  })
}

/** Waits until the modal's title is one of `titles`, or the preview opens. */
async function modalOrPreview(
  web: WebSession,
  titles: readonly string[],
  timeoutMs: number
): Promise<string> {
  const until = Date.now() + timeoutMs
  for (;;) {
    const { value: title, failed } = await polled(async () => {
      const now = await modalTitle(web)
      if (now != null) return now
      const text = (await bodyText(web)).toLowerCase()
      return text.includes(PREVIEW_OPEN.toLowerCase()) ? PREVIEW_OPEN : null
    })
    if (title === PREVIEW_OPEN || (title != null && titles.includes(title)))
      return title
    if (Date.now() > until)
      throw new Error(
        `Neither ${JSON.stringify(titles)} nor the preview showed${failed}`
      )
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/** The scheduler workers the page is running. */
function schedulerWorkers(web: WebSession): string[] {
  return pageFor(web, WORKER_LIST_GAP)
    .workers()
    .map(worker => worker.url())
    .filter(url => WORKER.test(new URL(url).pathname))
}

interface Built {
  previewId: string
  buildToPreviewMs: number
  log: string[]
  /** What each time limit said, in order. */
  limits: string[]
  /**
   * For each limit used with no schedule found yet, whether the modal said
   * at once that it waits for the first.
   */
  awaitingFirst: boolean[]
}

/**
 * Taps Build and answers each time limit with `answer` (at most `maxLimits`
 * times) until the preview opens, screenshotting the first limit into
 * `limitShot`, or the first that shows a best schedule. After the first answer
 * the log must go on in sight (`expectGoesOn`).
 */
async function buildAnswering(
  ctx: HarnessContext,
  web: WebSession,
  answer: 'Continue processing' | 'Use this schedule' | null,
  options: {
    maxLimits?: number
    limitShot?: string
    /** The window as it goes on after the first answer. */
    answeredShot?: string
    watched?: Session
  } = {}
): Promise<Built> {
  const maxLimits = options.maxLimits ?? 0
  await web.m.tapOn({ text: 'Build schedule' })
  const tapped = Date.now()
  await web.m.assertVisible({ text: BUILDING, timeout: 10_000 })
  const limits: string[] = []
  const awaitingFirst: boolean[] = []
  let shot = false
  for (;;) {
    let shown = ''
    const reached = async (): Promise<void> => {
      shown = await modalOrPreview(web, [LIMIT_REACHED], 240_000)
    }
    // The first limit's question comes and goes in the motion check.
    const watched = limits.length === 0 ? options.watched : undefined
    if (watched == null) await reached()
    else await motion(watched, 'the question comes', reached, LOG_LINES)
    if (shown === PREVIEW_OPEN) break
    if (answer == null || limits.length >= maxLimits)
      throw new Error(`Time limit ${limits.length + 1} reached`)
    const said = (await modalText(web)).find(line => line.startsWith('After '))
    limits.push(said ?? '')
    await ctx.checkpoint(`limit-${limits.length}`, {
      expect: [
        { text: LIMIT_REACHED },
        { text: 'Continue processing' },
        { text: 'Use this schedule' },
        { text: 'Cancel' },
        {
          text: 'After \\d+:\\d\\d the solver hasn’t .*at most [\\d,]+ .*possible\\.'
        }
      ]
    })
    // The first limit, or the first to show a best schedule: HiGHS often
    // has none yet at a short limit.
    if (
      options.limitShot != null &&
      !shot &&
      (limits.length === 1 || said?.includes('Best found') === true)
    ) {
      await web.m.takeScreenshot(options.limitShot)
      shot = said?.includes('Best found') === true
    }
    const lines = (await buildLog(web)).length
    const usedNone = answer === 'Use this schedule' && said?.includes(NONE_YET)
    const reply = async (): Promise<void> => {
      await web.m.tapOn({ text: answer })
    }
    const read = limits.length === 1 ? await watchLastLine(web) : undefined
    if (watched == null) await reply()
    else await motion(watched, 'the question goes', reply, LOG_LINES)
    if (read != null) {
      // Two of its clock's seconds.
      await new Promise(resolve => setTimeout(resolve, 1500))
      if (options.answeredShot != null)
        await web.m.takeScreenshot(options.answeredShot)
      const frames = await read()
      writeFileSync(
        ctx.artifact('answered-frames.json'),
        JSON.stringify(frames, null, 1)
      )
      expectGoesOn(
        frames,
        answer === 'Continue processing'
          ? CONTINUING
          : usedNone === true
            ? USING_FIRST
            : FINISHING
      )
    }
    if (usedNone === true) {
      const text = await modalText(web)
      awaitingFirst.push(
        text.includes(AWAITING_FIRST) &&
          text.some(line => line.endsWith(USING_FIRST))
      )
      if (awaitingFirst.length === 1)
        await web.m.takeScreenshot(ctx.artifact('limit-awaiting-first.png'))
    }
    // The same solve goes on: the modal builds again and its log resumes. The
    // next limit can be reached before this looks; its log has gone on too.
    await ctx.checkpoint(`answered-${limits.length}`, {
      expect: [{ text: `^(${BUILDING}|${LIMIT_REACHED})$`, timeout: 10_000 }],
      readBack: async () => {
        await eventually(async () => {
          const log = await buildLog(web)
          const title = await modalTitle(web)
          if (
            log.length <= lines &&
            (title === BUILDING || title === LIMIT_REACHED)
          )
            throw new Error('The log has not resumed')
        }, 60_000)
      }
    })
  }
  const buildToPreviewMs = Date.now() - tapped
  const previewId = await previewRequested(web, RESULT, 10_000)
  return {
    previewId,
    buildToPreviewMs,
    log: await buildLog(web),
    limits,
    awaitingFirst
  }
}

function writeTimings(
  ctx: HarnessContext,
  scenario: string,
  built: Built,
  notes: string[] = []
): void {
  writeFileSync(
    ctx.artifact('web-phase-timings.log'),
    phaseTimingsText({
      command: COMMAND(scenario),
      platform: 'web-chromium',
      scenario: `build-modal#${scenario}`,
      buildToPreviewMs: built.buildToPreviewMs,
      lines: built.log,
      notes: [
        ...built.limits.map((said, i) => `Time limit ${i + 1}: ${said}`),
        ...notes
      ]
    })
  )
}

interface Preview {
  status: string
  provenOptimal: boolean
  publishedOption: number | null
  options: Array<{ games: unknown[] }>
}

async function preview(web: WebSession, id: string): Promise<Preview> {
  const read = await apiGet(web, `/schedule-previews/${encodeURIComponent(id)}`)
  expect(read.status, JSON.stringify(read.body)).equals(200)
  return read.body as Preview
}

/**
 * Performance is judged against the same hardware, never a fixed number of
 * seconds. These two scenarios time the solver against absolute budgets (10 s,
 * 3 s), so they are blocked, not failed. Typed `boolean` so the code after the
 * check stays reachable.
 */
const ABSOLUTE_TIME_LIMIT: boolean = true

function blockOnAbsoluteTimeLimit(): void {
  if (ABSOLUTE_TIME_LIMIT)
    throw new BlockedError(
      'absolute time limit (Paul: performance is relative)'
    )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/build-modal',
  title:
    'A schedule build shows in a modal with its log, Cancel and the time limit, the Auto-Scheduler offers the previous preview, and a large preview publishes in seconds',
  kind: 'e2e',
  covers: [
    'src/app/components/ScheduleBuildModal.tsx',
    'src/app/scheduling/buildLog.ts',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/common/autoScheduler/solverLimit.ts',
    'src/common/practiceScheduler/**',
    'src/common/scheduler/**',
    'src/server/autoScheduler/**',
    'src/server/groups/rights.ts',
    'src/server/routes/schedulePreviews.ts'
  ],
  stack: 'isolated',
  fixtures: ['packed-league', 'packed-league-limit', 'pilot-practices'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [
    'api-500',
    'blank-screen',
    'hidden-element',
    'layout-shift',
    'missing-font'
  ],
  manual: false,
  scenarios: {
    'log-and-cancel': async ctx => {
      blockOnAbsoluteTimeLimit()
      const { web, league } = await openScheduler(ctx)
      await web.m.tapOn({ text: 'Build schedule' })
      const tapped = Date.now()
      // Each step's line, and the solver's progress, within 10 s.
      await ctx.checkpoint('log-within-10-s', {
        expect: [{ text: BUILDING, timeout: 10_000 }, { text: 'Cancel' }],
        readBack: async () => {
          await eventually(
            async () => {
              const log = await buildLog(web)
              for (const step of [
                'Fields and dates read',
                'Model: ',
                'Games per team settled',
                'Found a schedule with '
              ])
                if (!log.some(line => line.includes(step)))
                  throw new Error(`No "${step}" line yet: ${log.join(' | ')}`)
            },
            Math.max(0, tapped + 10_000 - Date.now())
          )
        }
      })
      await web.m.takeScreenshot(ctx.artifact('scheduler-building-after.png'))
      const log = await buildLog(web)
      const runningWorkers = schedulerWorkers(web)
      await web.m.tapOn({ text: 'Cancel' })
      const canceled = Date.now()
      await ctx.checkpoint('canceled', {
        expect: [
          { text: BUILDING, absent: true, timeout: 10_000 },
          { text: 'Build schedule' }
        ],
        readBack: async () => {
          expect(runningWorkers).lengthOf(1)
          // The worker stops with the build.
          await eventually(async () => {
            expect(schedulerWorkers(web)).deep.equals([])
          }, 10_000)
          // The preparation is discarded on the server.
          const previewId = await previewRequested(web, DISCARD, 10_000)
          const read = await apiGet(
            web,
            `/schedule-previews/${encodeURIComponent(previewId)}`
          )
          expect(read.status).equals(404)
          expect(
            (
              await apiGet(
                web,
                `/leagues/${encodeURIComponent(league)}/schedule-previews/latest`
              )
            ).body
          ).equals(null)
        }
      })
      // Longer than the whole build takes: no preview opens, none is sent.
      await new Promise(resolve => setTimeout(resolve, 20_000))
      await ctx.checkpoint('no-preview', {
        expect: [
          { text: PREVIEW_OPEN, absent: true },
          { text: 'Build schedule' }
        ],
        readBack: async () => {
          expect(await requested(web, RESULT)).deep.equals([])
          expect(await requested(web, PREPARATIONS)).lengthOf(1)
          expect(await modalTitle(web)).equals(null)
        }
      })
      writeFileSync(
        ctx.artifact('web-phase-timings.log'),
        [
          `$ ${COMMAND('log-and-cancel')}`,
          `# web-chromium, build-modal#log-and-cancel, ${new Date().toISOString()}`,
          `Canceled ${((canceled - tapped) / 1000).toFixed(1)} s after Build; the log until then:`,
          ...log.map(line => `  ${line}`),
          ''
        ].join('\n')
      )
    },

    'limit-continue': async ctx => {
      const { web } = await openScheduler(ctx, {
        world: 'packed-league-limit',
        beforeLoad: WORLD_LIMIT
      })
      const watched = sessionOf(ctx, web)
      const built = await buildAnswering(ctx, web, 'Continue processing', {
        maxLimits: 10,
        limitShot: ctx.artifact('limit-reached.png'),
        answeredShot: ctx.artifact('limit-answered.png'),
        watched
      })
      motionClean(watched)
      const sent = await sentLimits(web)
      writeTimings(ctx, 'limit-continue', built, [
        `Continue processing tapped ${built.limits.length} times`,
        `Solver limit: the server sent ${sent.join(', ')} ms; the build ran with ${WORLD_LIMIT_MS} ms`
      ])
      await ctx.checkpoint('proven', {
        expect: SHORT_DIVISION_LINES.map(text => ({ text, timeout: 30_000 })),
        readBack: async () => {
          expect(sent).lengthOf(1)
          expect(built.limits.length).greaterThan(0)
          expect(built.log.some(line => line.includes('Games placed'))).equals(
            true
          )
          expect((await preview(web, built.previewId)).provenOptimal).equals(
            true
          )
          expectExactCounts(await countsShown(web))
        }
      })
    },

    'limit-accept': async ctx => {
      blockOnAbsoluteTimeLimit()
      const { web } = await openScheduler(ctx, {
        world: 'packed-league-limit',
        beforeLoad: WORLD_LIMIT
      })
      const built = await buildAnswering(ctx, web, 'Use this schedule', {
        maxLimits: 2
      })
      const sent = await sentLimits(web)
      writeTimings(ctx, 'limit-accept', built, [
        `Use this schedule tapped ${built.limits.length} times`,
        ...built.awaitingFirst.map(
          (said, i) =>
            `Used with no schedule yet (${i + 1}): the modal ${said ? 'said' : 'did not say'} it waits for the first`
        ),
        `Solver limit: the server sent ${sent.join(', ')} ms; the build ran with ${WORLD_LIMIT_MS} ms`
      ])
      await web.m.scrollUntilVisible({ element: { text: TIME_LIMIT_LINE } })
      await web.m.takeScreenshot(ctx.artifact('limit-accepted-preview.png'))
      const stored = await preview(web, built.previewId)
      // The best the modal showed at the last limit it was answered at.
      const best = /Best found: ([\d,]+) games/.exec(built.limits.at(-1) ?? '')
      await ctx.checkpoint('not-proven', {
        expect: [{ text: TIME_LIMIT_LINE }],
        readBack: async () => {
          expect(built.limits.length).greaterThan(0)
          // A limit with none found yet uses the first, and says so.
          expect(built.awaitingFirst.every(said => said)).equals(true)
          expect(
            built.log.filter(line => line.endsWith(USING_FIRST)).length
          ).equals(built.awaitingFirst.length)
          expect(stored.provenOptimal).equals(false)
          expect(stored.status).equals('open')
          if (best != null)
            expect(stored.options[0].games.length).equals(
              Number(best[1].replace(/,/g, ''))
            )
          // Short divisions each say they stopped at the limit.
          const text = await bodyText(web)
          expect(text.split(TIME_LIMIT_LINE).length - 1).greaterThan(0)
        }
      })
    },

    'named-passes': async ctx => {
      const { ids } = await ctx.fixture('pilot-practices')
      const web = await ctx.browser(PROOF_SIZE, {
        beforeLoad: WATCH_PAGE + HOLD_RESULTS
      })
      const open = async (): Promise<void> => {
        await web.m.openLink({
          link: `${ctx.stack.origin}/groups/league/${encodeURIComponent(ids.league)}/scheduler`
        })
      }
      await web.m.openLink({ link: ctx.stack.origin })
      await ctx.signIn('admin')
      await open()

      // Westside Owners' bookings hold Lent2 on four Saturdays: the build can
      // only book over them.
      const over = 'Booked over other leagues’ time'
      await web.m.tapOn({ text: 'Build schedule', timeout: 30_000 })
      await logged(web, over, 240_000)
      await web.m.takeScreenshot(ctx.artifact('named-passes-games.png'))
      await logged(web, 'Saving…', 240_000)
      const games = await buildLog(web)
      await letResultGo(web, '/previews/')
      const gamePasses = [
        'Placing games…',
        'Games placed',
        'Booking over other leagues’ time…',
        over,
        'Polishing options…'
      ]
      await ctx.checkpoint('games-built', {
        expect: [{ text: PREVIEW_OPEN, timeout: 30_000 }],
        readBack: async () => {
          expect(passes(games, gamePasses)).deep.equals(gamePasses)
          // 240 games to place: 30 s, and half a second each.
          expect(await sentLimits(web)).deep.equals([30_000 + 240 * 500])
        }
      })

      await open()
      await web.m.tapOn({ text: 'Build practices', timeout: 30_000 })
      await logged(web, 'Practices placed', 240_000)
      await logged(web, 'Saving…', 30_000)
      await web.m.takeScreenshot(ctx.artifact('named-passes-practices.png'))
      const practices = await buildLog(web)
      const [limit] = await sentLimits(web)
      await letResultGo(web, '/practice-previews/')
      await ctx.checkpoint('practices-built', {
        readBack: async () => {
          expect(
            passes(practices, ['Placing practices…', 'Practices placed'])
          ).deep.equals(['Placing practices…', 'Practices placed'])
          // 960 practices to place: 30 s, and a quarter of a second each.
          expect(limit).equals(30_000 + 960 * 250)
        }
      })

      // With Reduce Motion on, the card never moves: each change of what it
      // holds, and so of its height, fades the card as it was out and the
      // card as it is in.
      const still = await ctx.browser(PROOF_SIZE, {
        reducedMotion: true,
        beforeLoad: WATCH_PAGE + WORLD_LIMIT + FAIL_NEXT
      })
      await still.m.openLink({ link: ctx.stack.origin })
      await ctx.signIn('admin', still.m)
      await still.m.openLink({
        link: `${ctx.stack.origin}/groups/league/${encodeURIComponent(ids.league)}/scheduler`
      })
      const reduced = sessionOf(ctx, still, true)
      await still.m.tapOn({ text: 'Build schedule', timeout: 30_000 })
      await still.m.assertVisible({ text: BUILDING, timeout: 10_000 })
      await motion(
        reduced,
        'the question comes',
        async () => {
          await modalOrPreview(still, [LIMIT_REACHED], 60_000)
        },
        LOG_LINES
      )
      await still.m.takeScreenshot(ctx.artifact('named-passes-reduced.png'))
      await motion(
        reduced,
        'the question goes',
        async () => {
          await still.m.tapOn({ text: 'Continue processing' })
        },
        LOG_LINES
      )
      await still.m.tapOn({ text: 'Cancel' })
      await still.m.assertNotVisible({ text: BUILDING, timeout: 10_000 })
      await still.web.evaluate(() => {
        ;(window as unknown as { __failNext: boolean }).__failNext = true
      })
      await still.m.tapOn({ text: 'Build schedule' })
      await still.m.assertVisible({ text: BUILDING, timeout: 10_000 })
      await motion(
        reduced,
        'the build fails',
        async () => {
          await still.web.evaluate(() => {
            ;(window as unknown as { __fail: () => void }).__fail()
          })
          await modalOrPreview(still, [FAILED], 10_000)
        },
        LOG_LINES
      )
      await ctx.checkpoint('reduced-motion', {
        expect: [{ text: FAILED }, { text: 'Close' }],
        readBack: async () => {
          expect(reduced.reports).lengthOf(3)
          motionClean(reduced)
        }
      })
      writeFileSync(
        ctx.artifact('named-passes.log'),
        [
          `$ ${COMMAND('named-passes')}`,
          'Games:',
          ...games.map(line => `  ${line}`),
          'Practices:',
          ...practices.map(line => `  ${line}`),
          ''
        ].join('\n')
      )
    },

    'no-solver': async ctx => {
      const { web, league } = await openScheduler(ctx, {
        beforeLoad: `Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true })`
      })
      await web.m.tapOn({ text: 'Build schedule' })
      // The dialog's words are the same every run, so its golden is what a
      // lost font or a shifted page is caught by; its log's timings are not.
      await ctx.checkpoint('no-solver', {
        expect: [
          { text: NO_SOLVER, timeout: 60_000 },
          { text: '.*This browser has no WebAssembly.*' },
          { text: 'Close' }
        ],
        golden: {
          mask: [...EMBLEMS, { css: '[data-testid="schedule-build-log"]' }]
        },
        readBack: async () => {
          expect(await requested(web, MODULE)).deep.equals([])
          expect(await requested(web, RESULT)).deep.equals([])
          // No preview was made.
          expect(
            (
              await apiGet(
                web,
                `/leagues/${encodeURIComponent(league)}/schedule-previews/latest`
              )
            ).body
          ).equals(null)
        }
      })
      await web.m.takeScreenshot(ctx.artifact('no-solver.png'))
      await web.m.tapOn({ text: 'Close' })
      await ctx.checkpoint('closed', {
        expect: [
          { text: NO_SOLVER, absent: true, timeout: 10_000 },
          { text: 'Build schedule' }
        ]
      })
    },

    'previous-preview': async ctx => {
      const { web } = await openScheduler(ctx)
      const built = await buildAnswering(ctx, web, null)
      writeTimings(ctx, 'previous-preview', built)
      await web.m.back()
      await ctx.checkpoint('previous-preview-button', {
        expect: [
          { text: 'Show previous schedule preview', timeout: 30_000 },
          { text: 'Built .*' },
          { text: 'Build schedule' }
        ],
        readBack: async () => {
          // The button sits above Build schedule.
          const tops = await web.web.evaluate(() => {
            const top = (label: string): number | null => {
              const found = [...document.querySelectorAll('[role="button"]')]
                .filter(element => (element as HTMLElement).innerText === label)
                .map(element => element.getBoundingClientRect().top)
              // Plain JavaScript: the page runs this as written.
              return found.length > 0 ? found[0] : null
            }
            return {
              previous: top('Show previous schedule preview'),
              build: top('Build schedule')
            }
          })
          expect(tops.previous).not.equals(null)
          expect(tops.build).not.equals(null)
          expect(tops.previous ?? 0).lessThan(tops.build ?? 0)
        }
      })
      await web.m.scrollUntilVisible({
        element: { text: 'Show previous schedule preview' },
        centerElement: true
      })
      await web.m.takeScreenshot(ctx.artifact('previous-preview-button.png'))
      await web.m.tapOn({ text: 'Show previous schedule preview' })
      await ctx.checkpoint('same-preview', {
        expect: [{ text: PREVIEW_OPEN, timeout: 30_000 }],
        readBack: async () => {
          expect(decodeURIComponent(await web.web.url())).includes(
            `/previews/${built.previewId}`
          )
        }
      })
    },

    publish: async ctx => {
      const { web } = await openScheduler(ctx)
      const built = await buildAnswering(ctx, web, null)
      // The Fairness tab is short, so Publish is near.
      await web.m.tapOn({ text: 'Fairness' })
      await web.m.scrollUntilVisible({
        element: { text: 'Publish this option' }
      })
      await web.m.tapOn({ text: 'Publish this option' })
      const tapped = Date.now()
      // Waited for longer than the bound, so a slow publish shows its time.
      await firstShown(web, ['338 games scheduled.'], 300_000)
      const publishMs = Date.now() - tapped
      // The publish request's own time, from the page's resource timing.
      const requestMs = await web.web.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter(entry => entry.name.endsWith('/publications'))
          .map(entry => Math.round(entry.duration))
      )
      writeTimings(ctx, 'publish', built, [
        `Publish to "338 games scheduled.": ${(publishMs / 1000).toFixed(1)} s (the publish request: ${requestMs.join(', ')} ms)`
      ])
      await ctx.checkpoint('published', {
        expect: [{ text: '338 games scheduled.' }],
        readBack: async () => {
          expect(publishMs).lessThan(PUBLISH_BOUND_MS)
          const stored = await preview(web, built.previewId)
          expect(stored.status).equals('published')
          expect(stored.options[stored.publishedOption ?? -1].games).lengthOf(
            338
          )
        }
      })
    }
  }
})
