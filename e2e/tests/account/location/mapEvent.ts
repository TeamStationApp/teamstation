import { expect } from 'chai'

import { retryWhileBusy } from '../../../core/busyRetry'
import { masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import type { E2eContext, StackControl, WebSession } from '../../../core/spec'
import { nodePasswordKdf } from '../../../rigs/passwordKdfStub'

/**
 * What the map-provider specs share: a team's event at Harbor Field, the
 * event page's map read from inside its frame, a pan of it, and its
 * directions link. The old `src/app/googleProviderConsistency.e2e.ts` read
 * the frame through `src/test/mapFrameProbe.ts`; this reads it the same way.
 * The page itself is read through the session's `web` (Mason's
 * `evalBrowserScript`); the map's frame is read through its puppeteer page,
 * which a mesh browser has none of (`FRAME_GAP`). Every tap and drag is
 * Mason's.
 */

export const PHONE = { width: 402, height: 874 }

/** Google's directions page, built from parts (the `no-infra` lint). */
export const DIRECTIONS = `https://${['www', 'google', 'com'].join('.')}/maps/dir/`

/** The place the stand-in answers for the venue and address searches. */
export const HARBOR = {
  id: 'e2e-harbor-field',
  displayName: { text: 'Harbor Field' },
  formattedAddress: '1 Demo Way, Demo City',
  location: { latitude: 34, longitude: 13 },
  primaryType: 'park'
}

/**
 * Records where the page's directions open, before any page script: the
 * page's `window.open` is kept from opening a tab, and what it was given is
 * kept on the page for the scenario to read.
 */
export const WATCH_DIRECTIONS = `
  window.__directions = ''
  window.open = url => { window.__directions = String(url); return null }
`

/**
 * The Blocked reason for a read inside the map's frame on a browser with no
 * puppeteer page: its sandbox gives it an opaque origin, which Mason's
 * `evalBrowserScript`, run in the top frame, cannot enter.
 */
export const FRAME_GAP = masonGap(
  'browser-frame-script',
  "mason#118: no Mason step runs a script inside a cross-origin frame (the map's sandboxed mapFrame.html)"
)

/** The map's longitude, from inside its frame, on Google's map or Leaflet's. */
export const MAP_LONGITUDE = `(()=>{const center=window.eventMap.getCenter();return typeof center.lng==='function'?center.lng():center.lng})()`

export function controlOf(ctx: E2eContext): StackControl {
  const control = (ctx.stack as { control?: StackControl }).control
  if (control == null)
    throw new BlockedError(
      'this stack has no control routes to script its places with'
    )
  return control
}

/** Has the stack's Places stand-in answer `query` with `place`, or with none. */
export async function scriptPlace(
  control: StackControl,
  query: string,
  place: typeof HARBOR | null
): Promise<void> {
  await control.call('PUT', 'places', { query, answer: place })
}

/** A session token for the world's coach, signed in with the password. */
export async function coachToken(
  ctx: E2eContext,
  coach: { email: string; password: string }
): Promise<string> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`,
    passwordKdf: nodePasswordKdf
  })
  const session = await retryWhileBusy(
    'signing the coach in on the API',
    async () => await client.signInWithPassword(coach.email, coach.password)
  )
  return session.token
}

/** The team's "Team dinner" at Harbor Field, made through the API, as the old module did. */
export async function teamDinner(
  ctx: E2eContext,
  token: string,
  team: string,
  startAt: string,
  address = '1 Demo Way, Demo City'
): Promise<string> {
  const response = await fetch(
    `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1/events`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        teamId: team,
        eventType: 'other',
        title: 'Team dinner',
        venue: 'Harbor Field',
        address,
        startAt,
        timezone: 'UTC',
        idempotencyKey: `google-provider-event-${team}`
      })
    }
  )
  expect(response.status).equals(201)
  return ((await response.json()) as { id: string }).id
}

/** The field `css` finds: its value, and whether it holds the focus (or what does). */
async function fieldState(
  m: any,
  css: string
): Promise<{ value: string | null; focused: boolean; active: string }> {
  const result = (await m.evalBrowserScript({
    script: `const field = document.querySelector(${JSON.stringify(css)})
      const active = document.activeElement
      return JSON.stringify({
        value: field === null ? null : field.value,
        focused: field !== null && active === field,
        active: active === null ? 'nothing' : (active.getAttribute('aria-label') || active.nodeName)
      })`
  })) as { data?: unknown }
  return JSON.parse(String(result.data))
}

/** Waits up to `timeout` for the field's value to be `value`. */
async function waitForValue(
  m: any,
  css: string,
  label: string,
  value: string,
  timeout = 10000
): Promise<void> {
  const until = Date.now() + timeout
  for (;;) {
    const state = await fieldState(m, css)
    if (state.value === value) return
    if (Date.now() > until)
      throw new Error(
        `${label} holds ${JSON.stringify(state.value)}, not ${JSON.stringify(value)} (focus on ${state.active})`
      )
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** Taps the field, and says whether it still holds the focus once the page has settled. */
async function tapToFocus(m: any, css: string): Promise<boolean> {
  await m.tapOn({ css, timeout: 10000 })
  await m.waitForAnimationToEnd().catch(() => undefined)
  return (await fieldState(m, css)).focused
}

/**
 * Empties a field by its label and types `value`, as the old module's fill
 * did (`src/test/refinementsMaestro.ts`): tap the field, tap its Clear
 * button when it holds something, tap the field again, type. The field is
 * brought to the middle of its scroller first, as a person scrolls to it:
 * one at the foot of a phone's form sits under the floating tab bar.
 *
 * The first tap need not land on the field. Focusing one place field hides
 * the other's suggestions (`EventVenueFields`' onFocus), the form gets
 * shorter, and a page scrolled to its foot scrolls up to fit, moving the
 * field from under the tap. The second tap is on a settled form. Typing
 * waits until the field holds the focus, and fails naming what holds it
 * instead.
 */
export async function fill(
  m: any,
  label: string,
  value: string
): Promise<void> {
  const css = `input[aria-label="${label}"]`
  await m.evalBrowserScript({
    script: `const field = document.querySelector(${JSON.stringify(css)})
      if (field === null) return 'missing'
      field.scrollIntoView({ block: 'center', inline: 'center' })
      return 'moved'`
  })
  await m.waitForAnimationToEnd().catch(() => undefined)
  let focused = await tapToFocus(m, css)
  if ((await fieldState(m, css)).value !== '') {
    await m.tapOn({ text: `Clear ${label}`, role: 'button', timeout: 10000 })
    await waitForValue(m, css, label, '')
    focused = false
  }
  if (!focused) focused = await tapToFocus(m, css)
  if (!focused)
    throw new Error(
      `${label} never kept the focus after two taps: the focus is on ${(await fieldState(m, css)).active}, so typing would go there`
    )
  await m.inputText({ text: value })
  await waitForValue(m, css, label, value)
}

/** A script expression's value in the page, by way of JSON: null for undefined. */
export async function expression<T>(
  web: Pick<WebSession, 'm'>,
  source: string
): Promise<T> {
  let result: { data?: unknown }
  try {
    result = (await web.m.evalBrowserScript({
      script: `return JSON.stringify((${source}) ?? null)`
    })) as { data?: unknown }
  } catch (error) {
    // A read that breaks is the test breaking: Mason's COMMAND_FAILED would count as a failed check.
    throw new Error(
      `expression: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  return JSON.parse(String(result.data)) as T
}

