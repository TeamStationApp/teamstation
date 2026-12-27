import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { wallInstant } from '../../../../src/common/fieldAvailability'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import { gameWeekPart } from '../../../../src/common/gameWeekPart'
import { defineHarness } from '../../../core/spec'
import {
  byLabel,
  cssString,
  DIVISION_A_SETTINGS,
  element,
  loadEngine,
  pageApi,
  pageApiOk,
  prepareAndBuild,
  readerOf,
  shown,
  signedIn,
  sqlOf,
  STEP_MS,
  storedPreview,
  visit,
  WORLD,
  worldNames
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A division's weekly maximums: the most games a team plays on weekdays and
 * on the weekend in a week, and which it prefers. The grid saves them and
 * reads them back; a build keeps every team within them, counting the
 * games already scheduled; a game added by hand cannot pass them; a
 * preview built before both became zero cannot be published; zero for both
 * builds no schedule; and restoring them lets the preview publish.
 *
 * The legacy module's builds were the API's, with the engine run in Node
 * between preparing and completing, as a device runs it: so are these.
 */

const ZONE = 'America/New_York'

export default defineHarness({
  id: 'schedule/auto-scheduler/week-parts',
  title:
    'A division’s weekday and weekend maximums are saved from the grid and hold for every build, edit and publication',
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/common/gameWeekPart.ts',
    'src/common/divisionScheduling.ts',
    'src/common/scheduler/**',
    'src/server/autoScheduler/**',
    'src/server/routes/schedulingSetup.ts',
    'src/server/routes/schedulePreviews.ts'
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy schedulerWeekParts.e2e.ts, its grid: the default maximums, then
    // 2 on weekdays and 0 on the weekend, which holds the preference there.
    'grid-saves-maximums': async ctx => {
      const world = await ctx.fixture(WORLD)
      const named = worldNames(world.nonce)
      const { ids } = world
      const admin = await signedIn(ctx, 'gamesAdmin')
      const { m } = admin
      const page = readerOf(admin)
      const screen = `/groups/league/${ids.gamesLeague}/scheduler`
      const path = `/divisions/${ids.gamesDivision}/schedule-settings`
      const read = async (): Promise<Record<string, unknown>> =>
        (
          (await pageApiOk(m, 'GET', path)) as {
            settings: Record<string, unknown>
          }
        ).settings
      await visit(ctx, admin, screen)
      await shown(page, 'Step 6: Select division schedule constraints')
      await ctx.checkpoint(
        'default-maximums',
        {
          readBack: async () => {
            await shown(page, 'MAX WEEKDAY GAMES')
            expect(await read()).includes({
              maxGamesOnWeekdays: 1,
              maxGamesOnWeekend: 1,
              preferGameOn: 'weekend'
            })
          }
        },
        m
      )
      await m.takeScreenshot(ctx.artifact('division-settings-after.png'))
      const number = async (label: string, value: string): Promise<void> => {
        await m.tapOn({
          css: `[aria-label^="${cssString(label)}:"]`,
          timeout: STEP_MS
        })
        await m.pressKey({ key: 'CTRL+A' })
        await m.inputText({
          text: value,
          css: `input${byLabel(`Edit ${label}`)}`
        })
        await m.pressKey({ key: 'ENTER' })
        await element(page, byLabel(`${label}: ${value}`))
      }
      const preferred = `${named.regular} Preferred days`
      // The toggle moves to weekdays, then a weekend maximum of 0 holds it there.
      await m.tapOn({ css: byLabel(`${preferred}: Weekend`), timeout: STEP_MS })
      await element(page, byLabel(`${preferred}: Weekday`))
      await number(
        `${named.regular} Most games a team plays on weekdays in a week`,
        '2'
      )
      await number(
        `${named.regular} Most games a team plays on the weekend in a week`,
        '0'
      )
      await element(
        page,
        `${byLabel(`${preferred}: Weekday`)}[aria-disabled="true"]`
      )
      await visit(ctx, admin, screen)
      await ctx.checkpoint(
        'maximums-saved',
        {
          readBack: async () => {
            await shown(page, 'MAX WEEKDAY GAMES')
            expect(await read()).includes({
              maxGamesOnWeekdays: 2,
              maxGamesOnWeekend: 0,
              preferGameOn: 'weekdays'
            })
          }
        },
        m
      )
    },

    // Legacy schedulerWeekParts.e2e.ts, its builds, edit and publications.
    'maximums-hold': async ctx => {
      const world = await ctx.fixture(WORLD)
      const { ids } = world
      const sql = sqlOf(ctx)
      const engine = await loadEngine()
      const admin = await signedIn(ctx, 'gamesAdmin')
      const { m } = admin
      const lines = [
        `$ npm run e2e -- run e2e/tests/schedule/auto-scheduler/week-parts.e2e.ts --scenario maximums-hold --surface web-chromium`
      ]
      const path = `/divisions/${ids.gamesDivision}/schedule-settings`
      const settings = {
        ...DIVISION_A_SETTINGS,
        fieldIds: [ids.gamesField],
        regularGames: 2,
        exhibitionGames: 0,
        maxGamesOnWeekdays: 1,
        maxGamesOnWeekend: 1,
        preferGameOn: 'weekend'
      }
      await pageApiOk(m, 'PUT', path, settings)
      await pageApiOk(m, 'PUT', `/leagues/${ids.gamesLeague}/schedule-setup`, {
        divisionIds: [ids.gamesDivision],
        fieldIds: [ids.gamesField]
      })
      const build = async (): Promise<{ id: string; options: any[] }> => {
        const answer = await prepareAndBuild(m, engine, ids.gamesLeague, {
          mode: 'full',
          existing: 'workAround'
        })
        expect(answer.status, answer.text).equals(201)
        return answer.json
      }
      const preview = await build()
      const games = preview.options[0].games as Array<{
        divisionId: string
        homeTeamId: string
        awayTeamId: string
        startAt: string
        fieldId: string
        size: string
      }>
      await ctx.checkpoint(
        'within-week-parts',
        {
          readBack: async () => {
            expect(games.length).greaterThan(0)
            const { rows: fixed } = await sql(
              `select home_team_id, away_team_id, start_at from games
               where division_id = $1 and status != 'cancelled'`,
              [ids.gamesDivision]
            )
            const counts = new Map<string, number>()
            for (const game of [
              ...games.map(g => ({
                teams: [g.homeTeamId, g.awayTeamId],
                start: g.startAt
              })),
              ...fixed.map(g => ({
                teams: [String(g.home_team_id), String(g.away_team_id)],
                start: new Date(g.start_at).toISOString()
              }))
            ]) {
              const day = Math.round(
                Date.parse(gameCalendarDay(game.start, ZONE) + 'T00:00:00Z') /
                  86400000
              )
              const portion = gameWeekPart(day)
              for (const team of game.teams) {
                const key = team + ':' + portion.key
                counts.set(key, (counts.get(key) ?? 0) + 1)
                expect(counts.get(key), key).at.most(1)
              }
            }
          }
        },
        m
      )
      lines.push(
        `PASS generated ${games.length} games; every team stays within 1 weekday and 1 weekend game per week including existing games.`
      )
      await visit(
        ctx,
        admin,
        `/groups/league/${ids.gamesLeague}/scheduler/previews/${preview.id}`
      )
      await shown(readerOf(admin), 'Publish this option')
      const first = games[0]
      const date = gameCalendarDay(first.startAt, ZONE)
      expect(
        gameWeekPart(Math.round(Date.parse(date + 'T00:00:00Z') / 86400000))
          .part
      ).equals('weekend')
      const start = wallInstant(date, '16:30', ZONE)
      const manual = await pageApi(
        m,
        'PUT',
        `/schedule-previews/${preview.id}`,
        {
          option: 0,
          rejectedGameKeys: [],
          addedGames: [
            {
              divisionId: first.divisionId,
              homeTeamId: first.homeTeamId,
              awayTeamId: first.awayTeamId,
              exhibition: false,
              fieldId: first.fieldId,
              size: first.size,
              startAt: new Date(start).toISOString(),
              endAt: new Date(start + 90 * 60000).toISOString()
            }
          ]
        }
      )
      await ctx.checkpoint(
        'added-game-over-maximum',
        {
          readBack: async () => {
            expect(manual.status).equals(400)
            expect(manual.text).includes('maximum')
          }
        },
        m
      )
      lines.push(
        'PASS an added game cannot exceed a team’s weekly portion maximum.'
      )
      await pageApiOk(m, 'PUT', path, {
        ...settings,
        maxGamesOnWeekdays: 0,
        maxGamesOnWeekend: 0
      })
      const rejected = await pageApi(
        m,
        'POST',
        `/schedule-previews/${preview.id}/publications`,
        { option: 0, supportsScheduleSend: true }
      )
      const blocked = await build()
      await ctx.checkpoint(
        'zero-maximums',
        {
          readBack: async () => {
            expect(rejected.status).equals(409)
            expect(blocked.options).length(0)
            expect((await storedPreview(sql, blocked.id)).options).length(0)
          }
        },
        m
      )
      lines.push(
        'PASS publication rejects an old preview after both current maximums become zero.',
        'PASS zero limits return no schedule instead of violating a maximum.'
      )
      await pageApiOk(m, 'PUT', path, settings)
      const published = await pageApi(
        m,
        'POST',
        `/schedule-previews/${preview.id}/publications`,
        { option: 0, supportsScheduleSend: true }
      )
      await ctx.checkpoint(
        'restored-maximums-publish',
        {
          readBack: async () => {
            expect(published.status, published.text).equals(200)
            expect((await storedPreview(sql, preview.id)).status).equals(
              'published'
            )
          }
        },
        m
      )
      lines.push('PASS restored caps allow publication.')
      writeFileSync(ctx.artifact('week-parts.log'), lines.join('\n') + '\n')
    }
  }
})
