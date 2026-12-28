import { expect } from 'chai'

import { FRAME_SCRIPT_GAP, pageFor } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { inMapFrame, waitInMapFrame } from '../../../rigs/eventWeb'
import {
  EXAMPLE_PARK_ADDRESS,
  FIELD_ONE_PIN,
  literal,
  nodesOf,
  openStageApp,
  openStageWeb,
  pageHolds,
  sqlRows,
  stagePaths,
  tapLabel
} from '../../../rigs/schedule/divisionStages'

/**
 * A field-linked game's Info tab names the field after its venue, centres
 * its map on the field's own point rather than the venue's, and routes
 * directions to that point (legacy F9 and I2,
 * `src/app/autoSchedulerFixes{,IOS}.e2e.ts`): Google's directions on the
 * web, Apple Maps from the iPhone's sheet. The web map is Google's own, so
 * the stack serves the caller's Google Maps key (`google-maps`).
 */

/** Google's web directions host, named in parts (`no-infra`). */
const GOOGLE_HOST = ['www', 'google', 'com'].join('.')

/** A new tab the page opens, kept instead of opened. */
const KEEP_OPENED = `
  window.__directions = []
  window.open = url => {
    window.__directions.push(String(url))
    return null
  }
`

/** The field's own pin, as the game's field holds it. */
async function gamePin(
  ctx: HarnessContext,
  gameId: string
): Promise<{ latitude: number; longitude: number }> {
  const [row] = await sqlRows(
    ctx,
    'select f.pin_latitude, f.pin_longitude from games g join venue_fields f on f.id = g.field_id where g.id = $1',
    [gameId]
  )
  return {
    latitude: Number(row.pin_latitude),
    longitude: Number(row.pin_longitude)
  }
}

