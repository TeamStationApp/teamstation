import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  cellSelected,
  cellTyped,
  flatten,
  labelCss,
  labelled,
  literal,
  nodesOf,
  openStageApp,
  openStageWeb,
  pageHolds,
  sqlRows,
  stagePaths,
  storedSettings
} from '../../../rigs/schedule/divisionStages'
import { revealCell } from '../../../rigs/schedule/gridOnPhone'

/**
 * The Auto-Scheduler's division grid (legacy F1 and I3a,
 * `src/app/autoSchedulerFixes{,IOS}.e2e.ts`), and its row, the
 * last card of a season's page and none of its league's. The grid's four number columns are spreadsheet
 * cells: a tap selects the whole number, typing replaces it, Tab and Enter
 * save, a number off the 5-minute step is refused and Escape restores the
 * saved one. On the iPhone the cell opens in place with a keyboard whose
 * return key saves.
 */

const AUTO_SCHEDULER = 'Auto-Scheduler, Fields, division settings and schedules'
const SELECT_DIVISIONS = 'Step 4: Select division schedule constraints'

/** F1 on the web, from the `setup` stage (the legacy E7). */
async function webCells(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup')
  const paths = stagePaths(ids)
  const regular = names.regular
  const cell = (column: string): string => `${regular} ${column}`
  // The League page has no row for it: the page of a season has.
  await visit(`${paths.league}?tab=divisions`)
  await pageHolds(web, names.playoffs)
  await labelled(web, AUTO_SCHEDULER, false)
  await web.m.takeScreenshot(ctx.artifact('league-divisions-after.png'))
  await visit(paths.season)
  await pageHolds(web, names.playoffs)
  await labelled(web, AUTO_SCHEDULER)
  // Scrolled to the end, the row is the last card, under the divisions with a
  // gap above it, and the hero card above holds none.
  await web.m.scrollUntilVisible({
    element: { css: labelCss(AUTO_SCHEDULER) },
    timeout: 20000
  })
  await web.m.waitForAnimationToEnd()
  await ctx.checkpoint('row-ends-divisions', {
    expect: [{ text: literal(names.playoffs) }],
    readBack: async () => {
      const placement = await web.page.evaluate(
        (label: string, divisions: string[]) => {
          const row = document.querySelector(`[aria-label="${label}"]`)!
          const cards = [...document.querySelectorAll('[aria-label]')].filter(
            node => divisions.includes(String(node.getAttribute('aria-label')))
          ) as HTMLElement[]
          const last = cards[cards.length - 1]
          // The hero card: the gear's largest ancestor that holds no
          // division row.
          let hero = document.querySelector('[aria-label="Season settings"]')!
          while (
            hero.parentElement !== null &&
            !hero.parentElement.contains(last)
          )
            hero = hero.parentElement
          let card = row
          while (
            card.parentElement !== null &&
            !card.parentElement.contains(last)
          )
            card = card.parentElement
          let list = last as Element
          while (
            list.parentElement !== null &&
            !list.parentElement.contains(row)
          )
            list = list.parentElement
          return {
            after: Boolean(
              last.compareDocumentPosition(row) &
              Node.DOCUMENT_POSITION_FOLLOWING
            ),
            inHero: hero.contains(row),
            lastChild: card.parentElement!.lastElementChild === card,
            gap:
              row.getBoundingClientRect().top -
              list.getBoundingClientRect().bottom,
            bottom: row.getBoundingClientRect().bottom,
            height: innerHeight
          }
        },
        AUTO_SCHEDULER,
        [`Open ${names.regular}`, `Open ${names.playoffs}`]
      )
      expect(placement).deep.include({
        after: true,
        inHero: false,
        lastChild: true
      })
      // The section's gap and the larger one added to it.
      expect(placement.gap).greaterThan(24)
      expect(placement.bottom).lessThan(placement.height)
    }
  })
  await web.m.tapOn({ css: labelCss(AUTO_SCHEDULER), timeout: 15000 })
  await web.page.waitForFunction(
    () => location.pathname.endsWith('/scheduler'),
    { timeout: 15000 }
  )
  await pageHolds(web, SELECT_DIVISIONS)
  // Each tap selects the whole number; typing replaces it; Tab saves and
  // opens the next cell.
  await web.m.tapOn({
    css: labelCss(`${cell('Game length in minutes')}: 90`),
    timeout: 15000
  })
  await cellSelected(web, cell('Game length in minutes'), '90')
  await web.m.takeScreenshot(ctx.artifact('division-grid-editing.png'))
  await web.m.inputText({ text: '100' })
  await cellTyped(web, cell('Game length in minutes'), '100')
  await web.m.pressKey({ key: 'Tab' })
  await cellSelected(web, cell('Time between games in minutes'), '10')
  await web.m.inputText({ text: '5' })
  await web.m.pressKey({ key: 'Tab' })
  await cellSelected(web, cell('Total games'), '4')
  await web.m.inputText({ text: '6' })
  await web.m.pressKey({ key: 'Tab' })
  // # Total is followed by the weekly maxima: no exhibition column.
  await cellSelected(
    web,
    cell('Most games a team plays on weekdays in a week'),
    '200'
  )
  await web.m.inputText({ text: '3' })
  await web.m.pressKey({ key: 'Enter' })
  await labelled(
    web,
    `${cell('Most games a team plays on weekdays in a week')}: 3`
  )
  await labelled(web, `${cell('Exhibition games')}: 1`, false)
  // A number off the 5-minute step is refused, and the cell stays open with
  // it selected; Escape restores the saved number.
  await web.m.tapOn({
    css: labelCss(`${cell('Game length in minutes')}: 100`),
    timeout: 15000
  })
  await cellSelected(web, cell('Game length in minutes'), '100')
  await web.m.inputText({ text: '47' })
  await web.m.pressKey({ key: 'Enter' })
  await pageHolds(web, 'Game MINS: choose 30 to 600, in 5-minute steps.')
  await cellSelected(web, cell('Game length in minutes'), '47')
  await web.m.pressKey({ key: 'Escape' })
  await labelled(web, `Edit ${cell('Game length in minutes')}`, false)
  await labelled(web, `${cell('Game length in minutes')}: 100`)
  await ctx.checkpoint('cells-saved', {
    expect: [
      { text: 'Game MINS: choose 30 to 600, in 5-minute steps.', absent: true }
    ],
    readBack: async () => {
      const saved = await storedSettings(ctx, ids.division)
      expect(saved).not.equals(null)
      expect({
        game_minutes: saved!.gameMinutes,
        buffer_minutes: saved!.bufferMinutes,
        regular_games: saved!.regularGames,
        max_games_on_weekdays: saved!.maxGamesOnWeekdays,
        // The stored exhibition count stays as it was: the grid no longer
        // shows or edits it.
        exhibition_games: saved!.exhibitionGames
      }).deep.equals({
        game_minutes: 100,
        buffer_minutes: 5,
        regular_games: 6,
        max_games_on_weekdays: 3,
        exhibition_games: 1
      })
    }
  })
  // After a reload: bare numbers under the new headers, Teams beside Size,
  // and no dialog anywhere.
  await visit(paths.scheduler)
  await pageHolds(web, SELECT_DIVISIONS)
  await labelled(web, `${cell('Game length in minutes')}: 100`)
  await ctx.checkpoint('grid-after-reload', {
    expect: [{ text: 'Game length, in minutes', absent: true }],
    readBack: async () => {
      const grid = await web.page.evaluate(
        (divisionId: string, division: string) => {
          const table = document.querySelector<HTMLElement>(
            '[data-testid="division-schedule-grid"]'
          )!
          const valueOf = (column: string): string =>
            String(
              document.querySelector(
                `[data-testid="grid-cell-${divisionId}-${column}"]`
              )!.textContent
            )
          const box = (label: string): DOMRect =>
            document
              .querySelector(`[aria-label^="${label}"]`)!
              .getBoundingClientRect()
          const textBox = (label: string): DOMRect => {
            const node = document.querySelector(`[aria-label^="${label}"]`)!
            const range = document.createRange()
            range.selectNodeContents(node)
            return range.getBoundingClientRect()
          }
          const teams = document.querySelector(
            `[aria-label^="${division} Teams: "]`
          )!
          return {
            headers: table.innerText,
            values: [
              valueOf('gameMinutes'),
              valueOf('bufferMinutes'),
              valueOf('regularGames'),
              valueOf('maxGamesOnWeekdays')
            ],
            exhibitionCell:
              document.querySelector(
                `[data-testid="grid-cell-${divisionId}-exhibitionGames"]`
              ) != null,
            teams: teams.textContent,
            teamsLabel: teams.getAttribute('aria-label'),
            teamsWidth: box(`${division} Teams: `).width,
            sizeWidth: box(`${division} Size: `).width,
            adjacent:
              Math.abs(
                box(`${division} Size: `).left -
                  box(`${division} Teams: `).right
              ) < 1,
            textGap:
              textBox(`${division} Size: `).left -
              textBox(`${division} Teams: `).right,
            // Every header on one line, as tall as the one-word Teams header.
            headerHeights: [
              'Teams',
              'Game MINS',
              'Between MINS',
              '# Total'
            ].map(title => {
              const node = [...table.querySelectorAll('div')].find(
                item =>
                  item.childElementCount === 0 && item.textContent === title
              )
              return node === undefined
                ? 0
                : node.getBoundingClientRect().height
            }),
            dialog: String(document.body.textContent).includes(
              'Game length, in minutes'
            )
          }
        },
        ids.division,
        regular
      )
      for (const header of ['GAME MINS', 'BETWEEN MINS', '# TOTAL'])
        expect(grid.headers).includes(header)
      for (const header of ['# REGULAR', '# EXHIBITION'])
        expect(grid.headers).not.includes(header)
      expect(grid.values).deep.equals(['100', '5', '6', '3'])
      expect(grid.exhibitionCell).equals(false)
      // Every active team counts, the two flagged exhibition teams included.
      expect(grid.teams).equals('9')
      expect(grid.teamsLabel).equals(`${regular} Teams: 9 teams`)
      expect(grid.adjacent).equals(true)
      // Teams is 4.5 rem, where it was 7; Size is a little wider, for 46/60 MP.
      expect(grid.teamsWidth).equals(72)
      expect(grid.sizeWidth).greaterThan(grid.teamsWidth)
      expect(grid.textGap).lessThan(40)
      expect(new Set(grid.headerHeights).size).equals(1)
      expect(grid.headerHeights[0]).greaterThan(0)
      expect(grid.dialog).equals(false)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('division-grid-after.png'))
  // The longest size, 46/60 MP, keeps the Size cell on one line, as tall as
  // the Teams cell beside it.
  await sqlRows(
    ctx,
    'update division_schedule_settings set field_size = $1 where division_id = $2',
    ['46/60 MP', ids.division]
  )
  await visit(paths.scheduler)
  await labelled(web, `${regular} Size: 46/60 MP`)
  await ctx.checkpoint('longest-size-one-line', {
    readBack: async () => {
      const size = await web.page.evaluate((division: string) => {
        const line = (label: string): { lines: number; width: number } => {
          const node = document.querySelector(`[aria-label="${label}"]`)!
          const range = document.createRange()
          range.selectNodeContents(node)
          const tops = new Set(
            [...range.getClientRects()].map(rect => Math.round(rect.top))
          )
          // Its unwrapped width, measured in the cell's own font.
          const context = document.createElement('canvas').getContext('2d')!
          context.font = getComputedStyle(node.firstElementChild!).font
          return {
            lines: tops.size,
            width: context.measureText(String(node.textContent)).width
          }
        }
        const rect = (label: string): DOMRect =>
          document
            .querySelector(`[aria-label^="${label}"]`)!
            .getBoundingClientRect()
        return {
          ...line(`${division} Size: 46/60 MP`),
          cell: rect(`${division} Size: `).height,
          teams: rect(`${division} Teams: `).height,
          teamsWidth: rect(`${division} Teams: `).width,
          sizeWidth: rect(`${division} Size: `).width
        }
      }, regular)
      expect(size.lines).equals(1)
      expect(size.cell).equals(size.teams)
      // Teams stays 4.5 rem; Size is wider by what 46/60 MP needs.
      expect(size.teamsWidth).equals(72)
      expect(size.sizeWidth).greaterThan(size.width)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('division-grid-after-mp.png'))
}

/** I3a on the iPhone, from the `setup` stage. */
async function phoneCell(ctx: HarnessContext): Promise<void> {
  const { m, ids, names, visit } = await openStageApp(ctx, 'setup')
  const gameMins = `${names.regular} Game length in minutes`
  await visit(stagePaths(ids).scheduler)
  await m.assertVisible({
    text: `(?i)${literal(SELECT_DIVISIONS)}`,
    timeout: 20000
  })
  await revealCell(m, `grid-cell-${ids.division}-gameMinutes`)
  // A tap as the scroll settles can be lost: tap until the cell opens.
  const editor = `grid-cell-input-${ids.division}-gameMinutes`
  for (let attempt = 0; ; attempt++) {
    await m.tapOn({ text: literal(`${gameMins}: 90`), timeout: 15000 })
    await m.waitForAnimationToEnd()
    try {
      await m.assertVisible({ id: editor, timeout: 5000 })
      break
    } catch (error) {
      if (attempt === 2) throw error
    }
  }
  const keyboard = (await nodesOf(m)).find(node => node.type === 'Keyboard')
  expect(keyboard, 'the keyboard').not.equals(undefined)
  // returnKeyType "done": the keyboard's return key reads Done.
  const keys = flatten(keyboard!).map(node => node.text ?? '')
  const returnKey = keys.find(text => /^(done|return)$/i.test(text))
  expect(returnKey, `a return key among ${keys.join(', ')}`).not.equals(
    undefined
  )
  await m.takeScreenshot(ctx.artifact('division-grid-ios-after.png'))
  // The whole number is selected, so typing replaces it rather than adding
  // to it: 90 becomes 100, not 90100.
  await m.inputText({ text: '100' })
  await m.assertVisible({ text: '100', timeout: 20000 })
  await m.pressKey({ key: 'Enter' })
  await ctx.checkpoint(
    'cell-saved',
    {
      expect: [
        { text: literal(`${gameMins}: 100`), timeout: 20000 },
        { text: 'Game length, in minutes', absent: true }
      ],
      readBack: async () => {
        expect((await storedSettings(ctx, ids.division))?.gameMinutes).equals(
          100
        )
      }
    },
    m
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/division-grid',
  title:
    "The Auto-Scheduler row ends a league's Divisions tab, and the division grid's number cells edit in place like a spreadsheet's",
  kind: 'e2e',
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/LeaguePage.tsx',
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/server/routes/schedulingSetup.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'admin', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'edit-in-place': async ctx => {
      if (ctx.surface === 'web-chromium') await webCells(ctx)
      else if (ctx.surface === 'ios-app') await phoneCell(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
