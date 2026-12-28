import { expect } from 'chai'

import type { CrossGroup } from '../../../../src/common/divisionScheduling'
import { eventually } from '../../../core/readback'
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
import { bodyText } from '../../../rigs/schedule/autoScheduler'
import {
  api,
  labelCss,
  labelled,
  pageHolds,
  sqlRows,
  storedSettings,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  behindLoaded,
  built,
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
import { scrollTo, tapUncovered } from '../../../rigs/schedule/schedulerSteps'

/**
 * Step 6 of the Auto-Scheduler, a run's games and interleague games by
 * division, on the `run-leagues` world.
 *
 * - `numbers-and-button`: three leagues in one group and two divisions of one
 *   league in another; cells typed and left; the button that gives the rest of
 *   a group an equal share, by keyboard and by mouse; step 7, which shows the
 *   numbers; and the table as leagues leave the run.
 * - `messages`: each thing said of a group's numbers, as they change; and a
 *   build that gives what was said.
 */

const LEAGUES = ['westside', 'eastside', 'northside'] as const

type NumberKind = 'games' | 'interleague'
const cellCss = (division: string, kind: NumberKind): string =>
  `[data-testid="interleague-cell-${division}-${kind}"]`
const FOOT = '[data-testid="spreadsheet-foot"]'
const NUMBERS = '[data-testid="interleague-auto-numbers"]'
const AUTO = 'Auto-calculate interleague games, Majors'

/**
 * The cell whose field is open, by its test id, or none. Step 6 names a cell's
 * field `<cell>-input`, and step 7's grid `grid-cell-input-<cell's own>`.
 */
const openCell = async ({ web }: Session): Promise<string | null> =>
  await web.web.evaluate(() => {
    const field = document.activeElement
    if (field === null) return null
    return field.tagName === 'INPUT'
      ? String(field.getAttribute('data-testid'))
          .replace(/-input$/, '')
          .replace(/^grid-cell-input-/, 'grid-cell-')
      : null
  })

/** Opens a cell with a press, its number selected. */
async function opened(s: Session, css: string): Promise<void> {
  await tapUncovered(s.web.m, css)
  await eventually(async () => {
    expect(`[data-testid="${await openCell(s)}"]`).equals(css)
  })
  // The number is selected a tick after the field has the focus.
  await new Promise(resolve => setTimeout(resolve, 60))
}

/** Types a cell's number and leaves it with a key. */
async function typed(
  s: Session,
  css: string,
  text: string,
  key: 'Enter' | 'Tab' = 'Enter'
): Promise<void> {
  await opened(s, css)
  await left(s, css, text, key)
}

/** Types the open cell's number and leaves it with a key. */
async function left(
  s: Session,
  css: string,
  text: string,
  key: 'Enter' | 'Tab' = 'Enter'
): Promise<void> {
  await s.web.m.inputText({ text })
  await s.web.m.pressKey({ key })
  await holds(s, css, text)
}

/** Waits until an element says exactly this. */
async function holds(s: Session, css: string, text: string): Promise<void> {
  await s.web.web.waitFor(
    (cell: string, wanted: string) => {
      const node = document.querySelector(cell)
      return node !== null && node.textContent === wanted
    },
    { timeout: 10_000 },
    css,
    text
  )
}

const gone = async (s: Session, css: string): Promise<void> => {
  await s.web.web.waitFor(
    (wanted: string) => document.querySelector(wanted) === null,
    { timeout: 10_000 },
    css
  )
}

/** Photographs the window from a step's heading down. */
async function shot(s: Session, step: string, file: string): Promise<void> {
  await s.web.m.waitForAnimationToEnd()
  const heading = await s.web.web.evaluate(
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
  await scrollTo(s.web.m, { text: heading }, 'start')
  await s.web.m.takeScreenshot(s.ctx.artifact(file))
}

/** One press on a cell already in sight: a second would hide a lost first. */
const pressedOnce = async ({ web }: Session, css: string): Promise<void> => {
  await web.m.tapOn({ css, retryTapIfNoChange: false })
}

async function numbersAndButton(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const majors = LEAGUES.map(key => divisionOf(world, key, 'Majors'))
  const [west, east, north] = majors
  const westMinors = divisionOf(world, 'westside', 'Minors')
  const eastMinors = divisionOf(world, 'eastside', 'Minors')
  const names = LEAGUES.map(
    key => `${key[0].toUpperCase()}${key.slice(1)} ${world.nonce}`
  )
  const sessions: Session[] = []
  let rookies: string | undefined
  for (const filming of [false, true]) {
    const s = await session(ctx, 'admin', TALL)
    const { web } = s
    rookies ??= (
      await api<{ id: string }>(web, 'POST', '/divisions', {
        kind: 'division',
        name: 'Rookies',
        idempotencyKey: `interleague-games-${world.nonce}`,
        timezone: 'America/Los_Angeles',
        parent: { kind: 'league', id: leagueOf(world, 'westside') },
        seasonId: world.ids.westsideCurrentSeason
      })
    ).id
    const minors: CrossGroup = {
      ...majorsGroup(world, [], 0),
      id: 'grp_minors',
      name: 'Minors',
      tint: '#B91C1C',
      divisionIds: [westMinors, rookies, eastMinors],
      interleagueGames: { [westMinors]: 2, [rookies]: 0, [eastMinors]: 2 }
    }
    // One division of each league: with two of Westside's, the group would
    // stay once the other leagues have left.
    const minorsPair: CrossGroup = {
      ...minors,
      divisionIds: [westMinors, eastMinors],
      interleagueGames: { [westMinors]: 2, [eastMinors]: 2 }
    }
    const start = async (second = minors): Promise<void> => {
      await saveRun(
        s,
        world,
        ['eastside', 'northside'],
        [majorsGroup(world, [...LEAGUES], 2), second]
      )
      for (const division of majors)
        await sqlRows(
          ctx,
          'update division_schedule_settings set regular_games = 8 where division_id = $1',
          [division]
        )
      await visit(s, schedulerPath(world))
      await waitForCss(web, cellCss(north, 'interleague'), {
        timeout: 30_000
      })
      await behindLoaded(s)
    }
    const button = async (): Promise<void> => {
      await scrolledTo(s, cellCss(west, 'interleague'))
      await openedThenLeft(
        s,
        'button',
        async () => {
          await opened(s, cellCss(west, 'interleague'))
        },
        async () => {
          await left(s, cellCss(west, 'interleague'), '3', 'Tab')
          await labelled(web, AUTO)
        }
      )
      // Left, and no other cell opened. Fifteen games over five teams is 3.
      expect(await openCell(s)).equals(null)
      await holds(s, NUMBERS, `${names[1]} Majors 3 · ${names[2]} Majors 3`)
      await motion(
        s,
        'numbers set',
        async () => {
          await tapUncovered(web.m, labelCss(AUTO))
          await gone(s, FOOT)
        },
        [],
        // The card's line opens as the button's row above it closes.
        { opposed: 'early-warnings' }
      )
      for (const division of majors)
        await holds(s, cellCss(division, 'interleague'), '3')
    }
    const leaving = async (): Promise<void> => {
      await scrolledTo(s, labelCss(`Remove ${names[2]}`))
      // Its row goes, and nothing of the other group.
      await motion(s, 'league’s row gone', async () => {
        await tapUncovered(web.m, labelCss(`Remove ${names[2]}`))
        await gone(s, cellCss(north, 'games'))
      })
      await motion(s, 'last groups gone', async () => {
        await tapUncovered(web.m, labelCss(`Remove ${names[1]}`))
        await pageHolds(web, 'Group divisions in step 4.')
        await gone(s, '[data-testid="interleague-table"]')
      })
    }
    await start()
    if (filming) {
      await filmed(s, 'step-6-button.mp4', button)
      await start(minorsPair)
      await filmed(s, 'step-6-groups.mp4', leaving)
      continue
    }
    sessions.push(s)
    // Two divisions of Westside's stand in its row, and Northside has none.
    await labelled(web, `${names[0]} Rookies, teams: 0`)
    await labelled(web, `${names[2]}, Minors: no division`)
    await shot(s, 'Step 6: ', 'step-6.png')
    await button()
    await savedGroups(s, world, ([first]) =>
      Object.values(first.interleagueGames).every(games => games === 3)
    )

    // Any cell that opens takes the button away.
    await typed(s, cellCss(west, 'interleague'), '4')
    await labelled(web, AUTO)
    await typed(s, cellCss(west, 'games'), '9')
    await gone(s, FOOT)
    await eventually(async () => {
      expect((await storedSettings(ctx, west))?.regularGames).equals(9)
    })
    // Its own grid shows both numbers, and changes neither.
    for (const [css, text] of [
      [`[data-testid="grid-cell-${west}-regularGames"]`, '9'],
      [`[data-testid="grid-interleague-${west}"]`, '4']
    ])
      await holds(s, css, text)
    expect(
      await web.web.evaluate(
        (css: string) =>
          document.querySelector(css)!.getAttribute('aria-disabled'),
        `[data-testid="grid-cell-${west}-regularGames"]`
      )
    ).equals('true')

    // By mouse, from a cell to another of the table: one press opens it, and
    // the button's row is never drawn.
    await opened(s, cellCss(west, 'interleague'))
    await web.m.inputText({ text: '5' })
    await web.web.evaluate(selector => {
      const seen = { rows: 0 }
      ;(window as unknown as { feet: typeof seen }).feet = seen
      const look = (): void => {
        if (document.querySelector(selector) !== null) seen.rows++
        requestAnimationFrame(look)
      }
      look()
    }, FOOT)
    await pressedOnce(s, cellCss(east, 'interleague'))
    await eventually(async () => {
      expect(await openCell(s)).equals(`interleague-cell-${east}-interleague`)
    })
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(
      await web.web.evaluate(
        () => (window as unknown as { feet: { rows: number } }).feet.rows
      ),
      'frames with the button’s row'
    ).equals(0)
    await web.m.pressKey({ key: 'Escape' })

    // To a cell of step 7: it opens at that press, and the button comes after.
    // Its column is past the grid's right edge until the grid is scrolled.
    const days = `[data-testid="grid-cell-${west}-maxGamesOnWeekdays"]`
    await scrolledTo(s, days)
    await opened(s, cellCss(west, 'interleague'))
    await web.m.inputText({ text: '6' })
    // The button's row, above it, moves it until that has closed.
    await gone(s, FOOT)
    await pressedOnce(s, days)
    await eventually(async () => {
      expect(await openCell(s)).equals(`grid-cell-${west}-maxGamesOnWeekdays`)
    })
    await labelled(web, AUTO)
    await web.m.pressKey({ key: 'Escape' })

    // Loaded again, all of it is there.
    await savedGroups(s, world, ([first]) => first.interleagueGames[west] === 6)
    await visit(s, schedulerPath(world))
    await holds(s, cellCss(west, 'interleague'), '6')
    await holds(s, cellCss(west, 'games'), '9')
    await gone(s, FOOT)
    await start(minorsPair)
    await leaving()
  }
  for (const s of sessions) motionClean(s)
}

async function messages(ctx: HarnessContext): Promise<void> {
  const world: World = await ctx.fixture(WORLD)
  const [west, east, north] = LEAGUES.map(key =>
    divisionOf(world, key, 'Majors')
  )
  const minors = divisionOf(world, 'westside', 'Minors')
  // Nine teams in Westside's Majors, and five in each of the others'.
  await sqlRows(
    ctx,
    'update division_teams set division_id = $1 where division_id = $2 and team_id in (select team_id from division_teams where division_id = $2 order by team_id limit 4)',
    [west, minors]
  )
  const [westName, eastName] = ['Westside', 'Eastside'].map(
    league => `${league} ${world.nonce} Majors`
  )
  const SHORT = `${westName} asks for 45 interleague games, but ${eastName} has only 25 to give. Its teams would average about 3. Set ${westName} to 3, or raise ${eastName} to 9.`
  const NOTE = `${westName}: 2 of its 9 teams will play 2 interleague games instead of 3.`
  const MOST = `${westName}: 6 of its 9 teams will play 3 interleague games instead of 4.`
  const ONE = `${westName}: 1 of its 9 teams will play 3 interleague games instead of 4.`
  const THREE = `${westName} asks for 36 interleague games, but the other divisions have only 25 to give. Its teams would average about 3. Set ${westName} to 3, or raise the others.`
  const OVER = `${westName}: 5 interleague games are more than its 4 games. Raise its # Games, or lower its # Interleague.`
  const WARNINGS = '[data-testid="interleague-warnings"]'
  const NOTES = '[data-testid="interleague-notes"]'
  const interleague = cellCss(west, 'interleague')
  const sessions: Session[] = []
  for (const filming of [false, true]) {
    const s = await session(ctx, 'admin', TALL)
    const { web } = s
    /** Opens the page with a number for each league, in order. */
    const start = async (games: number[]): Promise<void> => {
      const keys = LEAGUES.slice(0, games.length)
      await saveRun(s, world, keys.slice(1), [majorsGroup(world, keys, games)])
      for (const division of [west, east, north])
        await sqlRows(
          ctx,
          'update division_schedule_settings set regular_games = 10 where division_id = $1',
          [division]
        )
      await visit(s, schedulerPath(world))
      await waitForCss(web, interleague, { timeout: 30_000 })
      await behindLoaded(s)
      await scrolledTo(s, interleague)
    }
    // Each of the changes types one number, in a cell whose opening takes the
    // button away.
    const change = async (
      label: string,
      css: string,
      text: string,
      said: () => Promise<void>
    ): Promise<void> => {
      await openedThenLeft(
        s,
        label,
        async () => {
          await opened(s, css)
        },
        async () => {
          await left(s, css, text)
          await said()
        }
      )
    }
    const changes = async (): Promise<void> => {
      // 36 against 20 and 15, then 15 and 15, then 15 and 10.
      await change(
        'note comes',
        cellCss(north, 'interleague'),
        '3',
        async () => {
          await holds(s, NOTES, ONE)
        }
      )
      await change(
        'note becomes the card',
        cellCss(east, 'interleague'),
        '3',
        async () => {
          await holds(s, WARNINGS, MOST)
          await gone(s, NOTES)
        }
      )
      await change(
        'card’s words change',
        cellCss(north, 'interleague'),
        '2',
        async () => {
          await holds(s, WARNINGS, THREE)
        }
      )
      // 9 against 25, of which 15 can meet the other 10.
      await change('card goes', interleague, '1', async () => {
        await gone(s, WARNINGS)
      })
    }
    if (filming) {
      await start([4, 4, 4])
      await filmed(s, 'balance-message.mp4', changes)
      continue
    }
    sessions.push(s)
    await start([0, 5])
    await holds(
      s,
      WARNINGS,
      `${eastName} asks for 25 interleague games, but ${westName} has none yet. Give it interleague games too.`
    )
    await start([4, 4, 4])
    await gone(s, WARNINGS)
    await gone(s, NOTES)
    await changes()
    for (const [games, box, words, file] of [
      [[3, 5], NOTES, NOTE, 'note'],
      [[4, 6], WARNINGS, MOST, 'more-than-half'],
      [[5, 5], WARNINGS, SHORT, 'warning']
    ] as const) {
      await start([...games])
      await holds(s, box, words)
      await shot(s, 'Step 6: ', `balance-message-${file}-after.png`)
    }

    // More interleague games than games: nothing is built, and why is said.
    await typed(s, cellCss(west, 'games'), '4')
    await holds(s, WARNINGS, OVER)
    await shot(s, 'Step 6: ', 'balance-message-over-games-after.png')
    await tapText(web, 'Build schedule')
    await web.web.waitFor(
      (words: string) =>
        String(document.body.textContent).split(words).length === 3,
      { timeout: 10_000 },
      OVER
    )
    expect(
      await web.web.evaluate(
        () =>
          document.querySelector('[data-testid="schedule-build-modal"]') ===
          null
      )
    ).equals(true)

    // 45 against 25 is built, and gives what was said.
    await start([5, 5])
    await holds(s, WARNINGS, SHORT)
    expect(await bodyText(web)).not.includes('instead of')
    const { options } = await built(s)
    expect(options.length).greaterThan(0)
    for (const { games, fairness } of options) {
      const crossed = fairness
        .filter(row => (row.interleague ?? 0) > 0)
        .map(row => row.interleague!)
      expect(crossed.reduce((sum, count) => sum + count, 0)).equals(50)
      expect(
        games.filter(game => [west, east].includes(game.divisionId)).length,
        'the Majors’ games: 25 across, and each league’s own five a team'
      ).lessThanOrEqual(25 + Math.floor((9 * 5) / 2) + Math.floor((5 * 5) / 2))
    }
  }
  for (const s of sessions) motionClean(s)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/interleague-games',
  title:
    'Each division’s games and interleague games are set in step 6, with an equal share for its group at a press, and what doesn’t work out is said',
  kind: 'e2e',
  covers: [
    'src/app/screens/InterleagueGamesTable.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/components/SpreadsheetTable.tsx',
    'src/app/components/WarningLines.tsx',
    'src/common/autoScheduler/groups.ts'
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
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'numbers-and-button': numbersAndButton, messages }
})
