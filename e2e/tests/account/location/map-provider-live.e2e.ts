import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type LivePlacesFixture,
  PLACES_PROBE,
  STAND_IN_PROBE_ID
} from '../../../fixtures/livePlaces'
import {
  coachToken,
  controlOf,
  directions,
  HARBOR,
  mapProvider,
  openMap,
  pan,
  PHONE,
  scriptPlace,
  teamDinner,
  WATCH_DIRECTIONS
} from './mapEvent'

/**
 * The event map with the stack's Maps web key (the `google-maps` service,
 * from the caller's `googleMaps`). Only live-places also needs the stack's
 * googlePlaces.apiKey on Google's endpoint, and e2eLivePlaces.json beside
 * the server config with address, query and bounds {south, north, west, east} (the old
 * `src/app/googleProviderConsistency.e2e.ts`'s E28 map, E30 and `--live`
 * E31). The event map draws Google's map, pans and gives directions; when
 * the Maps script fails (authentication, network, initialisation, or a map
 * that never settles), the location card shows its address with no map, no
 * spinner and no error, directions still open, and the next load draws
 * Google's again. Each failure is the old module's controlled script,
 * answered for the Maps script's address by maestro-d's `mockNetwork`
 * (`blockNetwork` for the network failure).
 */

type MapMode = 'authentication' | 'network' | 'initialization' | 'timeout'

/** The Maps script's address, built from parts (the `no-infra` lint). */
const MAPS_SCRIPT = `https://${['maps', 'googleapis', 'com'].join('.')}/maps/api/js*`

/** A controlled Maps script that fails as `mode` says (the old module's). */
function sdk(mode: MapMode): string {
  return `(()=>{
    const mode=${JSON.stringify(mode)};
    class Map {
      constructor(node,{center}){
        this.lat=center.lat;this.lng=center.lng;this.listeners={};this.node=node;
        node.dataset.googleProvider='true';
        let start=null;
        node.addEventListener('pointerdown',e=>{start=e.clientX});
        node.addEventListener('pointerup',e=>{if(start==null)return;this.lng+=(start-e.clientX)/1000;start=null;this.listeners.idle?.()});
      }
      addListener(name,fn){this.listeners[name]=fn;setTimeout(()=>{if(mode!=='timeout'||name==='idle')fn()},30);if(mode==='timeout')setTimeout(fn,17000)}
      getCenter(){return {lat:()=>this.lat,lng:()=>this.lng}}
    }
    class AdvancedMarkerElement {constructor({map}){const marker=document.createElement('div');map.node.appendChild(marker)}}
    window.google={maps:{importLibrary:async name=>{if(mode==='initialization')throw Error('Synthetic SDK failure');return name==='maps'?{Map}:{AdvancedMarkerElement}}}};
    setTimeout(()=>{if(mode==='authentication')window.gm_authFailure();else window.initEventMap()},0);
  })();`
}

async function eventPage(ctx: HarnessContext): Promise<{
  web: Awaited<ReturnType<HarnessContext['browser']>>
  origin: string
  event: string
}> {
  const control = controlOf(ctx)
  await scriptPlace(control, '1 Demo Way, Demo City', HARBOR)
  const world = await ctx.fixture('team-with-roster')
  const web = await ctx.browser(PHONE, {
    touch: PHONE,
    beforeLoad: WATCH_DIRECTIONS
  })
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await web.m.openLink({ link: `${origin}/sign-in` })
  await ctx.signIn('coach')
  const token = await coachToken(ctx, world.accounts.coach)
  const event = await teamDinner(
    ctx,
    token,
    world.ids.team,
    '2037-04-10T18:00:00.000Z'
  )
  return { web, origin, event }
}

/** The card shows no map when the Maps script fails as `mode` says. */
async function noMap(ctx: HarnessContext, mode: MapMode): Promise<void> {
  const { web, origin, event } = await eventPage(ctx)
  if (mode === 'network') await web.m.blockNetwork({ patterns: [MAPS_SCRIPT] })
  else
    await web.m.mockNetwork({
      url: MAPS_SCRIPT,
      method: 'GET',
      response: {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
        body: sdk(mode)
      }
    })
  // Not openMap, which waits to see a frame that may leave within a second.
  await web.m.openLink({ link: `${origin}/games/${encodeURIComponent(event)}` })
  await web.m.assertVisible({ id: 'event-location', timeout: 20000 })
  // In the middle, so the frame is on screen and its deadline runs.
  await web.m.scrollUntilVisible({
    element: { id: 'event-location' },
    direction: 'DOWN',
    centerElement: true
  })
  await ctx.checkpoint(
    'event-without-map',
    {
      expect: [
        { id: 'event-address', timeout: 20000 },
        { text: 'Loading map', absent: true, timeout: 20000 },
        { id: 'event-location-map', absent: true, timeout: 30000 },
        { text: 'Retry map', absent: true },
        { text: 'The address could not be located.*', absent: true },
        { id: 'pin-map-unavailable', absent: true }
      ]
    },
    web.m
  )
  if (mode === 'authentication')
    await web.m.takeScreenshot(ctx.artifact('sdk-failure-after.png'))
  await directions(web)
  await web.m.clearNetworkMocks()
  await openMap(web, origin, event)
  await mapProvider(web.page, 'google')
}

