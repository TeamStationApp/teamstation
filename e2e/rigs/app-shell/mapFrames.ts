import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { FixtureManifest } from '../../core/fixtures'
import { ROOT } from '../../core/manifest'
import { FRAME_SCRIPT_GAP, pageFor } from '../../core/masonGap'
import { readJson } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { waitForCss } from '../../core/webReads'
import { scriptLiteral } from '../pageScript'
import { tapPoint } from '../tapPoint'
import { jsonAnswer, keyedVenue, type VenueRead } from './mapFramesLogic'

/**
 * The web maps on a stack's own build, under the page's real
 * Content-Security-Policy: the map-venue world, its owner signed in on a
 * phone-sized page, and what lies outside the stack (Google's script, the
 * map tiles, a frame that will not start) answered by maestro-d's network
 * mocks. The page itself is read through the session's `web`. A map draws
 * in a sandboxed frame of an opaque origin, which no script of the page can
 * enter, so what is in it is read through `src/test/mapFrameProbe.ts` over
 * the puppeteer page, and is Blocked on mason#118 on a mesh browser.
 */

/** Google's Maps JavaScript API, wherever the page asks for it. */
const GOOGLE_SCRIPT = '*/maps/api/js?*'
/** The event map's Leaflet tiles, from OpenStreetMap's tile server. */
const TILES = '*tile.openstreetmap*'
const MAP_FRAME = '*/mapFrame.html'
/** What Google's script does for a key it refuses. */
const REFUSED = 'window.gm_authFailure && window.gm_authFailure()'
/** An empty tile for every tile, so no map's tiles leave the browser. */
const TILE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"></svg>'
/** A key the stub accepts, for a stack with no Google key of its own. */
export const STUB_KEY = 'test-key'

export const PIN_MAP = '[data-testid="pin-map"]'
export const EVENT_MAP = '[data-testid="event-location-map"]'
export const APP_PANEL = '[data-testid="pin-map-unavailable"]'
export const STUB_PIN = `document.querySelector('[data-google-maps-stub] [data-lat]')!=null`

/** How Google, the map frame's page and the tiles answer, as a scenario sets it. */
export interface MapAnswers {
  google: 'draws' | 'refuses'
  frame: 'serves' | 'refusesFraming' | 'fails'
  tiles: 'serve' | 'fail'
  /** GET answers by URL pattern, as JSON, for reads the stack cannot answer. */
  reads: Record<string, unknown>
}

export interface MapRun {
  ctx: HarnessContext
  session: WebSession
  m: WebSession['m']
  origin: string
  world: FixtureManifest
  /** The owner's API token, for reading back what the page saved. */
  headers: Record<string, string>
  answers: MapAnswers
  /** Puts `answers` in force, replacing every mock before them. */
  answer: () => Promise<void>
  visit: (path: string) => Promise<void>
}

/** The map-venue world, its owner signed in, and Google answered by the stub. */
export async function openMaps(ctx: HarnessContext): Promise<MapRun> {
  const world = await ctx.fixture('map-venue')
  const session = await ctx.browser({ width: 390, height: 844 })
  const { m } = session
  const origin = ctx.stack.origin
  // From the checkout, wherever the runner's working directory is.
  const stub = readFileSync(
    join(ROOT, 'src', 'test', 'googleMapsStub.js'),
    'utf8'
  )
  const answers: MapAnswers = {
    google: 'draws',
    frame: 'serves',
    tiles: 'serve',
    reads: {}
  }
  const answer = async (): Promise<void> => {
    await m.clearNetworkMocks()
    // A mock matches the first pattern that fits, so blocks and the
    // narrowest patterns go first.
    if (answers.frame === 'fails')
      await m.blockNetwork({ patterns: [MAP_FRAME] })
    if (answers.frame === 'refusesFraming')
      await m.mockNetwork({
        url: MAP_FRAME,
        response: {
          status: 200,
          headers: { 'content-type': 'text/html', 'x-frame-options': 'DENY' },
          body: '<!doctype html>'
        }
      })
    for (const [url, body] of Object.entries(answers.reads))
      await m.mockNetwork({ url, method: 'GET', response: jsonAnswer(body) })
    await m.mockNetwork({
      url: GOOGLE_SCRIPT,
      method: 'GET',
      response: {
        status: 200,
        headers: { 'content-type': 'application/javascript' },
        body: answers.google === 'draws' ? stub : REFUSED
      }
    })
    await m.mockNetwork({
      url: TILES,
      method: 'GET',
      response:
        answers.tiles === 'serve'
          ? {
              status: 200,
              headers: {
                'content-type': 'image/svg+xml',
                'cache-control': 'no-store'
              },
              body: TILE
            }
          : { status: 503, headers: { 'cache-control': 'no-store' }, body: '' }
    })
  }
  await answer()
  await m.openLink({ link: origin + '/' })
  await ctx.signIn('owner', m)
  const { signInTestAccount } =
    await import('../../../src/test/passwordFixtures')
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts.owner
  )
  return {
    ctx,
    session,
    m,
    origin,
    world,
    headers: { authorization: `Bearer ${token}` },
    answers,
    answer,
    visit: async path => {
      await m.openLink({ link: origin + path })
    }
  }
}

