import type { Emulation } from '../../core/browserCdp'
import type { FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { E2eContext, HarnessContext, WebSession } from '../../core/spec'
import { appLink, openInApp } from '../app/pointAtStack'
import { screenBox } from '../app-shell/screenBox'
import { polled, tapUncovered } from './schedulerSteps'

/**
 * The `auto-scheduler-division` world's leagues, one per start state, for the
 * Auto-Scheduler's division, venue and field specs: opening a stage's league
 * signed in as its admin, on the web or in the phone or iPad app, and the
 * reads those specs share. Everything that acts goes through maestro-d; the
 * page and the stack's database are only read.
 */

export const WORLD = 'auto-scheduler-division'

/**
 * The start states (`src/server/dev/fixtures/autoSchedulerDivision.ts`):
 * `base` (the league, its Regular and Playoffs divisions, G1), `park` (+ Example
 * Park claimed), `fields` (+ Field 1), `games` (+ G1 and a second game on
 * Field 1) and `setup` (+ exhibition teams, the Regular division's settings and
 * the league's setup). The legacy full pass called them E0, E2, E3, E5, E7.
 */
export type Stage = 'base' | 'park' | 'fields' | 'games' | 'setup' | 'practice'

/** The phone-sized window the legacy web scenarios ran in. */
export const PHONE = { width: 402, height: 874 }

// Copied from src/server/dev/fixtures/autoSchedulerDivision.ts (from
// src/test/autoSchedulerFixture.ts and googlePlacesStub.ts there), which
// loads server code a spec must not import.
export const EXAMPLE_PARK_ADDRESS = '1 Example Way, Demo City'
export const EXAMPLE_PARK_POINT = { latitude: 40.02, longitude: -75.22 }
export const HARBOR_ADDRESS = '1 Demo Way, Demo City'
/** Field 1's own pin, 0.0012° north and 0.0009° east of Example Park's. */
export const FIELD_ONE_PIN = {
  latitude: Number((EXAMPLE_PARK_POINT.latitude + 0.0012).toFixed(6)),
  longitude: Number((EXAMPLE_PARK_POINT.longitude + 0.0009).toFixed(6))
}
export const DIVISION_TIMEZONE = 'America/New_York'

/** What a stage's league is called, by the world's `names`. */
export interface StageNames {
  league: string
  regular: string
  playoffs: string
  park: string
  harbor: string
  team: (name: string) => string
}

export function stageNames(nonce: string, stage: Stage): StageNames {
  return {
    league: `${stage[0].toUpperCase()}${stage.slice(1)} League ${nonce}`,
    regular: `Regular ${nonce}`,
    playoffs: `Playoffs ${nonce}`,
    park: `Example Park ${nonce}`,
    harbor: `Harbor Field ${nonce}`,
    team: name => `${name} ${nonce}`
  }
}

/** The ids a stage's scenarios read off the manifest. */
export interface StageIds {
  league: string
  /** The league's one season, which its divisions are in. */
  season: string
  division: string
  playoffs: string
  g1: string
  venue?: string
  field?: string
  second?: string
  harborVenue?: string
  harborDiamond?: string
  team: (name: string) => string
}

/** One stage of a seeded world: its ids, names and admin's role. */
export interface StageWorld {
  manifest: FixtureManifest
  stage: Stage
  admin: string
  ids: StageIds
  names: StageNames
}

export function stageWorld(
  manifest: FixtureManifest,
  stage: Stage
): StageWorld {
  const required = (name: string): string => {
    const id = manifest.ids[`${stage}${name}`]
    if (id == null)
      throw new Error(`The ${WORLD} world has no ${stage}${name} id`)
    return id
  }
  const optional = (name: string): string | undefined =>
    manifest.ids[`${stage}${name}`]
  return {
    manifest,
    stage,
    admin: `${stage}Admin`,
    ids: {
      league: required('League'),
      season: required('Season'),
      division: required('Division'),
      playoffs: required('Playoffs'),
      g1: required('G1'),
      venue: optional('Venue'),
      field: optional('Field'),
      second: optional('Second'),
      harborVenue: manifest.ids.harborVenue,
      harborDiamond: manifest.ids.harborDiamond,
      team: name => required(`Team${name}`)
    },
    names: stageNames(manifest.nonce, stage)
  }
}

/** An id a stage must have to run the scenario, or a plain error naming it. */
export function must(id: string | undefined, what: string): string {
  if (id == null || id === '') throw new Error(`The stage has no ${what}`)
  return id
}

/** Text as a maestro-d selector matches it whole: every regex sign escaped. */
export function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A CSS attribute selector's quoted value. */
export function cssString(text: string): string {
  return `"${text.replace(/["\\]/g, '\\$&')}"`
}

/** The element with exactly this accessible label, outside a hidden scene. */
export function labelCss(label: string): string {
  return `[aria-label=${cssString(label)}]:not([aria-hidden="true"] *)`
}

/** The app's pages a stage visits. */
export function stagePaths(ids: StageIds): {
  league: string
  /** The league's one season, whose page opens its Auto-Scheduler. */
  season: string
  scheduler: string
  division: (divisionId: string) => string
  fieldManager: string
  venue: string
  field: string
  gameInfo: string
} {
  const league = `/groups/league/${encodeURIComponent(ids.league)}`
  return {
    league,
    season: `/seasons/${encodeURIComponent(ids.season)}`,
    scheduler: `${league}/scheduler`,
    division: divisionId =>
      `${league}/scheduler/divisions/${encodeURIComponent(divisionId)}`,
    fieldManager: `${league}/scheduler/fields`,
    venue: `/venues/${encodeURIComponent(ids.venue ?? '')}`,
    field: `/venues/${encodeURIComponent(ids.venue ?? '')}/fields/${encodeURIComponent(ids.field ?? '')}`,
    gameInfo: `/games/${encodeURIComponent(ids.g1)}?tab=info`
  }
}

/**
 * The Auto-Scheduler's step 3 row of a league, which opens that league's
 * Field Manager.
 */
export function fieldsRowCss(leagueId: string): string {
  return `[data-testid=${cssString(`run-fields-${leagueId}`)}] [role="button"]`
}

/** A stage opened in this machine's browser, signed in as its admin. */
export interface StageWeb extends StageWorld {
  web: WebSession
  visit: (path: string) => Promise<void>
}

/**
 * Seeds the world, opens a browser (phone-sized unless `size` says), and
 * signs the stage's admin in through the real password form.
 */
export async function openStageWeb(
  ctx: E2eContext,
  stage: Stage,
  options: {
    size?: { width: number; height: number }
    emulation?: Emulation
  } = {}
): Promise<StageWeb> {
  const world = stageWorld(await ctx.fixture(WORLD), stage)
  const web = await ctx.browser(options.size ?? PHONE, options.emulation)
  const visit = async (path: string): Promise<void> => {
    await web.m.openLink({ link: ctx.stack.origin + path })
  }
  await visit('/')
  await ctx.signIn(world.admin)
  return { ...world, web, visit }
}

/** The API's answer to a request the signed-in page makes. */
export async function apiCall(
  web: WebSession,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: unknown }> {
  return await web.web.evaluate(
    async (verb: string, route: string, sent: string | null) => {
      // No `??` or `?.` in here: this runs in the page, which has no
      // helper for them.
      const init: RequestInit = { method: verb, credentials: 'include' }
      if (sent !== null) {
        init.headers = { 'content-type': 'application/json' }
        init.body = sent
      }
      const response = await fetch(`/api/v1${route}`, init)
      const text = await response.text()
      return {
        status: response.status,
        body: text === '' ? null : JSON.parse(text)
      }
    },
    method,
    path,
    body === undefined ? null : JSON.stringify(body)
  )
}

/** The API's answer, which must be a success. */
export async function api<T = unknown>(
  web: WebSession,
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const answer = await apiCall(web, method, path, body)
  if (answer.status < 200 || answer.status > 299)
    throw new Error(
      `${method} ${path}: ${answer.status} ${JSON.stringify(answer.body)}`
    )
  return answer.body as T
}

/** Rows from the stack's own database, for state a page cannot read. */
export async function sqlRows(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, unknown>>> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError(
      'this stack has no control route to read its database'
    )
  return (await control.sql(text, values)).rows
}

/** The page's whole text, as a person reads it. */
export async function pageText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => String(document.body.innerText))
}

