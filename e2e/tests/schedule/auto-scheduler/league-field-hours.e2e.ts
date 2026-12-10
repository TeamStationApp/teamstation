import { expect } from 'chai'

import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type { ScheduleSettings } from '../../../../src/common/seasonScheduling'
import type { VenueDetail } from '../../../../src/common/venues'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { DESKTOP, tapUncovered } from '../../../rigs/schedule/schedulerSteps'
import {
  api,
  labelCss,
  labelled,
  labelText,
  must,
  openedPreview,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  stageWorld,
  tapLabel,
  tapText
} from '../../../rigs/schedule/seasonStages'

const from = '2027-03-01'
const until = '2027-03-31'
const hours = [2, 3, 4].map(weekday => ({
  weekday,
  start: '16:00',
  end: '18:00'
}))
const globalWindows = [{ from, until, hours }]

async function configureRun(
  web: WebSession,
  league: string,
  season: string,
  field: string,
  second: boolean
): Promise<void> {
  await api(web, 'PUT', `/leagues/${league}/schedule-setup`, {
    seasonIds: [season],
    fieldIds: [field],
    addedFieldIds: [field]
  })
  const url = `/seasons/${season}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    url
  )
  await api(web, 'PUT', url, {
    ...settings,
    fieldIds: [field],
    fieldSize: '50/70',
    regularGames: 2,
    exhibitionGames: 0,
    gameMinutes: 60,
    bufferMinutes: 0,
    startsOn: from,
    endsOn: until,
    windows: second
      ? [{ from, until, hours: hours.filter(h => h.weekday === 3) }]
      : globalWindows
  })
}

async function build(
  ctx: HarnessContext,
  web: WebSession,
  league: string
): Promise<SchedulePreview> {
  await web.m.openLink({
    link: `${ctx.stack.origin}/groups/league/${league}/scheduler`
  })
  await tapText(web, 'Build schedule')
  await tapLabel(web, 'Work around them')
  const id = await openedPreview(web)
  return await api<SchedulePreview>(web, 'GET', `/schedule-previews/${id}`)
}

async function narrowAndBuild(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit, manifest } = await openStageWeb(
    ctx,
    'setup',
    { size: DESKTOP }
  )
  await web.resize(DESKTOP)
  const field = must(ids.field, 'Field 1')
  const venue = `/venues/${must(ids.venue, 'venue')}`
  const leagueHours = `/leagues/${ids.league}/fields/${field}/league-hours`
  await api(web, 'PUT', `${venue}/fields/${field}`, { windows: globalWindows })
  await configureRun(web, ids.league, ids.season, field, false)
  const before = await api<VenueDetail>(web, 'GET', venue)
  await visit(stagePaths(ids).scheduler)
  await web.m.tapOn({ text: 'Field Manager', timeout: 15000 })
  // Each fixture stage has a park with this name. The admin's own is first.
  await tapUncovered(web.m, labelCss(`Open ${names.park}`))
  await web.page.waitForFunction(
    (path: string) => location.pathname === path,
    { timeout: 15000 },
    stagePaths(ids).venue
  )
  await tapLabel(web, 'Open Field 1')
  await pageHolds(web, `${names.league} hours`.toUpperCase())
  await tapLabel(web, 'Use league hours')
  await tapLabel(
    web,
    'League hours from Monday, March 1, 2027: Wednesday, 4:00 PM – 6:00 PM'
  )
  await tapText(web, 'Closed')
  await tapText(web, 'Done')
  await labelled(
    web,
    'League hours from Monday, March 1, 2027: Wednesday, Closed'
  )
  await tapLabel(
    web,
    'Change the end of League hours from Monday, March 1, 2027'
  )
  await tapLabel(web, 'Choose 2027-03-12')
  await tapText(web, 'Use date')
  await pageHolds(web, 'Friday, March 12, 2027')
  await ctx.checkpoint('league-hours-saved', {
    readBack: async () => {
      const saved = await api<{ windows: unknown }>(web, 'GET', leagueHours)
      expect(saved.windows).deep.equals([
        { from, until: '2027-03-12', hours: hours.filter(h => h.weekday !== 3) }
      ])
      const after = await api<VenueDetail>(web, 'GET', venue)
      expect(after.defaultWindows).deep.equals(before.defaultWindows)
      expect(after.fields.find(f => f.id === field)?.windows).deep.equals(
        globalWindows
      )
    }
  })
  const preview = await build(ctx, web, ids.league)
  const games = preview.options.flatMap(option => option.games)
  expect(games.length).greaterThan(0)
  await ctx.checkpoint('every-game-inside-league-hours', {
    readBack: async () => {
      for (const game of games) {
        const day = game.startAt.slice(0, 10)
        const weekday = new Date(game.startAt).getUTCDay()
        expect(game.fieldId).equals(field)
        expect(day >= from && day <= '2027-03-12').equals(true)
        expect([2, 4]).includes(weekday)
        expect(Date.parse(game.startAt)).at.least(
          Date.parse(day + 'T16:00:00-05:00')
        )
        expect(Date.parse(game.endAt)).at.most(
          Date.parse(day + 'T18:00:00-05:00')
        )
      }
    }
  })
  await pageHolds(web, 'Publish this option')
  await web.m.takeScreenshot(ctx.artifact('league-hours-build.png'))
  await visit(stagePaths(ids).venue)
  await tapLabel(web, 'Open Field 1')
  await pageHolds(web, 'AVAILABILITY')
  await ctx.checkpoint('global-field-hours-remain-open', {
    readBack: async () => {
      const label =
        'Field hours from Monday, March 1, 2027: Wednesday, 4:00 PM – 6:00 PM'
      expect(await labelText(web, label)).includes('4:00 PM')
      expect(await pageText(web)).not.includes(
        `${names.league} hours`.toUpperCase()
      )
    }
  })
  await web.m.scrollUntilVisible({
    element: { text: 'Wednesday' },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('unchanged-global-field-hours.png'))

  // A different league that uses this very field schedules on Wednesdays.
  const other = stageWorld(manifest, 'games')
  const second = await ctx.browser(DESKTOP)
  await second.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(other.admin, second.m)
  await configureRun(second, other.ids.league, other.ids.season, field, true)
  const otherGames = (await build(ctx, second, other.ids.league)).options[0]
    .games
  await ctx.checkpoint('second-league-uses-field-on-wednesday', {
    readBack: async () => {
      expect(otherGames.length).greaterThan(0)
      for (const game of otherGames) {
        expect(game.fieldId).equals(field)
        expect(new Date(game.startAt).getUTCDay()).equals(3)
      }
    }
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/league-field-hours',
  title:
    'A league narrows its use of a shared field without changing other leagues’ hours',
  kind: 'e2e',
  covers: [
    'src/app/screens/FieldScreen.tsx',
    'src/server/venues/leagueFieldWindows.ts',
    'src/common/leagueFieldWindows.ts',
    'src/server/autoScheduler/snapshot.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-season'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 7,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'narrow-and-build': narrowAndBuild }
})
