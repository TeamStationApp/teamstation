import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  FRAME_SCRIPT_GAP,
  NETWORK_LOG_GAP,
  pageFor
} from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  inMapFrame,
  pointInMapFrame,
  waitInMapFrame
} from '../../../rigs/eventWeb'
import {
  api,
  literal,
  must,
  type Node,
  nodesOf,
  openStageApp,
  openStageWeb,
  pageHolds,
  stagePaths,
  storedPin
} from '../../../rigs/schedule/divisionStages'
import {
  openMapRequests,
  PIN_MAP_WATCH,
  pinMapSettled
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A field's map is the platform's own (legacy F8 and I1's map,
 * `src/app/autoSchedulerFixes{,IOS}.e2e.ts`): Google's on the web, with no
 * OpenStreetMap or Leaflet request, and Apple Maps on the iPhone, with
 * nothing of either on screen. Its pin drags, is saved, and is where the
 * field reopens. The legacy web scenario answered Google's script with a
 * stand-in and set the pin through it; here the stack serves the caller's
 * Google Maps key (`google-maps`), the real map draws, and the pin is
 * dragged north-east with the mouse.
 */

/** Where a field's pin is: its own, or its venue's point. */
async function fieldPoint(
  web: Parameters<typeof api>[0],
  venueId: string,
  fieldId: string
): Promise<{ latitude: number; longitude: number }> {
  const venue = await api<{
    map: { latitude: number; longitude: number }
    fields: Array<{
      id: string
      pin?: { latitude: number; longitude: number } | null
    }>
  }>(web, 'GET', `/venues/${encodeURIComponent(venueId)}`)
  const field = venue.fields.find(item => item.id === fieldId)!
  return (
    field.pin ?? {
      latitude: venue.map.latitude,
      longitude: venue.map.longitude
    }
  )
}

/** The pin map's marker, as Google holds it: where it is, and whether it drags. */
const MARKER = `(() => {
  const marker = window.pinMarker
  if (marker == null) return null
  const point = marker.position
  return {
    lat: typeof point.lat === 'function' ? point.lat() : point.lat,
    lng: typeof point.lng === 'function' ? point.lng() : point.lng,
    draggable: marker.gmpDraggable === true,
    google: document.querySelector('#map .gm-style') != null
  }
})()`

interface Marker {
  lat: number
  lng: number
  draggable: boolean
  google: boolean
}

/** A request the page made, and whether the map's frame made it. */
interface Seen {
  url: string
  fromMap: boolean
}

/**
 * What the page's frames did, in order, for `field-map-timeline.json`: each
 * console error and uncaught error with the frame it came from, each failed
 * request, and each frame that navigated or went away. Google's script has
 * logged a different error each run (`Unable to fetch configuration for
 * mapId DEMO_MAP_ID`, `Could not load "onion"`), each only at the reopen,
 * after the saved pin made a new map frame and the field was visited again;
 * this tells a request cut off by a frame going away from one that failed
 * on a live map.
 */
function recordTimeline(page: Parameters<typeof inMapFrame>[0]): {
  entries: Array<Record<string, unknown>>
  mark: (step: string) => void
} {
  const started = Date.now()
  const timeline: Array<Record<string, unknown>> = []
  const at = (): number => Date.now() - started
  const frameOf = (frame: { url: () => string } | null | undefined): string =>
    frame == null ? 'none' : frame.url().slice(0, 120)
  page.on('console', message => {
    if (message.type() !== 'error') return
    timeline.push({
      at: at(),
      event: 'console',
      text: message.text().slice(0, 300),
      from: message.location().url?.slice(0, 160)
    })
  })
  page.on('pageerror', error => {
    timeline.push({ at: at(), event: 'pageerror', text: String(error) })
  })
  page.on('requestfailed', request => {
    timeline.push({
      at: at(),
      event: 'requestfailed',
      url: request.url().slice(0, 160),
      reason: request.failure()?.errorText,
      frame: frameOf(request.frame())
    })
  })
  page.on('framenavigated', frame => {
    timeline.push({ at: at(), event: 'framenavigated', frame: frameOf(frame) })
  })
  page.on('framedetached', frame => {
    timeline.push({ at: at(), event: 'framedetached', frame: frameOf(frame) })
  })
  return {
    entries: timeline,
    mark: step => {
      timeline.push({ at: at(), event: 'step', step })
    }
  }
}

/** F8's drag on the web, from the `fields` stage (the legacy E3). */
async function webMap(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'fields', {
    emulation: { observeNetwork: true, beforeLoad: PIN_MAP_WATCH }
  })
  const timeline = recordTimeline(pageFor(web, NETWORK_LOG_GAP))
  try {
    await dragAndReopen(ctx, web, ids, visit, timeline.mark)
  } finally {
    writeFileSync(
      ctx.artifact('field-map-timeline.json'),
      JSON.stringify(timeline.entries, null, 1) + '\n'
    )
  }
}