/** The venue as the stack answers it to the owner. */
export async function readVenue(run: MapRun): Promise<VenueRead> {
  return (await readJson(
    run.origin,
    `/api/v1/venues/${encodeURIComponent(run.world.ids.venue)}`,
    { headers: run.headers }
  )) as VenueRead
}

/**
 * Answers the venue's read with the stack's own answer and the stub's key,
 * for a stack with no Google key: the field and venue maps are Google's,
 * and draw nothing without one. Called again after a save, so the next read
 * has what was saved.
 */
export async function keyVenue(run: MapRun): Promise<void> {
  run.answers.reads = {
    [`*/api/v1/venues/${run.world.ids.venue}`]: keyedVenue(
      await readVenue(run),
      STUB_KEY
    )
  }
  await run.answer()
}

/** Waits for text anywhere in the page. */
export async function waitText(run: MapRun, text: string): Promise<void> {
  await run.session.web.waitFor(
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing, @typescript-eslint/strict-boolean-expressions -- Serialized for the page, where Sucrase's helper is not.
    (wanted: string) => (document.body.textContent || '').includes(wanted),
    { timeout: 20000 },
    text
  )
}

/** Scrolls an element of the page to the middle of the window. */
export async function scrollToMiddle(
  run: MapRun,
  selector: string
): Promise<void> {
  await waitForCss(run.session, selector)
  await run.m.evalBrowserScript({
    script: `document.querySelector(${scriptLiteral(selector)}).scrollIntoView({block:'center'})`
  })
}

/** The stub's pin in the map frame on show. */
export async function pin(
  run: MapRun
): Promise<{ lat: number; lng: number; draggable: boolean }> {
  const { inMapFrame, waitInMapFrame } =
    await import('../../../src/test/mapFrameProbe')
  const page = pageFor(run.session, FRAME_SCRIPT_GAP)
  await waitInMapFrame(page, STUB_PIN)
  return await inMapFrame(
    page,
    `(()=>{const pin=document.querySelector('[data-google-maps-stub] [data-lat]');return{lat:Number(pin.dataset.lat),lng:Number(pin.dataset.lng),draggable:pin.dataset.draggable==='true'}})()`
  )
}

/** Taps an element inside the map frame on show, where it is on the screen. */
export async function tapInMapFrame(
  run: MapRun,
  selector: string
): Promise<void> {
  const { pointInMapFrame } = await import('../../../src/test/mapFrameProbe')
  const point = await pointInMapFrame(
    pageFor(run.session, FRAME_SCRIPT_GAP),
    selector
  )
  await run.m.tapOnPoint(tapPoint(point))
}

/** Waits for the app's own panel over a map frame that never started. */
export async function waitForAppPanel(run: MapRun): Promise<void> {
  const { MAP_FRAME_READY_MS } =
    await import('../../../src/app/components/pinMapDocument')
  await waitForCss(run.session, APP_PANEL, {
    timeout: MAP_FRAME_READY_MS + 5000
  })
}
