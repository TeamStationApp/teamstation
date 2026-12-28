import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { FixtureManifest } from '../../core/fixtures'
import { ROOT } from '../../core/manifest'
import { masonCannot } from '../../core/masonCannot'
import { FRAME_SCRIPT_GAP, pageFor } from '../../core/masonGap'
import { readJson } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { waitForCss } from '../../core/webReads'
import { scriptLiteral } from '../pageScript'
import { decodePng, type Rect } from '../streaming/surfaces/regions'
import { tapPoint } from '../tapPoint'
import {
  answeringPage,
  documentRetry,
  type GoogleAnswer,
  jsonAnswer,
  keyedVenue,
  mapDrawn,
  type VenueRead,
  type WatchedSample
} from './mapFramesLogic'

/**
 * The web maps on a stack's own build, under the page's real
 * Content-Security-Policy: the map-venue world, its owner signed in on a
 * phone-sized page, and what lies outside the stack (Google's script, the
 * map tiles, a frame that will not start) answered by maestro-d's network
 * mocks. The page itself is read through the session's `web`. A map draws
 * in a sandboxed frame of an opaque origin, which no script of the page can
 * enter, so what is in it is read through `src/test/mapFrameProbe.ts` over
 * the puppeteer page, and is Blocked on mason#118 on a mesh browser. A
 * scenario for a mesh browser reads the map frames the page holds
 * (`mapFramesByScene`, `watchMapFrames`) and the map in a screenshot
 * (`drawnMap`, `retryPoint`) instead.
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
  google: GoogleAnswer
  /**
   * `answersGoogle` serves the stack's page with Google's script answered
   * inside it, for a mesh browser, whose mocks do not reach the frame.
   */
  frame: 'serves' | 'answersGoogle' | 'refusesFraming' | 'fails'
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
export async function openMaps(
  ctx: HarnessContext,
  frame: MapAnswers['frame'] = 'serves'
): Promise<MapRun> {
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
    frame,
    tiles: 'serve',
    reads: {}
  }
  /** The stack's own map page, and the headers a browser holds it to. */
  const served = await fetch(`${origin}/mapFrame.html`)
  if (!served.ok) throw new Error(`The map page answered ${served.status}`)
  const page = await served.text()
  const pageHeaders: Record<string, string> = { 'cache-control': 'no-store' }
  for (const name of [
    'content-type',
    'content-security-policy',
    'x-frame-options'
  ]) {
    const value = served.headers.get(name)
    if (value !== null) pageHeaders[name] = value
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
    if (answers.frame === 'answersGoogle')
      await m.mockNetwork({
        url: MAP_FRAME,
        response: {
          status: 200,
          headers: pageHeaders,
          body: answeringPage(page, answers.google, stub)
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
        body: { draws: stub, refuses: REFUSED, silent: '' }[answers.google]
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

/** A scene of the stack: the one on show, or the one kept hidden beneath it. */
export type Scene = 'top' | 'covered'

/** A pin map in one scene: its frame, or the space kept for one not started. */
export const mapIn = (scene: Scene): string =>
  `[data-scene-role="${scene}"] :is(${PIN_MAP}, [data-testid="pin-map-held"])`

/** How many map frames the page holds in each scene, by the scene's role. */
export async function mapFramesByScene(
  run: MapRun
): Promise<Record<string, number>> {
  return await run.session.web.evaluate(() => {
    const counts: Record<string, number> = {}
    for (const frame of document.querySelectorAll(
      'iframe[src$="/mapFrame.html"]'
    )) {
      const scene = frame.closest('[data-scene-role]')
      const role =
        scene === null ? 'none' : String(scene.getAttribute('data-scene-role'))
      counts[role] = role in counts ? counts[role] + 1 : 1
    }
    return counts
  })
}

/**
 * How many map pages the browser has asked for, by Mason's network log;
 * undefined where the browser or the client has none. Each asks for Google's
 * script once as it starts, which `answersGoogle` keeps off the network.
 */
export async function mapPageRequests(
  run: MapRun
): Promise<number | undefined> {
  try {
    const { data } = await run.m.getNetworkLog({
      output: 'mapPages',
      url: MAP_FRAME,
      types: ['request']
    })
    const log = (typeof data === 'string' ? JSON.parse(data) : data) as {
      entries: unknown[]
    }
    return log.entries.length
  } catch (error) {
    if (masonCannot(error, { commands: ['getNetworkLog'] })) return undefined
    throw error
  }
}

/** Waits until no scene is sliding in or out. */
export async function scenesRest(run: MapRun): Promise<void> {
  await run.session.web.waitFor(
    () =>
      document.querySelector(
        '[data-scene-role="incoming"], [data-scene-role="outgoing"]'
      ) === null,
    { pollMs: 50, timeout: 10000 }
  )
}

/** Where the first element matching `css` is in the window. */
export async function boxOf(run: MapRun, css: string): Promise<Rect> {
  return await run.session.web.evaluate((selector: string) => {
    const box = document.querySelector(selector)!.getBoundingClientRect()
    return { x: box.x, y: box.y, width: box.width, height: box.height }
  }, css)
}

/**
 * Puts one scene's pin map in the middle of the window, or as near as its
 * page goes, and answers where it then is. A covered scene is laid out and
 * keeps its scroll while hidden, so this moves it too.
 */
export async function scrollMapToMiddle(
  run: MapRun,
  scene: Scene
): Promise<Rect> {
  const css = mapIn(scene)
  await waitForCss(run.session, css, { timeout: 30000 })
  let last: Rect | undefined
  // Again until it stands: what is above it may still be loading.
  for (let tries = 0; tries < 20; tries++) {
    await run.session.web.evaluate((selector: string) => {
      const map = document.querySelector(selector)!
      let page = map.parentElement
      while (
        page !== null &&
        !(
          page.scrollHeight > page.clientHeight + 1 &&
          /auto|scroll/.test(getComputedStyle(page).overflowY)
        )
      )
        page = page.parentElement
      if (page === null) return
      const box = map.getBoundingClientRect()
      page.scrollTop += box.top + box.height / 2 - innerHeight / 2
    }, css)
    await new Promise(resolve => setTimeout(resolve, 300))
    const box = await boxOf(run, css)
    if (last != null && Math.abs(box.y - last.y) < 1) return box
    last = box
  }
  throw new Error(`The ${scene} scene’s map never stood still`)
}

/** The window's width, in the CSS pixels a box is measured in. */
const widthOf = async (run: MapRun): Promise<number> =>
  await run.session.web.evaluate(() => innerWidth)

/** Reads `read` off a screenshot until it finds something, or `timeout` ends. */
async function seen<T>(
  run: MapRun,
  what: string,
  timeout: number,
  read: (png: Uint8Array) => T | undefined
): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    const png = await run.m.screenshot()
    const found = read(png)
    if (found !== undefined) return found
    if (Date.now() > deadline) {
      writeFileSync(run.ctx.artifact('never-seen.png'), png)
      throw new Error(`Never seen in a screenshot: ${what}`)
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/** Waits until a screenshot shows the stub's map in `box`. */
export async function drawnMap(
  run: MapRun,
  box: Rect,
  timeout = 20000
): Promise<void> {
  const width = await widthOf(run)
  await seen(run, 'the map, drawn', timeout, png =>
    mapDrawn(decodePng(png), box, width) ? true : undefined
  )
}

/** Where the Retry of the map document's own panel is, once `box` shows it. */
export async function retryPoint(
  run: MapRun,
  box: Rect,
  timeout = 20000
): Promise<{ x: number; y: number }> {
  const width = await widthOf(run)
  return await seen(run, 'the map document’s Retry', timeout, png =>
    documentRetry(decodePng(png), box, width)
  )
}

/** The attribute that tells a map frame from the one that takes its place. */
export const MARK = 'data-e2e-map'

/** Marks the first map frame in `scene`. */
export async function markMapFrame(run: MapRun, scene: Scene): Promise<void> {
  await run.session.web.evaluate(
    (role: string, mark: string) => {
      document
        .querySelector(
          `[data-scene-role="${role}"] iframe[src$="/mapFrame.html"]`
        )!
        .setAttribute(mark, '')
    },
    scene,
    MARK
  )
}

/**
 * Marks the map frame on show, and records every map frame of its scene on
 * each animation frame until the answered function is called. `checkMotion`
 * cannot tell two of them apart: they have one test id and one box, and it
 * takes a new element for a like one that has just left.
 */
export async function watchMapFrames(
  run: MapRun
): Promise<() => Promise<WatchedSample[]>> {
  await markMapFrame(run, 'top')
  await run.session.web.evaluate((mark: string) => {
    const watch = { on: true, samples: [] as unknown[] }
    ;(window as unknown as { __maps: unknown }).__maps = watch
    const scene = document.querySelector('[data-scene-role="top"]')!
    let page: Element | null = scene.querySelector(`[${mark}]`)
    while (
      page !== null &&
      !/auto|scroll/.test(getComputedStyle(page).overflowY)
    )
      page = page.parentElement
    const round = (value: number): number => Math.round(value * 100) / 100
    const look = (time: number): void => {
      if (!watch.on) return
      watch.samples.push({
        t: time,
        page: page === null ? 0 : page.scrollHeight,
        frames: Array.from(
          scene.querySelectorAll('iframe[src$="/mapFrame.html"]')
        ).map(frame => {
          let strength =
            getComputedStyle(frame).visibility === 'visible' ? 1 : 0
          for (
            let node: Element | null = frame;
            node !== null;
            node = node.parentElement
          )
            strength *= Number(getComputedStyle(node).opacity)
          const box = frame.getBoundingClientRect()
          return {
            marked: frame.hasAttribute(mark),
            strength: round(strength),
            box: [box.x, box.y, box.width, box.height].map(round)
          }
        })
      })
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, MARK)
  return async () =>
    await run.session.web.evaluate(() => {
      const watch = (
        window as unknown as { __maps: { on: boolean; samples: any[] } }
      ).__maps
      watch.on = false
      return watch.samples as WatchedSample[]
    })
}
