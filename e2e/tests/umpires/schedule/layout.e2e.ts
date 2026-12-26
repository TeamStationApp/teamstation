import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { HTTPRequest, HTTPResponse } from '../../../core/web'
import { scriptLiteral } from '../../../rigs/pageScript'
import { maskNodeWide, NODE_WIDE } from '../../../rigs/platform/nodeActivity'
import { stackSql } from '../../../rigs/umpires/seed'
import {
  LOS_ANGELES,
  moved,
  NARROW,
  openPath,
  signedIn,
  WIDE
} from '../../../rigs/umpires/session'
import {
  type LayoutState,
  layoutState,
  renameUma
} from '../../../rigs/umpires/setups'
import { STAND_IN, standIn } from '../../../rigs/umpires/standIn'
import {
  address,
  api,
  bodyText,
  contains,
  element,
  evaluate,
  inOrderOf,
  present,
  script,
  tap,
  tapCss,
  umpireGolden,
  until
} from '../../../rigs/umpires/web'

/**
 * The umpire schedule's table and its controls: seven equal fixed columns
 * with the sign-up and conflict columns sized to their contents, a ticker
 * for an overflowing label that stops for reduced motion, a sticky stack of
 * heading and division sections, header and body scrolled together narrow
 * through tabs, filters and a note save, Prior divisions for an admin only,
 * the leaderboard and the empty, failed and loading shells; an umpire's
 * saved filter (its zone, per league, hidden from others, read by the
 * league's admin through the API, cleared); and the sorts: the Division
 * column, the slots' menus, a saved league default, a visit's own sort,
 * links with bad values, the narrow row, paging and the API's refusals.
 */

interface Laid {
  world: FixtureManifest
  layout: LayoutState
  path: string
}

async function laid(ctx: HarnessContext): Promise<Laid> {
  const world = await ctx.fixture('umpire-league')
  const layout = await layoutState(stackSql(ctx), world)
  return { world, layout, path: `/umpires/${world.ids.league}` }
}

/**
 * A browser in Los Angeles on the real clock, as the legacy module's was. A
 * scenario that watches the page's requests or responses passes
 * `observeNetwork`, which only puppeteer serves (mason#77).
 */
async function browser(
  ctx: HarnessContext,
  { world }: Laid,
  role: string,
  options: {
    size?: { width: number; height: number }
    timeZone?: string
    reducedMotion?: boolean
    beforeLoad?: string
    observeNetwork?: boolean
  } = {}
): Promise<WebSession> {
  const { size = WIDE, timeZone = LOS_ANGELES, ...rest } = options
  return await signedIn(ctx, world, role, size, {
    ...rest,
    timeZone,
    clock: false
  })
}

/** Opens the schedule with `query`, and waits for it and its fonts. */
async function openSchedule(
  ctx: HarnessContext,
  web: WebSession,
  { path }: Laid,
  query = ''
): Promise<void> {
  await openPath(ctx, web, path + query, 'Umpire')
}

const row = (game: string): string => `[data-testid="umpire-game-${game}"]`

const SCROLLER = `let node = document.querySelector('[data-testid="umpire-table"]');
  while (node && getComputedStyle(node).overflowY !== 'auto' && getComputedStyle(node).overflowY !== 'scroll') node = node.parentElement;`

/** Scrolls the table down until its division sections stick under the heading. */
async function scrollDown(web: WebSession, narrow: boolean): Promise<void> {
  // Narrow, maestro-d's wheel keeps the window's first centre: the table's
  // own scroller is scrolled instead.
  if (narrow)
    await script(
      web,
      `${SCROLLER}
      (node || document.scrollingElement).scrollBy({ top: 300 })`
    )
  else await web.m.scroll({ direction: 'down' })
  await until(
    web,
    () =>
      document
        .querySelector('[data-testid="sticky-division-sections"]')!
        .getBoundingClientRect().top <= 50
  )
}

/** The page at its top, where the filter row is. */
async function toTop(web: WebSession): Promise<void> {
  // A sort just chosen reads the schedule again, with no row meanwhile.
  await element(web, '[data-testid="umpire-filter-row"]')
  for (let turn = 0; turn < 10; turn++) {
    await script(
      web,
      `${SCROLLER}
      (node || document.scrollingElement).scrollTop = 0`
    )
    await new Promise(resolve => setTimeout(resolve, 300))
    const top = await evaluate(
      web,
      () =>
        document
          .querySelector('[data-testid="umpire-filter-row"]')!
          .getBoundingClientRect().top
    )
    if (top >= 0) return
  }
  throw new Error('The filter row stays above the window')
}

const SAVE_FILTER = '[data-testid="umpire-save-filter"]'

/**
 * A golden of the table leaves out the ticker, which moves while it
 * overflows, and the id-tinted emblems.
 */
const TICKER = { css: '[data-testid="ticker-text"]' }
const TICKER_MASKED = umpireGolden(TICKER)

/** The id of the box `maskCutColumn` lays over the table's cut column. */
const CUT_COLUMN = 'e2e-umpire-cut-column'

/**
 * Narrow, the table is wider than the window and its scrollers cut the
 * column at their right edge part way. Mesh browsers end those scrollers up
 * to a classic scrollbar's width apart (one draws an overlay bar, another
 * keeps a bar's gutter), so the cut falls on different pixels of that
 * column's glyphs and rules from browser to browser. A transparent box is
 * laid over the cut column only, a column that runs past the scrollers'
 * visible edge, from its left edge across the bar's gutter to the window's
 * right, and from the header down to the body's visible bottom: measured on
 * the page, so it follows the columns as the table scrolls. A column drawn
 * whole, however near that edge it ends, stays compared. The box draws
 * nothing and moves nothing; where no column is cut it is not laid.
 */
async function maskCutColumn(web: WebSession): Promise<() => Promise<void>> {
  await script(
    web,
    `{ const header = document.querySelector('[data-testid="umpire-table-header-scroll"]')
    const body = document.querySelector('[data-testid="umpire-table-body-scroll"]')
    const row = document.querySelector('[data-testid="umpire-table-header"]')
    if (header !== null && body !== null && row !== null) {
      const visibleRight = node => {
        const r = node.getBoundingClientRect()
        return r.left + node.clientLeft + node.clientWidth
      }
      const edge = Math.min(visibleRight(header), visibleRight(body), window.innerWidth)
      const scrollerLeft = Math.max(header.getBoundingClientRect().left, 0)
      let left = null
      for (const cell of row.children) {
        const r = cell.getBoundingClientRect()
        if (r.left < edge && r.right > edge + 0.5)
          left = Math.max(scrollerLeft, left === null ? r.left : Math.min(left, r.left))
      }
      const top = Math.max(header.getBoundingClientRect().top, 0)
      const bottom = Math.min(body.getBoundingClientRect().bottom, window.innerHeight)
      if (left !== null && bottom > top) {
        const cover = document.createElement('div')
        cover.id = '${CUT_COLUMN}'
        cover.style.cssText = 'position:fixed;pointer-events:none;background:transparent;z-index:2147483647;' +
          'left:' + left + 'px;top:' + top + 'px;width:' + (window.innerWidth - left) + 'px;height:' + (bottom - top) + 'px'
        document.body.appendChild(cover)
      }
    } }
    return true`
  )
  return async () => {
    await script(
      web,
      `{ const cover = document.getElementById('${CUT_COLUMN}')
      if (cover !== null) cover.remove() }
      return true`
    )
  }
}

