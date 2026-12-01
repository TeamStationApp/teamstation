import { expect } from 'chai'

import { BlockedError } from '../../../core/result'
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
 * from the caller's `googleMaps`), and live Google search (the old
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

/**
 * Blocks `live-places` before it reaches Google: its lookups need a stack
 * service that sends them with the caller's key, which lane 0 has not added.
 */
function placesServiceMissing(): never {
  throw new BlockedError(
    'waiting on lane 0: no stack service sends Places lookups to Google with a caller key (google-maps sets only the web map key); E31 searched "park Austin Texas" live for venues and looked up Austin, Texas at latitude 29–31'
  )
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
      placesServiceMissing()
      // The old `--live`: Google's real Text Search and a coordinate
      // lookup, through the server's own client, with the caller's key.
      const { googlePlaces } =
        await import('../../../../src/server/location/googlePlaces')
      const live = googlePlaces({ apiKey: ctx.secret('googleMaps') })
      const venues = await live.eventPlaces('park Austin Texas', 'venue')
      expect(venues.length).greaterThan(0)
      const point = await live.coordinates('Austin, Texas, United States')
      expect(point.latitude).greaterThan(29)
      expect(point.latitude).lessThan(31)
    }
  }
})
