import { expect } from 'chai'

import {
  coversGame,
  effectiveAvailability
} from '../../../../src/common/fieldAvailability'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type { VenueDetail } from '../../../../src/common/venues'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  api,
  labelCss,
  labelled,
  must,
  openStageWeb,
  pageHolds,
  stagePaths,
  storedSettings,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  chooseRange,
  readerOf,
  toPageEnd
} from '../../../rigs/schedule/schedulerSteps'

/**
 * How the Auto-Scheduler's constraints are saved and used (legacy
 * `src/app/deviceAutoScheduler.e2e.ts`): a weekly maximum whose save fails
 * keeps its draft and saves on a retry; a venue's dated window period keeps
 * its earlier hours, and a field switches between the venue's hours and its
 * own; and a field's dated windows bound a build the browser computes, which
 * the server checks, stores and publishes.
 */

/** Waits for a grid cell to be open with all of its number selected. */
async function numberSelected(web: WebSession, label: string): Promise<void> {
  await web.web.waitFor(
    (selector: string) => {
      const input = document.querySelector(selector)
      return (
        input instanceof HTMLInputElement &&
        document.activeElement === input &&
        input.value.length > 0 &&
        input.selectionStart === 0 &&
        input.selectionEnd === input.value.length
      )
    },
    { timeout: 15000 },
    `input[aria-label="Edit ${label}"]`
  )
}

/**
 * A failed save, from the `setup` stage. The stack's fault server answers
 * the division settings' writes with a 503 until the scenario clears it. A
 * 5xx in the page's console fails any later checkpoint's invariants, so
 * after it the scenario reads with plain expectations only.
 */
async function failedSaveRetries(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup')
  const control = ctx.stack.control
  if (control == null) throw new BlockedError('this stack has no fault routes')
  const weekend = `${names.regular} Most games a team plays on the weekend in a week`
  await visit(stagePaths(ids).scheduler)
  await pageHolds(web, 'Step 7: Select division schedule constraints')
  await ctx.checkpoint('scheduler-open', {
    expect: [{ text: 'Build Schedule' }]
  })
  await control.call('PUT', 'refuse', {
    method: 'PUT',
    pattern: '^/api/v1/divisions/[^/]+/schedule-settings$',
    status: 503,
    body: { error: 'Temporarily unavailable' }
  })
  try {
    await web.m.tapOn({ css: labelCss(`${weekend}: 200`), timeout: 15000 })
    await numberSelected(web, weekend)
    await web.m.inputText({ text: '3' })
    await web.m.pressKey({ key: 'ENTER' })
    await waitForCss(web, '[role="alert"]', { timeout: 15000 })
    expect((await storedSettings(ctx, ids.division))?.maxGamesOnWeekend).equals(
      200
    )
  } finally {
    await control.call('PUT', 'refuse', null)
  }
  // The draft is still in the cell: Enter again saves it.
  await web.m.tapOn({
    css: `input[aria-label="Edit ${weekend}"]`,
    timeout: 15000
  })
  await web.m.pressKey({ key: 'ENTER' })
  await labelled(web, `${weekend}: 3`)
  expect((await storedSettings(ctx, ids.division))?.maxGamesOnWeekend).equals(3)
}

/** A venue's dated period and a field's hours, from the `setup` stage. */
async function venueAndFieldWindows(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup')
  const paths = stagePaths(ids)
  const venueId = must(ids.venue, 'venue')
  const fieldId = must(ids.field, 'Field 1')
  const venuePath = `/venues/${encodeURIComponent(venueId)}`
  // The park is made with no date windows, which is open all day. The new
  // period keeps the hours before it, so the venue is given its one undated
  // window, every day off, as a venue saved with no hours held one.
  await api(web, 'PUT', venuePath, {
    defaultWindows: [{ from: '0001-01-01', hours: [] }]
  })
  await visit(paths.venue)
  await pageHolds(web, 'Step 2: Date windows')
  await tapText(web, 'Add date window')
  await chooseRange(web.m, readerOf(web), '2027-06-01')
  await tapText(web, 'No end date')
  await pageHolds(web, 'Hours saved.')
  let venueWindows: VenueDetail['defaultWindows']
  await ctx.checkpoint('venue-period-added', {
    readBack: async () => {
      venueWindows = (await api<VenueDetail>(web, 'GET', venuePath))
        .defaultWindows
      expect(venueWindows!.map(period => period.from)).deep.equals([
        '0001-01-01',
        '2027-06-01'
      ])
    }
  })
  await visit(paths.field)
  await pageHolds(web, 'Its own hours')
  await tapText(web, 'Venue hours')
  await pageHolds(web, 'This field now uses the venue’s hours.')
  await tapText(web, 'Its own hours')
  await pageHolds(web, 'This field now keeps its own hours.')
  await ctx.checkpoint('field-keeps-own-hours', {
    readBack: async () => {
      const inherited = await api<VenueDetail>(web, 'GET', venuePath)
      expect(
        inherited.fields.find(field => field.id === fieldId)!.windows
      ).deep.equals(venueWindows)
    }
  })
}

