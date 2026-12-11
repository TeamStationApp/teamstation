import { expect } from 'chai'

import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { ScheduleSettings } from '../../../../src/common/seasonScheduling'
import type { VenueDetail, WeekdayHours } from '../../../../src/common/venues'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  openPracticeWorld,
  selectSeasons
} from '../../../rigs/schedule/practiceRuns'
import {
  DESKTOP,
  FIELD_ONE_HOURS,
  scrollTo
} from '../../../rigs/schedule/schedulerSteps'
import {
  api,
  labelCss,
  labelled,
  must,
  openStageWeb,
  pageHolds,
  type StageIds,
  stagePaths,
  tapText
} from '../../../rigs/schedule/seasonStages'

/**
 * The hours editors as per-day rows opening a sheet, Sunday first: the
 * "before" of the week of schedule blocks, on the same seeds, framing and
 * size as its "after" scenarios (`type-and-correct`, `practice-hours`).
 * A throwaway: committed only on the old head, never merged.
 */

const FIELD_WEEK = 'Field hours from Existing hours'
const VENUE_WEEK = 'Default hours from Existing hours'
const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
]
/** Every weekday open all day: Field 1's own hours in the after's seed. */
const ALL_DAY: WeekdayHours[] = Array.from({ length: 7 }, (_, weekday) => ({
  weekday,
  start: '00:00',
  end: '24:00'
}))
/** A window with no dates, as the screens call `Existing hours`. */
const EXISTING = '0001-01-01'

