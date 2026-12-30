import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import type { MotionReport, MotionSamples } from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  filmed,
  motion,
  motionClean,
  openedThenLeft,
  type Session,
  session
} from '../../../rigs/motionSession'
import {
  api,
  apiCall,
  labelCss,
  labelled,
  pageHolds,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  divisionOf,
  leagueOf,
  majorsGroup,
  savedGroups,
  saveRun,
  schedulerPath,
  scrolledTo,
  TALL,
  visit,
  WORLD,
  type World
} from '../../../rigs/schedule/runWorld'
import {
  at,
  readerOf,
  scrollTo,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

/**
 * The division groups of a run of Westside, Eastside and Northside, on the
 * `run-leagues` world.
 *
 * - `group-and-ungroup`: Group divisions' grid: divisions selected, grouped,
 *   added to their group and taken out of it, and the group renamed.
 * - `tables`: the group table, what step 6 says of a group's numbers, each
 *   league's own division grid with its grouped divisions greyed, and a build
 *   refused for a division with more interleague games than games.
 */

const SIZE = { width: 1280, height: 900 }
const LEAGUES = ['westside', 'eastside', 'northside'] as const

/** A third division in each league's season, so a group leaves two. */
async function thirdDivisions(
  s: Session,
  world: World
): Promise<Record<string, string>> {
  const made: Record<string, string> = {}
  for (const key of LEAGUES)
    made[key] = (
      await api<{ id: string }>(s.web, 'POST', '/divisions', {
        kind: 'division',
        name: 'Rookies',
        idempotencyKey: `division-groups-${key}-${world.nonce}`,
        timezone: 'America/Los_Angeles',
        parent: { kind: 'league', id: leagueOf(world, key) },
        seasonId: world.ids[`${key}CurrentSeason`]
      })
    ).id
  return made
}

const cellCss = (id: string): string => `[data-testid="group-division-${id}"]`

/** Where a division stands: its row's top, and whether it is in a group. */
async function placeOf(
  s: Session,
  id: string
): Promise<{ top: number; label: string; selected: boolean }> {
  return await s.web.web.evaluate((css: string) => {
    const cell = document.querySelector(css)!
    return {
      top: Math.round(cell.getBoundingClientRect().top),
      label: String(cell.getAttribute('aria-label')),
      selected: cell.getAttribute('aria-selected') === 'true'
    }
  }, cellCss(id))
}

/** The names' and each league's rows' tops and heights, which are one grid. */
async function rowsOf(s: Session): Promise<number[][]> {
  return await s.web.web.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid^="group-column-"]')).map(
      column =>
        Array.from(column.children)
          .slice(1)
          .map(row => Math.round(row.getBoundingClientRect().height))
    )
  )
}

async function buttonShown(s: Session, words: string): Promise<void> {
  await s.web.web.waitFor(
    (wanted: string) =>
      Array.from(document.querySelectorAll('[role="button"]')).some(
        node =>
          node.textContent === wanted &&
          node.closest('[aria-hidden="true"]') === null
      ),
    { timeout: 5000 },
    words
  )
}

async function tapCells(s: Session, ...ids: string[]): Promise<void> {
  for (const id of ids) await tapUncovered(s.web.m, cellCss(id))
}

/** A button by its words, or whatever has them as its name. */
async function pressed(s: Session, label: string): Promise<void> {
  await (label.startsWith('Division group name')
    ? tapUncovered(s.web.m, labelCss(label))
    : tapText(s.web, label))
}

/** How strongly each view named `name` was drawn at most in a motion check. */
function strongest(report: MotionReport, name: string): number[] {
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  return Object.entries(samples.tracks)
    .filter(([, { label }]) => label === name)
    .map(([id]) =>
      Math.max(
        ...samples.frames.flatMap(({ boxes }) =>
          boxes?.[id] === undefined ? [] : [boxes[id][4]]
        )
      )
    )
}

