import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  type MotionFlag,
  type MotionReport,
  type MotionSamples
} from '../../../core/motion'
import { readJson } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { waitForCss } from '../../../core/webReads'
import {
  boxOf,
  drawnMap,
  keyVenue,
  mapFramesByScene,
  mapIn,
  mapPageRequests,
  type MapRun,
  MARK,
  markMapFrame,
  openMaps,
  retryPoint,
  scenesRest,
  scrollMapToMiddle,
  scrollToMiddle,
  STUB_KEY,
  waitForAppPanel,
  waitText,
  watchMapFrames
} from '../../../rigs/app-shell/mapFrames'
import {
  crossFadeProblems,
  cutOffProblems,
  easedToSpinner,
  fadeProblems,
  hiddenUnderPanel,
  MAP_ERROR,
  mapPaths,
  stillProblems,
  strengthsOf,
  topsOf,
  watchedLines
} from '../../../rigs/app-shell/mapFramesLogic'
import { note, tapTopCss } from '../../../rigs/app-shell/stackWeb'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * When the web maps load, and how they change, read from the page around
 * their frames and from screenshots, so it runs on a Mason mesh browser: a
 * map beneath the screen on show waits for it, the couldn't-load panel and a
 * map loaded again fade, and an event's card makes room for its map. The
 * stack has no Google key; the stub's stands in, and Google's script is
 * answered by the stub inside the frame.
 *
 * Every scenario writes what it saw to `covered-map.log` before it checks it.
 */

const LOG = 'covered-map.log'
const CARD = '[data-scene-role="top"] [data-testid="event-location"]'
const EVENT_MAP = `${CARD} [data-testid="event-location-map"]`
const PANEL = '[data-testid="pin-map-unavailable"]'

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** What a scenario found wrong, told all at once at its end. */
class Findings {
  private readonly found: string[] = []

  constructor(private readonly ctx: HarnessContext) {}

  add(what: string, problems: string[]): void {
    for (const problem of problems) {
      this.found.push(`${what}: ${problem}`)
      note(this.ctx, LOG, `WRONG ${what}: ${problem}`)
    }
  }

  /** Runs a check that throws, and keeps what it threw. */
  async check(what: string, work: () => Promise<void> | void): Promise<void> {
    try {
      await work()
    } catch (error) {
      this.add(what, [error instanceof Error ? error.message : String(error)])
    }
  }

  none(): void {
    expect(this.found, 'what the scenario found wrong').deep.equals([])
  }
}

/** One change judged by `checkMotion`, its flags and frames in the log. */
async function judged(
  run: MapRun,
  label: string,
  act: () => Promise<unknown>
): Promise<{ report: MotionReport; samples: MotionSamples }> {
  const report = await checkMotion(run.session.web, label, act, {
    dir: run.ctx.runDir,
    maxMs: 25000
  })
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  note(
    run.ctx,
    LOG,
    `${label}: ${report.frames} frames, ${report.frameMs.median} ms each, at most ${report.frameMs.max}`
  )
  for (const flag of report.flags)
    note(
      run.ctx,
      LOG,
      `  flag ${flag.kind} ${flag.elements.join(', ')} ${flag.edge ?? ''} frames ${flag.frames.join('-')}: ${flag.detail}`
    )
  return { report, samples }
}

/** A value on each frame it changed on, for the log. */
function changes(
  samples: MotionSamples,
  values: Array<number | undefined>
): string {
  return values
    .flatMap((value, i) =>
      i > 0 && value === values[i - 1]
        ? []
        : [`${Math.round(samples.frames[i].t)}ms=${value ?? 'none'}`]
    )
    .join(' ')
}

const flagsBut = (
  flags: MotionFlag[],
  allowed: (flag: MotionFlag) => boolean
): string[] =>
  flags
    .filter(flag => !allowed(flag))
    .map(({ kind, detail }) => `${kind}: ${detail}`)

const screenshot = async (run: MapRun, name: string): Promise<void> => {
  writeFileSync(run.ctx.artifact(name), await run.m.screenshot())
}

/**
 * The app's own Back. The browser's would leave a page opened by its address
 * for the document before it, not for the screen beneath.
 */
const back = async (run: MapRun): Promise<void> => {
  await run.m.tapOn({ text: 'Back', role: 'button' })
}