/**
 * A golden of a screen that scrolls. A mesh browser's overlay scrollbar is
 * drawn while the page scrolls and fades after, so whether its thumb is in
 * the frame depends on timing: a box laid over the scrollbar's strip
 * (`maskNodeWide`) is masked while the frame is taken, then taken away.
 * `cut`, for the narrow table, masks its cut column too (`maskCutColumn`).
 */
async function scrolledCheckpoint(
  ctx: HarnessContext,
  web: WebSession,
  id: string,
  text: string,
  { ticker = true, cut = false }: { ticker?: boolean; cut?: boolean } = {}
): Promise<void> {
  const unmask = await maskNodeWide(web, 'scrollbar')
  const uncut = cut ? await maskCutColumn(web) : null
  try {
    await ctx.checkpoint(
      id,
      {
        expect: [{ text }],
        golden: umpireGolden(
          ...(ticker ? [TICKER] : []),
          { css: `#${NODE_WIDE}`, every: true },
          ...(cut ? [{ css: `#${CUT_COLUMN}`, every: true }] : [])
        )
      },
      web.m
    )
  } finally {
    if (uncut !== null) await uncut()
    await unmask()
  }
}

/**
 * Narrow, the bottom bar compacts once a scroll has travelled 48 points
 * down from a sample the app has seen (`nextCompact` in navCompact.tsx).
 * One jump of the table's scroller can arrive as one sample or several, so
 * after `scrollDown` the bar was expanded in one run and compact in
 * another. Once that jump's samples are in (React Native Web reports a
 * scroll's end 100 ms after its last event), one more jump of 60 always
 * travels far enough, and the bar is waited for until it has eased to its
 * compact size: the screen a reader has after scrolling the table down.
 */
async function compactNav(web: WebSession): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 300))
  await script(
    web,
    `${SCROLLER}
    (node || document.scrollingElement).scrollBy({ top: 60 })`
  )
  await until(web, () => {
    // The platter fills the bar's shell, which eases its width and height.
    const platter = document.querySelector('[data-testid="tab-bar-platter"]')
    if (platter === null) return false
    const box = platter.getBoundingClientRect()
    // NAV_COMPACT_WIDTH and NAV_COMPACT_HEIGHT (tabBarDimensions.json).
    return Math.abs(box.width - 228) < 0.5 && Math.abs(box.height - 52) < 0.5
  })
}

const filterLabel = async (web: WebSession): Promise<string> =>
  await evaluate(
    web,
    () =>
      document.querySelector<HTMLElement>('[aria-label="Schedule filters"]')!
        .innerText
  )

/** The schedule's rows, as the API sorts them for the page's person. */
async function sorted(
  web: WebSession,
  league: string,
  view: string,
  sort?: string
): Promise<Array<{ id: string; divisionName: string; startAt: string }>> {
  const query = new URLSearchParams({
    view,
    timezone: LOS_ANGELES,
    paged: '1',
    limit: '500',
    ...(sort == null ? {} : { sort })
  })
  const answer = await api(
    web,
    'GET',
    `/leagues/${league}/umpire-schedule?${query.toString()}`
  )
  expect(answer.status, JSON.stringify(answer.body)).equals(200)
  return answer.body.items
}

/** The rows on the page, top to bottom: their ids and Division cells. */
async function shownRows(
  web: WebSession
): Promise<Array<{ id: string; division: string }>> {
  return await evaluate(web, () =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="umpire-game-"]')
    )
      .filter(el => el.getBoundingClientRect().height > 0)
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
      )
      .map(el => ({
        id: el.dataset.testid!.slice('umpire-game-'.length),
        division: (el.children[1] as HTMLElement).innerText
      }))
  )
}

/** What stands on the filter row, by test id, in order. */
async function rowButtons(web: WebSession): Promise<string[]> {
  // A new sort reads the schedule again, with no row on the page meanwhile.
  await element(web, '[data-testid="umpire-filter-row"]')
  return (
    await evaluate(web, () =>
      Array.from(
        document.querySelector('[data-testid="umpire-filter-row"]')!
          .firstElementChild!.children
      ).map(node => node.getAttribute('data-testid'))
    )
  ).map(id => id ?? '')
}

async function sortLabels(web: WebSession): Promise<string[]> {
  return await evaluate(web, () =>
    ['umpire-sort-1', 'umpire-sort-2', 'umpire-sort-add']
      .map(id => document.querySelector(`[data-testid="${id}"]`))
      .filter(node => node !== null)
      .map(node => String(node.getAttribute('aria-label')))
  )
}

const sortInAddress = async (web: WebSession): Promise<string | null> =>
  (await address(web)).searchParams.get('sort')

async function waitForSort(
  web: WebSession,
  sort: string | null
): Promise<void> {
  await until(
    web,
    (wanted: string | null) =>
      new URL(location.href).searchParams.get('sort') === wanted,
    sort
  )
}

/** The open dropdown's rows: label, whether marked, and its icon. */
async function menuRows(
  web: WebSession
): Promise<Array<{ label: string; selected: string | null; icon: boolean }>> {
  await element(web, '[data-testid="header-menu-panel"]')
  await web.m.waitForAnimationToEnd()
  return await evaluate(web, () =>
    Array.from(
      document.querySelectorAll(
        '[data-testid="header-menu-panel"] :is([role="button"], [role="radio"])'
      )
    ).map(el => ({
      label: String(el.getAttribute('aria-label')),
      selected: el.getAttribute('aria-checked'),
      icon: el.querySelector('[data-testid="sort-icon"]') !== null
    }))
  )
}

async function openSort(web: WebSession, id: string): Promise<void> {
  await toTop(web)
  await tapCss(web, `[data-testid="${id}"]`)
}

/** A sort is a radio row; Remove sort is a button. */
async function choose(web: WebSession, option: string): Promise<void> {
  await tap(web, option, option === 'Remove sort' ? 'button' : 'radio')
  await element(web, '[data-testid="header-menu-panel"]', true)
}

/**
 * Every button of the row the height of the filter button, on its line,
 * and the row no taller than they are.
 */
async function sameLine(web: WebSession): Promise<{
  scrollWidth: number
  clientWidth: number
  buttons: Array<{ id: string | null }>
}> {
  const boxes = await evaluate(web, () => {
    const box = (n: Element): DOMRect =>
      n.getBoundingClientRect().toJSON() as DOMRect
    const filterRow = document.querySelector(
      '[data-testid="umpire-filter-row"]'
    )!
    const line = getComputedStyle(filterRow.firstElementChild!)
    return {
      row: box(filterRow),
      // The room the line keeps for its buttons' shadows.
      padding: parseFloat(line.paddingTop) + parseFloat(line.paddingBottom),
      scrollWidth: filterRow.scrollWidth,
      clientWidth: filterRow.clientWidth,
      buttons: Array.from(filterRow.firstElementChild!.children).map(n => {
        const { top, height, left, right } = box(n)
        return { id: n.getAttribute('data-testid'), top, height, left, right }
      })
    }
  })
  const [filter, ...rest] = boxes.buttons
  expect(filter.id).equals('settings-pill-button')
  for (const button of rest) {
    expect(button.top, String(button.id)).closeTo(filter.top, 1)
    expect(button.height, String(button.id)).closeTo(filter.height, 1)
  }
  expect(boxes.row.height - boxes.padding).closeTo(filter.height, 1)
  return boxes
}

