import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  at,
  type EventWeb,
  inMapFrame,
  openEventWeb,
  waitInMapFrame
} from '../../../rigs/eventWeb'

/**
 * The Info tab's event map in Google's own Maps JavaScript SDK, dragged, in
 * a phone-sized browser. The stack's `google-maps` service puts the caller's
 * Maps JavaScript API key in serverConfig.googleMaps, so the page draws
 * Google's map instead of the Leaflet one. The `event-schedule` world's
 * upcoming game is at Demo Park, latitude 34, longitude 12.
 */

const PHONE = { width: 390, height: 844 }

/** The fixture venue's longitude, where the map is centred before the drag. */
const VENUE_LONGITUDE = 12

/**
 * What the map frame shows: Google's map once it has settled, Google's
 * refusal of the key (its error overlay, or the Leaflet map the frame falls
 * back to after `gm_authFailure`, which only the Google document defines),
 * the Leaflet map drawn for want of a key, or null while it loads.
 */
const MAP_STATE = `(()=>{
  if (document.querySelector('.gm-err')!=null || /can.t load Google Maps correctly/.test(document.body?.textContent??'')) return 'refused';
  if (document.querySelector('.leaflet-container')!=null) return typeof window.gm_authFailure==='function' ? 'refused' : 'leaflet';
  if (window.google?.maps?.Map!=null && window.eventMap instanceof window.google.maps.Map && window.eventMapCenter!=null) return 'google';
  return null;
})()`

type MapState = 'google' | 'refused' | 'leaflet' | null

/** Fails with the cause when the frame is not showing Google's map. */
async function expectGoogleMap(web: EventWeb): Promise<void> {
  const state = await inMapFrame<MapState>(web.page, MAP_STATE)
  if (state === 'refused')
    throw new Error(
      `Google refused the Maps JavaScript API key for the stack at ${web.origin}: the map frame shows "This page can't load Google Maps correctly" or fell back to Leaflet. If the key is restricted by HTTP referrer, allow ${web.origin}/* (the frame may also send no referrer at all), or use an unrestricted key.`
    )
  if (state === 'leaflet')
    throw new Error(
      `The Info tab on ${web.origin} drew the Leaflet map: the stack's serverConfig.googleMaps carries no webApiKey, so the google-maps service did not configure it`
    )
  expect(state, 'The map frame shows the Google map').to.equal('google')
}

export default defineHarness({
  id: 'scoring/event-info/google-map',
  title: "The Info tab's event map in Google's Maps JavaScript SDK, dragged",
  kind: 'e2e',
  covers: [
    'src/app/screens/EventInfoTab.tsx',
    'src/app/components/EventMap.tsx',
    'src/app/components/googleMapDocument.ts'
  ],
  stack: 'isolated',
  fixtures: ['event-schedule'],
  exclusive: false,
  surfaces: {
    // No 3D: headless Chromium on a browser droplet.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  // Writes serverConfig.googleMaps.webApiKey from the caller's key.
  services: ['google-maps'],
  apps: [],
  secrets: ['googleMaps'],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    // The upcoming game's map loads Google's SDK, and a drag moves it off
    // the venue.
    'google-map': async ctx => {
      const w = await ctx.fixture('event-schedule')
      const web = await openEventWeb(ctx, w.accounts.owner, PHONE)
      const { m, page, evaluate } = web
      await web.go(`/games/${w.ids.upcoming}?section=info`)
      await m.assertVisible({ id: 'event-location-map', timeout: 15000 })
      await waitInMapFrame(page, `${MAP_STATE}!=null`, 45000)
      await expectGoogleMap(web)
      expect(
        await inMapFrame<boolean>(
          page,
          'window.eventMap instanceof window.google.maps.Map'
        ),
        "The event map is Google's"
      ).to.equal(true)
      await m.evalBrowserScript({
        script: `document.querySelector('[data-testid="event-location-map"]').scrollIntoView({block:'center'})`
      })
      const points = await evaluate<Array<{ x: number; y: number }>>(
        `(()=>{const r=document.querySelector('[data-testid="event-location-map"]').getBoundingClientRect();return[{x:r.left+r.width*.6,y:r.top+r.height*.65},{x:r.left+r.width*.3,y:r.top+r.height*.5}]})()`
      )
      await m.dragAndDrop({
        from: { point: at(points[0].x, points[0].y) },
        to: { point: at(points[1].x, points[1].y) },
        duration: 800
      })
      try {
        await waitInMapFrame(
          page,
          `Math.abs(window.eventMapCenter.longitude-${VENUE_LONGITUDE})>.0001`
        )
      } catch (error) {
        // A refusal can come after the map first settles.
        await expectGoogleMap(web)
        throw error
      }
      // The fallback Leaflet map moves under a drag too.
      await expectGoogleMap(web)
      await web.shot('google-map.png')
    }
  }
})
