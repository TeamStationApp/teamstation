import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  APP_PANEL,
  EVENT_MAP,
  openMaps,
  pin,
  PIN_MAP,
  scrollToMiddle,
  tapInMapFrame
} from '../../../rigs/app-shell/mapFrames'
import { mapPaths } from '../../../rigs/app-shell/mapFramesLogic'

/**
 * The web maps on a stack with a Google key of its own (`google-maps`), in
 * the stack's own build under its real Content-Security-Policy: the event
 * map is Google's, and the Leaflet it falls back to when Google refuses the
 * key; the field's pin map shows its panel for a refused key, and Retry draws
 * it again. Google's script is answered per scenario by maestro-d's mocks,
 * with its stand-in or a refusal, so the key never reaches Google.
 */

export default defineHarness({
  id: 'app-shell/maps/frame-policy-keyed',
  title:
    "With a Google key the event map draws Google's map, falls back to Leaflet when refused, and a refused pin map retries",
  kind: 'e2e',
  covers: [
    'src/app/components/MapFrame.tsx',
    'src/app/components/PinMap.tsx',
    'src/app/components/pinMapDocument.ts',
    'src/app/components/EventMap.tsx',
    'src/app/components/googleMapDocument.ts',
    'src/app/components/eventMapDocument.ts',
    'src/app/screens/FieldScreen.tsx',
    'src/server/routes/eventInfo.ts',
    'src/server/routes/venues.ts'
  ],
  stack: 'isolated',
  fixtures: ['map-venue'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: ['google-maps'],
  apps: [],
  // The runner brings `google-maps` up with the caller's `googleMaps` key and
  // blocks without it; a browser droplet is handed only declared secrets.
  // The test itself never reads it: the key stays on the stack.
  secrets: ['googleMaps'],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'event-map-google': async ctx => {
      // Google's map, then the Leaflet it falls back to for a refused key.
      const run = await openMaps(ctx)
      try {
        const { page } = run
        const { game } = mapPaths(run.world.ids)
        const { inMapFrame, waitInMapFrame } =
          await import('../../../../src/test/mapFrameProbe')
        const { MAP_FRAME_READY_MS } =
          await import('../../../../src/app/components/pinMapDocument')
        await run.visit(game)
        await waitInMapFrame(
          page,
          `document.querySelector('[data-google-maps-stub]')!=null`
        )
        expect(
          await inMapFrame(
            page,
            `document.querySelector('.leaflet-container')==null`
          )
        ).equals(true)
        await scrollToMiddle(run, EVENT_MAP)
        await ctx.checkpoint('event-map', {
          expect: [{ id: 'event-location-map' }]
        })
        run.answers.google = 'refuses'
        await run.answer()
        await run.visit(game)
        await waitInMapFrame(
          page,
          `document.querySelector('.leaflet-container')!=null`
        )
        await new Promise(resolve =>
          setTimeout(resolve, MAP_FRAME_READY_MS + 1000)
        )
        expect(await page.$(APP_PANEL), 'the panel over the fallback').equals(
          null
        )
        expect(
          await inMapFrame(
            page,
            `document.querySelector('.leaflet-container')!=null`
          )
        ).equals(true)
        await scrollToMiddle(run, EVENT_MAP)
        await ctx.checkpoint('event-fallback', {
          expect: [
            { id: 'event-location-map' },
            { id: 'pin-map-unavailable', absent: true }
          ]
        })
      } finally {
        await run.session.close()
      }
    },
    'refused-key': async ctx => {
      // A refused key shows the pin map's panel, and Retry starts it again.
      const run = await openMaps(ctx)
      try {
        const { page } = run
        const { inMapFrame, waitInMapFrame } =
          await import('../../../../src/test/mapFrameProbe')
        run.answers.google = 'refuses'
        await run.answer()
        await run.visit(mapPaths(run.world.ids).field)
        await waitInMapFrame(
          page,
          `document.querySelector('#failed:not([hidden])')!=null`
        )
        const panel = await inMapFrame<string>(
          page,
          `document.querySelector('#failed').textContent`
        )
        expect(panel).includes('The map couldn’t load')
        expect(panel).includes('Retry')
        await scrollToMiddle(run, PIN_MAP)
        await ctx.checkpoint('map-refused', { expect: [{ id: 'pin-map' }] })
        run.answers.google = 'draws'
        await run.answer()
        await tapInMapFrame(run, '#retry')
        await pin(run)
      } finally {
        await run.session.close()
      }
    }
  }
})