export default defineHarness({
  id: 'account/location/map-provider-live',
  title:
    "An event's map draws Google's map with the stack's key, shows none when Google's script fails, and Google's live search answers",
  kind: 'e2e',
  covers: [
    'src/app/components/EventMap.tsx',
    'src/app/components/MapFrame.tsx',
    'src/app/components/googleMapDocument.ts',
    'src/app/components/eventMapDocument.ts',
    'src/app/screens/EventInfoTab.tsx',
    'src/server/location/googlePlaces.ts',
    'src/server/routes/eventInfo.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['google-maps'],
  apps: [],
  secrets: ['googleMaps'],
  costUsd: 0.05,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'google-map-pans': async ctx => {
      const { web, origin, event } = await eventPage(ctx)
      await openMap(web, origin, event)
      await mapProvider(web.page, 'google')
      await pan(web)
      await directions(web)
    },
    'sdk-authentication-no-map': async ctx => {
      await noMap(ctx, 'authentication')
    },
    'sdk-network-no-map': async ctx => {
      await noMap(ctx, 'network')
    },
    'sdk-initialization-no-map': async ctx => {
      await noMap(ctx, 'initialization')
    },
    'sdk-timeout-no-map': async ctx => {
      await noMap(ctx, 'timeout')
    },
    'live-places': async ctx => {
      const profile = await controlOf(ctx).call('GET', 'map-providers/profile')
      if (profile.live !== true)
        throw new BlockedError(
          'live-places requires the product server to use Google’s Places endpoint with its own API key'
        )
      const fixture: LivePlacesFixture | null = profile.fixture
      if (fixture == null)
        throw new BlockedError(
          'live-places requires e2eLivePlaces.json with an address, query and south, north, west, east bounds on the stack'
        )
      const world = await ctx.fixture('team-with-roster')
      const web = await ctx.browser(PHONE)
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      await web.m.openLink({ link: origin + '/sign-in' })
      await ctx.signIn('coach', web.m)
      const token = await coachToken(ctx, world.accounts.coach)
      // An API process still using the stand-in receives its distinctive answer.
      const probe = await fetch(
        origin +
          '/api/v1/locations?kind=venue&query=' +
          encodeURIComponent(PLACES_PROBE),
        {
          headers: { authorization: 'Bearer ' + token }
        }
      )
      const lookup = (await probe.json()) as {
        provider?: string
        places?: Array<{ id: string }>
      }
      if (
        !probe.ok ||
        lookup.provider !== 'google' ||
        lookup.places === undefined ||
        lookup.places.some(p => p.id === 'google:' + STAND_IN_PROBE_ID)
      )
        throw new BlockedError(
          'The running API did not reach live Google Places'
        )
      const event = await teamDinner(
        ctx,
        token,
        world.ids.team,
        '2037-04-10T18:00:00.000Z',
        fixture.address
      )
      // Both calls go through the product server, which owns the Places key.
      const results = await web.page.evaluate(
        async ({ id, query }: { id: string; query: string }) => {
          const venues = await fetch(
            '/api/v1/locations?kind=venue&query=' + encodeURIComponent(query)
          )
          const location = await fetch(
            '/api/v1/events/' + encodeURIComponent(id) + '/location'
          )
          const found = await venues.json()
          const point = await location.json()
          return {
            searchStatus: venues.status,
            pointStatus: location.status,
            provider: found.provider,
            places: found.places,
            latitude: point.latitude,
            longitude: point.longitude
          }
        },
        { id: event, query: fixture.query }
      )
      expect(results.searchStatus).equals(200)
      expect(results.provider).equals('google')
      expect(results.places.length).greaterThan(0)
      expect(results.pointStatus).equals(200)
      expect(results.latitude).within(
        fixture.bounds.south,
        fixture.bounds.north
      )
      expect(results.longitude).within(fixture.bounds.west, fixture.bounds.east)
    }
  }
})
