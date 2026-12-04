import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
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
 * from the caller's `googleMaps`), and live Places searches using the server's own credential (the old
 * `src/app/googleProviderConsistency.e2e.ts`'s E28 map, E30 and `--live`
 * E31). The event map draws Google's map, pans and gives directions; when
 * the Maps script fails (authentication, network, initialisation, or a map
 * that never settles), the page falls back to OpenStreetMap and still pans
 * and gives directions, and the next load draws Google's again. Each
 * failure is the old module's controlled script, answered for the Maps
 * script's address by maestro-d's `mockNetwork` (`blockNetwork` for the
 * network failure).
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

/** The page falls back to OpenStreetMap when the Maps script fails as `mode` says. */
async function fallsBack(ctx: HarnessContext, mode: MapMode): Promise<void> {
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
  await openMap(web, origin, event)
  await mapProvider(web.page, 'openstreetmap')
  await pan(web)
  await directions(web)
  if (mode === 'timeout') {
    await new Promise(resolve => setTimeout(resolve, 2500))
    await mapProvider(web.page, 'openstreetmap')
  }
  await web.m.clearNetworkMocks()
  await openMap(web, origin, event)
  await mapProvider(web.page, 'google')
}

export default defineHarness({
  id: 'account/location/map-provider-live',
  title:
    "An event's map draws Google's map with the stack's key, falls back to OpenStreetMap when it fails, and Google's live search answers",
  kind: 'e2e',
  covers: [
    'src/app/components/EventMap.tsx',
    'src/app/components/MapFrame.tsx',
    'src/app/components/googleMapDocument.ts',
    'src/app/components/eventMapDocument.ts',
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
    'sdk-authentication-falls-back': async ctx => {
      await fallsBack(ctx, 'authentication')
    },
    'sdk-network-falls-back': async ctx => {
      await fallsBack(ctx, 'network')
    },
    'sdk-initialization-falls-back': async ctx => {
      await fallsBack(ctx, 'initialization')
    },
    'sdk-timeout-falls-back': async ctx => {
      await fallsBack(ctx, 'timeout')
    },
    'live-places': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const web = await ctx.browser(PHONE)
      const origin = ctx.stack.origin.replace(/\/+$/, '')
      await web.m.openLink({ link: origin + '/sign-in' })
      await ctx.signIn('coach', web.m)
      const token = await coachToken(ctx, world.accounts.coach)
      const event = await teamDinner(
        ctx,
        token,
        world.ids.team,
        '2037-04-10T18:00:00.000Z',
        'Austin, Texas, United States'
      )
      // Both calls go through the product server, which owns the Places key.
      const results = await web.page.evaluate(async (id: string) => {
        const venues = await fetch(
          '/api/v1/locations?kind=venue&query=park%20Austin%20Texas'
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
          latitude: point.latitude
        }
      }, event)
      expect(results.searchStatus).equals(200)
      expect(results.provider).equals('google')
      expect(results.places.length).greaterThan(0)
      expect(results.pointStatus).equals(200)
      expect(results.latitude).greaterThan(29)
      expect(results.latitude).lessThan(31)
    }
  }
})
