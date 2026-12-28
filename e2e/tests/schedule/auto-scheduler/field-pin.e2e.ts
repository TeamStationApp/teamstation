import { expect } from 'chai'

import {
  FRAME_SCRIPT_GAP,
  NETWORK_LOG_GAP,
  pageFor
} from '../../../core/masonGap'
import { eventually } from '../../../core/readback'
import { defineHarness, type WebSession } from '../../../core/spec'
import { expression } from '../../../core/webReads'
import {
  openMapRequests,
  PIN_MAP_WATCH,
  pinMapSettled,
  readerOf,
  shown,
  signedIn,
  sqlOf,
  STEP_MS,
  visit,
  WORLD
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A venue owner drags a field's pin on Google's map: the pin is saved where
 * it was let go, and is there after a reload. The map is Google's own, so
 * the stack serves the caller's Google Maps key (`google-maps`). The legacy
 * module dropped the pin at a fixed point through Google's stand-in; on the
 * real map the pin is dragged north-east of where it starts, and that is
 * what is stored.
 */

/** Field 1's pin as the world sets it. */
const START = { latitude: 40.0212, longitude: -75.2191 }

/**
 * The pin's middle on the screen: the marker's box in the map's frame,
 * offset by the frame's own place on the page; null until it is drawn.
 */
async function pinPoint(
  web: WebSession
): Promise<{ x: number; y: number } | null> {
  const frame = pageFor(web, FRAME_SCRIPT_GAP)
    .frames()
    .find(candidate => candidate.url().includes('/mapFrame.html'))
  if (frame == null) return null
  const inFrame = (await frame.evaluate(`(() => {
    const marker = document.querySelector('gmp-advanced-marker')
    if (marker === null) return null
    const box = marker.getBoundingClientRect()
    return box.width === 0 ? null : { x: box.left + box.width / 2, y: box.top + box.height / 2 }
  })()`)) as { x: number; y: number } | null
  if (inFrame == null) return null
  const offset = await expression<{ x: number; y: number }>(
    web,
    `(() => {
    const box = document.querySelector('iframe[data-testid="pin-map"]').getBoundingClientRect()
    return { x: box.left, y: box.top }
  })()`
  )
  return { x: offset.x + inFrame.x, y: offset.y + inFrame.y }
}

export default defineHarness({
  id: 'schedule/auto-scheduler/field-pin',
  title:
    'A venue owner drags a field’s pin on Google’s map and it is kept where it was let go',
  kind: 'e2e',
  covers: [
    'src/app/screens/FieldScreen.tsx',
    'src/app/components/PinMap.tsx',
    'src/app/components/pinMapDocument.ts',
    'src/app/components/MapFrame.tsx',
    'src/server/venues/venues.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['google-maps'],
  apps: [],
  secrets: ['googleMaps'],
  costUsd: 0.01,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    // Legacy E2's pin.
    'drag-and-keep': async ctx => {
      const world = await ctx.fixture(WORLD)
      const venueId = world.ids.fieldsVenue
      const fieldId = world.ids.fieldsField
      const sql = sqlOf(ctx)
      const stored = async (): Promise<{
        latitude: number
        longitude: number
      }> => {
        const { rows } = await sql(
          'select pin_latitude, pin_longitude from venue_fields where id = $1',
          [fieldId]
        )
        return {
          latitude: Number(rows[0].pin_latitude),
          longitude: Number(rows[0].pin_longitude)
        }
      }
      expect(await stored()).deep.equals(START)
      const admin = await signedIn(ctx, 'fieldsAdmin', undefined, {
        observeNetwork: true,
        beforeLoad: PIN_MAP_WATCH
      })
      const openRequests = openMapRequests(pageFor(admin, NETWORK_LOG_GAP))
      await visit(ctx, admin, `/venues/${venueId}/fields/${fieldId}`)
      let from: { x: number; y: number } | null = null
      const until = Date.now() + 30_000
      while (from == null) {
        from = await pinPoint(admin)
        if (from == null && Date.now() > until)
          throw new Error('Google’s map never drew Field 1’s pin')
        if (from == null) await new Promise(resolve => setTimeout(resolve, 500))
      }
      await admin.m.dragPath({
        points: [
          `${Math.round(from.x)}, ${Math.round(from.y)}`,
          `${Math.round(from.x + 40)}, ${Math.round(from.y - 40)}`
        ],
        holdDuration: 300,
        duration: 800,
        timeout: STEP_MS
      })
      // The notice shows in the toast over the page while it lasts: it is
      // read as it comes, not after the checkpoint's own reads.
      await shown(readerOf(admin), 'Pin saved.')
      let dropped = START
      await ctx.checkpoint(
        'pin-saved',
        {
          readBack: async () => {
            dropped = await stored()
            // Dragged up and to the right: north-east of where it was.
            expect(dropped.latitude).greaterThan(START.latitude)
            expect(dropped.longitude).greaterThan(START.longitude)
          }
        },
        admin.m
      )
      await admin.m.takeScreenshot(ctx.artifact('field-screen-photo-pin.png'))
      // The saved pin's new frame is still loading Google's map: leaving the
      // page now cuts its loader off, and it throws into the console.
      await pinMapSettled(pageFor(admin, FRAME_SCRIPT_GAP), openRequests)
      // The pin is where it was dropped after a reload.
      await visit(ctx, admin, `/venues/${venueId}/fields/${fieldId}`)
      await pinMapSettled(pageFor(admin, FRAME_SCRIPT_GAP), openRequests)
      await ctx.checkpoint(
        'pin-kept',
        {
          readBack: async () => {
            expect(await stored()).deep.equals(dropped)
            await eventually(async () => {
              expect(await pinPoint(admin)).not.equals(null)
            }, 30_000)
          }
        },
        admin.m
      )
    }
  }
})
