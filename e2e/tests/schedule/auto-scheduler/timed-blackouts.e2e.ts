import { expect } from 'chai'

import { monthDay } from '../../../../src/common/calendarDates'
import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { VenueDetail } from '../../../../src/common/venues'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  api,
  must,
  openedPreview,
  pageHolds,
  sqlRows,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import { openPracticeWorld } from '../../../rigs/schedule/practiceRuns'
import {
  calendarOpen,
  calendarTo,
  readerOf,
  toPageEnd
} from '../../../rigs/schedule/schedulerSteps'

async function selectDay(web: WebSession, date: string): Promise<void> {
  const page = readerOf(web)
  await calendarOpen(page)
  const first = await web.web.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]'))
      .map(node => String(node.getAttribute('aria-label')))
      .find(label => /^\d{4}-\d{2}-\d{2}$/.test(label))
  )
  await calendarTo(web.m, page, date, first != null && first > date)
  await tapLabel(web, date)
  await tapLabel(web, date)
}

async function addDay(web: WebSession, date: string): Promise<void> {
  await tapText(web, 'Add blackout dates')
  await selectDay(web, date)
  await tapText(web, 'Use this range')
}

async function addTime(
  web: WebSession,
  date: string,
  start: string,
  end: string
): Promise<void> {
  await tapText(web, 'Add blackout dates')
  await tapLabel(web, 'All day')
  await selectDay(web, date)
  await tapLabel(web, 'Blackout start time')
  await tapText(web, start)
  await tapLabel(web, 'Blackout end time')
  await tapText(web, end)
  await tapText(web, 'Use this range')
}