export default defineHarness({
  id: 'app-shell/maps/covered-map',
  title:
    'A web map loads when its screen is first shown, and what changes on it fades or eases',
  kind: 'e2e',
  covers: [
    'src/app/components/MapFrame.tsx',
    'src/app/components/PinMap.tsx',
    'src/app/components/EventMap.tsx',
    'src/app/components/EventMapPlace.tsx',
    'src/app/components/sceneShown.ts',
    'src/app/navigation/sceneSlot.tsx',
    'src/app/screens/EventInfoTab.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/VenueScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['map-venue'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'field-then-venue': async ctx => {
      // A field opened directly starts its own map alone; Back starts the
      // venue's, which then stays as it stood.
      const run = await openMaps(ctx, 'answersGoogle')
      const wrong = new Findings(ctx)
      try {
        const { web } = run.session
        const before = await mapPageRequests(run)
        if (before === undefined) note(ctx, LOG, 'network log: not available')
        /** The map frames in each scene, and the map pages asked for since the start. */
        const counts = async (
          when: string,
          frames: Record<string, number>,
          pages: number
        ): Promise<void> => {
          const found = await mapFramesByScene(run)
          const asked = await mapPageRequests(run)
          const made =
            asked === undefined || before === undefined
              ? undefined
              : asked - before
          note(
            ctx,
            LOG,
            `${when}: map frames ${JSON.stringify(found)}, map pages asked for ${made ?? 'not available'}`
          )
          await wrong.check(when, () => {
            expect(found, 'map frames').deep.equals(frames)
            if (made !== undefined)
              expect(made, 'map pages asked for').equals(pages)
          })
        }
        await keyVenue(run)
        await run.visit(mapPaths(run.world.ids).field)
        await waitText(run, 'Step 1: Where it is')
        await waitForCss(run.session, mapIn('top'), { timeout: 30000 })
        await waitForCss(run.session, mapIn('covered'), { timeout: 30000 })
        await counts('the field, opened directly', { top: 1 }, 1)
        await pause(3000)
        await counts('3 s later', { top: 1 }, 1)
        await drawnMap(run, await scrollMapToMiddle(run, 'top'))
        await screenshot(run, 'field-map.png')
        const held = await scrollMapToMiddle(run, 'covered')
        note(ctx, LOG, `the covered map's box: ${JSON.stringify(held)}`)
        await recordScreen(run.m, ctx.runDir, 'venue-back', async () => {
          await pause(500)
          await back(run)
          await waitForCss(run.session, mapIn('top'))
          await scenesRest(run)
          await pause(1500)
        })
        const shown = await boxOf(run, mapIn('top'))
        note(ctx, LOG, `on show after Back: ${JSON.stringify(shown)}`)
        await wrong.check('the map’s box, held and on show', () => {
          expect(shown).deep.equals(held)
        })
        await drawnMap(run, shown)
        await screenshot(run, 'venue-back.png')
        await counts('Back on the venue', { top: 1 }, 2)
        await markMapFrame(run, 'top')
        await tapTopCss(run.session, '[aria-label="Open Field 1"]')
        await waitText(run, 'Step 1: Where it is')
        await scenesRest(run)
        await waitForCss(
          run.session,
          `[data-scene-role="top"] iframe:not([${MARK}])`,
          { timeout: 20000 }
        )
        await waitForCss(
          run.session,
          `[data-scene-role="covered"] iframe[${MARK}]`
        )
        await counts('the field, opened from it', { top: 1, covered: 1 }, 3)
        await scrollMapToMiddle(run, 'covered')
        await back(run)
        await waitForCss(
          run.session,
          `[data-scene-role="top"] iframe[${MARK}]`,
          { timeout: 10000 }
        )
        await scenesRest(run)
        await drawnMap(run, await boxOf(run, mapIn('top')))
        await counts('Back again', { top: 1 }, 3)
        note(ctx, LOG, `at ${await web.url()}`)
        wrong.none()
      } finally {
        await run.session.close()
      }
    },
    'panel-fades': async ctx => {
      // A frame that never starts gives way to the app's panel, and Retry
      // brings the map back, each in a fade that moves nothing.
      const run = await openMaps(ctx, 'answersGoogle')
      const wrong = new Findings(ctx)
      try {
        const paths = mapPaths(run.world.ids)
        /** Opens the field with a frame that never starts, its map in the middle. */
        const stalled = async (): Promise<void> => {
          run.answers.frame = 'fails'
          await keyVenue(run)
          await run.visit(paths.field)
          await scrollMapToMiddle(run, 'top')
        }
        const retried = async (): Promise<void> => {
          await run.m.tapOn({ css: '[data-testid="pin-map-retry"]' })
          await waitForCss(run.session, PANEL, { hidden: true })
        }
        await stalled()
        const watched = await watchMapFrames(run)
        const comes = await judged(run, 'panel-in', async () => {
          await waitForAppPanel(run)
        })
        const still = await watched()
        const strength = strengthsOf(comes.samples, 'pin-map-unavailable')
        note(ctx, LOG, `  panel ${changes(comes.samples, strength)}`)
        note(
          ctx,
          LOG,
          `  page height ${still[0]?.page} to ${still.at(-1)?.page}`
        )
        wrong.add('the panel comes', [
          ...fadeProblems(strength, 'in'),
          ...stillProblems(still),
          ...flagsBut(comes.report.flags, flag =>
            hiddenUnderPanel(flag, comes.samples)
          )
        ])
        await screenshot(run, 'map-panel.png')
        run.answers.frame = 'answersGoogle'
        await run.answer()
        const place = await boxOf(run, `[data-scene-role="top"] ${PANEL}`)
        const goes = await judged(run, 'panel-out', retried)
        const leaving = strengthsOf(goes.samples, 'pin-map-unavailable')
        note(ctx, LOG, `  panel ${changes(goes.samples, leaving)}`)
        wrong.add('the panel goes', [
          ...fadeProblems(leaving, 'out'),
          ...flagsBut(goes.report.flags, () => false)
        ])
        const map = await boxOf(run, mapIn('top'))
        note(
          ctx,
          LOG,
          `the panel's box ${JSON.stringify(place)}, the map's ${JSON.stringify(map)}`
        )
        await wrong.check('the panel’s box and the map’s', () => {
          expect(map).deep.equals(place)
        })
        await drawnMap(run, map)
        // The same again, filmed and not judged.
        await stalled()
        await recordScreen(run.m, ctx.runDir, 'map-panel-fade', async () => {
          await waitForAppPanel(run)
          await pause(1000)
          run.answers.frame = 'answersGoogle'
          await run.answer()
          await retried()
          await pause(1500)
        })
        wrong.none()
      } finally {
        await run.session.close()
      }
    },
    'frame-swap': async ctx => {
      // Retry in the map document's own panel: the old frame fades out over
      // the new one, which draws.
      const run = await openMaps(ctx, 'answersGoogle')
      const wrong = new Findings(ctx)
      try {
        const paths = mapPaths(run.world.ids)
        /** The field with its map refused: its document's own panel, and its Retry. */
        const refused = async (): Promise<string> => {
          run.answers.google = 'refuses'
          await keyVenue(run)
          await run.visit(paths.field)
          const point = await retryPoint(
            run,
            await scrollMapToMiddle(run, 'top')
          )
          run.answers.google = 'draws'
          await run.answer()
          return tapPoint(point).point
        }
        const point = await refused()
        const box = await boxOf(run, mapIn('top'))
        const watched = await watchMapFrames(run)
        const { report } = await judged(run, 'map-swap', async () => {
          await run.m.tapOnPoint({ point })
          await waitForCss(
            run.session,
            `[data-scene-role="top"] iframe[${MARK}]`,
            { hidden: true }
          )
        })
        const samples = await watched()
        for (const line of watchedLines(samples)) note(ctx, LOG, `  ${line}`)
        wrong.add('the map, loaded again', [
          ...crossFadeProblems(samples),
          ...flagsBut(report.flags, () => false)
        ])
        await drawnMap(run, box)
        // The same again, filmed and not judged.
        const again = await refused()
        await recordScreen(run.m, ctx.runDir, 'map-swap-fade', async () => {
          await pause(500)
          await run.m.tapOnPoint({ point: again })
          await pause(2000)
        })
        wrong.none()
      } finally {
        await run.session.close()
      }
    },
    'event-card-space': async ctx => {
      // An event's card opens the map's space, and closes it for a map that
      // cannot draw; the address row moves with it.
      const run = await openMaps(ctx, 'answersGoogle')
      const wrong = new Findings(ctx)
      try {
        const { ids } = run.world
        const paths = mapPaths(ids)
        const found = (await readJson(
          run.origin,
          `/api/v1/events/${encodeURIComponent(ids.game)}/location`,
          { headers: run.headers }
        )) as Record<string, unknown>
        const placed = { ...found, googleMapsApiKey: STUB_KEY }
        /** Answers the event's place, and Google's script, from here on. */
        const answer = async (
          place: Record<string, unknown>,
          google: MapRun['answers']['google']
        ): Promise<void> => {
          run.answers.reads = {
            [`*/api/v1/events/${ids.game}/location`]: place
          }
          run.answers.google = google
          await run.answer()
        }
        /** The Info tab of a game that cannot be placed, its card in the middle. */
        const unplaced = async (): Promise<void> => {
          await answer({ ...found, latitude: null, longitude: null }, 'draws')
          await run.visit(paths.game)
          await waitText(run, MAP_ERROR)
          await scrollToMiddle(run, CARD)
          await pause(1000)
          await answer(placed, 'draws')
        }
        const retried = async (): Promise<void> => {
          await run.m.tapOn({ text: 'Retry map', role: 'button' })
          await waitForCss(run.session, EVENT_MAP, { timeout: 20000 })
        }
        /** The same tab with a map that never draws, its card in the middle. */
        const silent = async (): Promise<void> => {
          await answer(placed, 'silent')
          await run.visit(paths.game)
          await waitForCss(run.session, EVENT_MAP, { timeout: 20000 })
          await scrollToMiddle(run, CARD)
          await pause(1000)
        }
        const closed = async (): Promise<void> => {
          await waitForCss(run.session, EVENT_MAP, {
            hidden: true,
            timeout: 25000
          })
        }
        /** The change's flags and the address row's place on each frame. */
        const row = (
          what: string,
          { samples }: { samples: MotionSamples }
        ): void => {
          const tops = topsOf(samples, 'event-directions')
          note(ctx, LOG, `  address row ${changes(samples, tops)}`)
          note(
            ctx,
            LOG,
            `  error ${changes(samples, strengthsOf(samples, MAP_ERROR))}`
          )
          const height = samples.viewport.height
          if (tops[0] === undefined || tops[0] < 0 || tops[0] > height - 44)
            wrong.add(what, ['the address row is not in the window at first'])
          if (new Set(tops).size < 4)
            wrong.add(what, [
              'the address row does not move over several frames'
            ])
        }
        /** The card's parts: its top inside its padding, its map, its address row. */
        const card = async (): Promise<{
          top: number
          map: number | null
          row: number
          rest: boolean
        }> =>
          await run.session.web.evaluate((css: string) => {
            const node = document.querySelector(css)!
            const at = (selector: string): DOMRect | null => {
              const part = node.querySelector(selector)
              return part === null ? null : part.getBoundingClientRect()
            }
            const map = at('[data-testid="event-location-map"]')
            return {
              top:
                node.getBoundingClientRect().top +
                Number.parseFloat(getComputedStyle(node).paddingTop),
              map: map === null ? null : map.bottom,
              row: at('[data-testid="event-directions"]')!.top,
              rest:
                node.querySelector(
                  '[aria-label="Loading map"], [aria-label="Retry map"]'
                ) !== null
            }
          }, CARD)

        await unplaced()
        const opens = await judged(run, 'event-card-opens', retried)
        const { frameMs } = opens.report
        row('the space opens', opens)
        wrong.add('the space opens', [
          ...flagsBut(opens.report.flags, flag =>
            easedToSpinner(flag, opens.samples, frameMs.median)
          ),
          ...cutOffProblems(opens.samples, frameMs.median)
        ])
        const open = await card()
        note(ctx, LOG, `  the card, open: ${JSON.stringify(open)}`)
        await wrong.check('the card, open', () => {
          expect(open.map).not.equals(null)
          expect(open.row - open.map!, 'the gap over the row').within(0, 24)
          expect(open.rest, 'a spinner or an error').equals(false)
        })
        await drawnMap(run, await boxOf(run, EVENT_MAP))
        await screenshot(run, 'event-card.png')

        await silent()
        const closes = await judged(run, 'event-card-closes', closed)
        row('the space closes', closes)
        wrong.add(
          'the space closes',
          flagsBut(closes.report.flags, () => false)
        )
        const shut = await card()
        note(ctx, LOG, `  the card, closed: ${JSON.stringify(shut)}`)
        await wrong.check('the card, closed', () => {
          expect(shut.map).equals(null)
          expect(shut.row, 'the row at the card’s top').closeTo(shut.top, 1.5)
          expect(shut.rest, 'a spinner or an error').equals(false)
        })

        // The same again, filmed and not judged.
        await unplaced()
        await recordScreen(run.m, ctx.runDir, 'event-card-opens', async () => {
          await pause(500)
          await retried()
          await pause(1500)
        })
        await silent()
        await recordScreen(run.m, ctx.runDir, 'event-card-closes', async () => {
          await closed()
          await pause(1500)
        })
        wrong.none()
      } finally {
        await run.session.close()
      }
    }
  }
})