/** The text outside a hidden scene: nothing of the pages behind this one. */
export async function topText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const read: string[] = []
    while (texts.nextNode() !== null) {
      const { parentElement, textContent } = texts.currentNode
      if (
        parentElement !== null &&
        parentElement.closest('[aria-hidden="true"], script, style') === null
      )
        read.push(String(textContent))
    }
    return read.join('\n')
  })
}

/** Waits until the page's text holds `text`. */
export async function pageHolds(
  web: WebSession,
  text: string,
  timeout = 15000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => String(document.body.innerText).includes(wanted),
    { timeout },
    text
  )
}

/** Waits until an element with this label is, or is not, outside a hidden scene. */
export async function labelled(
  web: WebSession,
  label: string,
  present = true,
  timeout = 15000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string, there: boolean) =>
      [...document.querySelectorAll('[aria-label]')].some(
        node =>
          node.getAttribute('aria-label') === wanted &&
          node.closest('[aria-hidden="true"]') === null
      ) === there,
    { timeout },
    label,
    present
  )
}

/** The text of the element with exactly this label, or null. */
export async function labelText(
  web: WebSession,
  label: string
): Promise<string | null> {
  return await web.web.evaluate((wanted: string) => {
    const node = [...document.querySelectorAll('[aria-label]')].find(
      item =>
        item.getAttribute('aria-label') === wanted &&
        item.closest('[aria-hidden="true"]') === null
    )
    return node === undefined ? null : String(node.textContent)
  }, label)
}

