import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { stackSql, update } from '../../../rigs/umpires/seed'
import {
  NARROW,
  openPath,
  signedIn,
  SMALLEST,
  WIDE
} from '../../../rigs/umpires/session'
import { editingState } from '../../../rigs/umpires/setups'
import {
  address,
  attribute,
  contains,
  evaluate,
  present,
  tap,
  until
} from '../../../rigs/umpires/web'

/**
 * The league schedule's filters on the web: optional slots read as numbered
 * Field columns, never "Optional"; days and times summarised on the filter
 * pill (MWFS); the time picker just under the times and inside the window
 * at 390 and 320 points; Clear keeps the sheet open, Cancel keeps the
 * filter applied, and Clear then Apply removes it; a long level name
 * ellipsised on the pill, and still chosen in the sheet.
 */

async function openSchedule(
  ctx: HarnessContext,
  query: (
    world: FixtureManifest,
    levels: { aa: string; aaa: string }
  ) => string,
  text: string,
  longLevel = false
): Promise<{ world: FixtureManifest; web: WebSession }> {
  const world = await ctx.fixture('umpire-league')
  const sql = stackSql(ctx)
  const levels = await editingState(sql, world)
  if (longLevel)
    await update(
      sql,
      'umpire_levels',
      { name: 'Advanced championship certification' },
      { id: levels.aaa }
    )
  const web = await signedIn(ctx, world, 'ada', WIDE)
  await openPath(
    ctx,
    web,
    `/umpires/${world.ids.league}${query(world, levels)}`,
    text
  )
  return { world, web }
}

export default defineHarness({
  id: 'umpires/editing/schedule-filters',
  title:
    'The league schedule filters by day, time and level, and says so on its pill at every width',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireScheduleScreen.tsx',
    'src/app/umpires/shared.tsx',
    'src/server/umpires/schedule.ts'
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'days-and-times': async ctx => {
      const { web } = await openSchedule(ctx, () => '?view=league', 'Field 2')
      expect(
        await evaluate(
          web,
          (css: string) =>
            [...document.querySelectorAll(css)].some(n =>
              String(n.textContent).includes('Optional')
            ),
          '[data-testid^="umpire-game-"]'
        )
      ).equals(false)
      await tap(web, 'Schedule filters')
      for (const day of ['Monday', 'Wednesday', 'Friday', 'Saturday'])
        await tap(web, day)
      await tap(web, 'Start time')
      await tap(web, 'Use time')
      await tap(web, 'End time')
      await tap(web, 'Hour 06')
      await tap(web, 'Use time')
      await tap(web, 'Apply filters')
      await contains(web, 'Filter · MWFS')
      await ctx.checkpoint(
        'filtered',
        { expect: [{ text: '.*Filter · MWFS.*' }] },
        web.m
      )
      for (const size of [NARROW, SMALLEST]) {
        await web.resize(size)
        await tap(web, 'Schedule filters')
        await tap(web, 'Start time')
        const geometry = await evaluate(web, () => {
          const a = document
            .querySelector('[data-testid="umpire-filter-times"]')!
            .getBoundingClientRect()
          const b = document
            .querySelector('[data-testid="umpire-filter-time-picker"]')!
            .getBoundingClientRect()
          return {
            bottom: a.bottom,
            top: b.top,
            right: b.right,
            width: innerWidth
          }
        })
        expect(geometry.top - geometry.bottom).within(0, 24)
        expect(geometry.right).at.most(geometry.width)
        await tap(web, 'Cancel time picker')
        await tap(web, 'Clear filters')
        expect(await present(web, '[aria-label="Start time"]')).equals(true)
        expect(await web.web.url()).contains('days=')
        await tap(web, 'Cancel')
        expect(await web.web.url()).contains('days=')
      }
      await tap(web, 'Schedule filters')
      await tap(web, 'Clear filters')
      await tap(web, 'Apply filters')
      await until(web, () => !location.search.includes('days='))
      await ctx.checkpoint(
        'cleared',
        {
          expect: [{ text: '.*Field 2.*' }],
          readBack: async () => {
            expect((await address(web)).searchParams.has('days')).equals(false)
          }
        },
        web.m
      )
    },

    'long-level-pill': async ctx => {
      const { web } = await openSchedule(
        ctx,
        (world, { aa, aaa }) =>
          `?view=league&days=0,1,2,3,4,5,6&from=09:00&to=18:00&levels=${world.ids.majors},${aa},${aaa}`,
        'Advanced championship certification',
        true
      )
      for (const size of [NARROW, SMALLEST]) {
        await web.resize(size)
        await until(web, (width: number) => innerWidth === width, size.width)
        // The pill is laid out again after the resize: it comes to fit.
        await until(
          web,
          () =>
            document
              .querySelector('[aria-label="Schedule filters"]')!
              .getBoundingClientRect().right <= innerWidth
        ).catch(() => undefined)
        const bounds = await evaluate(
          web,
          (css: string) => {
            const node = document.querySelector(css)!
            const pill = node.getBoundingClientRect()
            const label = node.lastElementChild!
            return {
              left: pill.left,
              right: pill.right,
              viewport: innerWidth,
              overflow: getComputedStyle(label).textOverflow
            }
          },
          '[aria-label="Schedule filters"]'
        )
        expect(bounds.left).at.least(0)
        expect(bounds.right).at.most(bounds.viewport)
        expect(bounds.overflow).equals('ellipsis')
        await tap(web, 'Schedule filters')
        expect(
          await attribute(
            web,
            '[aria-label="Advanced championship certification"]',
            'aria-pressed'
          )
        ).equals('true')
        await tap(web, 'Cancel')
      }
      await ctx.checkpoint(
        'long-level',
        { expect: [{ text: '.*Schedule.*' }] },
        web.m
      )
    }
  }
})
