import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { assessmentDay } from '../../../rigs/league/assessmentDay'
import {
  addedIs,
  oneLineRows,
  poolRows,
  proof,
  search
} from '../../../rigs/league/assessmentPeople'
import { seedResultLines, TERM } from '../../../rigs/search/resultLines'
import { byLabel, SEARCH_FIELD } from '../../../rigs/search/searchRig'
import { NARROW, signedIn, WIDE } from '../../../rigs/umpires/session'

/** One Search result row, as the page lays it out. */
interface Row {
  label: string
  height: number
  pill: string
  /** The associations line's clip and its text, or null for none. */
  ticker: { height: number; textWidth: number; clipWidth: number } | null
}

/**
 * The Search screen's result rows, top to bottom, each labelled by what its
 * open target names ("Open <name>, …" read without its "Open ").
 */
async function rows(web: WebSession): Promise<Row[]> {
  // Run in the page: no `?.` or `??`, which the spec's compiler turns into
  // helpers the page lacks.
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="search-result-row"]'
      )
    ]
      .filter(card => card.getBoundingClientRect().height > 0)
      .map(card => {
        const open = card.querySelector('[aria-label^="Open "]')
        const pills = card.querySelector('[data-testid="search-result-pills"]')
        const clip = card.querySelector(
          '[data-testid="search-result-associations-viewport"]'
        )
        const line = card.querySelector<HTMLElement>(
          '[data-testid="search-result-associations"]'
        )
        return {
          label:
            open === null
              ? ''
              : String(open.getAttribute('aria-label')).replace(/^Open /, ''),
          height: card.getBoundingClientRect().height,
          pill: pills === null ? '' : String(pills.textContent).trim(),
          ticker:
            clip === null || line === null
              ? null
              : {
                  height: clip.getBoundingClientRect().height,
                  textWidth: line.scrollWidth,
                  clipWidth: clip.getBoundingClientRect().width
                }
        }
      })
  )
}

/** The row whose label starts with `name`. */
function rowOf(list: Row[], name: string): Row {
  const row = list.find(
    r => r.label === name || r.label.startsWith(name + ', ')
  )
  if (row === undefined)
    throw new Error(
      `No ${name} row among ${JSON.stringify(list.map(r => r.label))}`
    )
  return row
}

/**
 * In the page: `wanted`'s Search row, scrolled to the middle of the window
 * when `scroll` is set, and its associations line's `transform`, or
 * 'missing'. The name arrives as an argument, never as page code, and the
 * function keeps to syntax the page runs as compiled (no `?.` or `??`).
 */
function readCard(wanted: string, scroll: boolean): string {
  const card = [
    ...document.querySelectorAll('[data-testid="search-result-row"]')
  ].find(row => {
    const open = row.querySelector('[aria-label^="Open "]')
    if (open === null) return false
    const label = String(open.getAttribute('aria-label')).replace(/^Open /, '')
    return label === wanted || label.startsWith(wanted + ', ')
  })
  if (card === undefined) return 'missing'
  if (scroll) card.scrollIntoView({ block: 'center' })
  const motion = card.querySelector(
    '[data-testid="search-result-associations-motion"]'
  )
  return motion === null ? 'missing' : getComputedStyle(motion).transform
}

/**
 * Brings `name`'s row to the middle of the window, then reads its
 * associations line's `transform` every half second for four seconds.
 */
async function transforms(web: WebSession, name: string): Promise<string[]> {
  await web.web.evaluate(readCard, name, true)
  const reads: string[] = []
  for (let at = 0; at < 9; at++) {
    if (at > 0) await new Promise(resolve => setTimeout(resolve, 500))
    reads.push(String(await web.web.evaluate(readCard, name, false)))
  }
  return reads
}

