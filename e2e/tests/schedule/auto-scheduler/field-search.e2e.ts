import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  EXAMPLE_PARK_POINT,
  fillLabel,
  labelled,
  literal,
  nodesOf,
  openStageApp,
  openStageWeb,
  pageHolds,
  stagePaths,
  type StageWorld
} from '../../../rigs/schedule/divisionStages'

/**
 * A Field Manager search lists at least ten places, the person's own venue
 * first, from a Google search for twenty near their position (legacy F7 and
 * I1's search, `src/app/autoSchedulerFixes{,IOS}.e2e.ts`). On the iPhone,
 * with location refused, no row shows a distance from the device.
 */

/** The invented parks Google finds after Example Park (`src/test/googlePlacesStub.ts`). */
const MORE_PARKS = [
  'Alder Park',
  'Birch Park',
  'Cedar Park',
  'Dogwood Park',
  'Elm Park',
  'Fir Park',
  'Ginkgo Park',
  'Hazel Park',
  'Ironwood Park',
  'Juniper Park',
  'Linden Park'
]

/** The point the web scenario grants the page, near Example Park. */
const NEAR = { latitude: 40.0, longitude: -75.2 }

/**
 * The stack's Places stand-in answers a scripted query with one place
 * (`PUT /__e2e/places`, `e2e/faults/standIns.ts`) and keeps no request
 * bodies. These scenarios need a text search for the park to answer twelve
 * parks, the world's Example Park by its place id first, and six street
 * addresses a venue search drops, as the legacy stub did; and the bodies of
 * the searches the server sent, for their page size and location bias.
 */
function needsPlacesList(): void {
  throw new BlockedError(
    'waiting on lane 0: the Places stand-in must answer a scripted text search with a list of places and keep the bodies it was sent (PUT /__e2e/places { query, answers }, GET /__e2e/places/requests)'
  )
}

/** The parks the stand-in is to answer for the park's name. */
async function scriptParks(
  ctx: HarnessContext,
  world: StageWorld
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  const venues = await control.sql(
    'select google_place_id from venues where id = $1',
    [world.ids.venue]
  )
  await control.call('PUT', 'places', {
    query: world.names.park,
    answers: [
      {
        id: String(venues.rows[0].google_place_id),
        displayName: { text: world.names.park },
        formattedAddress: '1 Example Way, Demo City',
        primaryType: 'park',
        location: EXAMPLE_PARK_POINT
      },
      ...MORE_PARKS.map((name, index) => ({
        id: `${name.toLowerCase().replace(' ', '-')}-${world.manifest.nonce}`,
        displayName: { text: name },
        formattedAddress: `${index + 2} Park Row, Demo City`,
        primaryType: 'park',
        location: {
          latitude: EXAMPLE_PARK_POINT.latitude + (index + 1) / 100,
          longitude: EXAMPLE_PARK_POINT.longitude
        }
      })),
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `street-${index}-${world.manifest.nonce}`,
        displayName: { text: `Demo Way ${index}` },
        formattedAddress: `${index + 2} Demo Way, Demo City`,
        primaryType: 'street_address',
        location: { latitude: 34, longitude: 12 }
      }))
    ]
  })
}

