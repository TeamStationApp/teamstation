import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { proof, still } from '../../../rigs/league/assessmentPeople'
import { seedPickedDraft } from '../../../rigs/league/pickedDraft'
import { signedIn } from '../../../rigs/umpires/session'
import { element, present } from '../../../rigs/umpires/web'

/** The reading column's most width, and the player and League age columns. */
const COLUMN = 960
const RATINGS = 10
const TABLE = '[data-testid="draft-pool-table"]'
const AGE = '[aria-label="Sort by League age"]'

interface Places {
  /** The page's scroller: its left edge and what it shows of its content. */
  left: number
  width: number
  /** The table's own edges, and how wide its columns are together. */
  tableLeft: number
  tableRight: number
  columns: number
  /** A card of the page, which keeps the reading width. */
  cardLeft: number
  cardRight: number
  /** How far the page, or the document, can be scrolled sideways. */
  sideways: number
}

async function placesOf(web: WebSession): Promise<Places> {
  return await web.web.evaluate((css: string) => {
    const at = (selector: string): HTMLElement => {
      const node = document.querySelector<HTMLElement>(
        '[data-scene-role="top"] ' + selector
      )
      if (node === null) throw new Error('No ' + selector)
      return node
    }
    const page = at('[data-testid="draft-page"]')
    const table = at(css)
    const card = at('[data-testid="draft-settings"]').getBoundingClientRect()
    const box = table.getBoundingClientRect()
    const root = document.documentElement
    // The columns' own width: the content of a scroller is no narrower than
    // the scroller itself, so it is read from the heading's cells.
    const heading = at('[aria-label="Sort by Player"]').parentElement!
      .parentElement!
    const last = heading.lastElementChild!.getBoundingClientRect()
    const first = heading.firstElementChild!.getBoundingClientRect()
    return {
      left: page.getBoundingClientRect().left,
      width: page.clientWidth,
      tableLeft: box.left,
      tableRight: box.right,
      columns: last.right - first.left,
      cardLeft: card.left,
      cardRight: card.right,
      sideways: Math.max(
        page.scrollWidth - page.clientWidth,
        root.scrollWidth - root.clientWidth
      )
    }
  }, TABLE)
}

/** The table and the page as they should stand in a browser `size` wide. */
function stands(places: Places, size: number, step: string): void {
  const what = `${size} px, ${step}: ${JSON.stringify(places)}`
  const margin = places.cardLeft - places.left
  const paneRight = places.left + places.width
  expect(places.sideways, `${what}: the page scrolls sideways`).lte(0)
  expect(margin, what).gt(0)
  // The other cards keep the reading width: the column's, or the pane's where
  // that is narrower. A browser's own scroll bar takes up to 16 px of either.
  expect(places.cardRight - places.cardLeft, what).closeTo(
    Math.min(places.width, COLUMN) - 2 * margin,
    16
  )
  expect(places.tableLeft, what).closeTo(places.cardLeft, 1)
  // League age counts while it is hidden, so the edge never moves with it.
  const needs = places.columns + (step.includes('League age hidden') ? 98 : 0)
  expect(places.tableRight, what).closeTo(
    Math.max(
      places.cardRight,
      Math.min(places.cardLeft + needs, paneRight - margin)
    ),
    1.5
  )
  if (size === 375) expect(places.tableRight, what).closeTo(places.cardRight, 1)
  if (size === 1600)
    expect(places.tableRight, `${what}: past the column`).gt(
      places.cardRight + 100
    )
}

/** Shows or hides League age from Sort and columns, and closes that. */
async function toggleAge(web: WebSession, shown: boolean): Promise<void> {
  await web.m.tapOn({ css: '[aria-label="Sort and columns"]', timeout: 15000 })
  await web.m.tapOn({ css: '[aria-label="League age column"]', timeout: 15000 })
  await web.m.tapOn({ text: '^Done$', timeout: 15000 })
  await element(web, AGE, !shown)
  await still(web)
}

/**
 * The player table in browsers opened 1600, 1000 and 375 px wide: it reaches
 * the page's right margin or its last column while the page's other cards
 * keep the reading width, and stays there as League age hides and shows and
 * as the picked players show. The page never scrolls sideways.
 */
async function fillsTheWindow(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedPickedDraft(ctx, world, { picks: 3, ratings: RATINGS })
  for (const size of [1600, 1000, 375]) {
    const web = await signedIn(
      ctx,
      world,
      'ada',
      { width: size, height: 900 },
      { clock: false, path: room.path }
    )
    await element(web, TABLE)
    await still(web)
    const opened = await placesOf(web)
    stands(opened, size, 'as it opens')
    await web.web.evaluate((css: string) => {
      document.querySelector(css)!.scrollIntoView({ block: 'center' })
    }, TABLE)
    await still(web)
    await proof(
      ctx,
      web,
      size === 1600 ? 'draft-table-after.png' : `draft-table-${size}.png`
    )
    const ages = async (): Promise<void> => {
      await toggleAge(web, false)
      const hidden = await placesOf(web)
      stands(hidden, size, 'League age hidden')
      expect(hidden.tableRight, 'the edge stays').closeTo(opened.tableRight, 1)
      await toggleAge(web, true)
      stands(await placesOf(web), size, 'League age shown')
    }
    if (size === 1600)
      await recordScreen(web.m, ctx.artifact('.'), 'draft-table-age', ages)
    else await ages()
    await web.m.tapOn({
      css: '[role="tab"][aria-label="Show picked"]',
      timeout: 15000
    })
    await element(web, `[data-testid="draft-pool-picked"] [role="button"]`)
    await still(web)
    stands(await placesOf(web), size, 'the picked players')
    expect(await present(web, AGE)).eq(true)
    await web.close()
  }
}

export default defineHarness({
  id: 'league/draft/wide-table',
  title:
    'A draft’s player table fills a wide window up to its last column, and the rest of the page keeps the reading width',
  kind: 'e2e',
  covers: [
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/components/Screen.tsx'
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
  minutes: 5,
  guards: [],
  faults: ['hidden-element'],
  manual: false,
  scenarios: { 'fills-the-window': fillsTheWindow }
})