/**
 * Waits for a grid's open cell: this one, focused, holding this text with
 * all of it selected, so typing replaces it.
 */
export async function cellSelected(
  web: WebSession,
  label: string,
  value: string,
  timeout = 15000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string, text: string) => {
      const input = document.activeElement as HTMLInputElement | null
      return (
        input !== null &&
        input.tagName === 'INPUT' &&
        input.getAttribute('aria-label') === `Edit ${wanted}` &&
        input.value === text &&
        input.selectionStart === 0 &&
        input.selectionEnd === text.length
      )
    },
    { timeout },
    label,
    value
  )
}

/** Waits for the open cell to hold what was typed over its number. */
export async function cellTyped(
  web: WebSession,
  label: string,
  value: string,
  timeout = 15000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string, text: string) => {
      const input = document.querySelector<HTMLInputElement>(
        `input[aria-label="Edit ${wanted}"]`
      )
      return input !== null && input.value === text
    },
    { timeout },
    label,
    value
  )
}

/** The mark `tapLast` puts on the element it taps. */
export const TAP_MARK = 'data-e2e-division-tap'

/**
 * Marks the last element outside a hidden scene that matches `selector` and
 * whose label or own text is exactly `name` (any, with no name), so a tap by
 * CSS reaches it: a sheet's button after the page's own of the same name.
 * Answers whether there was one.
 */
export async function markLast(
  web: WebSession,
  selector: string,
  name?: string
): Promise<boolean> {
  return await web.web.evaluate(
    (css: string, wanted: string | null, mark: string) => {
      for (const node of document.querySelectorAll(`[${mark}]`))
        node.removeAttribute(mark)
      const matches = [...document.querySelectorAll(css)].filter(
        node =>
          node.closest('[aria-hidden="true"]') === null &&
          node.getAttribute('aria-disabled') !== 'true' &&
          (wanted === null ||
            node.getAttribute('aria-label') === wanted ||
            String(node.textContent).trim() === wanted)
      )
      const last = matches[matches.length - 1]
      if (last === undefined) return false
      last.setAttribute(mark, 'tap')
      return true
    },
    selector,
    name ?? null,
    TAP_MARK
  )
}

/**
 * Taps, through maestro-d, the last element outside a hidden scene that
 * matches `selector` and is named `name`, once there is one.
 */
export async function tapLast(
  web: WebSession,
  selector: string,
  name?: string,
  timeout = 15000,
  sleep = async (ms: number) => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
): Promise<void> {
  const until = Date.now() + timeout
  for (;;) {
    const { value: marked, failed } = await polled(
      async () => await markLast(web, selector, name)
    )
    if (marked === true) break
    if (Date.now() >= until)
      throw new Error(
        `Nothing to tap: ${selector} named ${name ?? '(any)'}${failed}`
      )
    await sleep(250)
  }
  await tapUncovered(web.m, `[${TAP_MARK}="tap"]`, timeout)
}

/**
 * Opens a division's practices from the last step of its constraints. The
 * row's name carries its subtitle once that is read, so it is matched by
 * its start.
 */
export async function openPractices(web: WebSession): Promise<void> {
  await tapUncovered(web.m, '[role="button"][aria-label^="Schedule practices"]')
}

/** A button, radio or tab with exactly this text or label: the last one. */
export async function tapText(web: WebSession, text: string): Promise<void> {
  await tapLast(web, '[role="button"], [role="radio"], [role="tab"]', text)
}

/** The element with exactly this label: the last one. */
export async function tapLabel(web: WebSession, label: string): Promise<void> {
  await tapLast(web, '[aria-label]', label)
}