async function groupAndUngroup(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const [west, east, north] = LEAGUES.map(key =>
    divisionOf(world, key, 'Majors')
  )
  const minors = divisionOf(world, 'westside', 'Minors')
  const sessions: Session[] = []
  for (const reduced of [false, true]) {
    const s = await session(ctx, 'admin', SIZE, reduced)
    const { web } = s
    if (!reduced) await thirdDivisions(s, world)
    const changes = async (): Promise<void> => {
      await saveRun(s, world, ['eastside', 'northside'])
      await visit(s, schedulerPath(world))
      await pageHolds(web, 'Step 4: Group divisions for cross-scheduling')
      await labelled(web, 'Group divisions, No groups')
      await tapUncovered(web.m, labelCss('Group divisions, No groups'))
      await at(readerOf(web), /\/scheduler\/groups$/)
      for (const id of [west, east, north])
        await waitForCss(web, cellCss(id), { timeout: 20_000 })
      await waitForCss(web, `[aria-label="Westside ${world.nonce}"]`, {
        timeout: 10_000
      })
      const heads = await web.web.evaluate(() =>
        Array.from(
          document.querySelectorAll('[data-testid^="group-column-"]')
        ).map(column =>
          String(column.firstElementChild!.getAttribute('aria-label'))
        )
      )
      expect(heads).deep.equals(
        ['Westside', 'Eastside', 'Northside'].map(
          name => `${name} ${world.nonce}`
        )
      )
      // The spinner's room is still easing away under the columns' heads.
      await web.m.waitForAnimationToEnd()
      const start = await placeOf(s, minors)
      await motion(s, 'division selected', async () => {
        await tapCells(s, west)
      })
      expect((await placeOf(s, west)).selected).equals(true)
      await motion(s, 'second division selected', async () => {
        await tapCells(s, east)
        await buttonShown(s, 'Group Divisions')
      })
      const grouped = await motion(s, 'divisions grouped', async () => {
        await pressed(s, 'Group Divisions')
        await web.web.waitFor(
          (css: string) =>
            String(
              document.querySelector(css)!.getAttribute('aria-label')
            ).endsWith(', in Group 1'),
          { timeout: 5000 },
          cellCss(east)
        )
      })
      // The Auto-Scheduler's page, covered by this one, gets its table of
      // groups meanwhile: nothing covered is drawn, or takes the Tab key.
      if (grouped !== undefined)
        expect(
          strongest(grouped, 'group-schedule-table'),
          'how strongly the covered page’s table was drawn'
        ).deep.equals([0])
      await labelled(web, 'Division group name: Group 1')
      expect((await placeOf(s, west)).top).equals((await placeOf(s, east)).top)
      // Northside joins it through a cell of its own.
      await motion(s, 'league added to the group', async () => {
        await tapCells(s, west, north)
        await pressed(s, 'Group Divisions')
        await labelled(web, 'Majors, in Group 1')
      })
      const [group] = await savedGroups(
        s,
        world,
        ([found]) => found?.divisionIds.length === 3
      )
      expect(group.divisionIds).deep.equals([west, east, north])
      expect(group).deep.include({
        interleagueGames: { [west]: 0, [east]: 0, [north]: 0 },
        exhibition: false
      })
      // A second of Westside's: the name's box takes two rows, and every
      // league's other divisions go down one.
      const others = await placeOf(s, divisionOf(world, 'eastside', 'Minors'))
      await motion(s, 'second row of a league', async () => {
        await tapCells(s, west, minors)
        await pressed(s, 'Group Divisions')
        await labelled(web, 'Minors, in Group 1')
      })
      expect(
        (await placeOf(s, divisionOf(world, 'eastside', 'Minors'))).top -
          others.top
      ).equals(56)
      if (s.filming !== true)
        for (const column of await rowsOf(s))
          expect(column).deep.equals([56, 56, 56, 56])
      await motion(s, 'group renamed', async () => {
        await pressed(s, 'Division group name: Group 1')
        await web.web.waitFor(
          () => {
            const field = document.activeElement
            return (
              field instanceof HTMLInputElement &&
              field.value === 'Group 1' &&
              field.selectionStart === 0 &&
              field.selectionEnd === field.value.length
            )
          },
          { timeout: 5000 }
        )
        await web.m.inputText({ text: 'Majors' })
        await web.m.pressKey({ key: 'ENTER' })
        await labelled(web, 'Division group name: Majors')
      })
      if (!reduced && s.filming !== true) {
        await web.m.waitForAnimationToEnd()
        await web.m.takeScreenshot(ctx.artifact('division-groups.png'))
      }
      await motion(s, 'row of the group given back', async () => {
        await tapCells(s, minors)
        await pressed(s, 'Ungroup')
        await labelled(web, 'Minors, in Majors', false)
      })
      expect((await placeOf(s, minors)).top).equals(start.top)
      await motion(s, 'league taken out of the group', async () => {
        await tapCells(s, north)
        await pressed(s, 'Ungroup')
      })
      expect((await placeOf(s, north)).label).equals('Majors')
      await motion(s, 'group dissolved', async () => {
        await tapCells(s, east)
        await pressed(s, 'Ungroup')
        await labelled(web, 'Division group name: Majors', false)
      })
      expect((await placeOf(s, west)).label).equals('Majors')
      await savedGroups(s, world, groups => groups.length === 0)
      // What the group played at stays with each division.
      for (const id of [west, east, north, minors])
        expect(
          (
            await api<{ settings: Record<string, unknown> }>(
              web,
              'GET',
              `/divisions/${encodeURIComponent(id)}/schedule-settings`
            )
          ).settings
        ).deep.include({
          fieldSize: '46/60',
          gameMinutes: 120,
          bufferMinutes: 15,
          regularGames: 8
        })
    }
    if (!reduced) await filmed(s, 'group-divisions.mp4', changes)
    await changes()
    sessions.push(s)
  }
  for (const s of sessions) motionClean(s)
}