/** F7 on the web, from the `park` stage (the legacy E2). */
async function webSearch(ctx: HarnessContext): Promise<void> {
  needsPlacesList()
  const stage = await openStageWeb(ctx, 'park')
  const { web, ids, names, visit } = stage
  await scriptParks(ctx, stage)
  // Grants the page its position too; a leased browser refuses the grant on
  // its own.
  await web.m.setLocation({
    latitude: String(NEAR.latitude),
    longitude: String(NEAR.longitude)
  })
  const since = Date.now()
  await visit(stagePaths(ids).fieldManager)
  await pageHolds(web, 'Field Manager')
  // One league's venues alone, until a search; its position is read
  // meanwhile, and sorts what a search finds.
  await labelled(web, `Open ${names.park}`)
  await fillLabel(web, 'Search venues', names.park)
  await web.web.waitFor(
    () =>
      document.querySelector('[aria-label="Loading venues"]') === null &&
      document.querySelector('[aria-label="Open Linden Park"]') !== null,
    { timeout: 15000 }
  )
  await ctx.checkpoint('ten-places-own-first', {
    readBack: async () => {
      // The scene on top: the Auto-Scheduler beneath it stays mounted, with
      // its "Open <division>" links (a86703d7e).
      const rows = await web.web.evaluate(() =>
        [
          ...document.querySelectorAll(
            '[data-scene-role="top"] [aria-label^="Open "]'
          )
        ]
          .map(node =>
            String(node.getAttribute('aria-label')).slice('Open '.length)
          )
          // The header's link back to the Field Manager is not a venue row.
          .filter(name => name !== 'the Field Manager')
      )
      // The world's four other leagues each claimed a park of the same name.
      expect(rows).deep.equals([
        ...Array.from({ length: 5 }, () => names.park),
        ...MORE_PARKS
      ])
      expect(rows.length).greaterThanOrEqual(10)
      const headers = await web.web.evaluate(() =>
        [...document.querySelectorAll('[role="heading"]')].map(node =>
          String(node.textContent)
        )
      )
      expect(headers).includes(`${names.league} venues`)
      expect(headers).includes('Unclaimed venues')
      // The registry's Example Park leads, under the league's own venues.
      const own = await web.web.evaluate((label: string) => {
        const row = document.querySelector(`[aria-label="${label}"]`)
        return row === null ? '' : String(row.textContent)
      }, `Open ${names.park}`)
      expect(own).includes(names.league)
      // What the server asked Google: twenty places, near the granted point.
      const control = ctx.stack.control!
      const searches = (
        (await control.call('GET', `places/requests?since=${since}`)) as {
          requests: Array<{ path: string; body: unknown }>
        }
      ).requests
        .filter(call => call.path === '/v1/places:searchText')
        .map(call => call.body)
      expect(searches.length).greaterThan(0)
      for (const body of searches) expect(body).property('pageSize', 20)
      expect(searches[searches.length - 1]).deep.equals({
        textQuery: names.park,
        languageCode: 'en',
        pageSize: 20,
        locationBias: { circle: { center: NEAR, radius: 50000 } }
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-search-after.png'))
}

/** I1's search on the iPhone, from the `park` stage, location refused. */
async function phoneSearch(ctx: HarnessContext): Promise<void> {
  needsPlacesList()
  const stage = await openStageApp(ctx, 'park')
  const { m, ids, names, visit } = stage
  await scriptParks(ctx, stage)
  await visit(stagePaths(ids).fieldManager)
  await m.assertVisible({ text: 'Field Manager', timeout: 20000 })
  await m.tapOn({ text: 'Search venues', timeout: 15000 })
  await m.inputText({ text: names.park })
  await m.assertVisible({ text: literal(`Open ${names.park}`), timeout: 20000 })
  // Under the world's four other parks of the same name.
  await m.hideKeyboard()
  await m.scrollUntilVisible({
    element: { text: `Open ${MORE_PARKS[0]}` },
    timeout: 20000
  })
  const all = [names.park, ...MORE_PARKS]
  const distances = async (): Promise<string[]> =>
    (await nodesOf(m))
      .map(node => node.text ?? '')
      .filter(text => /\d km\b/.test(text))
  // With location refused, no row shows a distance from the device.
  expect(await distances(), 'a distance from the device').deep.equals([])
  await m.takeScreenshot(ctx.artifact('field-search-ios-after.png'))
  // The list may run past the screen: gather every row while scrolling.
  const rows: string[] = []
  const gather = async (): Promise<void> => {
    for (const node of await nodesOf(m)) {
      const name = /^Open (.+)$/.exec(node.text ?? '')?.[1]
      if (
        name != null &&
        node.bounds != null &&
        node.bounds.height > 0 &&
        all.includes(name) &&
        !rows.includes(name)
      )
        rows.push(name)
    }
  }
  await gather()
  const last = MORE_PARKS[MORE_PARKS.length - 1]
  // Read below the screen's end too, where it is not yet seen.
  await m.scrollUntilVisible({
    element: { text: `Open ${last}` },
    centerElement: true,
    timeout: 20000
  })
  await m.waitForAnimationToEnd()
  await gather()
  await ctx.checkpoint(
    'ten-places-own-first',
    {
      expect: [{ text: `Open ${last}` }],
      readBack: async () => {
        expect(rows).deep.equals(all)
        expect(rows.length).greaterThanOrEqual(10)
        expect(
          await distances(),
          'a distance from the device at the end of the list'
        ).deep.equals([])
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('field-search-ios-end.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/field-search',
  title:
    "A Field Manager search lists at least ten places, the person's own venue first, from a Google search for twenty near them",
  kind: 'e2e',
  covers: [
    'src/app/screens/FieldManagerScreen.tsx',
    'src/server/location/googlePlaces.ts',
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
    'nearby-places': async ctx => {
      if (ctx.surface === 'web-chromium') await webSearch(ctx)
      else if (ctx.surface === 'ios-app') await phoneSearch(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