/** The value of the field with this label, or null when there is none. */
export async function fieldValue(
  web: WebSession,
  label: string
): Promise<string | null> {
  return await web.web.evaluate((wanted: string) => {
    const input = [
      ...document.querySelectorAll<HTMLInputElement>('input, textarea')
    ].find(
      node =>
        node.getAttribute('aria-label') === wanted &&
        node.closest('[aria-hidden="true"]') === null
    )
    return input === undefined ? null : input.value
  }, label)
}

/**
 * Types into the field with this label, through maestro-d, first clearing
 * what it holds with its own Clear button, and waits for the page to hold
 * what was typed.
 */
export async function fillLabel(
  web: WebSession,
  label: string,
  value: string,
  timeout = 15000
): Promise<void> {
  const css = `${labelCss(label)}:is(input, textarea)`
  await web.m.tapOn({ css, timeout })
  if (((await fieldValue(web, label)) ?? '') !== '') {
    // With a role, maestro-d matches the whole name exactly, not as a pattern.
    await web.m.tapOn({
      text: `Clear ${label}`,
      role: 'button',
      timeout
    })
    await web.m.tapOn({ css, timeout })
  }
  await web.m.inputText({ text: value, css })
  await web.web.waitFor(
    (wanted: string, text: string) =>
      [...document.querySelectorAll<HTMLInputElement>('input, textarea')].some(
        node =>
          node.getAttribute('aria-label') === wanted && node.value === text
      ),
    { timeout },
    label,
    value
  )
}

/** The preview a build opened: waits for its page, and answers its id. */
export async function openedPreview(
  web: WebSession,
  timeout = 120000
): Promise<string> {
  await web.web.waitFor(
    () => /\/scheduler\/previews\/[^/]+$/.test(location.pathname),
    { timeout }
  )
  return decodeURIComponent(
    await web.web.evaluate(() =>
      location.pathname.slice(location.pathname.lastIndexOf('/') + 1)
    )
  )
}

/** A division's scheduling settings, as the stack's database holds them. */
export interface StoredSettings {
  gameMinutes: number
  bufferMinutes: number
  regularGames: number
  exhibitionGames: number
  fieldSize: string
  maxGamesOnWeekdays: number
  maxGamesOnWeekend: number
  fieldIds: string[]
  windows: Array<{ from: string; until?: string }>
}

/** A division's stored settings, or null for a division with none saved. */
export async function storedSettings(
  ctx: HarnessContext,
  divisionId: string
): Promise<StoredSettings | null> {
  const [row] = await sqlRows(
    ctx,
    'select game_minutes, buffer_minutes, regular_games, exhibition_games, field_size, max_games_on_weekdays, max_games_on_weekend, field_ids, windows from division_schedule_settings where division_id = $1',
    [divisionId]
  )
  if (row == null) return null
  const windows = (
    typeof row.windows === 'string' ? JSON.parse(row.windows) : row.windows
  ) as Array<{ from: string; until?: string }> | null
  return {
    gameMinutes: Number(row.game_minutes),
    bufferMinutes: Number(row.buffer_minutes),
    regularGames: Number(row.regular_games),
    exhibitionGames: Number(row.exhibition_games),
    fieldSize: String(row.field_size),
    maxGamesOnWeekdays: Number(row.max_games_on_weekdays),
    maxGamesOnWeekend: Number(row.max_games_on_weekend),
    fieldIds: (row.field_ids as string[] | null) ?? [],
    windows: (windows ?? []).map(({ from, until }) => ({ from, until }))
  }
}

/** A field's own pin, as the stack's database holds it, or null. */
export async function storedPin(
  ctx: HarnessContext,
  fieldId: string
): Promise<{ latitude: number; longitude: number } | null> {
  const [row] = await sqlRows(
    ctx,
    'select pin_latitude, pin_longitude from venue_fields where id = $1',
    [fieldId]
  )
  if (row?.pin_latitude == null || row.pin_longitude == null) return null
  return {
    latitude: Number(row.pin_latitude),
    longitude: Number(row.pin_longitude)
  }
}

