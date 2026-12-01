import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  contains,
  control,
  fill,
  go,
  type Opened,
  openSettings,
  sql,
  tap
} from './settingsScreens'

/**
 * A group's city (`settingsCleanup.e2e.ts`'s E8–E10, E14, E27 and the
 * create-team location of E11–E25): the shared Location screen searches
 * cities through Google, saves the chosen one with its time zone, says so
 * when the lookup fails and recovers on a fresh search; team and league
 * creation use the same city search.
 *
 * Google is the stack's Places stand-in (`e2e/core/placesStub.ts`), with
 * this spec's cities scripted on it through `PUT /__e2e/places`; its time
 * zone lookup answers America/Chicago for every place. The script and the
 * refused lookup are the whole stack's, so the spec runs alone on it.
 */

const TORONTO_LOCALITY = {
  city: 'Toronto',
  region: 'Ontario',
  country: 'Canada',
  placeId: null,
  timezone: 'America/Toronto'
}

const CITIES = {
  austin: {
    id: 'e2e-settings-austin',
    displayName: { text: 'Austin' },
    formattedAddress: 'Austin, TX, USA',
    location: { latitude: 30.27, longitude: -97.74 },
    addressComponents: [
      { longText: 'Austin', types: ['locality'] },
      { longText: 'Texas', types: ['administrative_area_level_1'] },
      { longText: 'United States', types: ['country'] }
    ]
  },
  toronto: {
    id: 'e2e-settings-toronto',
    displayName: { text: 'Toronto' },
    formattedAddress: 'Toronto, ON, Canada',
    location: { latitude: 43.65, longitude: -79.38 },
    addressComponents: [
      { longText: 'Toronto', types: ['locality'] },
      { longText: 'Ontario', types: ['administrative_area_level_1'] },
      { longText: 'Canada', types: ['country'] }
    ]
  }
}

/** The queries the scenarios type, each finding its city on the stand-in. */
async function scriptCities(ctx: HarnessContext): Promise<void> {
  const routes = control(ctx)
  for (const [query, place] of [
    ['au', CITIES.austin],
    ['aus', CITIES.austin],
    ['austin', CITIES.austin],
    ['tor', CITIES.toronto],
    ['toronto', CITIES.toronto]
  ] as const)
    await routes.call('PUT', 'places', { query, answer: place })
}

/** Bluebirds in Toronto, its settings open. */
async function torontoTeam(ctx: HarnessContext): Promise<Opened> {
  await scriptCities(ctx)
  const opened = await openSettings(ctx)
  await sql(ctx, 'update teams set name = $2, locality = $3 where id = $1', [
    opened.ids.teamA,
    `Bluebirds ${opened.nonce}`,
    JSON.stringify(TORONTO_LOCALITY)
  ])
  await go(
    opened,
    opened.web,
    `/groups/team/${opened.ids.teamA}/settings`,
    'TEAM DETAILS'
  )
  return opened
}

/** Opens the Location screen from the team's city row, and reloads it there. */
async function openLocation(opened: Opened): Promise<void> {
  const { web } = opened
  await tap(web, 'Toronto, Ontario, Canada')
  await web.page.waitForSelector('[aria-label="City"]')
  await web.m.openLink({ link: web.page.url() })
  await web.page.waitForSelector('[aria-label="City"]')
}

async function savedLocality(
  ctx: HarnessContext,
  table: 'teams' | 'leagues',
  where: { id?: string; name?: string }
): Promise<Record<string, unknown>> {
  const [row] = await sql(
    ctx,
    `select id, locality from ${table} where ${where.id != null ? 'id' : 'name'} = $1`,
    [where.id ?? where.name]
  )
  return row
}

/** Creates a team or league through `/create/<kind>`, its city chosen by search. */
async function createWithCity(
  ctx: HarnessContext,
  kind: 'team' | 'league'
): Promise<{ opened: Opened; name: string; id: string }> {
  await scriptCities(ctx)
  const opened = await openSettings(ctx)
  const { web, nonce } = opened
  const noun = kind === 'team' ? 'Team' : 'League'
  const name =
    kind === 'team' ? `Orchard Owls ${nonce}` : `Lakeshore League ${nonce}`
  await go(opened, web, `/create/${kind}`, `Create ${noun}`)
  await fill(web, `${noun} name`, name)
  await tap(web, 'Continue')
  await tap(web, 'Location not set, Add a city')
  await fill(web, 'City', kind === 'team' ? 'tor' : 'aus')
  await web.m.tapOn({
    css: `[aria-label^="Choose ${kind === 'team' ? 'Toronto' : 'Austin'},"]`,
    timeout: 10000
  })
  await contains(web, 'Save to use')
  await tap(web, 'Save')
  await contains(web, kind === 'team' ? 'Toronto, Ontario' : 'Austin, Texas')
  await tap(web, 'Continue')
  await tap(web, 'Use initials')
  if (kind === 'team') {
    await tap(web, 'Continue')
    await contains(web, 'Add Team to Season or League')
  }
  await tap(web, `Create ${noun}`)
  await web.page.waitForFunction(
    () => !location.pathname.startsWith('/create/'),
    { timeout: 20000 }
  )
  const made = await savedLocality(ctx, kind === 'team' ? 'teams' : 'leagues', {
    name
  })
  const id = String(made.id)
  await go(opened, web, `/groups/${kind}/${id}/settings`, name)
  await web.m.openLink({ link: web.page.url() })
  await contains(web, name)
  return { opened, name, id }
}

