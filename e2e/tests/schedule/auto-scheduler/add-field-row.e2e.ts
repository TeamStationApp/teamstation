import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  fillLabel,
  labelCss,
  labelled,
  labelText,
  must,
  nodesOf,
  openStageApp,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import { readerOf, weekSaved } from '../../../rigs/schedule/schedulerSteps'

/**
 * A venue's fields end with a whole "Add field" row, and its header has no Add
 * (legacy F5 and I3b, `src/app/autoSchedulerFixes{,IOS}.e2e.ts`). A new venue
 * already holds its Main field, so the row sits under it. On the web, Add
 * field lists T-ball and 46/60 as two sizes, the row stays under the fields
 * once another is added, and a day turned on is open all day. On the iPhone
 * the row's icon tile draws its plus from the app's icon font.
 */

type Web = Parameters<typeof api>[0]

/** What each control labelled "Add field" reads, in page order. */
async function addFieldControls(web: Web): Promise<string[]> {
  return await web.web.evaluate(() =>
    [...document.querySelectorAll('[aria-label="Add field"]')].map(node =>
      String(node.textContent)
    )
  )
}

/** F5 on the web, from the `park` stage (the legacy E2). */
async function webVenue(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'park')
  const venueId = must(ids.venue, 'venue')
  const venuePath = stagePaths(ids).venue
  // The park is made with no date windows, which is open all day. Monday is
  // turned on in its one undated window, so that window is given, every day
  // off, as a venue saved with no hours held one.
  await api(web, 'PUT', `/venues/${encodeURIComponent(venueId)}`, {
    defaultWindows: [{ from: '0001-01-01', hours: [] }]
  })
  await visit(venuePath)
  await pageHolds(web, 'Step 2: Date windows')
  // The row: its plus tile (the web draws the icon from its name), its title
  // and its chevron, under the venue's Main field; and no header Add.
  await labelled(web, 'Add field')
  await ctx.checkpoint('add-field-row', {
    readBack: async () => {
      expect(await addFieldControls(web)).deep.equals([
        'addAdd fieldchevron_right'
      ])
      // The venue's only field keeps its chevron, with no Delete.
      expect(await labelText(web, 'Open Main field')).equals(
        'Main fieldPractice onlychevron_right'
      )
      expect(await pageText(web)).not.includes('No fields yet')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('venue-add-field-row.png'))
  // Add field's sizes: T-ball and 46/60 apart.
  await web.m.tapOn({ css: labelCss('Add field'), timeout: 15000 })
  await pageHolds(web, 'The sizes it can be set up in.')
  await labelled(web, 'T-ball')
  await labelled(web, '46/60')
  await ctx.checkpoint('field-sizes', {
    readBack: async () => {
      expect(
        await web.web.evaluate(() =>
          [...document.querySelectorAll('[role="checkbox"]')].map(node =>
            node.getAttribute('aria-label')
          )
        )
      ).deep.equals(['T-ball', '46/60 MP', '46/60', '50/70', '55/80', '60/90'])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-sizes-after.png'))
  await fillLabel(web, 'Field name', 'Tee Field')
  await web.m.tapOn({ css: labelCss('T-ball'), timeout: 15000 })
  await tapText(web, 'Add field')
  await pageHolds(web, 'Tee Field added.')
  // With another field, the row stays under the fields, and no header Add.
  await labelled(web, 'Open Tee Field')
  await ctx.checkpoint('add-row-stays', {
    readBack: async () => {
      expect(await addFieldControls(web)).deep.equals([
        'addAdd fieldchevron_right'
      ])
      expect(await labelText(web, 'Open Tee Field')).equals('Tee FieldT-ball')
      const venue = await api<{
        fields: Array<{ name: string; sizes: string[] }>
      }>(web, 'GET', `/venues/${encodeURIComponent(venueId)}`)
      expect(venue.fields.map(field => [field.name, field.sizes])).deep.equals([
        ['Main field', []],
        ['Tee Field', ['T-ball']]
      ])
    }
  })
  // Monday, turned on with its day button, is open all day.
  await tapLabel(web, 'Default hours from Existing hours: Monday')
  await labelled(
    web,
    'Default hours from Existing hours: Monday, 12:00 AM to 12:00 AM'
  )
  await web.m.takeScreenshot(ctx.artifact('hours-default-after.png'))
  await weekSaved(readerOf(web))
  await pageHolds(web, 'Hours saved.')
  await ctx.checkpoint('monday-all-day', {
    readBack: async () => {
      const hours = await api<{ defaultWindows: Array<{ hours: unknown[] }> }>(
        web,
        'GET',
        `/venues/${encodeURIComponent(venueId)}`
      )
      expect(hours.defaultWindows[0].hours).deep.equals([
        { weekday: 1, start: '00:00', end: '24:00' }
      ])
    }
  })
}

/** I3b on the iPhone, from the `park` stage. */
async function phoneVenue(ctx: HarnessContext): Promise<void> {
  const { m, ids, visit } = await openStageApp(ctx, 'park')
  must(ids.venue, 'venue')
  await visit(stagePaths(ids).venue)
  await m.scrollUntilVisible({
    element: { text: 'Step 1: Fields' },
    centerElement: true,
    timeout: 20000
  })
  await m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'add-field-row',
    {
      expect: [
        { text: 'Main field', timeout: 20000 },
        { text: 'Add field', timeout: 20000 },
        { text: '.*No fields yet.*', absent: true }
      ],
      readBack: async () => {
        const row = (await nodesOf(m)).find(
          node => node.text === 'Add field' && node.bounds != null
        )
        expect(row, 'the Add field row').not.equals(undefined)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('venue-add-field-row-ios.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/add-field-row',
  title:
    'A venue’s fields end with a whole Add field row, whose sizes list T-ball and 46/60 apart, and a day turned on is open all day',
  kind: 'e2e',
  covers: [
    'src/app/screens/VenueScreen.tsx',
    'src/common/venues.ts',
    'src/server/venues/venues.ts'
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
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'empty-venue-add-field': async ctx => {
      if (ctx.surface === 'web-chromium') await webVenue(ctx)
      else if (ctx.surface === 'ios-app') await phoneVenue(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