/** Opens a table's cell. */
async function openCell(s: Session, css: string): Promise<void> {
  await tapUncovered(s.web.m, css)
  await s.web.web.waitFor(
    () =>
      document.activeElement !== null &&
      document.activeElement.tagName === 'INPUT',
    { timeout: 5000 }
  )
  // The number is selected a tick after the field has the focus.
  await new Promise(resolve => setTimeout(resolve, 60))
}

/** Types the open cell's number and leaves it. */
async function leaveCell(s: Session, text: string): Promise<void> {
  await s.web.m.inputText({ text })
  await s.web.m.pressKey({ key: 'ENTER' })
}

/** Types a table's cell and saves it with Enter. */
async function typeCell(s: Session, css: string, text: string): Promise<void> {
  await openCell(s, css)
  await leaveCell(s, text)
}

async function tables(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const [west] = LEAGUES.map(key => divisionOf(world, key, 'Majors'))
  const westMinors = divisionOf(world, 'westside', 'Minors')
  const interleague = `[data-testid="interleague-cell-${west}-interleague"]`
  const games = `[data-testid="interleague-cell-${west}-games"]`
  const fixed = `[data-testid="grid-cell-${west}-regularGames"]`
  const SHORT = `Westside ${world.nonce} Majors: 1 of its 5 teams will play 2 interleague games instead of 3.`
  const sessions: Session[] = []
  for (const reduced of [false, true]) {
    const group = majorsGroup(world, [...LEAGUES], 2)
    const changes = async (s: Session): Promise<void> => {
      const { web } = s
      await saveRun(s, world, ['eastside', 'northside'], [group])
      await api(
        web,
        'PUT',
        `/leagues/${encodeURIComponent(leagueOf(world, 'westside'))}/schedule-setup`,
        {
          divisionIds: [west, westMinors],
          fieldIds: [world.ids.westsideField1, world.ids.westsideField2],
          addedFieldIds: [],
          removedFieldIds: [],
          seasonId: world.ids.westsideCurrentSeason
        }
      )
      await visit(s, schedulerPath(world))
      await waitForCss(web, interleague, { timeout: 20_000 })
      for (const key of LEAGUES)
        await labelled(
          web,
          `${key[0].toUpperCase()}${key.slice(1)} ${world.nonce} divisions`
        )
      const heads = await web.web.evaluate(() =>
        String(
          document.querySelector('[data-testid="group-schedule-table"]')!
            .textContent
        )
      )
      for (const head of [
        'Field size',
        'Game minutes',
        'Between-game mins',
        'Make interleague exhibition'
      ])
        expect(heads).includes(head)
      expect(heads).not.includes('interleague games')
      // Five teams of 3 and ten of 2 is odd: one of the largest's is short.
      await scrolledTo(s, interleague)
      await openedThenLeft(
        s,
        'note of a game less',
        async () => {
          await openCell(s, interleague)
        },
        async () => {
          await leaveCell(s, '3')
          await pageHolds(web, SHORT)
        },
        [],
        // The step's own rows, which push what is under them.
        { pushedBy: ['interleague-table', 'interleague-notes'] }
      )
      expect(
        await web.web.evaluate(
          (css: string) => String(document.querySelector(css)!.textContent),
          `[data-testid="grid-interleague-${west}"]`
        )
      ).equals('3')
      const greyed = await web.web.evaluate(
        (id: string) =>
          [
            'Size',
            'Game length in minutes',
            'Time between games in minutes',
            'Games'
          ]
            .map(name =>
              Array.from(document.querySelectorAll('[aria-label]')).filter(
                node =>
                  String(node.getAttribute('aria-label')).startsWith(
                    `Majors ${name}: `
                  )
              )
            )
            .map(cells => [
              cells.length,
              cells.every(cell => cell.getAttribute('aria-disabled') === 'true')
            ])
            .concat([[id.length > 0 ? 1 : 0, true]]),
        west
      )
      expect(greyed.slice(0, 4)).deep.equals([
        [3, true],
        [3, true],
        [3, true],
        [3, true]
      ])
      if (!reduced && s.filming !== true) {
        await web.m.waitForAnimationToEnd()
        for (const [step, file] of [
          ['Step 5: ', 'group-table-after.png'],
          ['Step 7: ', 'division-grid-after.png']
        ]) {
          const heading = await web.web.evaluate(
            (words: string) =>
              String(
                Array.from(document.querySelectorAll('*')).find(
                  node =>
                    node.children.length === 0 &&
                    String(node.textContent).startsWith(words)
                )!.textContent
              ),
            step
          )
          await scrollTo(web.m, { text: heading }, 'start')
          await web.m.takeScreenshot(ctx.artifact(file))
        }
        // The box the next change taps.
        await scrollTo(web.m, { css: labelCss('Auto-schedule Minors') })
      }
      const days = labelCss('Minors Preferred days: Weekend')
      await motion(s, 'grid box ticked', async () => {
        // The first is Westside's own.
        await tapUncovered(web.m, labelCss('Auto-schedule Minors'))
        await new Promise(resolve => setTimeout(resolve, 400))
      })
      await scrolledTo(s, days)
      // The thumb travels and its labels fade; its name changes with the tap.
      await motion(
        s,
        'preferred days',
        async () => {
          await tapUncovered(web.m, days)
          await labelled(web, 'Minors Preferred days: Weekday')
        },
        [/^Minors Preferred days: /]
      )
      // More interleague games than games in all: named, and not built.
      await scrolledTo(s, games)
      await typeCell(s, games, '2')
      await web.web.waitFor(
        (css: string) => {
          const cell = document.querySelector(css)
          return cell !== null && cell.textContent === '2'
        },
        { timeout: 10_000 },
        fixed
      )
      const over = `Westside ${world.nonce} Majors: 3 interleague games are more than its 2 games. Raise its # Games, or lower its # Interleague.`
      await pageHolds(web, over)
      await pressed(s, 'Build schedule')
      // The notice says the same words over the step's own.
      await web.web.waitFor(
        (words: string) =>
          String(document.body.textContent).split(words).length === 3,
        { timeout: 10_000 },
        over
      )
      expect(
        await web.web.evaluate(
          () =>
            document.querySelector('[data-testid="schedule-build-modal"]') ===
            null
        )
      ).equals(true)
      await scrolledTo(s, games)
      await typeCell(s, games, '8')
      await pageHolds(web, SHORT)
      // Even again, the note goes.
      await scrolledTo(s, interleague)
      await openedThenLeft(
        s,
        'note gone',
        async () => {
          await openCell(s, interleague)
        },
        async () => {
          await leaveCell(s, '2')
          await web.web.waitFor(
            (words: string) => !String(document.body.innerText).includes(words),
            { timeout: 5000 },
            SHORT
          )
        }
      )
      // Ungrouped from its own screen, its cells are its own on the way back.
      await api(
        web,
        'PUT',
        `/divisions/${encodeURIComponent(westMinors)}/schedule-settings`,
        {
          ...(
            await api<{ settings: Record<string, unknown> }>(
              web,
              'GET',
              `/divisions/${encodeURIComponent(westMinors)}/schedule-settings`
            )
          ).settings,
          preferGameOn: 'weekend'
        }
      )
    }
    if (!reduced) {
      const film = await session(ctx, 'admin', SIZE)
      await filmed(film, 'group-tables.mp4', async () => {
        await changes(film)
      })
    }
    const s = await session(ctx, 'admin', TALL, reduced)
    const { web } = s
    await changes(s)
    // The server refuses it too, whoever sends it.
    const refused = await apiCall(
      web,
      'POST',
      `/leagues/${encodeURIComponent(leagueOf(world, 'westside'))}/schedule-previews/preparations`,
      {
        supportsRunInput: true,
        mode: 'full',
        existing: 'workAround',
        run: {
          leagues: LEAGUES.slice(0, 2).map(key => ({
            leagueId: leagueOf(world, key),
            seasonId: world.ids[`${key}CurrentSeason`],
            divisionIds: [divisionOf(world, key, 'Majors')]
          })),
          groups: [majorsGroup(world, ['westside', 'eastside'], 9)],
          countInBoth: true
        }
      }
    )
    expect(refused.status, JSON.stringify(refused.body)).equals(400)
    sessions.push(s)
  }
  for (const s of sessions) motionClean(s)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/division-groups',
  title:
    'Divisions of several leagues are grouped on one grid, their group’s numbers set in its table, and shown greyed in each league’s own grid',
  kind: 'e2e',
  covers: [
    'src/app/scheduling/schedulerRun.ts',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/GroupDivisionsScreen.tsx',
    'src/app/screens/GroupScheduleTable.tsx',
    'src/app/components/SpreadsheetTable.tsx',
    'src/app/components/coveredPage.ts',
    'src/app/components/VerticalToggle.tsx',
    'src/app/components/WarningLines.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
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
  faults: [],
  manual: false,
  scenarios: { 'group-and-ungroup': groupAndUngroup, tables }
})
