import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  boxOf,
  holdRequests,
  type MotionRoster,
  motionRoster,
  offsetsOf,
  scrollOf,
  scrollStill
} from '../../../rigs/league/assessmentMotion'
import {
  bothModes,
  eased,
  type MotionRun
} from '../../../rigs/league/draftMotion'
import { NARROW, signedIn } from '../../../rigs/umpires/session'
import { contains, element, until } from '../../../rigs/umpires/web'

const SPEC = 'e2e/tests/league/assessments/results-motion.e2e.ts'
const DATA = 'assessment-column-data'
const HEADINGS = 'assessment-column-headings'
const SCROLLER = 'assessment-table-scroller'
/** A results row's height, as the table draws every row. */
const ROW = 54

/**
 * The shared search field's Clear button pops in and narrows the input as
 * the first letter is typed: older than this branch, tracked in #686.
 */
const SEARCH_FIELD = ['Clear search', 'close', 'search-field-input']
/**
 * The data columns' horizontal scroller draws nothing of its own: the table
 * fades its old body out before it draws the new, and the scroller takes the
 * new body's size in between, while neither shows.
 */
const TABLE_SCROLLER = ['assessment-column-data']

/** The results page of a fresh roster, opened by Ada, the league's admin. */
async function resultsOf(
  ctx: HarnessContext,
  world: FixtureManifest,
  reduced: boolean,
  log: string[],
  file: string,
  name: string
): Promise<{ run: MotionRun; roster: MotionRoster }> {
  const roster = await motionRoster(ctx, world, name, 24)
  const web = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path: roster.path + '/results',
    reducedMotion: reduced
  })
  await contains(web, name)
  await element(web, `[data-testid="${DATA}"]`)
  return { run: { ctx, web, reduced, log, file, sweep: null }, roster }
}

/** The headings sit over their columns: both panned the same. */
async function headingsOverData(run: MotionRun, what: string): Promise<void> {
  await scrollStill(run.web, DATA)
  const data = await offsetsOf(run.web, DATA)
  const headings = await offsetsOf(run.web, HEADINGS)
  expect(headings.left, `${what}: the headings' x equals the data's`).eq(
    data.left
  )
}

/** The Columns button's box, in the row of actions. */
async function columnsButton(
  run: MotionRun
): Promise<{ left: number; top: number }> {
  const box = await run.web.web.evaluate(() => {
    const row = document.querySelector(
      '[data-testid="assessment-results-actions"]'
    )
    const button = [
      ...(row === null
        ? []
        : row.querySelectorAll<HTMLElement>('[role="button"]'))
    ].find(node => node.innerText.trim() === 'Columns')
    if (button === undefined) return null
    const { left, top } = button.getBoundingClientRect()
    return { left, top }
  })
  expect(box, 'the Columns button').not.eq(null)
  return box!
}

/** Pans the data to its right edge and scrolls the table down two rows. */
async function panRightAndDown(run: MotionRun): Promise<void> {
  const { maxLeft } = await offsetsOf(run.web, DATA)
  expect(maxLeft, 'the table is wider than the screen').gt(0)
  await scrollOf(run.web, DATA, { left: maxLeft })
  await scrollOf(run.web, SCROLLER, { top: 2 * ROW })
  await scrollStill(run.web, DATA)
  await headingsOverData(run, 'after the pan')
}

/**
 * The rightmost sortable heading wholly inside the window: its label as the
 * heading speaks it, without its direction.
 */