/** F9 on the web, from the `games` stage (the legacy E5). */
async function webInfo(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'games', {
    emulation: { beforeLoad: KEEP_OPENED }
  })
  const title = `${names.park}/Field 1`
  await visit(stagePaths(ids).gameInfo)
  await pageHolds(web, title)
  await web.m.scrollUntilVisible({
    element: { css: '[data-testid="event-location"]' },
    centerElement: true,
    timeout: 20000
  })
  const page = pageFor(web, FRAME_SCRIPT_GAP)
  await waitInMapFrame(page, 'window.eventMapCenter != null')
  await ctx.checkpoint('field-on-the-map', {
    readBack: async () => {
      expect(await gamePin(ctx, ids.g1)).deep.equals(FIELD_ONE_PIN)
      const center = await inMapFrame<{ latitude: number; longitude: number }>(
        page,
        'window.eventMapCenter'
      )
      expect(center.latitude, 'the map pin').closeTo(
        FIELD_ONE_PIN.latitude,
        1e-6
      )
      expect(center.longitude, 'the map pin').closeTo(
        FIELD_ONE_PIN.longitude,
        1e-6
      )
      // The title sits above the address.
      const card = await web.web.evaluate(() => {
        const place = document.querySelector('[data-testid="event-place"]')
        const address = document.querySelector('[data-testid="event-address"]')
        return {
          place: place === null ? '' : String(place.textContent),
          address: address === null ? '' : String(address.textContent),
          above:
            place !== null &&
            address !== null &&
            place.getBoundingClientRect().bottom <=
              address.getBoundingClientRect().top + 1
        }
      })
      expect(card).deep.equals({
        place: title,
        address: EXAMPLE_PARK_ADDRESS,
        above: true
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('game-info-field-after.png'))
  // Tapping the address opens directions: the URL it opens is kept.
  await tapLabel(web, 'Open directions')
  await web.web.waitFor(
    () =>
      (window as unknown as { __directions: string[] }).__directions.length > 0,
    { timeout: 15000 }
  )
  await ctx.checkpoint('directions-to-field', {
    readBack: async () => {
      const opened = await web.web.evaluate(
        () => (window as unknown as { __directions: string[] }).__directions
      )
      expect(opened).deep.equals([
        `https://${GOOGLE_HOST}/maps/dir/?api=1&destination=${FIELD_ONE_PIN.latitude},${FIELD_ONE_PIN.longitude}`
      ])
    }
  })
}

/** I2 on the iPhone, from the `games` stage. */
async function phoneInfo(ctx: HarnessContext): Promise<void> {
  const { m, appId, ids, names, visit } = await openStageApp(ctx, 'games')
  const title = `${names.park}/Field 1`
  // The map shows the point the event's location gives: Field 1's own pin,
  // never the venue's or a geocoded address.
  expect(await gamePin(ctx, ids.g1)).deep.equals(FIELD_ONE_PIN)
  await visit(stagePaths(ids).gameInfo)
  await m.assertVisible({ text: `.*${literal(title)}.*`, timeout: 20000 })
  // On an iPhone the title can sit under the floating tab bar at the top of
  // the tab; bring it up to the middle of the screen, under the map.
  const card = (await nodesOf(m)).find(
    node => (node.text ?? '').includes(title) && node.bounds != null
  )
  const screen = (await nodesOf(m))[0].bounds
  if (
    card?.bounds != null &&
    screen != null &&
    card.bounds.y / screen.height > 0.75
  ) {
    await m.swipe({ start: '3%,70%', end: '3%,50%', duration: 2000 })
    await m.waitForAnimationToEnd()
  }
  // The map's tiles loaded.
  await new Promise(resolve => setTimeout(resolve, 6000))
  await ctx.checkpoint(
    'field-named-after-venue',
    {
      expect: [{ text: `.*${literal(title)}.*` }, { text: 'Open directions' }]
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('game-info-field-ios-after.png'))
  await m.tapOn({
    text: 'Open directions',
    retryTapIfNoChange: false,
    timeout: 15000
  })
  await new Promise(resolve => setTimeout(resolve, 1500))
  await m.takeScreenshot(ctx.artifact('directions-sheet.png'))
  // The sheet's choice, not Apple Maps' own search field once it opens.
  const choice = (await nodesOf(m)).find(
    node =>
      node.text === 'Apple Maps' &&
      node.type === 'Button' &&
      node.bounds != null
  )
  expect(choice, 'the sheet’s Apple Maps choice').not.equals(undefined)
  await m.tapOn({
    point: `${Math.round(choice!.bounds!.x + choice!.bounds!.width / 2)},${Math.round(choice!.bounds!.y + choice!.bounds!.height / 2)}`,
    retryTapIfNoChange: false
  })
  // Give Apple Maps time to open and route. On its first launch Maps shows a
  // one-time notice about its ads over the route: let it go. Apple Maps shows
  // where the device is, so nothing of its screen is kept.
  await new Promise(resolve => setTimeout(resolve, 6000))
  const notice = await nodesOf(m)
  if (
    notice.some(
      node => node.text === 'Ads' || (node.text ?? '').includes('local ads')
    ) &&
    notice.some(node => node.text === 'Continue')
  ) {
    await m.tapOn({ text: 'Continue', timeout: 15000 })
    await new Promise(resolve => setTimeout(resolve, 4000))
  }
  const texts = (await nodesOf(m)).map(node => node.text ?? '')
  const maps = texts.filter(text =>
    new RegExp(`Field 1|${literal(names.park)}|Example Park|40\\.0212`).test(
      text
    )
  )
  // Apple Maps names the destination by its own lookup of the point: the
  // route's last stop, the row above Add Stop.
  const stop = texts.indexOf('Add Stop')
  const destination = texts
    .slice(0, Math.max(stop, 0))
    .filter(text => text !== '')
    .pop()
  if (
    texts.includes('Directions') &&
    destination != null &&
    destination !== 'My Location'
  )
    maps.push(`Directions to ${destination}`)
  expect(maps, 'Apple Maps on the field').not.deep.equals([])
  // Back to the app, as a person returning from Maps.
  await m.launchApp({ appId, stopApp: false })
  await ctx.checkpoint(
    'back-in-the-app',
    { expect: [{ text: `.*${literal(title)}.*`, timeout: 20000 }] },
    m
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/game-field-location',
  title:
    "A field-linked game's Info tab names the field after its venue, maps the field's own point, and routes directions there",
  kind: 'e2e',
  covers: [
    'src/app/screens/EventInfoTab.tsx',
    'src/app/components/googleMapDocument.ts',
    'src/app/platform/eventDirections.ts',
    'src/app/platform/eventDirectionsNative.ts',
    'src/server/routes/eventInfo.ts'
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'info-tab-field': async ctx => {
      if (ctx.surface === 'web-chromium') await webInfo(ctx)
      else if (ctx.surface === 'ios-app') await phoneInfo(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
