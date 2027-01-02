import type { FixtureManifest } from '../../core/fixtures'
import { readJson } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { waitForCss } from '../../core/webReads'
import { inMapFrame, waitInMapFrame } from '../mapFrame'
import {
  answerFrames,
  drawingScript,
  type FrameAnswers,
  REFUSING_SCRIPT
} from '../mapStandIns'
import { scriptLiteral } from '../pageScript'
import { jsonAnswer, keyedVenue, type VenueRead } from './mapFramesLogic'

/**
 * The web maps on a stack's own build, under the page's real
 * Content-Security-Policy: the map-venue world, its owner signed in on a
 * phone-sized page, and what lies outside the stack answered for it: Google's
 * script and the map tiles inside the map's frame (`../mapStandIns.ts`), and
 * the frame's own page by Mason's network mocks. The page is read through the
 * session's `web`, and what is in the sandboxed frame through Mason's
 * `switchFrame` (`../mapFrame.ts`).
 */

const MAP_FRAME = '*/mapFrame.html'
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
  /**
   * Puts `answers` in force, replacing every mock before them: Google's and
   * the tiles' for each map frame drawn from then on.
   */
  answer: () => Promise<void>
  visit: (path: string) => Promise<void>
}

/** What `answers` has the map's own frame answered with. */
export function inFrame({
  google,
  tiles
}: Pick<MapAnswers, 'google' | 'tiles'>): FrameAnswers {
  return {
    google: { script: google === 'draws' ? drawingScript() : REFUSING_SCRIPT },
    tiles
  }
}

/** The map-venue world, its owner signed in, and Google answered by the stub. */
export async function openMaps(ctx: HarnessContext): Promise<MapRun> {
  const world = await ctx.fixture('map-venue')
  const session = await ctx.browser({ width: 390, height: 844 })
  const { m } = session
  const origin = ctx.stack.origin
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
    await answerFrames(session, inFrame(answers))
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
  await waitInMapFrame(run.session, STUB_PIN)
  return await inMapFrame(
    run.session,
    `(()=>{const pin=document.querySelector('[data-google-maps-stub] [data-lat]');return{lat:Number(pin.dataset.lat),lng:Number(pin.dataset.lng),draggable:pin.dataset.draggable==='true'}})()`
  )
}

/** Waits for the app's own panel over a map frame that never started. */
export async function waitForAppPanel(run: MapRun): Promise<void> {
  const { MAP_FRAME_READY_MS } =
    await import('../../../src/app/components/pinMapDocument')
  await waitForCss(run.session, APP_PANEL, {
    timeout: MAP_FRAME_READY_MS + 5000
  })
}