async function farRightHeading(run: MotionRun): Promise<string> {
  const label = await run.web.web.evaluate((css: string) => {
    const shown = [
      ...document.querySelectorAll<HTMLElement>(css + ' [role="button"]')
    ]
      .map(node => ({ node, box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.left >= 0 && box.right <= innerWidth)
      .sort((a, b) => b.box.right - a.box.right)
    return shown.length === 0 ? null : shown[0].node.getAttribute('aria-label')
  }, `[data-testid="${HEADINGS}"]`)
  expect(label, 'a sortable heading in view').not.eq(null)
  return label!.replace(/ (ascending|descending)$/, '')
}

/**
 * A Visible columns switch, while the data is panned to its right edge:
 * the table cross-fades, the narrower data clamps its pan and the headings
 * follow it; switched on again, the column cross-fades back.
 */
async function columns(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'columns',
    'results',
    async (reduced, log, file) => {
      const { run } = await resultsOf(
        ctx,
        world,
        reduced,
        log,
        file,
        reduced ? 'Quiet columns' : 'Moving columns'
      )
      await panRightAndDown(run)
      await run.web.m.tapOn({ text: '^Columns$' })
      await element(run.web, '[aria-label="Show First name"]')
      await new Promise(resolve => setTimeout(resolve, 600))
      const wide = await offsetsOf(run.web, DATA)
      await eased(run, 'results hide a column', async () => {
        await run.web.m.tapOn({ css: '[aria-label="Show First name"]' })
        await until(
          run.web,
          (css: string) =>
            !String(
              document.querySelector<HTMLElement>(css)!.innerText
            ).includes('First name'),
          `[data-testid="${HEADINGS}"]`
        )
      })
      await run.web.m.tapOn({ text: '^Done$' })
      await element(run.web, '[data-testid="assessment-columns-sheet"]', true)
      await ctx.checkpoint(
        'column-hidden-headings-follow' + (reduced ? '-reduced' : ''),
        {
          readBack: async () => {
            const narrow = await offsetsOf(run.web, DATA)
            expect(narrow.maxLeft, 'the data narrowed').lt(wide.maxLeft)
            await headingsOverData(run, 'after the column went')
            run.log.push(
              `pan before ${wide.left} of ${wide.maxLeft}, after ${narrow.left} of ${narrow.maxLeft}`
            )
          }
        },
        run.web.m
      )
      await run.web.m.tapOn({ text: '^Columns$' })
      await element(run.web, '[aria-label="Show First name"]')
      await new Promise(resolve => setTimeout(resolve, 600))
      await eased(run, 'results show the column again', async () => {
        await run.web.m.tapOn({ css: '[aria-label="Show First name"]' })
        await until(
          run.web,
          (css: string) =>
            String(
              document.querySelector<HTMLElement>(css)!.innerText
            ).includes('First name'),
          `[data-testid="${HEADINGS}"]`
        )
      })
      await run.web.close()
    }
  )
}

/**
 * A heading tap, Combined ↔ My ratings, the coverage filter and a search
 * each cross-fade the table, keeping its pan and scroll; "No matching
 * players." grows in for a search that finds no one and collapses as it is
 * cleared; "No ratings yet"
 * grows and collapses with My ratings, the counts line cross-fades,
 * Columns and Export CSV slide after the Coverage label, and a failed
 * export grows its error line, which the next export collapses.
 */
async function sortAndView(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'sort-and-view',
    'results',
    async (reduced, log, file) => {
      const { run } = await resultsOf(
        ctx,
        world,
        reduced,
        log,
        file,
        reduced ? 'Quiet results' : 'Moving results'
      )
      const web = run.web
      const kept = async (what: string, at: string): Promise<void> => {
        await scrollStill(web, DATA)
        const data = await offsetsOf(web, DATA)
        const table = await offsetsOf(web, SCROLLER)
        const before = JSON.parse(at) as { left: number; top: number }
        expect(data.left, `${what}: the pan`).eq(before.left)
        expect(table.top, `${what}: the scroll`).eq(before.top)
        await headingsOverData(run, what)
      }
      const place = async (): Promise<string> =>
        JSON.stringify({
          left: (await offsetsOf(web, DATA)).left,
          top: (await offsetsOf(web, SCROLLER)).top
        })

      await panRightAndDown(run)
      const heading = await farRightHeading(run)
      const before = await place()
      await eased(run, 'results sort by a heading', async () => {
        await web.m.tapOn({
          css: `[data-testid="${HEADINGS}"] [aria-label^="${heading}"]`
        })
        await element(
          web,
          `[data-testid="${HEADINGS}"] [aria-label="${heading} ascending"], [data-testid="${HEADINGS}"] [aria-label="${heading} descending"]`
        )
      })
      await ctx.checkpoint(
        'sort-keeps-place' + (reduced ? '-reduced' : ''),
        {
          readBack: async () => {
            await kept('after the sort', before)
            const sorted = await boxOf(
              web,
              `[data-testid="${HEADINGS}"] [aria-label$="scending"]`
            )
            expect(sorted, 'the sorted heading').not.eq(null)
            const width = await web.web.evaluate(() => innerWidth)
            expect(sorted!.left, 'its arrow in view').gte(0)
            expect(sorted!.right, 'its arrow in view').lte(width)
          }
        },
        web.m
      )

      // My ratings: Ada has rated no one, so "No ratings yet" grows in,
      // the counts line cross-fades and the table moves down with it.
      const tableTop = (await boxOf(web, `[data-testid="${SCROLLER}"]`))!.top
      const counts = await web.web.evaluate(
        () =>
          [...document.querySelectorAll('div')]
            .map(n => n.innerText)
            .filter(t => /^\d+ players · /.test(t))
            .concat([''])[0]
      )
      await eased(
        run,
        'results My ratings',
        async () => {
          await web.m.tapOn({ css: '[role="tab"][aria-label="My ratings"]' })
          await contains(web, 'No ratings yet')
        },
        {
          pushedBy: ['[data-testid="assessment-no-ratings"]'],
          // The shared SegmentedPill's highlight slides to the tab chosen,
          // under Reduce Motion too: older than this branch, tracked in #686.
          ignore: reduced ? ['segmented-pill-fill'] : []
        }
      )
      await ctx.checkpoint(
        'my-ratings' + (reduced ? '-reduced' : ''),
        {
          expect: [{ text: '^No ratings yet$' }],
          readBack: async () => {
            await kept('after My ratings', before)
            const moved = (await boxOf(web, `[data-testid="${SCROLLER}"]`))!
            expect(moved.top, 'the table moved down').gt(tableTop)
            const now = await web.web.evaluate(
              () =>
                [...document.querySelectorAll('div')]
                  .map(n => n.innerText)
                  .filter(t => /^\d+ players · /.test(t))
                  .concat([''])[0]
            )
            expect(now, 'the counts changed').not.eq(counts)
          }
        },
        web.m
      )
      await eased(
        run,
        'results Combined ratings',
        async () => {
          await web.m.tapOn({
            css: '[role="tab"][aria-label="Combined ratings"]'
          })
          await until(
            web,
            () => !document.body.innerText.includes('No ratings yet')
          )
        },
        {
          pushedBy: ['[data-testid="assessment-no-ratings"]'],
          ignore: reduced ? ['segmented-pill-fill'] : []
        }
      )
      await kept('after Combined ratings', before)

      // The coverage filter: the table cross-fades, and the wider label
      // slides Columns and Export CSV along.
      const columnsAt = await columnsButton(run)
      await web.m.tapOn({ text: '^Coverage · all$' })
      await contains(web, 'Partial')
      await new Promise(resolve => setTimeout(resolve, 600))
      const choosing = {
        // The coverage sheet (the shared `ChoiceSheet`) closes in one
        // frame on the web, its title and buttons with it (tracked in
        // #686); the shared `Button` swaps its label in one frame (older
        // than this branch, tracked in #686); the data scroller, a box with nothing of its
        // own drawn, takes the new body's size while neither body shows.
        ignore: [
          '[dialog]',
          /^(All|Complete|Partial|Unrated)$/,
          'Close',
          'Coverage',
          'Cancel',
          'settings-pill-button',
          /^Coverage · /,
          ...TABLE_SCROLLER
        ],
        pushedBy: ['[data-testid="assessment-results-actions"]']
      }
      await eased(
        run,
        'results coverage filter',
        async () => {
          await web.m.tapOn({ text: '^Partial$' })
          await contains(web, 'Coverage · partial')
        },
        choosing
      )
      await ctx.checkpoint(
        'coverage' + (reduced ? '-reduced' : ''),
        {
          expect: [{ text: '^Coverage · partial$' }],
          readBack: async () => {
            const slid = await columnsButton(run)
            expect(
              slid.left !== columnsAt.left || slid.top !== columnsAt.top,
              'Columns moved'
            ).eq(true)
          }
        },
        web.m
      )

      // And back to every player.
      await web.m.tapOn({ text: '^Coverage · partial$' })
      await contains(web, 'Unrated')
      await new Promise(resolve => setTimeout(resolve, 600))
      await eased(
        run,
        'results coverage filter cleared',
        async () => {
          await web.m.tapOn({ text: '^All$' })
          await contains(web, 'Coverage · all')
        },
        choosing
      )

      // A search keystroke, and clearing it: each one cross-fade.
      const field =
        '[data-testid="assessment-results-search"] [data-testid="search-field-input"]'
      await eased(
        run,
        'results search typed',
        async () => {
          await web.page.type(field, 'a')
        },
        { ignore: [...SEARCH_FIELD, ...TABLE_SCROLLER] }
      )
      await eased(
        run,
        'results search cleared',
        async () => {
          await web.page.focus(field)
          await web.page.keyboard.press('Backspace')
        },
        { ignore: [...SEARCH_FIELD, ...TABLE_SCROLLER] }
      )

      // No player's name holds a "q": the line saying so grows in once the
      // rows have faded out, and collapses before they come back.
      const none = '[data-testid="assessment-no-matches"]'
      await eased(
        run,
        'results search finds no one',
        async () => {
          await web.page.type(field, 'q')
          await element(web, none)
        },
        { ignore: [...SEARCH_FIELD, ...TABLE_SCROLLER], pushedBy: [none] }
      )
      await eased(
        run,
        'results come back for no one',
        async () => {
          await web.page.focus(field)
          await web.page.keyboard.press('Backspace')
          await element(web, none, true)
        },
        { ignore: [...SEARCH_FIELD, ...TABLE_SCROLLER], pushedBy: [none] }
      )

      // A failed export grows its error line; the next one collapses it.
      const exports = await holdRequests(web, '*/results?format=csv-json*')
      const failing = {
        pushedBy: [
          '[data-testid="assessment-export-error"]',
          '[data-testid="assessment-results-actions"]'
        ],
        // The table's rows stay where they are on the page while the
        // error line and the rewrapped actions push its top down (or let
        // it back up): the scroller's eased top edge passes over the
        // first row.
        clippedBy: SCROLLER,
        // Export CSV swaps its spinner for its label and back (the shared
        // Button's busy swap, tracked in #686), which rewraps the
        // actions row: the buttons on it move with that swap.
        ignore: ['settings-pill-button', 'share_windows', 'Export CSV']
      }
      try {
        await web.m.tapOn({ text: '^Export CSV$' })
        await exports.caught()
        await eased(
          run,
          'results export fails',
          async () => {
            await exports.fail('The export failed.')
            await element(web, '[role="alert"]')
          },
          failing
        )
        await eased(
          run,
          'results export again',
          async () => {
            await web.m.tapOn({ text: '^Export CSV$' })
            await exports.caught()
            await element(web, '[role="alert"]', true)
          },
          { ...failing, ignore: [...failing.ignore, '[progressbar]'] }
        )
      } finally {
        await exports.stop()
      }
      await web.close()
    }
  )
}