/** A node of maestro-d's hierarchy, as far as these specs read it. */
export interface Node {
  type?: string
  text?: string
  id?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

export function flatten(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/**
 * Every node on a device's screen, in order, the first of them the screen:
 * Android's root has no box of its own, and is given the screen's.
 */
export async function nodesOf(m: {
  hierarchy: () => Promise<unknown>
}): Promise<Node[]> {
  const nodes = flatten((await m.hierarchy()) as Node)
  const [root, ...rest] = nodes
  return root.bounds == null
    ? [{ ...root, bounds: screenBox(nodes) }, ...rest]
    : nodes
}

/**
 * Scrolls a phone's screen until the first node `matches` finds sits in its
 * middle fifth, or wholly on the screen where a swipe no longer moves it
 * (the top or end of the page), by slow swipes along the left margin. A
 * swipe from the middle of the screen, as `scrollUntilVisible` makes, can
 * land on a map, which pans, or on a week of schedule blocks, which holds
 * the press.
 */
export async function centerOnPhone(
  m: {
    hierarchy: () => Promise<unknown>
    swipe: (options: {
      start: string
      end: string
      duration: number
    }) => Promise<unknown>
    waitForAnimationToEnd: () => Promise<unknown>
  },
  matches: (node: Node) => boolean,
  name: string
): Promise<void> {
  let last: number | undefined
  for (let swipe = 0; swipe < 16; swipe++) {
    const all = await nodesOf(m)
    const screen = all[0].bounds!
    const node = all.find(item => item.bounds != null && matches(item))
    const off =
      node == null
        ? screen.height
        : node.bounds!.y + node.bounds!.height / 2 - screen.height / 2
    if (Math.abs(off) <= screen.height / 10) return
    const box = node?.bounds
    if (
      box != null &&
      box.y >= 0 &&
      box.y + box.height <= screen.height &&
      box.y === last
    )
      return
    last = box?.y
    const along = Math.min(0.3, Math.max(0.08, Math.abs(off) / screen.height))
    const from = off > 0 ? 0.5 + along / 2 : 0.5 - along / 2
    const to = off > 0 ? 0.5 - along / 2 : 0.5 + along / 2
    await m.swipe({
      start: `3%,${Math.round(from * 100)}%`,
      end: `3%,${Math.round(to * 100)}%`,
      duration: 1000
    })
    await m.waitForAnimationToEnd()
  }
  throw new Error(`Could not bring ${name} to the middle of the screen`)
}

/** A stage opened in the phone or iPad app, signed in as its admin. */
export interface StageApp extends StageWorld {
  m: any
  appId: string
  visit: (path: string) => Promise<void>
}

/** What only the sign-in screen shows. */
export const SIGNED_OUT = 'Sign in to TeamStation'

/**
 * With Location Services off, a location request brings iOS's "Turn On
 * Location Services" alert, whose automatic dismissal opens Settings: refuse
 * it, or the app's own location prompt, for `ms`.
 */
export async function refuseLocation(
  m: any,
  ms = 0,
  sleep = async (wait: number) => {
    await new Promise(resolve => setTimeout(resolve, wait))
  }
): Promise<void> {
  const until = Date.now() + ms
  for (;;) {
    await Promise.resolve(m.dismissAlert()).catch(() => undefined)
    const texts = (await nodesOf(m)).map(node => node.text ?? '')
    if (
      texts.some(
        text =>
          text === 'LOCATION_SERVICES_MASTER' || text === 'Location Services'
      )
    )
      throw new Error('The location alert opened Settings')
    if (Date.now() >= until) return
    await sleep(500)
  }
}

/**
 * Seeds the world and opens the app on the device in `role`, signed in as
 * the stage's admin, never let see the device's location: with no
 * permissions named WebDriverAgent would accept every alert, and the Field
 * Manager would show distances from where the device really is.
 */
export async function openStageApp(
  ctx: HarnessContext,
  stage: Stage,
  role = 'admin',
  refuseMs = 4000
): Promise<StageApp> {
  const android = ctx.surface === 'android-app'
  if (!android && ctx.surface !== 'ios-app')
    throw new BlockedError(`runs on ios-app or android-app, not ${ctx.surface}`)
  const world = stageWorld(await ctx.fixture(WORLD), stage)
  const appId = ctx.app(android ? 'teamstation-android' : 'teamstation-ios')
  const m = await ctx.attach(role, {
    platform: android ? 'android' : 'ios',
    appId
  })
  await m.launchApp({ appId, stopApp: true, permissions: { all: 'unset' } })
  await ctx.signIn(world.admin, m)
  const visit = async (path: string): Promise<void> => {
    await openInApp(m, appId, appLink(path))
    await m.waitForAnimationToEnd()
    // The alert is iOS's: nothing on these pages asks on Android.
    if (!android) await refuseLocation(m, refuseMs)
  }
  return { ...world, m, appId, visit }
}
