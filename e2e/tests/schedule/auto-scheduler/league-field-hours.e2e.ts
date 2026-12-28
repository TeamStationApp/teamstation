import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { formatDateRange } from '../../../../src/common/seasonTimeFrames'
import type { VenueDetail } from '../../../../src/common/venues'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { withReduceMotion } from '../../../rigs/app/tabBarMotion'
import {
  api,
  centerOnPhone,
  fieldsRowCss,
  labelCss,
  labelled,
  literal,
  must,
  nodesOf,
  openedPreview,
  openStageApp,
  pageHolds,
  pageText,
  sqlRows,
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
  readerOf,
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
  await web.web.waitFor(
    () =>
      location.pathname.includes('/scheduler/previews/') ||
      document.body.innerText.includes('Work around them'),
    { timeout: 120000 }
  )
  if (
    await web.web.evaluate(
      () => !location.pathname.includes('/scheduler/previews/')
    )
  )
    await tapLabel(web, 'Work around them')
  const id = await openedPreview(web)
  return await api<SchedulePreview>(web, 'GET', `/schedule-previews/${id}`)
}

async function narrowAndBuild(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit, manifest, on } = await openPracticeWorld(ctx)
  const page = readerOf(web)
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
  await tapUncovered(web.m, fieldsRowCss(ids.league))
  // Each fixture stage has a park with this name. The admin's own is first.
  await tapUncovered(web.m, labelCss(`Open ${names.park}`))
  await web.web.waitFor(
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
  await element(page, labelCss(wednesday) + '[aria-checked="false"]')
  const leagueWindow = 'League hours from ' + longDay(from)
  await tapUncovered(web.m, datesRow(leagueWindow))
  await chooseRange(web.m, page, from, closes)
  await element(
    page,
    labelCss(`Dates of ${leagueWindow}: ${formatDateRange(from, closes)}`)
  )
  // Wednesday's burst waits for its idle, and the new end shows before
  // either save answers.
  await weekSaved(page)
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

/** The day `day` of the month after this one, as the calendar names it. */
function nextMonth(day: number): string {
  const now = new Date()
  const month = new Date(now.getFullYear(), now.getMonth() + 1, 1)
  return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * On a phone, a window added to a league's times and removed again, with the
 * blackouts under it in view, recorded; then once more with Reduce Motion on.
 */
async function phoneWindowsMove(ctx: HarnessContext): Promise<void> {
  const { m, ids, appId, visit } = await openStageApp(ctx, 'setup')
  const field = must(ids.field, 'Field 1')
  const first = {
    from: nextMonth(1),
    until: nextMonth(6),
    hours: hours.slice(0, 1)
  }
  const added = { from: nextMonth(10), until: nextMonth(15) }
  // The league's own times, written as its first save writes them: there is
  // no browser here to ask the API through.
  await sqlRows(
    ctx,
    `insert into league_field_windows (league_id, field_id, windows, blackouts)
     values ($1, $2, $3, $4)
     on conflict (league_id, field_id)
     do update set windows = excluded.windows, blackouts = excluded.blackouts`,
    [ids.league, field, JSON.stringify([first]), `{${nextMonth(20)}}`]
  )
  const stored = async (): Promise<Array<{ from: string; until?: string }>> => {
    const [row] = await sqlRows(
      ctx,
      'select windows from league_field_windows where league_id = $1 and field_id = $2',
      [ids.league, field]
    )
    const windows = (
      typeof row.windows === 'string' ? JSON.parse(row.windows) : row.windows
    ) as Array<{ from: string; until?: string }>
    return windows.map(({ from, until }) => ({ from, until }))
  }
  const kept = [{ from: first.from, until: first.until }]
  const remove = {
    text: literal(`Remove League hours from ${longDay(added.from)}`)
  }
  const addAndRemove = async (motion: string): Promise<void> => {
    await visit(`${stagePaths(ids).field}/leagues/${ids.league}`)
    await m.assertVisible({
      text: literal(`Remove League hours from ${longDay(first.from)}`),
      timeout: 30000
    })
    // The pill mid-screen, the blackouts under it.
    await centerOnPhone(
      m,
      node => node.text === 'Add date window',
      'Add date window'
    )
    await recordScreen(
      m,
      ctx.runDir,
      `league-windows-phone${motion}`,
      async () => {
        await m.tapOn({ text: 'Add date window', timeout: 20000 })
        await m.assertVisible({ text: 'Use this range', timeout: 20000 })
        // The month after this one by this computer's clock: the phone's can
        // be in another month.
        for (let steps = 0; steps < 2; steps++) {
          const shown = await nodesOf(m)
          if (shown.some(node => node.text === added.from)) break
          await m.tapOn({ text: 'Next month' })
          await m.waitForAnimationToEnd()
        }
        await m.tapOn({ text: added.from, timeout: 20000 })
        await m.tapOn({ text: added.until, timeout: 20000 })
        await m.tapOn({ text: 'Use this range' })
        await m.assertVisible({ ...remove, timeout: 20000 })
        await m.waitForAnimationToEnd()
        await ctx.checkpoint(
          `window-added${motion}`,
          {
            expect: [remove],
            readBack: async () => {
              await eventually(async () => {
                expect(await stored()).deep.equals([...kept, added])
              })
            }
          },
          m
        )
        await m.tapOn({ ...remove, retryTapIfNoChange: false })
        await m.waitForAnimationToEnd()
        await ctx.checkpoint(
          `window-removed${motion}`,
          {
            expect: [{ text: 'Add blackout dates' }],
            readBack: async () => {
              await eventually(async () => {
                expect(await stored()).deep.equals(kept)
              })
              const all = await nodesOf(m)
              expect(all.some(node => node.text === 'Add date window')).equals(
                true
              )
            }
          },
          m
        )
      }
    )
  }
  await addAndRemove('')
  await withReduceMotion(m, appId, async () => {
    await addAndRemove('-reduced')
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
    'src/app/components/DateWindowsEditor.tsx',
    'src/app/components/BlackoutDatesEditor.tsx',
    'src/app/components/Moved.tsx',
    'src/server/venues/leagueFieldWindows.ts',
    'src/common/leagueFieldWindows.ts',
    'src/server/autoScheduler/snapshot.ts'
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
  // The scenario that turns the phone's Reduce Motion on and back.
  scenarioNeeds: { 'phone-windows-move': ['appearance'] },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 7,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'narrow-and-build': narrowAndBuild,
    'phone-windows-move': phoneWindowsMove
  }
})