export default defineHarness({
  id: 'account/settings/location',
  title:
    'A group’s city is found through Google, saved with its time zone, and survives a failed lookup',
  kind: 'e2e',
  covers: [
    'src/app/screens/LocationScreen.tsx',
    'src/app/screens/GroupLocationPage.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/server/routes/location.ts',
    'src/server/location/googlePlaces.ts'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'city-search-saves-timezone': async ctx => {
      const opened = await torontoTeam(ctx)
      const { web } = opened
      await ctx.checkpoint('team-settings-top', {
        expect: [{ text: 'TEAM DETAILS' }]
      })
      await openLocation(opened)
      await fill(web, 'City', 'au')
      await contains(web, 'Powered by Google')
      await ctx.checkpoint('location-screen', {
        expect: [{ text: '.*Powered by Google.*' }]
      })
      await fill(web, 'City', 'austin')
      await tap(web, 'Choose Austin, Texas, United States')
      await contains(web, 'Save to use Austin')
      await tap(web, 'Save')
      await contains(web, 'TEAM DETAILS')
      await contains(web, 'Austin, Texas')
      await ctx.checkpoint('austin-saved', {
        expect: [{ text: '.*Austin, Texas.*' }],
        readBack: async () => {
          const saved = await savedLocality(ctx, 'teams', {
            id: opened.ids.teamA
          })
          expect(saved.locality).include({
            city: 'Austin',
            timezone: 'America/Chicago'
          })
        }
      })
    },
    'suggestions-scroll-and-blur': async ctx => {
      const opened = await torontoTeam(ctx)
      await openLocation(opened)
      await fill(opened.web, 'City', 'au')
      await contains(opened.web, 'Powered by Google')
      // The legacy stub answered "au" with a list taller than the screen,
      // which scrolled on its own and took the keyboard away from City.
      throw new BlockedError(
        'waiting on lane 0: the Places stand-in scripts one place per query, so no suggestion list is long enough to scroll (E9: city-suggestions scrollTop > 0, City blurred)'
      )
    },
    'provider-failure-recovers': async ctx => {
      const opened = await torontoTeam(ctx)
      const { web } = opened
      await openLocation(opened)
      await fill(web, 'City', 'austin')
      await tap(web, 'Choose Austin, Texas, United States')
      await tap(web, 'Save')
      await contains(web, 'Austin, Texas')
      // The lookup fails, as the provider's would: a 4xx, which the page
      // treats as any failure, and which the console invariant allows.
      const routes = control(ctx)
      await routes.call('PUT', 'refuse', {
        method: 'GET',
        pattern: '^/api/v1/locations$',
        status: 424,
        body: { code: 'unavailable', message: 'City lookup is unavailable' }
      })
      try {
        await tap(web, 'Austin, Texas, United States')
        await web.page.waitForSelector('[aria-label="City"]')
        await web.m.openLink({ link: web.page.url() })
        await web.page.waitForSelector('[aria-label="City"]')
        await fill(web, 'City', 'aus')
        await contains(web, 'City lookup is unavailable. Try again.')
        await ctx.checkpoint('location-unavailable', {
          expect: [{ text: '.*City lookup is unavailable.*' }]
        })
      } finally {
        await routes.call('PUT', 'refuse', null)
      }
      await fill(web, 'City', 'austin')
      await tap(web, 'Choose Austin, Texas, United States')
      await contains(web, 'Save to use Austin')
      await tap(web, 'Cancel')
      await ctx.checkpoint('lookup-recovered', {
        expect: [{ text: '.*Austin, Texas.*' }]
      })
    },
    'create-league-with-city': async ctx => {
      const { id } = await createWithCity(ctx, 'league')
      await ctx.checkpoint('created-league-reloaded', {
        expect: [{ text: 'LEAGUE DETAILS' }],
        readBack: async () => {
          const made = await savedLocality(ctx, 'leagues', { id })
          expect((made.locality as { timezone: string }).timezone).equals(
            'America/Chicago'
          )
        }
      })
    },
    'create-team-with-city': async ctx => {
      const { id } = await createWithCity(ctx, 'team')
      await ctx.checkpoint('created-team-reloaded', {
        expect: [{ text: 'TEAM DETAILS' }],
        readBack: async () => {
          const made = await savedLocality(ctx, 'teams', { id })
          expect(made.locality).include({ city: 'Toronto' })
        }
      })
      throw new BlockedError(
        'waiting on lane 0: the Places stand-in answers every time zone lookup with America/Chicago, so a Toronto team cannot be shown to keep America/Toronto (E14)'
      )
    },
    'create-team-location': async ctx => {
      await scriptCities(ctx)
      const opened = await openSettings(ctx)
      const { web, nonce } = opened
      await go(opened, web, '/create/team', 'Create Team')
      await fill(web, 'Team name', `Wrens ${nonce}`)
      await tap(web, 'Continue')
      await tap(web, 'Location not set, Add a city')
      await fill(web, 'City', 'tor')
      await web.m.tapOn({
        css: '[aria-label^="Choose Toronto"]',
        timeout: 10000
      })
      await contains(web, 'Save to use Toronto')
      await tap(web, 'Save')
      await contains(web, 'Toronto, Ontario')
      await ctx.checkpoint('create-team-location', {
        expect: [{ text: '.*Toronto, Ontario.*' }]
      })
    },
    'live-google-places': async () => {
      throw new BlockedError(
        'waiting on lane 0: no stack service sends Places lookups to Google with a caller key (google-maps sets only the web map key); E27 searched austin and toronto live and saved America/Chicago and America/Toronto'
      )
    }
  }
})