/** The after's seed: Field 1 all day, the venue and the season on Field 1's hours. */
async function seedWeeks(web: WebSession, ids: StageIds): Promise<void> {
  const venue = `/venues/${must(ids.venue, 'venue')}`
  await api(web, 'PUT', `${venue}/fields/${must(ids.field, 'Field 1')}`, {
    windows: [{ from: EXISTING, hours: ALL_DAY }]
  })
  await api(web, 'PUT', venue, {
    defaultWindows: [{ from: EXISTING, hours: FIELD_ONE_HOURS }]
  })
  const url = `/seasons/${ids.season}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    url
  )
  await api(web, 'PUT', url, {
    ...settings,
    windows: [
      {
        from: settings.startsOn,
        until: settings.endsOn,
        hours: FIELD_ONE_HOURS
      }
    ]
  })
}

/** Turns a closed day's row open through its sheet, which reads `opens` and `closes`. */
async function openDay(
  web: WebSession,
  row: string,
  opens: string,
  closes: string
): Promise<void> {
  await web.m.tapOn({ css: row, timeout: 15000 })
  await pageHolds(web, 'Done')
  await tapText(web, 'Open')
  await labelled(web, `Opens ${opens}`)
  await labelled(web, `Closes ${closes}`)
  await tapText(web, 'Done')
}

/** The field's, the venue's and the season's hours, at the desktop size. */
async function hoursBefore(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup', {
    size: DESKTOP
  })
  const paths = stagePaths(ids)
  const venuePath = `/venues/${must(ids.venue, 'venue')}`
  const fieldId = must(ids.field, 'Field 1')
  await seedWeeks(web, ids)
  await visit(paths.field)
  await labelled(web, `${FIELD_WEEK}: Monday, 12:00 AM – 12:00 AM`)
  const frameField = async (): Promise<void> => {
    await scrollTo(web.m, { css: labelCss(`Remove ${FIELD_WEEK}`) }, 'start')
  }
  await frameField()
  await ctx.checkpoint('field-hours', {
    readBack: async () => {
      for (const name of DAY_NAMES)
        await labelled(web, `${FIELD_WEEK}: ${name}, 12:00 AM – 12:00 AM`)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-hours-before.png'))
  await tapText(web, 'Venue hours')
  await pageHolds(web, 'This field now uses the venue’s hours.')
  await ctx.checkpoint('field-venue-hours', {
    readBack: async () => {
      for (const name of DAY_NAMES.slice(1, 6))
        await labelled(web, `${FIELD_WEEK}: ${name}, 5:00 PM – 9:00 PM`)
      await labelled(web, `${FIELD_WEEK}: Saturday, 8:00 AM – 6:00 PM`)
      await labelled(web, `${FIELD_WEEK}: Sunday, Closed`)
      const venue = await api<VenueDetail>(web, 'GET', venuePath)
      expect(venue.fields.find(field => field.id === fieldId)?.windows).equals(
        null
      )
    }
  })
  await frameField()
  await web.m.takeScreenshot(ctx.artifact('field-hours-read-only-before.png'))
  // Sunday turned open on the venue opens at 9:00 AM to 5:00 PM.
  await visit(paths.venue)
  await labelled(web, `${VENUE_WEEK}: Sunday, Closed`)
  await openDay(
    web,
    labelCss(`${VENUE_WEEK}: Sunday, Closed`),
    '9:00 AM',
    '5:00 PM'
  )
  await pageHolds(web, 'Hours saved.')
  await ctx.checkpoint('venue-day-on', {
    readBack: async () => {
      const venue = await api<VenueDetail>(web, 'GET', venuePath)
      expect(venue.defaultWindows?.[0].hours).to.deep.include({
        weekday: 0,
        start: '09:00',
        end: '17:00'
      })
    }
  })
  await scrollTo(web.m, { css: labelCss(`Remove ${VENUE_WEEK}`) }, 'start')
  await web.m.takeScreenshot(ctx.artifact('venue-hours-before.png'))
  // Sunday turned open on the season's window opens at 5:00 PM to 9:00 PM.
  await visit(paths.season(ids.season))
  const sunday = '[aria-label^="Windows from "][aria-label$=": Sunday, Closed"]'
  await web.page.waitForSelector(sunday, { timeout: 15000 })
  await openDay(web, sunday, '5:00 PM', '9:00 PM')
  await pageHolds(web, 'Time windows saved.')
  await ctx.checkpoint('season-day-on', {
    readBack: async () => {
      const { settings } = await api<{ settings: ScheduleSettings }>(
        web,
        'GET',
        `/seasons/${ids.season}/schedule-settings`
      )
      expect(settings.windows[0].hours).to.deep.include({
        weekday: 0,
        start: '17:00',
        end: '21:00'
      })
    }
  })
  await scrollTo(
    web.m,
    { css: '[aria-label^="Remove Windows from "]' },
    'start'
  )
  await web.m.takeScreenshot(ctx.artifact('season-windows-before.png'))
}

/** A practice window's hours, Monday 4:00 PM to 7:30 PM, on `practice-hours`' world. */
async function practiceHoursBefore(ctx: HarnessContext): Promise<void> {
  const world = await openPracticeWorld(ctx)
  const { web, ids, manifest, visit, on } = world
  const season = ids.playoffs
  await selectSeasons(world, [season])
  const path = `/seasons/${season}/practice-settings`
  await api(web, 'PUT', path, {
    fieldIds: [manifest.ids.practiceNorth, manifest.ids.practiceSouth],
    practiceMinutes: 90,
    sameSlot: true,
    blocks: [
      {
        from: on('2027-03-01'),
        until: on('2027-03-14'),
        hours: [{ weekday: 1, start: '16:00', end: '19:30' }],
        weekdayPractices: 1,
        weekendPractices: 0,
        blackouts: [],
        timedBlackouts: []
      }
    ]
  })
  await visit(stagePaths(ids).season(season))
  await tapText(web, 'Practices')
  const block = '[data-testid="practice-block-1"]'
  const monday = `${block} ${labelCss('Practice hours: Monday, 4:00 PM – 7:30 PM')}`
  await web.page.waitForSelector(monday, { timeout: 15000 })
  await ctx.checkpoint('practice-hours', {
    readBack: async () => {
      const saved = await api<PracticeSettings>(web, 'GET', path)
      expect(saved.blocks[0].hours).deep.equals([
        { weekday: 1, start: '16:00', end: '19:30' }
      ])
    }
  })
  // The middle of the window's hours, as the after centres its week.
  await web.m.scrollUntilVisible({
    element: {
      css: `${block} ${labelCss('Practice hours: Wednesday, Closed')}`
    },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('practice-hours-before.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/week-schedule-blocks',
  title:
    'Before the week of schedule blocks: hours as per-day rows opening a sheet, Sunday first',
  kind: 'e2e',
  covers: [
    'src/app/components/WeeklyHoursEditor.tsx',
    'src/app/components/TimeWindowsEditor.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/ScheduleSeasonScreen.tsx',
    'src/app/screens/SeasonPracticesScreen.tsx'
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'hours-before': hoursBefore,
    'practice-hours-before': practiceHoursBefore
  }
})