async function venueFieldDivision(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit, on } = await openPracticeWorld(ctx)
  const paths = stagePaths(ids)
  const venueId = must(ids.venue, 'venue')
  const fieldId = must(ids.field, 'field')
  const venuePath = `/venues/${venueId}`
  const settingsPath = `/divisions/${ids.division}/schedule-settings`
  const windows = [
    {
      from: on('2027-04-04'),
      until: on('2027-04-18'),
      hours: [{ weekday: 0, start: '08:00', end: '20:00' }]
    }
  ]
  // All three blackout dates are Sundays. Make those the only playable days.
  await api(web, 'PUT', `${venuePath}/fields/${fieldId}`, { windows })
  const previous = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    settingsPath
  )
  await api(web, 'PUT', settingsPath, {
    ...previous.settings,
    startsOn: on('2027-04-04'),
    endsOn: on('2027-04-18'),
    regularGames: 4,
    exhibitionGames: 0,
    windows
  })

  await visit(paths.venue)
  await pageHolds(web, 'Step 3: Blackout dates')
  await addTime(web, on('2027-04-04'), '6:00 PM', '7:00 PM')
  const venueLabel = monthDay(on('2027-04-04')) + ', 6:00 PM – 7:00 PM'
  await pageHolds(web, venueLabel)
  // A closure shows the moment it is added, and a reload never sends a
  // change still waiting: each is saved before the page goes.
  await eventually(async () => {
    const venue = await api<VenueDetail>(web, 'GET', venuePath)
    expect(venue.defaultTimedBlackouts).deep.include({
      date: on('2027-04-04'),
      start: '18:00',
      end: '19:00'
    })
  })
  await visit(paths.field)
  await pageHolds(web, venueLabel)
  await addDay(web, on('2027-04-03'))
  await pageHolds(web, monthDay(on('2027-04-03')))
  await addTime(web, on('2027-04-04'), '9:00 AM', '1:00 PM')
  const fieldLabel = monthDay(on('2027-04-04')) + ', 9:00 AM – 1:00 PM'
  await pageHolds(web, fieldLabel)
  await eventually(async () => {
    const venue = await api<VenueDetail>(web, 'GET', venuePath)
    const field = venue.fields.find(item => item.id === fieldId)
    expect(field?.blackouts).to.include(on('2027-04-03'))
    expect(field?.timedBlackouts).deep.include({
      date: on('2027-04-04'),
      start: '09:00',
      end: '13:00'
    })
  })
  await visit(paths.division(ids.division))
  await pageHolds(web, 'Step 2: Blackout dates')
  await addDay(web, on('2027-04-11'))
  await pageHolds(web, monthDay(on('2027-04-11')))
  await addTime(web, on('2027-04-18'), '10:00 AM', '12:00 PM')
  const divisionLabel = monthDay(on('2027-04-18')) + ', 10:00 AM – 12:00 PM'
  await pageHolds(web, divisionLabel)
  await visit(paths.venue)
  await pageHolds(web, venueLabel)
  await visit(paths.field)
  await pageHolds(web, venueLabel)
  await pageHolds(web, fieldLabel)
  await web.m.scrollUntilVisible({
    element: { text: fieldLabel },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('field-blackouts-after.png'))
  await visit(paths.division(ids.division))
  await pageHolds(web, monthDay(on('2027-04-11')))
  await pageHolds(web, divisionLabel)
  await ctx.checkpoint('saved-closures', {
    readBack: async () => {
      const venue = await api<VenueDetail>(web, 'GET', venuePath)
      expect(venue.defaultTimedBlackouts).deep.equals([
        { date: on('2027-04-04'), start: '18:00', end: '19:00' }
      ])
      const field = venue.fields.find(item => item.id === fieldId)
      expect(field?.blackouts).deep.equals([on('2027-04-03')])
      expect(field?.timedBlackouts).deep.equals([
        { date: on('2027-04-04'), start: '09:00', end: '13:00' }
      ])
      const { settings } = await api<{ settings: ScheduleSettings }>(
        web,
        'GET',
        settingsPath
      )
      expect(settings.blackouts).deep.equals([on('2027-04-11')])
      expect(settings.timedBlackouts).deep.equals([
        { date: on('2027-04-18'), start: '10:00', end: '12:00' }
      ])
    }
  })

  await visit(paths.scheduler)
  await tapText(web, 'Build Schedule')
  await tapText(web, 'Work around them')
  const previewId = await openedPreview(web)
  await toPageEnd(web)
  await tapText(web, 'Publish this option')
  await pageHolds(web, 'Choose Send notifications')
  await ctx.checkpoint('published-outside-closures', {
    readBack: async () => {
      const games = await sqlRows(
        ctx,
        'select field_id, start_at, end_at from games where schedule_preview_id = $1',
        [previewId]
      )
      expect(games.length).greaterThan(0)
      const days = new Set<string>()
      const closed = [
        [on('2027-04-04T09:00:00-04:00'), on('2027-04-04T13:00:00-04:00')],
        [on('2027-04-04T18:00:00-04:00'), on('2027-04-04T19:00:00-04:00')],
        [on('2027-04-11T00:00:00-04:00'), on('2027-04-12T00:00:00-04:00')],
        [on('2027-04-18T10:00:00-04:00'), on('2027-04-18T12:00:00-04:00')]
      ]
      for (const game of games) {
        expect(game.field_id).equals(fieldId)
        const start = Date.parse(String(game.start_at))
        const end = Date.parse(String(game.end_at))
        expect(end).greaterThan(start)
        days.add(new Date(start).toISOString().slice(0, 10))
        for (const [from, until] of closed)
          expect(
            start >= Date.parse(until) || end <= Date.parse(from),
            String(game.start_at)
          ).equals(true)
      }
      expect([...days].sort()).deep.equals([on('2027-04-04'), on('2027-04-18')])
    }
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/timed-blackouts',
  title:
    'Whole days and timed closures survive a reload and bound published games',
  kind: 'e2e',
  covers: [
    'src/app/components/BlackoutDatesEditor.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/server/autoScheduler/blackoutBookings.ts'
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
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'venue-field-division': venueFieldDivision }
})