/** Scrolls the header's or the body's table to `x`, and waits for both. */
async function align(
  web: WebSession,
  source: 'header' | 'body',
  x: number
): Promise<void> {
  await script(
    web,
    `document.querySelector(${scriptLiteral(`[data-testid="umpire-table-${source}-scroll"]`)}).scrollLeft = ${scriptLiteral(x)}`
  )
  await until(
    web,
    (left: number) =>
      document.querySelector('[data-testid="umpire-table-body-scroll"]')!
        .scrollLeft === left &&
      document.querySelector('[data-testid="umpire-table-header-scroll"]')!
        .scrollLeft === left,
    x
  )
}

/**
 * The ticker's line reads wider than its box: cut with an ellipsis where it
 * does not pan (reduced motion), its text as long as it reads in full. A
 * browser's range reads that full extent even where the line is cut.
 */
async function tickerCut(web: WebSession): Promise<void> {
  await until(web, () => {
    const node = document.querySelector('[data-testid="ticker-text"]')!
    const text = node.querySelector('[data-testid="ticker-text-content"]')!
    const range = document.createRange()
    range.selectNodeContents(text)
    return (
      range.getBoundingClientRect().width >
        node.getBoundingClientRect().width + 1 &&
      text.getBoundingClientRect().width <= node.getBoundingClientRect().width
    )
  })
}

/** The ticker's text overflows its box. */
async function tickerOverflows(web: WebSession): Promise<void> {
  await until(web, () => {
    const node = document.querySelector('[data-testid="ticker-text"]')!
    const text = node.querySelector('[data-testid="ticker-text-content"]')!
    return (
      text.getBoundingClientRect().width > node.getBoundingClientRect().width
    )
  })
}

const DATE_ASC = 'Sort by Date, oldest to newest'
const DIVISION_ASC_2 = 'Then by Division, A to Z'
const DEFAULT_LABELS = [
  'Sort by Certification, Z to A',
  'Then by Division, league order, first to last'
]
const LEAGUE_DEFAULT = ['-certification', 'divisionPriority']

/** Saves the league's default sort, as its admin. */
async function leagueSort(
  web: WebSession,
  league: string,
  sort: string[] | null
): Promise<void> {
  const answer = await api(web, 'PUT', `/leagues/${league}/umpire-settings`, {
    sort
  })
  expect(answer.status).equals(200)
}

