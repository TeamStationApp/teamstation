import { expect } from 'chai'

import { FRAME_SCRIPT_GAP, pageFor, TAB_LOG_GAP } from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import { exists } from '../../../core/webReads'
import {
  APP_PANEL,
  EVENT_MAP,
  keyVenue,
  openMaps,
  pin,
  PIN_MAP,
  readVenue,
  scrollToMiddle,
  tapInMapFrame,
  waitForAppPanel,
  waitText
} from '../../../rigs/app-shell/mapFrames'
import {
  googleSourcesBeyondFonts,
  mapPaths,
  policyBanner,
  type PolicyBuilder,
  policyOrigins,
  scriptSources
} from '../../../rigs/app-shell/mapFramesLogic'

/**
 * The web maps in the stack's own build, under the page's real
 * Content-Security-Policy, on a stack with no Google key: the field's and
 * the venue's pin maps (Google's, given the stub's key in the venue's read),
 * the event map's Leaflet and its tiles, the app's panel over a frame that
 * never starts, and what the frame cannot reach. A map in a `srcdoc` frame
 * takes the page's policy and draws nothing, so these run on the build as it
 * ships. Google's script and the tiles are answered by maestro-d's mocks.
 */

const DRAGGED = { latitude: 40.0213, longitude: -75.2214 }

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export default defineHarness({
  id: 'app-shell/maps/frame-policy',
  title:
    'The field, venue and event maps draw in their sandboxed frame under the page policy, and a frame that cannot start shows a panel',
  kind: 'e2e',
  covers: [
    'src/app/components/MapFrame.tsx',
    'src/app/components/PinMap.tsx',
    'src/app/components/PinMapUnavailable.tsx',
    'src/app/components/pinMapDocument.ts',
    'src/app/components/EventMap.tsx',
    'src/app/components/eventMapDocument.ts',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/web/mapFrame.html',
    'src/buildCsp.mjs'
  ],
  stack: 'isolated',
  fixtures: ['map-venue'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: ['api-500', 'wrong-data', 'not-saved', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'field-pin': async ctx => {
      // The field's map draws under the policy, and its pin drags and saves.
      const run = await openMaps(ctx)
      try {
        const paths = mapPaths(run.world.ids)
        const { inMapFrame, mapFrameOf } =
          await import('../../../../src/test/mapFrameProbe')
        await keyVenue(run)
        await run.visit(paths.field)
        await waitText(run, 'Step 1: Where it is')
        // The drawn map first: a build without the fix fails here, on the
        // blank box.
        const drawn = await pin(run)
        expect(drawn.draggable).equals(true)
        expect(
          await exists(run.session, 'iframe[src$="/mapFrame.html"]'),
          'the map frame'
        ).equals(true)
        const page = pageFor(run.session, FRAME_SCRIPT_GAP)
        expect(await inMapFrame(page, 'self.origin')).equals('null')
        await scrollToMiddle(run, PIN_MAP)
        await ctx.checkpoint('field-map', { expect: [{ id: 'pin-map' }] })
        // The stub stands in for Google's marker in the sandboxed frame,
        // where maestro-d cannot reach: its drag hook lets go of the pin
        // where a person's drag would.
        const frame = await mapFrameOf(page)
        await frame.evaluate(
          `window.__dragPin(${DRAGGED.latitude},${DRAGGED.longitude})`
        )
        await waitText(run, 'Pin saved.')
        await ctx.checkpoint('pin-saved', {
          readBack: async () => {
            await eventually(async () => {
              const venue = await readVenue(run)
              expect(
                venue.fields.find(field => field.id === run.world.ids.field)
                  ?.pin
              ).deep.equals(DRAGGED)
            })
          }
        })
        // Reloaded, the pin is where it was saved.
        await keyVenue(run)
        await run.visit(paths.field)
        await waitText(run, 'Step 1: Where it is')
        const saved = await pin(run)
        expect({ lat: saved.lat, lng: saved.lng }).deep.equals({
          lat: DRAGGED.latitude,
          lng: DRAGGED.longitude
        })
      } finally {
        await run.session.close()
      }
    },
    'venue-pin': async ctx => {
      // The venue's map draws a pin that does not drag.
      const run = await openMaps(ctx)
      try {
        await keyVenue(run)
        await run.visit(mapPaths(run.world.ids).venue)
        const drawn = await pin(run)
        expect(drawn.draggable).equals(false)
        await scrollToMiddle(run, PIN_MAP)
        await ctx.checkpoint('venue-map', { expect: [{ id: 'pin-map' }] })
      } finally {
        await run.session.close()
      }
    },
    'event-map-leaflet': async ctx => {
      // With no key the event map draws Leaflet, a drag pans it, a link
      // opens a tab of its own, and failed tiles recover through its Retry.
      const run = await openMaps(ctx)
      try {
        const { m } = run
        const paths = mapPaths(run.world.ids)
        const { inMapFrame, waitInMapFrame } =
          await import('../../../../src/test/mapFrameProbe')
        await run.visit(paths.game)
        const page = pageFor(run.session, FRAME_SCRIPT_GAP)
        await waitInMapFrame(page, 'window.eventMap!=null')
        await scrollToMiddle(run, EVENT_MAP)
        const before = await inMapFrame<{ lng: number }>(
          page,
          'window.eventMap.getCenter()'
        )
        const box = await run.session.web.evaluate((css: string) => {
          const r = document.querySelector(css)!.getBoundingClientRect()
          return { x: r.x, y: r.y, width: r.width, height: r.height }
        }, EVENT_MAP)
        const middle = Math.round(box.y + box.height / 2)
        await m.dragAndDrop({
          from: { point: `${Math.round(box.x + box.width * 0.7)}, ${middle}` },
          to: { point: `${Math.round(box.x + box.width * 0.3)}, ${middle}` },
          holdDuration: 100,
          duration: 500
        })
        await waitInMapFrame(
          page,
          `window.eventMap.getCenter().lng!==${before.lng}`,
          5000
        )
        await ctx.checkpoint('event-map-leaflet', {
          expect: [{ id: 'event-location-map' }]
        })
        // An attribution link opens a tab of its own and leaves the map
        // drawn. That tab is outside the app, so it is closed as found.
        const opened = pageFor(run.session, TAB_LOG_GAP)
          .browser()
          .waitForTarget(target => target.url().includes('openstreetmap'), {
            timeout: 15000
          })
        await tapInMapFrame(
          run,
          '.leaflet-control-attribution a[href*="openstreetmap"]'
        )
        const tab = await (await opened).page()
        await tab?.close()
        expect(await inMapFrame(page, 'window.eventMap!=null')).equals(true)
        // Tiles that stop answering show the map's own banner, and its Retry
        // works from inside the sandbox.
        run.answers.tiles = 'fail'
        await run.answer()
        await run.visit(paths.game)
        await waitInMapFrame(
          page,
          `document.querySelector('#error').style.display==='block'`
        )
        run.answers.tiles = 'serve'
        await run.answer()
        await scrollToMiddle(run, EVENT_MAP)
        await tapInMapFrame(run, '#retry-map-tiles')
        await waitInMapFrame(
          page,
          `document.querySelector('#error').style.display==='none'`
        )
      } finally {
        await run.session.close()
      }
    },
    'never-starts': async ctx => {
      // A frame that never starts shows the app's panel, however it got
      // there.
      const run = await openMaps(ctx)
      try {
        const paths = mapPaths(run.world.ids)
        const { waitInMapFrame } =
          await import('../../../../src/test/mapFrameProbe')
        await keyVenue(run)
        // A frame the proxy refuses to let the page frame.
        run.answers.frame = 'refusesFraming'
        await run.answer()
        await run.visit(paths.field)
        await waitForAppPanel(run)
        await scrollToMiddle(run, APP_PANEL)
        await ctx.checkpoint('map-failed', {
          expect: [{ id: 'pin-map-unavailable' }]
        })
        run.answers.frame = 'serves'
        await run.answer()
        await run.m.tapOn({ css: '[data-testid="pin-map-retry"]' })
        await pin(run)
        // From the document's own panel, on a connection that has since
        // dropped.
        run.answers.google = 'refuses'
        await run.answer()
        await run.visit(paths.field)
        await waitInMapFrame(
          pageFor(run.session, FRAME_SCRIPT_GAP),
          `document.querySelector('#failed:not([hidden])')!=null`
        )
        run.answers.frame = 'fails'
        await run.answer()
        await scrollToMiddle(run, PIN_MAP)
        await tapInMapFrame(run, '#retry')
        await waitForAppPanel(run)
      } finally {
        await run.session.close()
      }
    },
    isolation: async ctx => {
      // The frame cannot reach the app, and the app's policy is as built.
      const run = await openMaps(ctx)
      try {
        const { m, session } = run
        const { inMapFrame } =
          await import('../../../../src/test/mapFrameProbe')
        const { cspFor, finishAppBannerScript, integrityOf } =
          await import('../../../../src/buildCsp.mjs')
        await keyVenue(run)
        await run.visit(mapPaths(run.world.ids).field)
        await pin(run)
        const policy = await session.web.evaluate(() =>
          document
            .querySelector('meta[http-equiv="Content-Security-Policy"]')!
            .getAttribute('content')
        )
        expect(policy).not.equals(null)
        // The policy the build was made with, from the origins it names: the
        // stack's media and log origins, the iOS app banner `build.mjs`
        // adds, and nothing of the maps.
        const banner = policyBanner(policy!)
        expect(policy).equals(
          (cspFor as PolicyBuilder)(policyOrigins(policy!), banner)
        )
        // Script only from the page itself, and WebAssembly; inline, only the
        // banner's finishing call, by its hash.
        expect(scriptSources(policy!)).deep.equals({
          sources: ["'self'", "'wasm-unsafe-eval'"],
          hashes:
            banner == null ? [] : [`'${integrityOf(finishAppBannerScript)}'`]
        })
        // Google's fonts are the page's own; nothing else of Google's may be
        // named, wildcards included.
        expect(googleSourcesBeyondFonts(policy!)).deep.equals([])
        const page = pageFor(session, FRAME_SCRIPT_GAP)
        for (const read of ['parent.document.title', 'localStorage.length'])
          expect(
            await inMapFrame(
              page,
              `(()=>{try{${read};return 'reached'}catch(error){return error.name}})()`
            ),
            read
          ).equals('SecurityError')
        // Google's map hears of a resize through a child frame of its own: a
        // frame the sandbox refuses answers with the map frame's window.
        expect(
          await inMapFrame(
            page,
            `(()=>{const child=document.createElement('iframe');document.body.appendChild(child);const same=child.contentWindow===window;child.remove();return same})()`
          )
        ).equals(true)
        // Opened as a page of its own, the frame's document runs nothing it
        // is sent.
        await run.visit('/mapFrame.html')
        expect(await session.web.evaluate(() => self.origin)).not.equals('null')
        await m.evalBrowserScript({
          script: `window.postMessage({type:'teamstation:mapDocument',html:'<p id="written"></p>'},'*')`
        })
        await pause(300)
        expect(await exists(session, '#written')).equals(false)
      } finally {
        await run.session.close()
      }
    }
  }
})