/** Opens Search and searches the term, waiting for its rows. */
async function searchTerm(ctx: HarnessContext, web: WebSession): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}/discover` })
  await web.m.assertVisible({ css: byLabel(SEARCH_FIELD), timeout: 60000 })
  await web.m.tapOn({ css: byLabel(SEARCH_FIELD), timeout: 15000 })
  await web.m.inputText({ text: TERM })
  // The first answer, then the rest settling under it.
  await web.m.assertVisible({
    css: '[aria-label="Open Quorra Comets"]',
    timeout: 30000
  })
  await new Promise(resolve => setTimeout(resolve, 2000))
}

/**
 * Checks Search's rows at one width: each its kind pill, the long and the
 * short associations each on one line of one height, and the long one
 * panning, or under reduced motion still.
 */
async function checkWidth(
  ctx: HarnessContext,
  world: FixtureManifest,
  size: { width: number; height: number },
  log: string[]
): Promise<void> {
  const width = String(size.width)
  for (const still of [false, true]) {
    const web = await signedIn(ctx, world, 'ada', size, {
      clock: false,
      ...(still ? { reducedMotion: true } : {})
    })
    await searchTerm(ctx, web)
    const reads = await transforms(web, 'Quorra Longline')
    const shown = await rows(web)
    const long = rowOf(shown, 'Quorra Longline')
    const short = rowOf(shown, 'Quorra Shortline')
    const team = rowOf(shown, 'Quorra Comets')
    log.push(
      `${width}${still ? ' reduced motion' : ''}: ${shown.length} rows`,
      `  Quorra Longline: ${JSON.stringify(long)}`,
      `  Quorra Shortline: ${JSON.stringify(short)}`,
      `  Quorra Comets: ${JSON.stringify(team)}`,
      `  Longline transforms: ${reads.join(' | ')}`
    )
    await ctx.checkpoint(
      `search-rows-${width}${still ? '-still' : ''}`,
      {
        readBack: async () => {
          for (const row of shown)
            expect(row.pill, `${row.label}: its kind pill`).match(
              /^(Person|Team|Division|League)/
            )
          expect(long.ticker, 'the long line').not.eq(null)
          expect(long.ticker!.textWidth, 'the long line overflows its row').gt(
            long.ticker!.clipWidth
          )
          expect(long.ticker!.height, 'on one line').lt(26)
          expect(short.ticker, 'the short line').not.eq(null)
          expect(short.ticker!.height, 'on one line').lt(26)
          expect(
            Math.abs(long.height - short.height),
            'a long line leaves its row one height'
          ).lte(1)
          if (team.ticker !== null)
            expect(team.ticker.height, 'the team line on one line').lt(26)
          const distinct = new Set(reads)
          expect(reads, 'the long line was read').not.include('missing')
          if (still)
            expect(
              [...distinct],
              'under reduced motion the line stays put'
            ).deep.eq([reads[0]])
          else expect(distinct.size, 'the long line pans').to.be.at.least(2)
        }
      },
      web.m
    )
    if (!still) await proof(ctx, web, `search-result-lines-${width}.png`)
    // One browser at a time: they are shared.
    await web.close()
  }
}

async function tickerAndPills(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  await seedResultLines(ctx, world, { crowd: 0, members: 0 })
  const log: string[] = []
  await checkWidth(ctx, world, WIDE, log)
  await checkWidth(ctx, world, NARROW, log)

  // Add players: the same person, with no kind pill and the same line.
  const id = await assessmentDay(ctx, world, 'Result lines tryouts')
  const ada = await signedIn(ctx, world, 'ada', WIDE, {
    clock: false,
    path: `/groups/league/${world.ids.league}/assessments/${id}/players/add`
  })
  await search(ada, 'Search players', 'quorra longline')
  await addedIs(ada, 'Quorra Longline', false)
  await ctx.checkpoint(
    'pool-row',
    {
      readBack: async () => {
        const pool = await oneLineRows(ada)
        const row = pool.find(r => r.label.startsWith('Quorra Longline'))
        log.push(`Add players: ${JSON.stringify(await poolRows(ada))}`)
        expect(row, 'Quorra Longline in Add players').not.eq(undefined)
        expect(row!.kindPill, 'no kind pill').eq(false)
        expect(row!.ticker, 'its associations line').not.eq(null)
        expect(row!.ticker!.textWidth, 'the long line overflows').gt(
          row!.ticker!.clipWidth
        )
      }
    },
    ada.m
  )
  await proof(ctx, ada, 'pool-result-line-1440.png')
  writeFileSync(ctx.artifact('result-lines.log'), log.join('\n') + '\n')
}

/**
 * Search's rows with a long associations line (E9): each with its kind
 * pill, the line on one panning line that leaves the row one height, still
 * under reduced motion, at desktop and phone width; and the same person in
 * Add players with no kind pill and the same line.
 */
export default defineHarness({
  id: 'app-shell/search/result-lines',
  title:
    'Search rows keep their kind pill and draw long associations on one panning line; Add players draws the same line with no pill',
  kind: 'e2e',
  covers: [
    'src/app/components/SearchResultRow.tsx',
    'src/app/components/PersonAffiliationLine.tsx',
    'src/app/screens/SearchScreen.tsx',
    'src/app/assessments/PoolSearch.tsx'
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
  faults: ['wrong-data'],
  manual: false,
  scenarios: { 'ticker-and-pills': tickerAndPills }
})