/** The drag, the save and the reopen, each step marked on the timeline. */
async function dragAndReopen(
  ctx: HarnessContext,
  web: Awaited<ReturnType<typeof openStageWeb>>['web'],
  ids: Awaited<ReturnType<typeof openStageWeb>>['ids'],
  visit: Awaited<ReturnType<typeof openStageWeb>>['visit'],
  mark: (step: string) => void
): Promise<void> {
  const venueId = must(ids.venue, 'venue')
  const fieldId = must(ids.field, 'Field 1')
  const seen: Seen[] = []
  const openRequests = openMapRequests(pageFor(web, NETWORK_LOG_GAP))
  web.page.on('request', request => {
    const url = request.url()
    const frame = request.frame()
    seen.push({
      url,
      fromMap:
        frame?.url().endsWith('/mapFrame.html') === true &&
        !url.endsWith('/mapFrame.html')
    })
  })
  const path = stagePaths(ids).field
  const start = await fieldPoint(web, venueId, fieldId)
  await visit(path)
  await pageHolds(web, 'Step 1: Where it is')
  await web.m.scrollUntilVisible({
    element: { text: 'Step 1: Where it is' },
    timeout: 20000
  })
  const page = pageFor(web, FRAME_SCRIPT_GAP)
  await waitInMapFrame(page, 'window.pinMarker != null')
  mark('google-map-with-pin')
  await ctx.checkpoint('google-map-with-pin', {
    readBack: async () => {
      expect(await inMapFrame<Marker>(page, MARKER)).deep.equals({
        lat: start.latitude,
        lng: start.longitude,
        draggable: true,
        google: true
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-map-web-after.png'))
  // Drag the pin up and to the right: north and east.
  mark('drag')
  const pin = await pointInMapFrame(page, 'gmp-advanced-marker')
  await web.m.dragAndDrop({
    from: { point: `${Math.round(pin.x)},${Math.round(pin.y)}` },
    to: { point: `${Math.round(pin.x + 60)},${Math.round(pin.y - 60)}` },
    holdDuration: 300,
    duration: 1000
  })
  await pageHolds(web, 'Pin saved.')
  const dragged = await fieldPoint(web, venueId, fieldId)
  mark('pin-saved')
  await ctx.checkpoint('pin-saved', {
    readBack: async () => {
      expect(dragged.latitude).greaterThan(start.latitude)
      expect(dragged.longitude).greaterThan(start.longitude)
      // The saved pin is where the map starts now, and a new start is a new
      // document (PinMap's frame is keyed by it): its marker comes once
      // Google's script has drawn it again.
      await waitInMapFrame(page, 'window.pinMarker != null')
      const marker = await inMapFrame<Marker>(page, MARKER)
      expect({ lat: marker.lat, lng: marker.lng }).deep.equals({
        lat: dragged.latitude,
        lng: dragged.longitude
      })
    }
  })
  // The saved pin's new frame is still loading Google's map: leaving the
  // page now cuts its loader off, and it throws into the console.
  await pinMapSettled(page, openRequests)
  mark('map-settled')
  // Reopened, the map opens on the dragged pin.
  mark('reopen')
  await visit(path)
  await pageHolds(web, 'Step 1: Where it is')
  await waitInMapFrame(page, 'window.pinMarker != null')
  await pinMapSettled(page, openRequests)
  mark('pin-reopens-there')
  await ctx.checkpoint('pin-reopens-there', {
    readBack: async () => {
      expect(await inMapFrame<Marker>(page, MARKER)).deep.equals({
        lat: dragged.latitude,
        lng: dragged.longitude,
        draggable: true,
        google: true
      })
      const http = seen.filter(request => /^https?:/.test(request.url))
      expect(
        http.filter(request =>
          /openstreetmap|leaflet|unpkg|tile\./i.test(request.url)
        ),
        'requests for OpenStreetMap or Leaflet'
      ).deep.equals([])
      const map = http.filter(
        request =>
          request.fromMap ||
          /maps\.googleapis|maps\.gstatic|openstreetmap|leaflet/i.test(
            request.url
          )
      )
      expect(map.length).greaterThanOrEqual(4)
      // Every one of them Google's: the real map draws from its script's
      // host and Google's tile and font hosts, where the legacy stand-in
      // made no request past the script.
      for (const request of map)
        expect(request.url).matches(
          /^https:\/\/([a-z0-9-]+\.)*(googleapis|gstatic|google)\.com\//
        )
    }
  })
}

/**
 * The map's pin. MapKit names an annotation by its title, so on iOS the
 * Marker is "Field location" in the accessibility tree.
 */
async function mapPin(m: any, map: Node): Promise<Node> {
  const until = Date.now() + 20000
  for (;;) {
    const found = (await nodesOf(m)).find(
      node =>
        node.text === 'Field location' &&
        node.bounds != null &&
        node.bounds.width > 0 &&
        node.bounds.x >= map.bounds!.x &&
        node.bounds.y >= map.bounds!.y &&
        node.bounds.x + node.bounds.width <=
          map.bounds!.x + map.bounds!.width &&
        node.bounds.y + node.bounds.height <= map.bounds!.y + map.bounds!.height
    )
    if (found != null) return found
    if (Date.now() > until) throw new Error('No pin on the map')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

/**
 * Field 1's map is Apple Maps: a MapKit map with its pin and its Legal
 * link, no WebView, and nothing of OpenStreetMap's or Leaflet's on screen.
 */
async function appleMap(
  ctx: HarnessContext,
  m: any,
  id: string
): Promise<Node> {
  await m.assertVisible({ text: 'Field 1', timeout: 20000 })
  await m.scrollUntilVisible({
    element: { text: 'Step 2: Field sizes' },
    centerElement: true,
    timeout: 20000
  })
  await m.waitForAnimationToEnd()
  await m.assertVisible({ text: 'Step 1: Where it is', timeout: 20000 })
  await m.assertVisible({ id: 'pin-map', timeout: 20000 })
  const map = (await nodesOf(m)).find(node => node.id === 'pin-map')!
  await mapPin(m, map)
  // Give MapKit's satellite tiles time to arrive.
  await new Promise(resolve => setTimeout(resolve, 5000))
  await ctx.checkpoint(
    id,
    {
      expect: [{ text: 'Field location' }, { id: 'pin-map' }],
      readBack: async () => {
        const all = await nodesOf(m)
        expect(
          all
            .map(node => node.text ?? '')
            .filter(text => /openstreetmap|leaflet/i.test(text)),
          'OpenStreetMap or Leaflet on screen'
        ).deep.equals([])
        // MapKit draws its own Legal link in the map's corner; the old map
        // was a WebView, with Leaflet's attribution inside it.
        expect(
          all.some(node => node.type === 'Link' && node.text === 'Legal'),
          'MapKit’s Legal link'
        ).equals(true)
        expect(all.some(node => node.type === 'WebView')).equals(false)
      }
    },
    m
  )
  return map
}

/** I1's map on the iPhone, from the `fields` stage. */
async function phoneMap(ctx: HarnessContext): Promise<void> {
  const { m, ids, names, visit } = await openStageApp(ctx, 'fields')
  const fieldId = must(ids.field, 'Field 1')
  const path = stagePaths(ids).field
  const start = (await storedPin(ctx, fieldId))!
  await visit(path)
  const map = await appleMap(ctx, m, 'apple-map-with-pin')
  await m.takeScreenshot(ctx.artifact('field-map-ios-after.png'))
  // Drag the pin up and to the right, as a finger does: tap it so MapKit
  // selects it, then press and hold it until MapKit lifts it, move it and
  // let go.
  const center = (node: Node): { x: number; y: number } => ({
    x: Math.round(node.bounds!.x + node.bounds!.width / 2),
    y: Math.round(node.bounds!.y + node.bounds!.height / 2)
  })
  const first = center(await mapPin(m, map))
  await m.tapOn({ point: `${first.x},${first.y}` })
  await new Promise(resolve => setTimeout(resolve, 1500))
  const from = center(await mapPin(m, map))
  await m.dragAndDrop({
    from: { point: `${from.x},${from.y}` },
    to: {
      point: `${Math.round(from.x + map.bounds!.width / 6)},${Math.round(from.y - map.bounds!.height / 6)}`
    },
    holdDuration: 1500
  })
  // The notice shows in the toast over the screen while it lasts: it is
  // read as it comes, not after the checkpoint's own reads.
  await m.assertVisible({ text: 'Pin saved.', timeout: 20000 })
  let dragged = start
  await ctx.checkpoint(
    'pin-saved',
    {
      readBack: async () => {
        dragged = (await storedPin(ctx, fieldId))!
        // Up and to the right on the map is north and east.
        expect(dragged.latitude).greaterThan(start.latitude)
        expect(dragged.longitude).greaterThan(start.longitude)
      }
    },
    m
  )
  // Leave Field 1 for its venue, then come back: the pin is the saved one.
  await visit(stagePaths(ids).venue)
  await m.assertVisible({ text: literal(names.park), timeout: 20000 })
  await visit(path)
  await appleMap(ctx, m, 'apple-map-reopened')
  expect(await storedPin(ctx, fieldId)).deep.equals(dragged)
  await m.takeScreenshot(ctx.artifact('field-map-ios-reopened.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/field-map',
  title:
    "A field's map is Google's on the web and Apple Maps on the iPhone, and its pin drags, saves and reopens where it was left",
  kind: 'e2e',
  covers: [
    'src/app/screens/FieldScreen.tsx',
    'src/app/components/pinMapDocument.ts',
    'src/app/components/MapFrame.tsx',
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
  services: ['google-maps'],
  apps: ['teamstation-ios'],
  secrets: ['googleMaps'],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'pin-drag-and-reopen': async ctx => {
      if (ctx.surface === 'web-chromium') await webMap(ctx)
      else if (ctx.surface === 'ios-app') await phoneMap(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
