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
 * refusal of the key (its error overlay), the Leaflet map drawn for want of a
 * key, or null while it loads. A refusal Google reports to the page takes the
 * frame away, which `expectGoogleMap` reads from the page.
 */
const MAP_STATE = `(()=>{
  if (document.querySelector('.gm-err')!=null || /can.t load Google Maps correctly/.test(document.body?.textContent??'')) return 'refused';
  if (document.querySelector('.leaflet-container')!=null) return 'leaflet';
  if (window.google?.maps?.Map!=null && window.eventMap instanceof window.google.maps.Map && window.eventMapCenter!=null) return 'google';
  return null;
})()`

type MapState = 'google' | 'refused' | 'leaflet' | null

/**
 * Where the location card is: loading, holding a map, showing its failed
 * location lookup with `Retry map`, or drawn with none.
 */
const CARD_STATE = `(()=>{
  const card = document.querySelector('[data-testid="event-location"]');
  if (card === null || card.querySelector('[aria-label="Loading map"]') !== null) return 'loading';
  if (card.querySelector('[data-testid="event-location-map"]') !== null) return 'map';
  return /Retry map/.test(card.textContent ?? '') ? 'failed' : 'gone';
})()`

/** The location card's failure, as it reads. */
const CARD_FAILURE = `document.querySelector('[data-testid="event-location"] [role="alert"]')?.textContent ?? ''`

/**
 * Waits until the map frame shows a state, or the location card holds neither
 * its spinner nor a map: drawn and gone, or its lookup failed.
 */
async function mapSettled(web: EventWeb, timeout = 45000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const card = await web.evaluate<string>(CARD_STATE)
    if (card === 'gone' || card === 'failed') return
    if (card === 'map')
      try {
        if ((await inMapFrame<MapState>(web.page, MAP_STATE)) != null) return
      } catch {
        // A frame between documents refuses the read: read it again.
      }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(
    `Within ${timeout} ms the event map neither showed a state nor left the page`
  )
}

/** Fails with the cause when the frame is not showing Google's map. */
async function expectGoogleMap(web: EventWeb): Promise<void> {
  const card = await web.evaluate<string>(CARD_STATE)
  if (card === 'failed')
    throw new Error(
      `The event's location lookup on ${web.origin} failed before any map was drawn: the card reads "${await web.evaluate<string>(CARD_FAILURE)}" with Retry map`
    )
  const state =
    card === 'gone'
      ? 'refused'
      : await inMapFrame<MapState>(web.page, MAP_STATE)
  if (state === 'refused')
    throw new Error(
      `Google refused the Maps JavaScript API key for the stack at ${web.origin}: the map frame shows "This page can't load Google Maps correctly" or the event shows no map. If the key is restricted by HTTP referrer, allow ${web.origin}/* (the frame may also send no referrer at all), or use an unrestricted key.`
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
      await mapSettled(web)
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
      // A refusal after the drag takes the map away.
      await expectGoogleMap(web)
      await web.shot('google-map.png')
    }
  }
})
