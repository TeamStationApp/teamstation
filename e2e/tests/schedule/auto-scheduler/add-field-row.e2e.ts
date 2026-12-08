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
  tapText
} from '../../../rigs/schedule/divisionStages'

/**
 * A venue with no fields offers a whole "Add field" row in place of the
 * header's Add (legacy F5 and I3b, `src/app/autoSchedulerFixes{,IOS}.e2e.ts`).
 * On the web, Add field lists T-ball and 46/60 as two sizes, the row gives way
 * to the header's Add once a field exists, and a day turned open fills 9 to
 * 5. On the iPhone the row's icon tile draws its plus from the app's icon
 * font.
 */

type Web = Parameters<typeof api>[0]

/** What each control labelled "Add field" reads, in page order. */
async function addFieldControls(web: Web): Promise<string[]> {
  return await web.page.evaluate(() =>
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
  await visit(venuePath)
  await pageHolds(web, 'Time Windows')
  // The row: its plus tile (the web draws the icon from its name), its title
  // and its chevron; and no header Add beside it.
  await labelled(web, 'Add field')
  await ctx.checkpoint('add-field-row', {
    readBack: async () => {
      expect(await addFieldControls(web)).deep.equals([
        'addAdd fieldchevron_right'
      ])
      expect(await pageText(web)).not.includes('No fields yet')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('venue-empty-after.png'))
  // Add field's sizes: T-ball and 46/60 apart.
  await web.m.tapOn({ css: labelCss('Add field'), timeout: 15000 })
  await pageHolds(web, 'The sizes it can be set up in.')
  await labelled(web, 'T-ball')
  await labelled(web, '46/60')
  await ctx.checkpoint('field-sizes', {
    readBack: async () => {
      expect(
        await web.page.evaluate(() =>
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
  // With a field, the row is gone and the header's Add is back.
  await web.page.waitForFunction(
    () =>
      [...document.querySelectorAll('[aria-label="Add field"]')].map(
        node => node.textContent
      )[0] === 'Add',
    { timeout: 15000 }
  )
  await ctx.checkpoint('header-add-back', {
    readBack: async () => {
      expect(await addFieldControls(web)).deep.equals(['Add'])
      expect(await labelText(web, 'Open Tee Field')).equals('Tee FieldT-ball')
      const venue = await api<{
        fields: Array<{ name: string; sizes: string[] }>
      }>(web, 'GET', `/venues/${encodeURIComponent(venueId)}`)
      expect(venue.fields.map(field => [field.name, field.sizes])).deep.equals([
        ['Tee Field', ['T-ball']]
      ])
    }
  })
  // Monday, opened from Closed, fills 9:00 AM to 5:00 PM.
  await web.m.tapOn({
    css: labelCss('Default hours from Existing hours: Monday, Closed'),
    timeout: 15000
  })
  await pageHolds(web, 'Done')
  await tapText(web, 'Open')
  await labelled(web, 'Opens 9:00 AM')
  await labelled(web, 'Closes 5:00 PM')
  await web.m.takeScreenshot(ctx.artifact('hours-default-after.png'))
  await tapText(web, 'Done')
  await pageHolds(web, 'Hours saved.')
  await ctx.checkpoint('monday-nine-to-five', {
    readBack: async () => {
      const hours = await api<{ defaultWindows: Array<{ hours: unknown[] }> }>(
        web,
        'GET',
        `/venues/${encodeURIComponent(venueId)}`
      )
      expect(hours.defaultWindows[0].hours).deep.equals([
        { weekday: 1, start: '09:00', end: '17:00' }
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
    element: { text: 'FIELDS' },
    centerElement: true,
    timeout: 20000
  })
  await m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'add-field-row',
    {
      expect: [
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
  await m.takeScreenshot(ctx.artifact('venue-empty-ios-after.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/add-field-row',
  title:
    'A venue with no fields offers a whole Add field row, whose sizes list T-ball and 46/60 apart, and a day turned open fills 9 to 5',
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