/** A build within a field's dated windows, from the `setup` stage. */
async function datedWindowsBuild(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup', {
    emulation: { observeNetwork: 'bodies' }
  })
  const venueId = must(ids.venue, 'venue')
  const fieldId = must(ids.field, 'Field 1')
  // A dated split closes the field outside its division's retained windows.
  const venue = await api<VenueDetail>(
    web,
    'GET',
    `/venues/${encodeURIComponent(venueId)}`
  )
  const periods = [
    {
      from: '2027-03-01',
      until: '2027-05-31',
      hours: [{ weekday: 6, start: '10:00', end: '18:00' }]
    },
    {
      from: '2027-06-01',
      hours: [{ weekday: 6, start: '12:00', end: '18:00' }]
    }
  ]
  await api(
    web,
    'PUT',
    `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}`,
    { windows: periods }
  )
  await visit(stagePaths(ids).scheduler)
  await pageHolds(web, 'Build Schedule')
  const { network } = web
  await tapText(web, 'Build Schedule')
  await pageHolds(web, 'Work around them')
  // Counted from here: the build's first request is refused, for the times
  // already taken, which is what the page asks about.
  const since = await network.mark()
  await tapText(web, 'Work around them')
  const prepared = await network.waitForResponse(
    { url: '/schedule-previews/preparations', method: 'POST' },
    { since, timeout: 60000, need: 'body' }
  )
  expect(prepared.response.status).equals(201)
  const preparedBody = network.json(prepared) as Record<string, unknown>
  const completed = await network.waitForResponse(
    { url: '/schedule-previews/*/result', method: 'PUT' },
    { since, timeout: 180000, need: 'body' }
  )
  expect(completed.response.status).equals(200)
  const preview = network.json(completed) as SchedulePreview
  await pageHolds(web, 'Publish this option')
  await ctx.checkpoint('browser-built-within-windows', {
    expect: [{ text: 'Publish this option' }],
    readBack: async () => {
      // The browser computed the schedule: the server sent its input, not
      // options.
      expect(preparedBody).has.property('input')
      expect(preparedBody).not.has.property('options')
      expect(preview.options[0].games.length).greaterThan(0)
      const field = {
        ...venue.fields.find(item => item.id === fieldId)!,
        windows: periods
      }
      for (const game of preview.options[0].games) {
        expect(game.fieldId).equals(fieldId)
        expect(
          coversGame(
            effectiveAvailability(
              { ...venue, timezone: venue.timezone ?? 'UTC' },
              field
            ),
            game.startAt,
            game.endAt
          )
        ).equals(true)
      }
    }
  })
  const publishing = await network.mark()
  await toPageEnd(web)
  await tapText(web, 'Publish this option')
  const { response: publication } = await network.waitForResponse(
    { url: '/publications', method: 'POST' },
    { since: publishing, timeout: 60000 }
  )
  expect(publication.status).equals(200)
  await pageHolds(web, 'Choose Send notifications')
  await ctx.checkpoint('published', {
    expect: [{ text: '.*Choose Send notifications.*' }]
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/constraint-saves',
  title:
    'A failed constraint save keeps its draft for a retry, venue and field windows save by date, and a build stays within a field’s dated windows',
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/common/fieldAvailability.ts',
    'src/common/windowPeriods.ts',
    'src/server/routes/schedulePreviews.ts',
    'src/server/venues/venues.ts'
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
  faults: ['api-hang', 'api-garbage', 'not-saved'],
  manual: false,
  scenarios: {
    'failed-save-retries': failedSaveRetries,
    'venue-and-field-windows': venueAndFieldWindows,
    'dated-windows-build': datedWindowsBuild
  }
})