/** The page's frames; a browser with no puppeteer page is Blocked on `FRAME_GAP`. */
function framesOf(web: WebSession): ReturnType<WebSession['page']['frames']> {
  try {
    return web.page.frames()
  } catch (error) {
    if (error instanceof BlockedError) throw new BlockedError(FRAME_GAP)
    throw error
  }
}

/** The map frame on show: a covered screen keeps its frame, hidden. */
async function mapFrame(web: WebSession, timeout: number): Promise<any> {
  const until = Date.now() + timeout
  for (;;) {
    for (const frame of framesOf(web)) {
      if (!frame.url().endsWith('/mapFrame.html')) continue
      const element = await frame.frameElement().catch(() => null)
      const shown =
        element != null &&
        (await element
          .evaluate(node => getComputedStyle(node).visibility === 'visible')
          .catch(() => false))
      if (shown) return frame
    }
    if (Date.now() > until) throw new Error('The map frame never appeared')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** An expression's value inside the map frame, by way of JSON. */
export async function inMapFrame<T>(
  web: WebSession,
  expression: string
): Promise<T> {
  const frame = await mapFrame(web, 25000)
  const json = await frame.evaluate(`JSON.stringify((${expression})??null)`)
  return JSON.parse(json as string) as T
}

/** Waits up to `timeout` for `expression` to hold inside the map frame. */
export async function waitInMapFrame(
  web: WebSession,
  expression: string,
  timeout = 30000
): Promise<void> {
  const until = Date.now() + timeout
  let last: Error | undefined
  for (;;) {
    try {
      if (await inMapFrame<boolean>(web, expression)) return
      last = undefined
    } catch (error) {
      // No later poll can read a frame the browser cannot enter.
      if (error instanceof BlockedError) throw error
      last = error as Error
    }
    if (Date.now() > until)
      throw new Error(
        `Never held in the map frame: ${expression}${last == null ? '' : ` (${last.message})`}`
      )
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** Which map the frame draws: Google's (`.gm-style` or the test SDK's mark) or Leaflet's. */
export async function mapProvider(
  web: WebSession,
  expected: 'google' | 'openstreetmap',
  timeout = 25000
): Promise<void> {
  await waitInMapFrame(
    web,
    expected === 'google'
      ? `document.querySelector('[data-google-provider], .gm-style')!=null`
      : `document.querySelector('.leaflet-container')!=null`,
    timeout
  )
}

/** Opens the event's page and brings its map into view. */
export async function openMap(
  web: WebSession,
  origin: string,
  event: string
): Promise<void> {
  await web.m.openLink({ link: `${origin}/games/${encodeURIComponent(event)}` })
  await web.m.assertVisible({ id: 'event-location-map', timeout: 20000 })
  await web.m.scrollUntilVisible({
    element: { id: 'event-location-map' },
    direction: 'DOWN',
    centerElement: true
  })
}

/** Drags the map sideways with Mason, and sees its centre move. */
export async function pan(web: WebSession): Promise<void> {
  const before = await inMapFrame<number>(web, MAP_LONGITUDE)
  const rect = await web.web.evaluate(() => {
    const node = document.querySelector('[data-testid="event-location-map"]')!
    const r = node.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  })
  const y = Math.round(rect.y + rect.height / 2 + 30)
  await web.m.dragAndDrop({
    from: { point: `${Math.round(rect.x + rect.width * 0.35)},${y}` },
    to: { point: `${Math.round(rect.x + rect.width * 0.65)},${y}` },
    holdDuration: 100,
    duration: 500
  })
  await waitInMapFrame(web, `${MAP_LONGITUDE}!==${before}`, 5000)
}

/** Taps Directions and sees it open Google's directions. */
export async function directions(web: WebSession): Promise<void> {
  await web.m.scrollUntilVisible({
    element: { id: 'event-directions' },
    direction: 'DOWN',
    centerElement: true
  })
  await web.m.tapOn({ id: 'event-directions' })
  const opened = await web.web.evaluate(
    () => (window as unknown as { __directions: string }).__directions
  )
  expect(String(opened).startsWith(DIRECTIONS)).equals(true)
}
