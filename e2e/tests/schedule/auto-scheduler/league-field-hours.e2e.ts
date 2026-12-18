import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { formatDateRange } from '../../../../src/common/seasonTimeFrames'
import type { VenueDetail } from '../../../../src/common/venues'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  api,
  labelCss,
  labelled,
  must,
  openedPreview,
  pageHolds,
  pageText,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import { openPracticeWorld } from '../../../rigs/schedule/practiceRuns'
import {
  chooseRange,
  datesRow,
  DESKTOP,
  element,
  tapUncovered,
  weekSaved
} from '../../../rigs/schedule/schedulerSteps'

const hours = [2, 3, 4].map(weekday => ({
  weekday,
  start: '16:00',
  end: '18:00'
}))
const longDay = (date: string): string =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    dateStyle: 'full'
  }).format(new Date(date + 'T12:00:00Z'))

async function configureRun(
  web: WebSession,
  league: string,
  division: string,
  field: string,
  from: string,
  until: string,
  second: boolean
): Promise<void> {
  await api(web, 'PUT', `/leagues/${league}/schedule-setup`, {
    divisionIds: [division],
    fieldIds: [field],
    addedFieldIds: [field]
  })
  const url = `/divisions/${division}/schedule-settings`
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
      : [{ from, until, hours }]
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
  await web.page.waitForFunction(
    () =>
      location.pathname.includes('/scheduler/previews/') ||
      document.body.innerText.includes('Work around them'),
    { timeout: 120000 }
  )
  if (
    await web.page.evaluate(
      () => !location.pathname.includes('/scheduler/previews/')
    )
  )
    await tapLabel(web, 'Work around them')
  const id = await openedPreview(web)
  return await api<SchedulePreview>(web, 'GET', `/schedule-previews/${id}`)
}

async function narrowAndBuild(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit, manifest, on } = await openPracticeWorld(ctx)
  const from = on('2027-03-01')
  const until = on('2027-03-31')
  const closes = on('2027-03-12')
  const globalWindows = [{ from, until, hours }]
  const field = must(ids.field, 'Field 1')
  const venue = `/venues/${must(ids.venue, 'venue')}`
  const leagueHours = `/leagues/${ids.league}/fields/${field}/league-hours`
  await api(web, 'PUT', `${venue}/fields/${field}`, { windows: globalWindows })
  await configureRun(web, ids.league, ids.division, field, from, until, false)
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
  // The league owns the park and has no times of its own for the field, so
  // the field's list is empty and its pill opens the league's own screen.
  await pageHolds(web, 'League time windows')
  await tapLabel(web, `Add time windows for ${names.league}`)
  await tapLabel(web, 'Use league hours')
  // Wednesday turned off with its day button.
  const wednesday = 'League hours from ' + longDay(from) + ': Wednesday'
  await tapLabel(web, wednesday)
  await element(web.page, labelCss(wednesday) + '[aria-checked="false"]')
  const leagueWindow = 'League hours from ' + longDay(from)
  await tapUncovered(web.m, datesRow(leagueWindow))
  await chooseRange(web.m, web.page, from, closes)
  await element(
    web.page,
    labelCss(`Dates of ${leagueWindow}: ${formatDateRange(from, closes)}`)
  )
  // Wednesday's burst waits for its idle, and the new end shows before
  // either save answers.
  await weekSaved(web.page)
  await ctx.checkpoint('league-hours-saved', {
    readBack: async () => {
      const saved = await api<{ windows: unknown }>(web, 'GET', leagueHours)
      expect(saved.windows).deep.equals([
        { from, until: closes, hours: hours.filter(h => h.weekday !== 3) }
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
        expect(day >= from && day <= closes).equals(true)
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
  await pageHolds(web, 'Step 3: Date windows')
  await ctx.checkpoint('global-field-hours-remain-open', {
    readBack: async () => {
      await labelled(
        web,
        'Field hours from ' + longDay(from) + ': Wednesday, 4:00 PM to 6:00 PM'
      )
      expect(await pageText(web)).not.includes(`${names.league} hours`)
    }
  })
  await web.m.scrollUntilVisible({
    element: {
      css: labelCss('Field hours from ' + longDay(from) + ': Wednesday')
    },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('unchanged-global-field-hours.png'))

  // A different league that uses this very field schedules on Wednesdays.
  const otherLeague = must(manifest.ids.neighbourLeague, 'neighbour league')
  const otherDivision = must(
    manifest.ids.practiceNeighbourDivision,
    'neighbour division'
  )
  const second = await ctx.browser(DESKTOP)
  await second.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn('neighbourAdmin', second.m)
  await configureRun(
    second,
    otherLeague,
    otherDivision,
    field,
    from,
    until,
    true
  )
  const otherGames = (await build(ctx, second, otherLeague)).options[0].games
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
    'src/app/screens/LeagueTimeWindowsList.tsx',
    'src/app/screens/LeagueFieldTimesScreen.tsx',
    'src/server/venues/leagueFieldWindows.ts',
    'src/common/leagueFieldWindows.ts',
    'src/server/autoScheduler/snapshot.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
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
