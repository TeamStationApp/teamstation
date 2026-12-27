import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  labelCss,
  labelled,
  must,
  openStageWeb,
  pageHolds,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import { calendarOpen, readerOf } from '../../../rigs/schedule/schedulerSteps'

/**
 * Blackouts are entered as ranges, as many as needed, for a division, a venue
 * and a field (legacy F4, `src/app/autoSchedulerFixes.e2e.ts`): each list
 * reads ranges with day counts and a single day alone, a field lists its
 * venue's ranges read-only above its own, and a range is removed whole.
 */

type Web = Parameters<typeof api>[0]

/**
 * Picks a range in the open two-tap range calendar, moving month by month
 * to each end, and uses it. The same day twice is one day.
 */
async function chooseRange(web: Web, from: string, to: string): Promise<void> {
  await calendarOpen(readerOf(web))
  for (const day of [from, to]) {
    for (let month = 0; month < 36; month++) {
      const shown = await web.web.evaluate(() =>
        [...document.querySelectorAll('[aria-label^="20"]')]
          .map(node => String(node.getAttribute('aria-label')))
          .filter(label => /^\d{4}-\d{2}-\d{2}$/.test(label))
      )
      if (shown.includes(day)) break
      await tapLabel(
        web,
        shown.length > 0 && shown[0] > day ? 'Previous month' : 'Next month'
      )
    }
    await web.m.tapOn({ css: labelCss(day), timeout: 15000 })
  }
  await tapText(web, 'Use this range')
}

/** The ranges' rows on the screen, title and year, in order. */
async function rangeRows(web: Web): Promise<string[]> {
  return await web.web.evaluate(() =>
    [...document.querySelectorAll('[data-testid="relationship-action-row"]')]
      .filter(row => row.closest('[aria-hidden="true"]') === null)
      .map(row =>
        [...row.querySelectorAll('div')]
          .filter(node => node.childElementCount === 0)
          .map(node => String(node.textContent))
          .filter(text => text !== 'Remove')
      )
      // A range's row: its dates, then its year or years.
      .filter(texts => /^\d{4}( – \d{4})?$/.test(texts[texts.length - 1]))
      .map(texts => texts.join(' / '))
  )
}

/** F4, from the `fields` stage (the legacy E3). */
async function divisionVenueField(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'fields')
  const paths = stagePaths(ids)
  const venueId = must(ids.venue, 'venue')
  const fieldId = must(ids.field, 'field')
  const setup = paths.division(ids.division)
  const divisionBlackouts = async (): Promise<string[]> =>
    (
      await api<{ settings: { blackouts: string[] } }>(
        web,
        'GET',
        `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`
      )
    ).settings.blackouts
  // The division: Apr 2 – Apr 5, then May 29 alone.
  await visit(setup)
  await pageHolds(web, 'Step 2: Blackout dates')
  await tapText(web, 'Add blackout dates')
  await chooseRange(web, '2027-04-02', '2027-04-05')
  await pageHolds(web, 'Apr 2 – Apr 5 · 4 days')
  await tapText(web, 'Add blackout dates')
  await chooseRange(web, '2027-05-29', '2027-05-29')
  await labelled(web, 'Remove blackout Saturday, May 29, 2027')
  await pageHolds(web, 'Blackout days saved.')
  await ctx.checkpoint('division-ranges', {
    readBack: async () => {
      expect(await rangeRows(web)).deep.equals([
        'Apr 2 – Apr 5 · 4 days / 2027',
        'May 29 / 2027'
      ])
      expect(await divisionBlackouts()).deep.equals([
        '2027-04-02',
        '2027-04-03',
        '2027-04-04',
        '2027-04-05',
        '2027-05-29'
      ])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('blackouts-after.png'))
  // Example Park: Dec 20 – Jan 2, across the year end.
  await visit(paths.venue)
  await pageHolds(web, 'Step 3: Blackout dates')
  await tapText(web, 'Add blackout dates')
  await chooseRange(web, '2026-12-20', '2027-01-02')
  await pageHolds(web, 'Dec 20 – Jan 2 · 14 days')
  await ctx.checkpoint('venue-range', {
    readBack: async () => {
      expect(await rangeRows(web)).deep.equals([
        'Dec 20 – Jan 2 · 14 days / 2026 – 2027'
      ])
      // The range shows the moment it is added: read until it is saved.
      await eventually(async () => {
        const venue = await api<{ defaultBlackouts: string[] }>(
          web,
          'GET',
          `/venues/${encodeURIComponent(venueId)}`
        )
        expect(venue.defaultBlackouts).length(14)
        expect([
          venue.defaultBlackouts[0],
          venue.defaultBlackouts[13]
        ]).deep.equals(['2026-12-20', '2027-01-02'])
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('venue-blackouts.png'))
  // Field 1: Mar 10 – Mar 11 of its own, under the venue's inherited range.
  await visit(paths.field)
  await pageHolds(web, 'The venue is also closed on these days:')
  await tapText(web, 'Add blackout dates')
  await chooseRange(web, '2027-03-10', '2027-03-11')
  await labelled(
    web,
    'Remove blackout Wednesday, March 10, 2027 – Thursday, March 11, 2027'
  )
  await ctx.checkpoint('field-ranges', {
    readBack: async () => {
      expect(await rangeRows(web)).deep.equals([
        'Dec 20 – Jan 2 · 14 days / 2026 – 2027',
        'Mar 10 – Mar 11 · 2 days / 2027'
      ])
    }
  })
  // The venue's range is read only on the field.
  await labelled(
    web,
    'Remove blackout Sunday, December 20, 2026 – Saturday, January 2, 2027',
    false
  )
  await web.m.takeScreenshot(ctx.artifact('field-blackouts.png'))
  // A reload never sends a change still waiting: the field's range is
  // saved before the page goes.
  await eventually(async () => {
    const venue = await api<{
      fields: Array<{ id: string; blackouts: string[] }>
    }>(web, 'GET', `/venues/${encodeURIComponent(venueId)}`)
    expect(
      venue.fields.find(field => field.id === fieldId)?.blackouts
    ).to.include.members(['2027-03-10', '2027-03-11'])
  })
  // Back on the division, the April range is removed whole.
  await visit(setup)
  await pageHolds(web, 'Apr 2 – Apr 5 · 4 days')
  await web.m.tapOn({
    css: labelCss(
      'Remove blackout Friday, April 2, 2027 – Monday, April 5, 2027'
    ),
    timeout: 15000
  })
  // While it saves the Remove actions hide, so wait for the save.
  await pageHolds(web, 'Blackout days saved.')
  await labelled(web, 'Remove blackout Saturday, May 29, 2027')
  await ctx.checkpoint('range-removed-whole', {
    readBack: async () => {
      expect(await rangeRows(web)).deep.equals(['May 29 / 2027'])
      expect(await divisionBlackouts()).deep.equals(['2027-05-29'])
    }
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/blackout-ranges',
  title:
    'Blackout days are entered as ranges for a division, a venue and a field, listed with day counts and removed whole',
  kind: 'e2e',
  covers: [
    'src/app/components/BlackoutDatesEditor.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/common/calendarDates.ts'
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'division-venue-field': divisionVenueField
  }
})