export default defineHarness({
  id: 'umpires/schedule/layout',
  title:
    'The umpire schedule’s table, filters and sorts keep their layout and order, wide and narrow',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/UmpireSortControls.tsx',
    'src/app/umpires/UmpireLeaderboardView.tsx',
    'src/server/umpires/schedule.ts',
    'src/server/umpires/scheduleOrder.ts',
    'src/server/umpires/availability.ts'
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
  minutes: 12,
  guards: [],
  faults: ['api-garbage'],
  manual: false,
  scenarios: {
    // The compact table: seven equal fixed columns, the sign-up and
    // conflict columns sized to their contents, no page scroll, and a label
    // too long for its box that scrolls as a ticker.
    'desktop-table': async ctx => {
      const it = await laid(ctx)
      await renameUma(stackSql(ctx), it.world)
      const web = await browser(ctx, it, 'ada')
      await openSchedule(ctx, web, it)
      await element(web, row(it.world.ids.game))
      await ctx.checkpoint(
        'schedule-desktop',
        { expect: [{ text: '.*Umpire.*' }], golden: TICKER_MASKED },
        web.m
      )
      const geometry = await evaluate(
        web,
        (css: string) => {
          const cells = Array.from(
            document.querySelector(css)!.children
          ) as HTMLElement[]
          const dateWidths = Array.from(
            document.querySelectorAll('[data-testid="umpire-date-measure"]')
          ).map(n => n.getBoundingClientRect().width)
          return {
            widths: cells.map(n => n.getBoundingClientRect().width),
            dates: Math.max(...dateWidths),
            pill: document
              .querySelector('[data-testid="umpire-signup-measure"]')!
              .getBoundingClientRect().width,
            conflict: document
              .querySelector('[data-testid="umpire-conflict-measure"]')!
              .getBoundingClientRect().width,
            borders: cells.map(n => getComputedStyle(n).borderRightWidth),
            bodyHeight: document.documentElement.scrollHeight,
            viewport: innerHeight
          }
        },
        row(it.world.ids.game)
      )
      expect(geometry.bodyHeight).equals(geometry.viewport)
      // Date, Division, Home and Away team, Venue, Field and Notes.
      expect(
        geometry.widths.slice(0, 7).every(w => w === geometry.widths[0])
      ).equals(true)
      expect(geometry.widths[0]).closeTo(
        Math.ceil(Math.max(98, geometry.dates) + 16),
        1
      )
      expect(geometry.widths[7]).closeTo(Math.ceil(geometry.pill + 32), 1)
      expect(geometry.widths.at(-1)).closeTo(
        Math.ceil(geometry.conflict + 13),
        1
      )
      expect(geometry.borders.every(w => w === '1px')).equals(true)
      await tickerOverflows(web)
      await until(web, () => {
        const transform = getComputedStyle(
          document.querySelector('[data-testid="ticker-text"]')!
            .firstElementChild!
        ).transform
        return transform !== 'none' && new DOMMatrixReadOnly(transform).m41 < -2
      })
    },

    // With reduced motion the overflowing label stays at its start: since
    // TickerText (71db50e08) it is the box's own line, cut with an
    // ellipsis, rather than a line wider than the box that does not pan.
    'reduced-motion': async ctx => {
      const it = await laid(ctx)
      await renameUma(stackSql(ctx), it.world)
      const web = await browser(ctx, it, 'ada', { reducedMotion: true })
      await openSchedule(ctx, web, it)
      await element(web, row(it.world.ids.game))
      await tickerCut(web)
      await new Promise(resolve => setTimeout(resolve, 1000))
      await ctx.checkpoint(
        'ticker-still',
        {
          expect: [{ text: '.*Umpire.*' }],
          readBack: async () => {
            const transform = await evaluate(
              web,
              () =>
                getComputedStyle(
                  document.querySelector('[data-testid="ticker-text"]')!
                    .firstElementChild!
                ).transform
            )
            expect(
              transform === 'none' ||
                (await evaluate(
                  web,
                  (t: string) => new DOMMatrixReadOnly(t).m41,
                  transform
                )) === 0
            ).equals(true)
          }
        },
        web.m
      )
    },

    // Scrolled, the division sections stick under the page's heading, the
    // table's headings below them, and the Umpire heading stays on screen.
    'sticky-scroll': async ctx => {
      const it = await laid(ctx)
      await renameUma(stackSql(ctx), it.world)
      const web = await browser(ctx, it, 'ada')
      await openSchedule(ctx, web, it)
      await element(web, row(it.world.ids.game))
      await scrollDown(web, false)
      await scrolledCheckpoint(ctx, web, 'schedule-scrolled', '.*Umpire.*')
      const sticky = await evaluate(
        web,
        () =>
          document
            .querySelector('[data-testid="sticky-division-sections"]')!
            .getBoundingClientRect().top
      )
      const header = await evaluate(
        web,
        () =>
          document
            .querySelector('[data-testid="umpire-table-header-scroll"]')!
            .getBoundingClientRect().top
      )
      expect(sticky).at.least(40).and.below(100)
      expect(header).greaterThan(sticky)
      expect(
        await evaluate(web, () =>
          Array.from(document.querySelectorAll('[dir="auto"]'))
            .filter(n => n.textContent === 'Umpire')
            .some(
              n =>
                n.getBoundingClientRect().top >= 0 &&
                n.getBoundingClientRect().bottom < 90
            )
        )
      ).equals(true)
    },

    // Narrow, from Home's Umpire Schedule row: the header and body tables
    // scroll together, through the Schedule tab, a tab change, a filter
    // and an inline note save, and back to the left edge.
    'narrow-alignment': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      await renameUma(stackSql(ctx), it.world)
      const web = await browser(ctx, it, 'ada', { size: NARROW })
      await openPath(ctx, web, '/')
      await tap(web, 'Umpire Schedule')
      await element(web, row(ids.game))
      await scrollDown(web, true)
      await compactNav(web)
      await scrolledCheckpoint(ctx, web, 'schedule-narrow', '.*Umpire.*', {
        cut: true
      })
      expect(
        await evaluate(web, () => document.documentElement.scrollHeight)
      ).equals(844)
      expect((await address(web)).searchParams.has('pill')).equals(false)
      await align(web, 'body', 350)
      await tap(web, 'Schedule', 'tab')
      await until(
        web,
        () => new URL(location.href).searchParams.get('pill') === 'schedule'
      )
      await align(web, 'body', 0)
      await align(web, 'body', 350)
      await align(web, 'header', 200)
      await align(web, 'body', 350)
      await tap(web, 'Leaderboard', 'tab')
      await contains(web, 'COMPLETED GAMES')
      await tap(web, 'Schedule', 'tab')
      await element(web, '[data-testid="umpire-table-body-scroll"]')
      await align(web, 'body', 350)
      await scrolledCheckpoint(
        ctx,
        web,
        'schedule-horizontal-tab',
        '.*Umpire.*',
        { cut: true }
      )
      await align(web, 'body', 400)
      await tap(web, 'Schedule filters')
      await tap(web, 'Prior divisions', 'switch')
      await tap(web, 'Apply filters')
      await element(web, row(it.layout.prior))
      await align(web, 'body', 400)
      await scrolledCheckpoint(
        ctx,
        web,
        'schedule-horizontal-filter',
        '.*Umpire.*',
        { cut: true }
      )
      await align(web, 'body', 650)
      const note = `umpire-note-${ids.game}-${it.layout.color}`
      // The filtered list opens on the game, at its scroller's top, under the
      // stuck tabs and headings: it is brought into view, as a reader would,
      // before the tap. Only vertically, so the table stays at 650.
      await script(
        web,
        `document.querySelector(${scriptLiteral(`[data-testid="${note}"]`)}).scrollIntoView({ block: 'center', inline: 'nearest' })`
      )
      await align(web, 'body', 650)
      await tapCss(web, `[data-testid="${note}"]`)
      // The editor the tap opens renders once more before it settles, so it
      // is typed into only once it holds the focus.
      const editor = `[data-testid="umpire-note-input-${ids.game}-${it.layout.color}"]`
      await until(
        web,
        (css: string) => document.activeElement === document.querySelector(css),
        editor
      )
      await web.m.inputText({ text: 'Blue', css: editor })
      await tap(web, 'Schedule filters')
      await tap(web, 'Cancel')
      await until(
        web,
        (css: string) => document.querySelector(css)!.textContent === 'Blue',
        `[data-testid="${note}"]`
      )
      await align(web, 'body', 0)
      await scrolledCheckpoint(
        ctx,
        web,
        'schedule-horizontal-note-save',
        'Blue',
        { cut: true }
      )
    },

    // Prior divisions applies; Clear keeps the sheet open and clears it,
    // Cancel keeps the route, and Clear then Apply shows current divisions.
    'prior-divisions': async ctx => {
      const it = await laid(ctx)
      const web = await browser(ctx, it, 'ada', { size: NARROW })
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it)
      await element(web, row(it.world.ids.game))
      await tap(web, 'Schedule filters')
      await scrolledCheckpoint(ctx, web, 'filters', 'Apply filters', {
        ticker: false
      })
      expect(await present(web, '[aria-label="Prior divisions"]')).equals(true)
      await tap(web, 'Prior divisions', 'switch')
      await tap(web, 'Apply filters')
      await element(web, row(it.layout.prior))
      await tap(web, 'Schedule filters')
      await tap(web, 'Clear filters')
      expect(
        await evaluate(
          web,
          () =>
            document.querySelector<HTMLInputElement>(
              '[aria-label="Prior divisions"]'
            )!.checked
        )
      ).equals(false)
      await tap(web, 'Cancel')
      expect(await web.web.url()).contains('priorDivisions=true')
      await tap(web, 'Schedule filters')
      await tap(web, 'Clear filters')
      await tap(web, 'Apply filters')
      await element(web, row(it.layout.prior), true)
    },

    'leaderboard-shell': async ctx => {
      const it = await laid(ctx)
      const web = await browser(ctx, it, 'ada')
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it, '?pill=leaderboard')
      await contains(web, 'COMPLETED GAMES')
      await ctx.checkpoint(
        'leaderboard',
        { expect: [{ text: 'COMPLETED GAMES' }], golden: umpireGolden() },
        web.m
      )
      expect(
        await present(web, '[data-testid="umpire-table-header-scroll"]')
      ).equals(false)
    },

    // The schedule's shells when its API answers no games, fails, or has
    // not answered yet.
    'empty-error-loading': async ctx => {
      const it = await laid(ctx)
      const league = it.world.ids.league
      const web = await browser(ctx, it, 'ada', { beforeLoad: STAND_IN })
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it)
      const sample = (
        await api(
          web,
          'GET',
          `/leagues/${league}/umpire-schedule?view=schedule&paged=1`
        )
      ).body
      const noGames = {
        ...sample,
        items: [],
        nextCursor: null,
        prevCursor: null,
        anchorId: null,
        positions: []
      }
      for (const [state, text] of [
        ['empty', 'No games match'],
        ['error', 'Schedule unavailable'],
        ['loading', 'Loading…']
      ]) {
        await standIn(web, [
          {
            name: state,
            path: '/umpire-schedule?',
            ...(state === 'loading'
              ? { hold: true }
              : state === 'error'
                ? {
                    answer: {
                      status: 500,
                      body: { error: 'Fixture unavailable' }
                    }
                  }
                : { answer: { status: 200, body: noGames } })
          }
        ])
        await openSchedule(ctx, web, it)
        await contains(web, text)
        await ctx.checkpoint(
          state,
          { expect: [{ text: `.*${text}.*` }], golden: umpireGolden() },
          web.m
        )
      }
      await standIn(web, [])
    },

    // An umpire has no Prior divisions, and the API refuses her a crafted one.
    'nonadmin-prior-refused': async ctx => {
      const it = await laid(ctx)
      const web = await browser(ctx, it, 'uma')
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it)
      await element(web, row(it.world.ids.game))
      await tap(web, 'Schedule filters')
      expect(await present(web, '[aria-label="Prior divisions"]')).equals(false)
      const refused = await api(
        web,
        'GET',
        `/leagues/${it.world.ids.league}/umpire-schedule?view=schedule&priorDivisions=true`
      )
      expect(refused.status).equals(403)
      await tap(web, 'Cancel')
      await ctx.checkpoint(
        'no-prior',
        { expect: [{ text: '.*Umpire.*' }] },
        web.m
      )
    },

    // Save filter beside the filter; the saved filter on entry, matched in
    // its own zone from a phone in Chicago; another league's own; none of
    // it shown to the league's admin; and cleared again.
    'saved-filter': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      // Step 3 watches the Chicago page's traffic, so each browser asks for
      // it, and a mesh browser refuses it before any lease.
      const web = await browser(ctx, it, 'uma', { observeNetwork: true })
      const chicago = await browser(ctx, it, 'uma', {
        timeZone: 'America/Chicago',
        observeNetwork: true
      })
      const admin = await browser(ctx, it, 'ada', { observeNetwork: true })
      await renameUma(stackSql(ctx), it.world)
      const savedFilter = async (): Promise<unknown> =>
        (await api(web, 'GET', `/leagues/${ids.league}/me/umpire-availability`))
          .body
      // 1. A filter applied with none saved: Save filter beside the filter.
      await openSchedule(ctx, web, it, '?days=0,1,2,3,4&from=17:00&to=23:59')
      await element(web, SAVE_FILTER)
      const placed = await evaluate(
        web,
        (css: string) => {
          const box = (n: Element): DOMRect =>
            n.getBoundingClientRect().toJSON() as DOMRect
          return {
            save: box(document.querySelector(css)!),
            filter: box(
              document.querySelector('[aria-label="Schedule filters"]')!
            ),
            row: box(
              document.querySelector('[data-testid="umpire-filter-row"]')!
            )
          }
        },
        SAVE_FILTER
      )
      expect(placed.save.left).greaterThan(placed.filter.right)
      expect(placed.save.top).closeTo(placed.filter.top, 1)
      expect(placed.save.height).closeTo(placed.filter.height, 1)
      expect(placed.save.height).at.most(placed.row.height)
      await tap(web, 'Save this filter as your availability')
      await element(web, SAVE_FILTER, true)
      expect(await savedFilter()).deep.equals({
        availability: {
          levels: [],
          days: [0, 1, 2, 3, 4],
          from: '17:00',
          to: '23:59',
          timezone: LOS_ANGELES
        }
      })
      // 2. Opened with no filter in the address: the saved one applies.
      await openSchedule(ctx, web, it)
      await until(
        web,
        (zone: string) =>
          new URL(location.href).searchParams.get('timezone') === zone,
        LOS_ANGELES
      )
      const params = (await address(web)).searchParams
      expect(params.get('days')).equals('0,1,2,3,4')
      expect(params.get('from')).equals('17:00')
      expect(params.get('to')).equals('23:59')
      await element(web, row(it.layout.daily[2]))
      expect(await filterLabel(web)).contains('MTWTF · 5:00 PM–11:59 PM')
      expect(await present(web, SAVE_FILTER)).equals(false)
      // 3. On a phone set to Chicago, the saved filter is still matched in
      // Los Angeles while rows are dated in Chicago, and nothing is asked
      // for before the saved filter answers.
      const traffic: string[] = []
      const onRequest = (request: HTTPRequest): void => {
        if (request.url().includes('/umpire-schedule?'))
          traffic.push(`schedule ${request.url()}`)
      }
      const onResponse = (response: HTTPResponse): void => {
        if (response.url().includes('/me/umpire-availability'))
          traffic.push(`saved ${response.url()}`)
      }
      chicago.page.on('request', onRequest)
      chicago.page.on('response', onResponse)
      await openSchedule(ctx, chicago, it)
      await element(chicago, row(it.layout.daily[2]))
      chicago.page.off('request', onRequest)
      chicago.page.off('response', onResponse)
      // The label names the zone its times are read in, not the device's.
      expect(await filterLabel(chicago)).matches(/5:00 PM–11:59 PM P[SD]T/)
      const firstSaved = traffic.findIndex(t => t.startsWith('saved '))
      const firstSchedule = traffic.findIndex(t => t.startsWith('schedule '))
      expect(firstSaved, traffic.join('\n')).at.least(0)
      expect(firstSchedule, traffic.join('\n')).greaterThan(firstSaved)
      const sent = new URL(traffic[firstSchedule].slice('schedule '.length))
        .searchParams
      // The client sends each day as a parameter of its own.
      expect(sent.getAll('days')).deep.equals(['0', '1', '2', '3', '4'])
      expect(sent.get('from')).equals('17:00')
      expect(sent.get('to')).equals('23:59')
      expect(sent.get('filterTimezone')).equals(LOS_ANGELES)
      expect(sent.get('timezone')).equals('America/Chicago')
      expect(
        traffic
          .filter(t => t.startsWith('schedule '))
          .every(t => {
            const asked = new URL(t.slice('schedule '.length)).searchParams
            return (
              !asked.has('days') || asked.get('filterTimezone') === LOS_ANGELES
            )
          }),
        traffic.join('\n')
      ).equals(true)
      // 4. Another league starts from its own saved filter: none, then
      // Saturday; back in Demo League, the weekday filter again.
      await tap(web, 'Demo Visitors')
      await until(
        web,
        (path: string) => location.pathname === path,
        `/umpires/${ids.visitors}`
      )
      await until(web, () => {
        const n = document.querySelector<HTMLElement>(
          '[aria-label="Schedule filters"]'
        )
        return n !== null && !n.innerText.includes('·')
      })
      expect((await address(web)).searchParams.has('days')).equals(false)
      expect(await present(web, SAVE_FILTER)).equals(false)
      await tap(web, 'Schedule filters')
      await tap(web, 'Saturday')
      await tap(web, 'Apply filters')
      await element(web, SAVE_FILTER)
      await tap(web, 'Save this filter as your availability')
      await element(web, SAVE_FILTER, true)
      expect(await filterLabel(web)).contains('Filter · S')
      await tap(web, 'Demo League')
      await until(
        web,
        () => new URL(location.href).searchParams.get('days') === '0,1,2,3,4'
      )
      // 5. No one else's filter on show, to the league's admin.
      const hidden = ['MTWTF', '5:00 PM', '17:00', '11:59', 'America/']
      for (const page of [
        `/leagues/${ids.league}/people/${it.world.accounts.uma.userId}`,
        `/groups/league/${ids.league}/umpires`
      ]) {
        await openPath(ctx, admin, page, 'Trout')
        await admin.m.waitForAnimationToEnd()
        const text = await bodyText(admin)
        for (const words of hidden)
          expect(text, `${page}: ${words}`).not.contains(words)
      }
      // 7. Clear filters, then Apply: Save filter clears the saved one.
      await openSchedule(ctx, web, it)
      await until(
        web,
        () => new URL(location.href).searchParams.get('days') === '0,1,2,3,4'
      )
      await element(web, row(it.layout.daily[2]))
      await tap(web, 'Schedule filters')
      await tap(web, 'Clear filters')
      await tap(web, 'Apply filters')
      await element(web, SAVE_FILTER)
      await tap(web, 'Save this filter as your availability')
      await element(web, SAVE_FILTER, true)
      await ctx.checkpoint(
        'filter-cleared',
        {
          expect: [{ text: '.*Umpire.*' }],
          readBack: async () => {
            expect(await savedFilter()).deep.equals({ availability: null })
          }
        },
        web.m
      )
    },

    // 6. The admin reads who is available when, and an umpire's
    // commitments; a player of the league is refused.
    'availability-api': async ctx => {
      const it = await laid(ctx)
      const { ids, accounts } = it.world
      const uma = await browser(ctx, it, 'uma')
      const admin = await browser(ctx, it, 'ada')
      const billy = await browser(ctx, it, 'billy')
      await renameUma(stackSql(ctx), it.world)
      const saved = await api(
        uma,
        'PUT',
        `/leagues/${ids.league}/me/umpire-availability`,
        {
          availability: {
            levels: [],
            days: [0, 1, 2, 3, 4],
            from: '17:00',
            to: '23:59',
            timezone: LOS_ANGELES
          }
        }
      )
      expect(saved.status).equals(200)
      const umpires = `/leagues/${ids.league}/umpires`
      const people = (body: any): string[] =>
        (body.people as Array<{ id: string }>).map(p => p.id)
      const monday = await api(admin, 'GET', `${umpires}?day=0&time=18:00`)
      expect(monday.status).equals(200)
      expect(people(monday.body)).contains(accounts.uma.userId)
      const saturday = await api(admin, 'GET', `${umpires}?day=5&time=18:00`)
      expect(people(saturday.body)).not.contains(accounts.uma.userId)
      expect(people(saturday.body)).contains(accounts.ada.userId)
      // Monday Apr 5, 6 pm in Los Angeles.
      const strict = await api(
        admin,
        'GET',
        `${umpires}?availableAt=${encodeURIComponent(moved(it.world, '2027-04-06T01:00:00.000Z'))}&strict=true`
      )
      expect(people(strict.body)).deep.equals([accounts.uma.userId])
      const commitments = await api(
        admin,
        'GET',
        `${umpires}/${accounts.uma.userId}/commitments?from=${encodeURIComponent(moved(it.world, '2027-04-01T00:00:00.000Z'))}&to=${encodeURIComponent(moved(it.world, '2027-04-30T00:00:00.000Z'))}`
      )
      expect(commitments.status).equals(200)
      expect(
        (commitments.body.commitments as Array<{ gameId: string }>).map(
          c => c.gameId
        )
      ).contains(ids.game)
      const refused = await api(billy, 'GET', `${umpires}?day=0&time=18:00`)
      expect(refused.status).within(403, 404)
      await ctx.checkpoint('read', { expect: [{ text: '.*Home.*' }] }, admin.m)
    },

    // Sort steps 1–3: the Division column after Date, aligned with its
    // heading; the default sort; slot 2's menu and Remove sort; slot 1's
    // nine; Division 1→9 grouping; + Sort without Division; the second sort
    // replacing the first; Save sort as the league default.
    'sort-slots': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      const web = await browser(ctx, it, 'ada')
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it, '?view=league')
      await element(web, row(ids.game))
      const columns = await evaluate(
        web,
        (css: string) => {
          const header = document.querySelector(
            '[data-testid="umpire-table-header"]'
          )!
          const game = document.querySelector(css)!
          const place = (n: Element): { left: number; width: number } => {
            const { left, width } = n.getBoundingClientRect()
            return { left, width }
          }
          return {
            headings: Array.from(header.children)
              .slice(0, 7)
              .map(n => (n as HTMLElement).innerText),
            heads: Array.from(header.children).slice(0, 7).map(place),
            cells: Array.from(game.children).slice(0, 7).map(place),
            division: (game.children[1] as HTMLElement).innerText
          }
        },
        row(ids.game)
      )
      expect(columns.headings).deep.equals([
        'Date',
        'Division',
        'Home team',
        'Away team',
        'Venue',
        'Field',
        'Notes'
      ])
      columns.cells.forEach((cell, i) => {
        expect(cell.left, columns.headings[i]).closeTo(columns.heads[i].left, 1)
        expect(cell.width, columns.headings[i]).closeTo(
          columns.heads[i].width,
          1
        )
      })
      expect(columns.division).equals('Demo Regular')
      expect(await rowButtons(web)).deep.equals([
        'settings-pill-button',
        'umpire-sort-1',
        'umpire-sort-2'
      ])
      expect(await sortLabels(web)).deep.equals([DATE_ASC, DIVISION_ASC_2])
      expect(
        await evaluate(web, () =>
          document
            .querySelector<HTMLElement>(
              '[data-testid="umpire-sort-1"] [data-testid="sort-icon"]'
            )!
            .innerText.replace(/\s/g, '')
        )
      ).equals('19')
      await sameLine(web)
      expect(
        inOrderOf(
          (await shownRows(web)).map(r => r.id),
          (await sorted(web, ids.league, 'schedule')).map(r => r.id)
        )
      ).equals(true)
      // 2. Slot 2's menu.
      await openSort(web, 'umpire-sort-2')
      const second = await menuRows(web)
      expect(second.map(r => r.label)).deep.equals([
        'Division, A to Z',
        'Division, Z to A',
        'Division, league order, first to last',
        'Division, league order, last to first',
        'Certification, A to Z',
        'Certification, Z to A',
        'Remove sort'
      ])
      expect(second.map(r => r.selected)).deep.equals([
        'true',
        'false',
        'false',
        'false',
        'false',
        'false',
        null
      ])
      expect(second.slice(0, 6).every(r => r.icon)).equals(true)
      await choose(web, 'Remove sort')
      await waitForSort(web, 'date')
      await element(web, '[data-testid="umpire-sort-add"]')
      await element(web, '[data-testid="umpire-save-sort"]')
      expect(await rowButtons(web)).deep.equals([
        'settings-pill-button',
        'umpire-sort-1',
        'umpire-sort-add',
        'umpire-save-sort'
      ])
      // 3. Slot 1 lists nine; Division 1→9 groups by division (by name, as no
      // order is saved); + Sort offers no Division.
      await openSort(web, 'umpire-sort-1')
      const first = await menuRows(web)
      expect(first.map(r => r.label)).length(9)
      expect(first[0]).deep.include({
        label: 'Date, oldest to newest',
        selected: 'true'
      })
      await choose(web, 'Division, league order, first to last')
      await waitForSort(web, 'divisionPriority')
      await element(web, '[data-testid="umpire-sort-add"]')
      await element(web, row(it.layout.fallGames[0]))
      const grouped = await shownRows(web)
      const priorityOrder = await sorted(
        web,
        ids.league,
        'schedule',
        'divisionPriority'
      )
      expect(
        inOrderOf(
          grouped.map(r => r.id),
          priorityOrder.map(r => r.id)
        )
      ).equals(true)
      const divisions = priorityOrder.map(r => r.divisionName)
      expect(divisions.lastIndexOf('Demo Regular')).lessThan(
        divisions.indexOf('Fall Minors')
      )
      await openSort(web, 'umpire-sort-add')
      expect((await menuRows(web)).map(r => r.label)).deep.equals([
        'Date, oldest to newest',
        'Date, newest to oldest',
        'Certification, A to Z',
        'Certification, Z to A'
      ])
      await choose(web, 'Certification, Z to A')
      await waitForSort(web, 'divisionPriority,-certification')
      await openSort(web, 'umpire-sort-1')
      await menuRows(web)
      await choose(web, 'Remove sort')
      await waitForSort(web, '-certification')
      await element(web, '[data-testid="umpire-sort-add"]')
      expect(await sortLabels(web)).deep.equals([
        'Sort by Certification, Z to A',
        'Add a second sort'
      ])
      await openSort(web, 'umpire-sort-add')
      await menuRows(web)
      await choose(web, 'Division, league order, first to last')
      await waitForSort(web, '-certification,divisionPriority')
      await element(web, '[data-testid="umpire-sort-2"]')
      expect(await rowButtons(web)).deep.equals([
        'settings-pill-button',
        'umpire-sort-1',
        'umpire-sort-2',
        'umpire-save-sort'
      ])
      await sameLine(web)
      await toTop(web)
      await tap(web, 'Save this sort as the league default')
      await element(web, '[data-testid="umpire-save-sort"]', true)
      await ctx.checkpoint(
        'default-saved',
        {
          expect: [{ text: '.*Umpire.*' }],
          readBack: async () => {
            const settings = await api(
              web,
              'GET',
              `/leagues/${ids.league}/umpire-settings`
            )
            expect(settings.body.sort).deep.equals(LEAGUE_DEFAULT)
          }
        },
        web.m
      )
    },

    // 4. Afresh, an umpire has the saved default and no Save sort; a sort
    // for the visit survives Back from a game, and a fresh entry from Home
    // has the default again.
    'sort-for-visit': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      const admin = await browser(ctx, it, 'ada')
      await leagueSort(admin, ids.league, LEAGUE_DEFAULT)
      const web = await browser(ctx, it, 'uma')
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it)
      await element(web, '[data-testid^="umpire-game-"]')
      await element(web, '[data-testid="umpire-sort-2"]')
      expect(await sortInAddress(web)).equals(null)
      expect(await sortLabels(web)).deep.equals(DEFAULT_LABELS)
      expect(await present(web, '[data-testid="umpire-save-sort"]')).equals(
        false
      )
      expect(
        inOrderOf(
          (await shownRows(web)).map(r => r.id),
          (await sorted(web, ids.league, 'schedule')).map(r => r.id)
        )
      ).equals(true)
      await openSort(web, 'umpire-sort-1')
      const offered = (await menuRows(web)).map(r => r.label)
      expect(offered).includes('Date, newest to oldest')
      expect(offered).not.includes('Division, A to Z')
      await choose(web, 'Date, newest to oldest')
      await waitForSort(web, '-date,divisionPriority')
      const visit = [
        'Sort by Date, newest to oldest',
        'Then by Division, league order, first to last'
      ]
      await until(
        web,
        (label: string) => {
          const button = document.querySelector('[data-testid="umpire-sort-1"]')
          return (
            (button === null ? null : button.getAttribute('aria-label')) ===
            label
          )
        },
        visit[0]
      )
      await tapCss(web, '[aria-label^="Open game "]')
      await until(web, () => location.pathname.startsWith('/games/'))
      await tapCss(web, '[aria-label="Back"]')
      await until(web, () => location.pathname.startsWith('/umpires/'))
      await element(web, '[data-testid="umpire-sort-2"]')
      expect(await sortInAddress(web)).equals('-date,divisionPriority')
      expect(await sortLabels(web)).deep.equals(visit)
      // Afresh from Home's Umpire Schedule row: the league default.
      await openPath(ctx, web, '/')
      await tap(web, 'Umpire Schedule')
      await until(web, (path: string) => location.pathname === path, it.path)
      await element(web, '[data-testid="umpire-sort-2"]')
      await ctx.checkpoint(
        'default-again',
        {
          expect: [{ text: '.*Umpire.*' }],
          readBack: async () => {
            expect(await sortInAddress(web)).equals(null)
            expect(await sortLabels(web)).deep.equals(DEFAULT_LABELS)
          }
        },
        web.m
      )
    },

    // 5. Links with bad values: only the valid ones, cleaned in the
    // request; nothing valid is the default; none is the empty sort.
    'sort-links': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      // The scenario watches the page's requests, so each of its browsers
      // asks for it, and a mesh browser refuses it before any lease.
      const admin = await browser(ctx, it, 'ada', { observeNetwork: true })
      await leagueSort(admin, ids.league, LEAGUE_DEFAULT)
      const web = await browser(ctx, it, 'uma', { observeNetwork: true })
      await renameUma(stackSql(ctx), it.world)
      const asked: string[] = []
      web.page.on('request', (request: HTTPRequest) => {
        const url = new URL(request.url())
        if (url.pathname.endsWith('/umpire-schedule'))
          asked.push(url.pathname + url.search)
      })
      const openLink = async (
        sort: string,
        labels: string[]
      ): Promise<URLSearchParams> => {
        asked.length = 0
        await openSchedule(ctx, web, it, `?sort=${sort}`)
        await element(web, '[data-testid^="umpire-game-"]')
        await until(
          web,
          (wanted: string) =>
            JSON.stringify(
              ['umpire-sort-1', 'umpire-sort-2', 'umpire-sort-add']
                .map(id => document.querySelector(`[data-testid="${id}"]`))
                .filter(node => node !== null)
                .map(node => node.getAttribute('aria-label'))
            ) === wanted,
          JSON.stringify(labels)
        )
        expect(asked.length, `${sort}: ${asked.join(' ')}`).greaterThan(0)
        expect(await sortInAddress(web)).equals(sort)
        return new URL(asked[0], ctx.stack.origin).searchParams
      }
      const cleaned = await openLink('bogus,division,-division,certification', [
        'Sort by Division, A to Z',
        'Then by Certification, A to Z'
      ])
      expect(cleaned.get('sort')).equals('division,certification')
      const bogus = await openLink('bogus', DEFAULT_LABELS)
      expect(bogus.has('sort')).equals(false)
      const none = await openLink('none', ['Sort'])
      expect(none.get('sort')).equals('none')
      expect(await rowButtons(web)).deep.equals([
        'settings-pill-button',
        'umpire-sort-1'
      ])
      const byTime = await sorted(web, ids.league, 'schedule', 'none')
      expect(
        byTime.every(
          (r, i) =>
            i === 0 ||
            Date.parse(r.startAt) >= Date.parse(byTime[i - 1].startAt)
        )
      ).equals(true)
      expect(
        inOrderOf(
          (await shownRows(web)).map(r => r.id),
          byTime.map(r => r.id)
        )
      ).equals(true)
      await toTop(web)
      await ctx.checkpoint('sort-none', { expect: [{ text: 'Sort' }] }, web.m)
    },

    // 6. Narrow, a filter other than the saved one and no league default:
    // Filters, Save filter and both sorts on one line, which scrolls to its
    // last.
    'sort-narrow-row': async ctx => {
      const it = await laid(ctx)
      const web = await browser(ctx, it, 'uma', { size: NARROW })
      await renameUma(stackSql(ctx), it.world)
      await openSchedule(ctx, web, it, '?days=5')
      await element(web, SAVE_FILTER)
      await element(web, '[data-testid="umpire-sort-2"]')
      await web.m.waitForAnimationToEnd()
      await toTop(web)
      expect(await sortLabels(web)).deep.equals([DATE_ASC, DIVISION_ASC_2])
      const narrow = await sameLine(web)
      expect(narrow.buttons.map(b => b.id)).deep.equals([
        'settings-pill-button',
        'umpire-save-filter',
        'umpire-sort-1',
        'umpire-sort-2'
      ])
      expect(narrow.scrollWidth).greaterThan(narrow.clientWidth)
      await script(
        web,
        `const filterRow = document.querySelector('[data-testid="umpire-filter-row"]'); filterRow.scrollLeft = filterRow.scrollWidth`
      )
      // Scrolled to its end, both sorts whole on the screen.
      await until(web, () =>
        ['umpire-sort-1', 'umpire-sort-2'].every(id => {
          const box = document
            .querySelector(`[data-testid="${id}"]`)!
            .getBoundingClientRect()
          return box.right <= innerWidth && box.left >= 0
        })
      )
      await ctx.checkpoint(
        'row-scrolled',
        { expect: [{ text: '.*Umpire.*' }] },
        web.m
      )
    },

    // 7. Paging under Division A→Z then Certification A→Z: every game read
    // once, scrolling down to the end and back up.
    'sort-paging': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      const web = await browser(ctx, it, 'ada', { observeNetwork: true })
      await renameUma(stackSql(ctx), it.world)
      // Every game, read through the page before the schedule is watched:
      // this read is the page's own fetch, which the watch would count as a
      // page of the schedule's.
      const everyGame = await sorted(
        web,
        ids.league,
        'schedule',
        'division,certification'
      )
      const pages: string[][] = []
      web.page.on('response', (response: HTTPResponse) => {
        const url = new URL(response.url())
        if (
          url.pathname.endsWith('/umpire-schedule') &&
          url.searchParams.get('sort') === 'division,certification'
        )
          response
            .json()
            .then((body: { items: Array<{ id: string }> }) => {
              pages.push(body.items.map(item => item.id))
            })
            .catch(() => undefined)
      })
      await openSchedule(
        ctx,
        web,
        it,
        '?view=league&sort=division,certification'
      )
      await element(web, '[data-testid^="umpire-game-"]')
      // A scroll at a time, as a reader scrolls, down to the end and back up
      // to the start, until every game is read or nothing more comes.
      for (const direction of ['down', 'up']) {
        let quiet = 0
        for (
          let turn = 0;
          turn < 400 &&
          quiet < 40 &&
          new Set(pages.flat()).size < everyGame.length;
          turn++
        ) {
          const before = pages.length
          await web.m.scroll({ direction })
          quiet = pages.length === before ? quiet + 1 : 0
        }
      }
      await new Promise(resolve => setTimeout(resolve, 500))
      const read = pages.flat()
      await ctx.checkpoint(
        'paged',
        {
          expect: [{ text: '.*Umpire.*' }],
          readBack: async () => {
            expect(new Set(read).size, JSON.stringify(pages)).equals(
              read.length
            )
            expect([...read].sort()).deep.equals(
              everyGame.map(r => r.id).sort()
            )
          }
        },
        web.m
      )
    },

    // 8 and 9. The API: sorted reads, a paged walk, the admin's save, the
    // refusals, and back to no league default.
    'sort-api': async ctx => {
      const it = await laid(ctx)
      const { ids } = it.world
      const admin = await browser(ctx, it, 'ada')
      const billy = await browser(ctx, it, 'billy')
      await renameUma(stackSql(ctx), it.world)
      const api101 = async (
        method: string,
        path: string,
        body?: unknown
      ): Promise<{ status: number; body: any }> =>
        await api(admin, method, path, body)
      const base = `/leagues/${ids.league}`
      const full = `${base}/umpire-schedule?view=schedule&paged=1&limit=500`
      const byDivisionDown = await api101('GET', `${full}&sort=-division`)
      expect(byDivisionDown.status).equals(200)
      const divisionsDown = (
        byDivisionDown.body.items as Array<{ divisionName: string }>
      ).map(r => r.divisionName)
      expect(divisionsDown.lastIndexOf('Fall Minors')).lessThan(
        divisionsDown.indexOf('Demo Regular')
      )
      expect(
        (await api101('GET', `${full}&sort=divisionPriority`)).status
      ).equals(200)
      const noneRows = (await api101('GET', `${full}&sort=none`)).body
        .items as Array<{ startAt: string }>
      expect(
        noneRows.every(
          (r, i) =>
            i === 0 ||
            Date.parse(r.startAt) >= Date.parse(noneRows[i - 1].startAt)
        )
      ).equals(true)
      const walked: string[] = []
      let cursor: string | null = null
      for (let turn = 0; turn < 200; turn++) {
        const step: { status: number; body: any } = await api101(
          'GET',
          `${base}/umpire-schedule?view=schedule&paged=1&limit=2${cursor == null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`
        )
        expect(step.status).equals(200)
        walked.push(
          ...(step.body.items as Array<{ id: string }>).map(r => r.id)
        )
        cursor = step.body.nextCursor
        if (cursor == null) break
      }
      expect(new Set(walked).size).equals(walked.length)
      expect(walked).deep.equals(
        (await sorted(admin, ids.league, 'schedule'))
          .map(r => r.id)
          .filter(id => walked.includes(id))
      )
      const saved = await api101('PUT', `${base}/umpire-settings`, {
        sort: ['division', '-certification']
      })
      expect(saved.status).equals(200)
      expect(
        (
          await api(billy, 'PUT', `${base}/umpire-settings`, {
            sort: ['division', '-certification']
          })
        ).status
      ).equals(403)
      expect(
        (
          await api(billy, 'PUT', `${base}/umpire-division-priority`, {
            divisionIds: [it.layout.fall, ids.regular]
          })
        ).status
      ).equals(403)
      expect((await api101('GET', `${full}&sort=bogus`)).status).equals(400)
      const reset = await api101('PUT', `${base}/umpire-settings`, {
        sort: null
      })
      expect(reset.status).equals(200)
      expect(reset.body.sort).equals(null)
      await ctx.checkpoint(
        'api',
        {
          expect: [{ text: '.*Home.*' }],
          readBack: async () => {
            expect(
              (await api101('GET', `${base}/umpire-settings`)).body.sort
            ).equals(null)
          }
        },
        admin.m
      )
    }
  }
})
