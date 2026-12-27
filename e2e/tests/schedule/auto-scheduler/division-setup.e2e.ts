import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  at,
  atRest,
  byLabel,
  chooseRange,
  datesRow,
  disabled,
  DIVISION_A_WINDOWS,
  DIVISION_ENDS_ON,
  element,
  gone,
  pageApiOk,
  readerOf,
  scrollTo,
  setDay,
  setNumber,
  shown,
  signedIn,
  sqlOf,
  tapLabel,
  tapText,
  tapUncovered,
  visit,
  WORLD,
  worldNames
} from '../../../rigs/schedule/schedulerSteps'

/**
 * The league admin sets a division up for the Auto-Scheduler: two divisions
 * chosen and their numbers set in the grid (# Total, no exhibition games),
 * a second window period from June 1 on the division's own screen, and
 * Field 1 chosen; the early warnings change live as the numbers do, and
 * Build schedule waits until the division with no field of its size is
 * removed. Two of its teams, flagged exhibition teams through the division,
 * still count among its teams and list under its Exhibition Teams.
 */

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']

/** Turns a window's day off with its day button, if it is on. */
async function dayOff(
  m: Parameters<typeof tapUncovered>[0],
  page: Parameters<typeof element>[0],
  window: string,
  day: string
): Promise<void> {
  const button = byLabel(`${window}: ${day}`)
  await element(page, button)
  await atRest(page, button)
  if (
    (await page.evaluate(
      `document.querySelector(${scriptLiteral(`${button}[aria-checked="true"]`)}) !== null`
    )) === true
  )
    await tapUncovered(m, button)
  await element(page, `${button}[aria-checked="false"]`)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/division-setup',
  title:
    'A league admin sets divisions up in the Auto-Scheduler’s grid and division screen, and the early warnings follow',
  kind: 'e2e',
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/DivisionParticipations.tsx',
    'src/common/schedulingChecks.ts',
    'src/common/divisionScheduling.ts',
    'src/common/windowPeriods.ts',
    'src/server/routes/schedulingSetup.ts'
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy E6.
    'grid-and-windows': async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const { ids } = world
      const sql = sqlOf(ctx)
      const regular = named.regular
      const playoffs = named.playoffs
      const scheduler = `/groups/league/${ids.gamesLeague}/scheduler`
      const admin = await signedIn(ctx, 'gamesAdmin')
      const { m } = admin
      const page = readerOf(admin)
      await visit(ctx, admin, scheduler)
      await shown(page, 'Step 6: Select division schedule constraints')
      await tapLabel(m, `Auto-schedule ${regular}`)
      await shown(page, 'Step 6: Select division schedule constraints')
      await tapLabel(m, `Auto-schedule ${playoffs}`)
      await tapLabel(m, `${playoffs} Size: 46/60`)
      await tapLabel(m, '55/80')
      await tapLabel(m, `${playoffs} Size: 55/80`)
      await tapText(m, 'Cancel')
      await tapLabel(m, `${regular} Size: 46/60`)
      await tapLabel(m, '50/70')
      await setNumber(m, page, `${regular} Game length in minutes: 120`, '90')
      await setNumber(
        m,
        page,
        `${regular} Time between games in minutes: 15`,
        '10'
      )
      await setNumber(m, page, `${regular} Total games: 0`, '3')
      await tapLabel(m, `${regular} Doubleheaders: Only if necessary`)
      await tapLabel(m, 'Only if necessary')
      // The division's detail: its fields and windows, and no exhibition
      // teams, whose flag is the division admins' own.
      await tapLabel(m, `${regular}: Set constraints`)
      await at(page, /\/scheduler\/divisions\//)
      await shown(page, 'Step 3: Select fields to use')
      await gone(page, 'exhibition')
      await tapLabel(m, `${named.park}/Field 1`)
      await shown(page, 'Fields saved.')
      for (const name of ['Otters', 'Herons'])
        await pageApiOk(
          m,
          'PUT',
          `/divisions/${ids.gamesDivision}/memberships/${ids[`gamesTeam${name}`]}`,
          { exhibition: true }
        )
      await tapText(m, 'Add date window')
      await chooseRange(m, page, '2027-03-01', '2027-07-31')
      const march = 'Windows from Monday, March 1, 2027'
      await shown(page, 'Mar 1 – Jul 31')
      // A window starts with every day on, all day.
      await dayOff(m, page, march, 'Sunday')
      for (const day of WEEKDAYS)
        await setDay(m, page, march, day, '17:30', '21:00')
      await setDay(m, page, march, 'Saturday', '08:00', '18:00')
      // March's window ends first: a window may not overlap another.
      await tapUncovered(m, datesRow(march))
      await chooseRange(m, page, '2027-03-01', '2027-05-31')
      await shown(page, 'Mar 1 – May 31')
      await tapText(m, 'Add date window')
      await chooseRange(m, page, '2027-06-01', '2027-07-31')
      const june = 'Windows from Tuesday, June 1, 2027'
      await ctx.checkpoint(
        'june-follows-march',
        {
          readBack: async () => {
            await shown(page, 'Mar 1 – May 31')
            await shown(page, 'Jun 1 – Jul 31')
          }
        },
        m
      )
      await dayOff(m, page, june, 'Sunday')
      for (const day of WEEKDAYS)
        await setDay(m, page, june, day, '18:00', '21:00')
      await setDay(m, page, june, 'Saturday', '08:00', '18:00')
      // DIVISION_A_WINDOWS as the division page saves them, each with its end.
      const windows = [
        { ...DIVISION_A_WINDOWS[0], until: '2027-05-31' },
        { ...DIVISION_A_WINDOWS[1], until: DIVISION_ENDS_ON }
      ]
      await ctx.checkpoint(
        'settings-saved',
        {
          readBack: async () => {
            // The last day's save may still be on its way.
            let saved: Record<string, unknown> = {}
            await eventually(async () => {
              const { rows } = await sql(
                'select * from division_schedule_settings where division_id = $1',
                [ids.gamesDivision]
              )
              saved = rows[0] ?? {}
              expect(saved.windows).deep.equals(windows)
            }, 10_000)
            expect(saved).include({
              field_size: '50/70',
              game_minutes: 90,
              buffer_minutes: 10,
              regular_games: 3,
              // The grid no longer sets exhibition games: the default stays.
              exhibition_games: 0,
              doubleheaders: 'ifNecessary'
            })
          }
        },
        m
      )
      // Back to the grid: the warnings, live.
      await visit(ctx, admin, scheduler)
      await ctx.checkpoint(
        'early-warnings',
        {
          readBack: async () => {
            await shown(page, 'Early warnings')
            // Every active team counts, the two flagged teams included, and
            // no exhibition warning is given.
            await shown(
              page,
              '9 teams × 3 games is 27 team games, an odd number'
            )
            await gone(page, 'exhibition games')
            await shown(
              page,
              `Must fix: ${playoffs} has no chosen field that sets up as 55/80.`
            )
            expect(await disabled(page, 'Build schedule')).equals(true)
          }
        },
        m
      )
      await setNumber(m, page, `${regular} Total games: 3`, '4')
      await ctx.checkpoint(
        'odd-total-clears',
        {
          readBack: async () => {
            await gone(page, 'an odd number')
            expect(await disabled(page, 'Build schedule')).equals(true)
          }
        },
        m
      )
      // Back to the grid's first columns, which the cell taps scrolled past.
      await m.evalBrowserScript({
        script: `
          const grid = document.querySelector('[data-testid="division-schedule-grid"]')
          if (grid !== null)
            for (const node of [grid, ...grid.querySelectorAll('div')]) node.scrollLeft = 0
          return true`
      })
      await scrollTo(
        m,
        { text: 'Step 6: Select division schedule constraints' },
        'start'
      )
      await m.takeScreenshot(ctx.artifact('scheduler-grid.png'))
      await tapLabel(m, `Auto-schedule ${playoffs}`)
      await ctx.checkpoint(
        'build-enabled',
        {
          readBack: async () => {
            await gone(page, `${playoffs} has no chosen field`)
            expect(await disabled(page, 'Build schedule')).equals(false)
            const { rows } = await sql(
              'select division_ids, field_ids from league_schedule_setups where league_id = $1',
              [ids.gamesLeague]
            )
            expect(rows[0]).deep.equals({
              division_ids: [ids.gamesDivision],
              field_ids: []
            })
          }
        },
        m
      )
      // The division's Teams tab lists the flagged teams as exhibition teams.
      await visit(ctx, admin, `/groups/division/${ids.gamesDivision}?tab=teams`)
      await ctx.checkpoint(
        'exhibition-teams',
        {
          readBack: async () => {
            await shown(page, 'EXHIBITION TEAMS')
            const heading = String(
              await page.evaluate(`(() => {
                const text = String(document.body.textContent)
                return text.slice(text.indexOf('EXHIBITION TEAMS'))
              })()`)
            )
            for (const name of ['Otters', 'Herons'])
              expect(heading).includes(named.team(name))
          }
        },
        m
      )
      await scrollTo(m, { text: 'EXHIBITION TEAMS' }, 'start')
      await m.takeScreenshot(ctx.artifact('division-teams-after.png'))
    }
  }
})
