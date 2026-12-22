import { expect } from 'chai'

import type { VenueDetail } from '../../../../src/common/venues'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  fieldsRowCss,
  fillLabel,
  labelCss,
  labelled,
  must,
  openPractices,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  DESKTOP,
  gone,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

async function addWithoutSize(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup', {
    size: DESKTOP
  })
  await web.resize(DESKTOP)
  const venuePath = '/venues/' + must(ids.venue, 'venue')
  const name = 'North practice area'
  const park = names.park + ' practice grounds'
  const paths = stagePaths(ids)
  await api(web, 'PUT', venuePath, {
    name: park,
    defaultTimedBlackouts: [
      { date: '2027-04-04', start: '09:00', end: '13:00' }
    ]
  })

  await visit(paths.scheduler)
  await tapUncovered(web.m, fieldsRowCss(ids.league))
  await tapUncovered(web.m, labelCss('Open ' + park))
  await web.page.waitForFunction(
    (path: string) => location.pathname === path,
    { timeout: 15000 },
    paths.venue
  )
  const closure = 'Apr 4, 9:00 AM – 1:00 PM'
  await pageHolds(web, closure)
  await web.m.scrollUntilVisible({
    element: { text: closure },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('venue-timed-closure.png'))
  await tapLabel(web, 'Add field')
  await fillLabel(web, 'Field name', name)
  await web.m.takeScreenshot(ctx.artifact('venue-screen-after.png'))
  await tapText(web, 'Add field')
  await pageHolds(web, name + ' added.')
  const venue = await api<VenueDetail>(web, 'GET', venuePath)
  const added = venue.fields.find(field => field.name === name)
  expect(added?.sizes).deep.equals([])
  await tapLabel(web, 'Open ' + name)
  await pageHolds(web, 'Practice only')
  await pageHolds(web, 'League time windows')
  await web.m.scrollUntilVisible({
    element: { text: 'Practice only' },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('field-screen-after.png'))
  // No league has times for the new field yet: the list is empty, with the
  // pill that adds the league's own.
  await web.m.scrollUntilVisible({
    element: { css: labelCss('Add time windows for ' + names.league) },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('practice-only-league-hours.png'))

  await visit(paths.division(ids.division))
  await tapLabel(web, 'Add a field from the registry')
  await pageHolds(web, 'Choose field')
  await fillLabel(web, 'Search venues', park)
  // The venue offers one game field, Field 1, so its tap chooses it; the
  // sizeless practice area is never offered for games.
  await tapLabel(web, park + ', ' + venue.address)
  await gone(web.page, 'Choose field')
  await labelled(web, park + '/Field 1')
  await ctx.checkpoint('game-picker-omits-sizeless-field', {
    readBack: async () => {
      await labelled(web, park + '/Field 1')
      expect(await pageText(web)).not.includes(name)
    }
  })
  await visit(paths.division(ids.division))
  await openPractices(web)
  await pageHolds(web, name)
  await ctx.checkpoint('division-practice-list-includes-sizeless-field', {
    readBack: async () => {
      await pageHolds(web, 'Step 1: Select practice fields')
      const checked = await web.page.evaluate(
        (label: string) => {
          const field = document.querySelector(
            '[role="checkbox"][aria-label="' + label + '"]'
          )
          return field === null ? null : field.getAttribute('aria-checked')
        },
        park + '/' + name
      )
      expect(checked).equals('false')
    }
  })
}

export default defineHarness({
  id: 'schedule/auto-scheduler/practice-only-field',
  title:
    'A practice-only field can be saved without a size and stays out of game choices',
  kind: 'e2e',
  covers: [
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/LeagueTimeWindowsList.tsx',
    'src/app/screens/FieldPickerScene.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx'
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
  scenarios: { 'add-without-size': addWithoutSize }
})