/**
 * An assessor's inclusion switched and not saved: the error grows in over
 * the player's ratings, and Retry collapses it.
 */
async function inclusionFailure(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await bothModes(
    ctx,
    SPEC,
    'inclusion-failure',
    'inclusion-failure',
    async (reduced, log, file) => {
      const { run, roster } = await resultsOf(
        ctx,
        world,
        reduced,
        log,
        file,
        reduced ? 'Quiet inclusion' : 'Moving inclusion'
      )
      const { web } = run
      const error = '[data-testid="assessor-sheet-error"]'
      const included = '[aria-label="Included rating for Uma Lee"]'
      await web.m.tapOn({
        css: `[aria-label^="Assessor ratings for ${roster.players[0].name.split(' ')[0]}"]`
      })
      await element(web, included)
      await new Promise(resolve => setTimeout(resolve, 600))
      const writes = await holdRequests(web, '*/inclusions/*', 'PUT')
      try {
        await web.m.tapOn({ css: included })
        await writes.caught()
        await eased(
          run,
          'a failed inclusion’s error grows in',
          async () => {
            await writes.fail('The inclusion was not saved.')
            await element(web, error)
          },
          // The switch turns back with its row's shade, as it did.
          { ignore: ['Included rating for Uma Lee'], pushedBy: [error] }
        )
        await eased(
          run,
          'Retry collapses it',
          async () => {
            await web.m.tapOn({ text: '^Retry$' })
            await writes.caught()
            await element(web, error, true)
          },
          { ignore: ['Included rating for Uma Lee'], pushedBy: [error] }
        )
        await writes.release()
      } finally {
        await writes.stop()
      }
      await web.close()
    }
  )
}

export default defineHarness({
  id: 'league/assessments/results-motion',
  title:
    'The assessment results table cross-fades on a column switch, a sort, a view change, the coverage filter and a search, keeping its pan and scroll, with motion on and under Reduce Motion',
  kind: 'e2e',
  covers: [
    'src/app/assessments/AssessmentResultsView.tsx',
    'src/app/assessments/AssessmentTable.tsx',
    'src/app/assessments/AssessorSheet.tsx',
    'src/app/components/Expanding.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    columns,
    'sort-and-view': sortAndView,
    'inclusion-failure': inclusionFailure
  }
})
