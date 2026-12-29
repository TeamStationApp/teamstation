import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { SEARCH_SOCKET_PATH } from '../../../src/common/search/types'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import type { JevControl, JevView } from '../../core/jevStub'
import { frameJson, NETWORK_POLL_MS } from '../../core/networkLog'
import { BlockedError, HarnessError } from '../../core/result'
import {
  defineHarness,
  type E2eContext,
  type HarnessSpec,
  type HarnessStackHandle,
  type StackControl,
  type WebSession
} from '../../core/spec'
import type { Web } from '../../core/webReads'
import { nodePasswordKdf } from '../passwordKdfStub'

/**
 * What the search scenarios share: a phone-sized browser on the stack's
 * web app, signed in through the real form, the Search tab's field, its
 * result rows as the page shows them, the Jev stand-in, and the after
 * screenshots the plan's proving artifacts name. maestro-d does every tap
 * and keystroke; the page is only read, through the session's `web`. The
 * search socket's frames are read from the browser's network log.
 */

/** The size the proving screenshots are taken at. */
export const PHONE = { width: 390, height: 844 }

/** The Search tab field's accessibility label, its placeholder. */
export const SEARCH_FIELD = 'Search leagues, divisions, teams and people'

/**
 * The variable an older run copied its proving screenshots to. A run's
 * proofs are now in its run directory only, which the runner hands back;
 * kept until the last rig that names it stops.
 */
export const ARTIFACTS_ENV = 'TS_SEARCH_ARTIFACTS'

/** A CSS selector for an element by its whole accessible name. */
export function byLabel(label: string): string {
  return `[aria-label="${label.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
}

/** A CSS selector for an element whose accessible name starts so. */
export function byLabelStart(start: string): string {
  return `[aria-label^="${start.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
}

/**
 * maestro-d matches `text` as a regular expression: this one matches `text`
 * alone. Metacharacters go in a one-character class, `[.]`, because
 * maestro-d's web driver reports an element matched by a backslash escape
 * such as `\.` as not visible even when it is on screen. `]`, `\\` and `^`
 * mean something else in a class, so they keep their backslash.
 */
export function exactly(text: string): string {
  return text.replace(/[\]\\^]/g, '\\$&').replace(/[.*+?${}()|[]/g, '[$&]')
}

/** One result row as the page shows it. */
export interface SearchRow {
  /** `Open <name>` and maybe its place. */
  label: string
  /** Everything the row reads, its kind pill and city included. */
  text: string
  /** The Follow pill's accessible name, if the row has one. */
  follow: string | null
}

/** The rows of this world, whose organizations' names end in its nonce. */
export function ownRows(rows: SearchRow[], tag: string): SearchRow[] {
  return rows.filter(row => row.label.includes(` ${tag}`))
}

/** The name a row opens, its place left off. */
export function rowName(row: SearchRow): string {
  return row.label.replace(/^Open /, '')
}

/** The kind pill a row reads. */
export function rowKind(row: SearchRow): string | undefined {
  return ['League', 'Division', 'Team', 'Person'].find(kind =>
    row.text.split('\n').some(line => line.trim() === kind)
  )
}

/** The search world's cities, as a pill or a row reads them, by miles from San Diego. */
const CITIES: Array<[string, number, number]> = [
  ['San Diego, CA', 32.71571, -117.16472],
  ['National City, CA', 32.67811, -117.0992],
  ['Chula Vista, CA', 32.64005, -117.0842],
  ['La Mesa, CA', 32.76783, -117.02308],
  ['El Cajon, CA', 32.79477, -116.96253],
  ['Escondido, CA', 33.11921, -117.08642],
  ['Phoenix, AZ', 33.44838, -112.07404],
  ['Sacramento, CA', 38.58157, -121.4944]
]

function milesBetween(a: [number, number], b: [number, number]): number {
  const radians = (degrees: number): number => (degrees * Math.PI) / 180
  const dLat = radians(b[0] - a[0])
  const dLon = radians(b[1] - a[1])
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(dLon / 2) ** 2
  return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export const MILES_FROM_SAN_DIEGO: Record<string, number> = Object.fromEntries(
  CITIES.map(([label, lat, lon]) => [
    label,
    milesBetween([CITIES[0][1], CITIES[0][2]], [lat, lon])
  ])
)

/** The search world's city a row reads, if any. */
export function rowCity(row: SearchRow): string | undefined {
  return Object.keys(MILES_FROM_SAN_DIEGO).find(label =>
    row.text.split('\n').some(line => line.trim() === label)
  )
}

/**
 * Why rows with a San Diego pill are out of order, if they are: San Diego's
 * first, then the rest by 5-mile ring outward.
 */
export function ringProblems(rows: SearchRow[]): string[] {
  const problems: string[] = []
  let last = -Infinity
  for (const row of rows) {
    const city = rowCity(row)
    if (city == null) continue
    const ring =
      city === 'San Diego, CA' ? -1 : Math.floor(MILES_FROM_SAN_DIEGO[city] / 5)
    if (ring < last)
      problems.push(`${row.label} (${city}) is after a farther row`)
    last = Math.max(last, ring)
  }
  return problems
}

/**
 * A wait that can no longer succeed, however long it is given: `within`
 * throws it at once instead of asking again.
 */
export class Overtaken extends Error {
  override name = 'Overtaken'
}

/**
 * Asks `check` until it stops throwing, or the time is up. An `Overtaken`
 * error ends the wait at once.
 */
export async function within<T>(
  timeoutMs: number,
  check: () => Promise<T>,
  stepMs = 100
): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    try {
      return await check()
    } catch (error) {
      if (error instanceof Overtaken || Date.now() >= end) throw error
    }
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

/** The stack's Jev stand-in, or a blocked run on a stack without one. */
export function jevOf(ctx: E2eContext): {
  read: () => Promise<JevView>
  set: (control: Partial<JevControl>) => Promise<JevView>
} {
  const jev = ctx.stack.jev
  if (jev == null) {
    throw new BlockedError(
      'this stack has no Jev stand-in: bring one up from a ref that has it: npm run e2e -- stack up'
    )
  }
  return jev
}

/** The API's base on the stack. */
export function apiBase(ctx: E2eContext): string {
  const api = ctx.stack.attached?.api
  return (typeof api === 'string' ? api : `${ctx.stack.origin}/api/v1`).replace(
    /\/$/,
    ''
  )
}

/**
 * A session on the stack's API for setup and read-back, signed in with the
 * account's password as the app does. Server code loads here, not when the
 * spec is imported.
 */
export async function apiClient(
  ctx: E2eContext,
  account: FixtureAccount
): Promise<any> {
  const { TeamStationClient } = await import('../../../src/common/api')
  const client = new TeamStationClient({
    baseUrl: apiBase(ctx),
    passwordKdf: nodePasswordKdf
  })
  await client.signInWithPassword(account.email, account.password)
  return client
}

/** The world's organization's whole name. */
export function named(world: FixtureManifest, name: string): string {
  return `${name} ${world.nonce}`
}

/** Opens a phone-sized browser on the stack, signed in as `role`, or signed out. */
export async function openSignedIn(
  ctx: E2eContext,
  role: string | null
): Promise<WebSession> {
  const web = await ctx.browser(PHONE, { observeNetwork: true })
  if (role == null) return web
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  return web
}

/** Opens the Search tab, its field empty. */
export async function openSearch(
  ctx: E2eContext,
  web: WebSession
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}/discover` })
  await web.m.assertVisible({ css: byLabel(SEARCH_FIELD), timeout: 60000 })
}

/** Where a search field and the first answer under it are drawn, in a browser. */
export interface FieldPlacement {
  /** Null when no field is drawn. */
  fieldTop: number | null
  fieldBottom: number | null
  /** Null when no answer is drawn. */
  firstTop: number | null
  windowHeight: number
}

/**
 * Reads where the search field (`fieldCss`, its whole rounded box) and the
 * first answer (`firstCss`) are drawn, for `expectFieldOnTop`.
 */
export async function fieldPlacement(
  web: Web,
  fieldCss: string,
  firstCss: string
): Promise<FieldPlacement> {
  return await web.web.evaluate(
    (fieldSelector: string, firstSelector: string) => {
      const box = (css: string): DOMRect | null => {
        const node = document.querySelector(css)
        return node === null ? null : node.getBoundingClientRect()
      }
      const field = box(fieldSelector)
      const first = box(firstSelector)
      return {
        fieldTop: field === null ? null : field.top,
        fieldBottom: field === null ? null : field.bottom,
        firstTop: first === null ? null : first.top,
        windowHeight: window.innerHeight
      }
    },
    fieldCss,
    firstCss
  )
}

/**
 * A browser draws a search field at the top, as Search and Add Player both
 * do: in the top third of the window, above the first answer.
 */
export function expectFieldOnTop(placement: FieldPlacement): void {
  expect(placement.fieldTop, 'a search field drawn').not.equals(null)
  expect(placement.firstTop, 'an answer drawn').not.equals(null)
  expect(placement.fieldTop!, 'the field in the top third').lessThan(
    placement.windowHeight / 3
  )
  expect(
    placement.fieldBottom!,
    'the field above the first answer'
  ).lessThanOrEqual(placement.firstTop! + 1)
}

/** Types into the Search field after what it holds. */
export async function typeSearch(web: WebSession, text: string): Promise<void> {
  await web.m.tapOn({ css: byLabel(SEARCH_FIELD), timeout: 15000 })
  await web.m.inputText({ text })
}

/** Empties the Search field with its clear button. */
export async function clearSearch(web: WebSession): Promise<void> {
  await web.m.tapOn({ css: byLabel('Clear search'), timeout: 15000 })
}

/** What the Search field holds. */
export async function fieldText(web: Web): Promise<string> {
  return await web.web.evaluate(
    (css: string) => document.querySelector<HTMLInputElement>(css)!.value,
    byLabel(SEARCH_FIELD)
  )
}

/** The result rows as the page shows them, top to bottom. */
export async function readRows(web: Web): Promise<SearchRow[]> {
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="search-result-row"]'
      )
    ].map(row => {
      const open = row.querySelector('[aria-label^="Open "]')
      const follow = row.querySelector(
        '[aria-label^="Follow "], [aria-label^="Unfollow "]'
      )
      return {
        label: open === null ? '' : open.getAttribute('aria-label')!,
        text: row.innerText,
        follow: follow === null ? null : follow.getAttribute('aria-label')
      }
    })
  )
}

/** The alerts the page shows, which a search that went well has none of. */
export async function alerts(web: Web): Promise<string[]> {
  return await web.web.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="alert"]')].map(
      node => node.innerText
    )
  )
}

/** The page's path, for a row that opened a page. */
export async function pathname(web: Web): Promise<string> {
  return await web.web.evaluate(() => location.pathname)
}

/** Saves the screen as one of the plan's proving screenshots, in the run directory. */
export async function proveScreen(
  ctx: E2eContext,
  web: WebSession,
  name: string
): Promise<void> {
  writeFileSync(ctx.artifact(name), await web.m.screenshot())
}

/** Writes a proving log beside the screenshots. */
export function proveLog(ctx: E2eContext, name: string, text: string): void {
  writeFileSync(ctx.artifact(name), text)
}

/**
 * How many of the stack API's log lines, read at or after `since` (all of
 * them by default), hold `needle`, asked of the stack's `api-log` control
 * route; undefined when the stack has no control or the route cannot say.
 */
export async function serverLogCount(
  ctx: E2eContext,
  needle: string,
  since = 0
): Promise<number | undefined> {
  const control: StackControl | undefined = (ctx.stack as HarnessStackHandle)
    .control
  if (typeof control?.apiLog !== 'function') return undefined
  let lines
  try {
    lines = await control.apiLog(since)
  } catch (error) {
    // No such route on an older stack's fault server, or no log to read.
    if (error instanceof HarnessError) return undefined
    throw error
  }
  return lines.filter(line => line.text.includes(needle)).length
}

/** What every search spec declares alike. */
export function searchSpec(options: {
  id: string
  title: string
  covers: string[]
  minutes: number
  secrets?: string[]
  /** What the page needs of the browser: `gpu` for a spec covering a 3D screen's folder. */
  browserNeeds?: string[]
  scenarios: HarnessSpec['scenarios']
}): HarnessSpec {
  return defineHarness({
    id: options.id,
    title: options.title,
    kind: 'e2e',
    covers: options.covers,
    stack: 'isolated',
    fixtures: ['search'],
    // The Jev key and the Jev stand-in are the stack's, not the world's.
    exclusive: true,
    surfaces: {
      'web-chromium': {
        devices: [],
        browser: { role: 'browser', needs: options.browserNeeds ?? [] }
      }
    },
    services: [],
    apps: [],
    secrets: options.secrets ?? [],
    costUsd: 0,
    minutes: options.minutes,
    guards: [],
    faults: [],
    manual: false,
    scenarios: options.scenarios
  })
}

/**
 * Seeds the scenario's own search world and opens a phone-sized browser
 * signed in as `role`, or signed out, with the Jev stand-in back to its
 * default script. The search socket's frames are watched from before any
 * Search tab or Add Player list opens one.
 */
export async function searchWorld(
  ctx: E2eContext,
  role: string | null
): Promise<{
  world: FixtureManifest
  web: WebSession
  tag: string
  frames: SearchFrames
}> {
  await jevOf(ctx).set({})
  const world = await ctx.fixture('search')
  const web = await openSignedIn(ctx, role)
  const frames = await watchSearchFrames(web)
  return { world, web, tag: world.nonce, frames }
}

/** A `search` frame the page sent, on one socket. */
export interface SentSearch {
  /** Chrome's id for the socket it went over. */
  socket: string
  seq: number
  text: string
  /** When it left the page, in ms by its log's clock: compare it only with another frame's. */
  at: number
}

/**
 * The search socket's frames, as the page sent and received them. They are
 * what the last `read` found: read again before each look.
 */
export interface SearchFrames {
  /** Takes in the frames sent and received since the last read. */
  read: () => Promise<void>
  /** The stage of every `results` frame received, in order. */
  stages: () => string[]
  /** The last `search` frame sent, on whichever socket. */
  lastSent: () => SentSearch | undefined
  /** The stages of the `results` frames received for one sent frame. */
  answers: (sent: Pick<SentSearch, 'socket' | 'seq'>) => string[]
  /** How long after a sent frame its first answer of `stage` came, in ms, by the log's clock. */
  delay: (sent: SentSearch, stage: string) => number | undefined
  /** How many sockets have sent a `search` frame: more than one is a reconnect. */
  sockets: () => number
}

/**
 * Keeps the search socket's frames by socket: `sent` and `received` take
 * a socket's id and a frame's JSON text, and ignore any other frame. `read`
 * is what brings them new ones.
 */
export function searchFrameLog(read: () => Promise<void> = async () => {}): {
  sent: (socket: string, payload: string, at?: number) => void
  received: (socket: string, payload: string, at?: number) => void
  frames: SearchFrames
} {
  const parse = (payload: string): any => {
    try {
      return JSON.parse(payload)
    } catch {
      return undefined
    }
  }
  let last: SentSearch | undefined
  const sockets = new Set<string>()
  const stages: string[] = []
  const answered = new Map<string, Array<{ stage: string; at: number }>>()
  const keyOf = (socket: string, seq: number): string => `${socket} ${seq}`
  return {
    sent: (socket, payload, at = Date.now()) => {
      const frame = parse(payload)
      if (
        frame?.type !== 'search' ||
        typeof frame.seq !== 'number' ||
        typeof frame.text !== 'string'
      )
        return
      last = { socket, seq: frame.seq, text: frame.text, at }
      sockets.add(socket)
    },
    received: (socket, payload, at = Date.now()) => {
      const frame = parse(payload)
      if (
        frame?.type !== 'results' ||
        typeof frame.seq !== 'number' ||
        typeof frame.stage !== 'string'
      )
        return
      stages.push(frame.stage)
      const key = keyOf(socket, frame.seq)
      answered.set(key, [
        ...(answered.get(key) ?? []),
        { stage: frame.stage, at }
      ])
    },
    frames: {
      read,
      stages: () => [...stages],
      lastSent: () => (last == null ? undefined : { ...last }),
      answers: sent =>
        (answered.get(keyOf(sent.socket, sent.seq)) ?? []).map(
          ({ stage }) => stage
        ),
      delay: (sent, stage) => {
        const first = answered
          .get(keyOf(sent.socket, sent.seq))
          ?.find(answer => answer.stage === stage)
        return first == null ? undefined : first.at - sent.at
      },
      sockets: () => sockets.size
    }
  }
}

/**
 * The search socket's frames as the browser sends and receives them, from its
 * network log: those from here on, so start it before the page opens its
 * search socket.
 */
export async function watchSearchFrames(
  web: Pick<WebSession, 'network'>
): Promise<SearchFrames> {
  let since = await web.network.mark()
  // A frame that cannot be read fails this read and every later one: a wait
  // that asks again would otherwise go on without it.
  let unread: Error | undefined
  const log = searchFrameLog(async () => {
    if (unread != null) throw unread
    const frames = await web.network.frames(
      {
        url: SEARCH_SOCKET_PATH,
        where: ({ direction }) => direction != null
      },
      { since }
    )
    for (const frame of frames) {
      // Each frame is taken in once, and one Mason cut short fails here.
      since = frame.seq + 1
      let payload: string
      try {
        payload = JSON.stringify(frameJson(frame))
      } catch (error) {
        unread = error as Error
        throw error
      }
      log[frame.direction!](frame.socket, payload, Date.parse(frame.time))
    }
  })
  return log.frames
}

/** The settle window: two equal reads this far apart. */
export const SETTLE_MS = 300

/**
 * The rows the page shows for `typed`, once they are its answer: the last
 * frame the page sent asks for exactly `typed`, a `results` frame (of
 * `stage`, if named) answered that frame, and two reads `SETTLE_MS` apart
 * agree. `ready` may ask more of the rows; it throws while they fall short.
 * Rows read sooner can be the answer to a prefix of `typed`, which another
 * world's names can match. `seenAt` is when the first of the two reads
 * began. The frames are read once a try.
 *
 * With `stage: 'lexicographic'`, the rows are that answer only if no `jev`
 * frame for the same seq had arrived by the end of the second read, for
 * which the frames are read once more: one
 * that had may already be on screen. That throws `Overtaken`, since
 * waiting longer cannot help; the caller types again.
 */
export async function answered<T = SearchRow[]>(
  web: WebSession,
  frames: SearchFrames,
  typed: string,
  options: {
    stage?: 'lexicographic' | 'jev'
    ready?: (rows: T) => void | Promise<void>
    read?: (web: WebSession) => Promise<T>
    timeoutMs?: number
    settleMs?: number
  } = {}
): Promise<{ rows: T; seenAt: number }> {
  const read =
    options.read ?? (readRows as unknown as (web: WebSession) => Promise<T>)
  const settleMs = options.settleMs ?? SETTLE_MS
  const attempt = async (): Promise<{ rows: T; seenAt: number }> => {
    await frames.read()
    const sent = frames.lastSent()
    if (sent?.text !== typed)
      throw new Error(
        `not yet: the page last asked for ${JSON.stringify(sent?.text)}, not ${JSON.stringify(typed)}`
      )
    const stages = frames.answers(sent)
    if (
      options.stage == null
        ? stages.length === 0
        : !stages.includes(options.stage)
    )
      throw new Error(
        `not yet: no ${options.stage ?? 'results'} answer to ${JSON.stringify(typed)}`
      )
    const seenAt = Date.now()
    const first = await read(web)
    await new Promise(resolve => setTimeout(resolve, settleMs))
    const rows = await read(web)
    if (options.stage === 'lexicographic') {
      await frames.read()
      if (frames.answers(sent).includes('jev'))
        throw new Overtaken(
          `Jev answered ${JSON.stringify(typed)} before its lexicographic rows were read`
        )
    }
    if (JSON.stringify(rows) !== JSON.stringify(first))
      throw new Error('not yet: the rows are still changing')
    await options.ready?.(rows)
    return { rows, seenAt }
  }
  return await within(options.timeoutMs ?? 10000, attempt, NETWORK_POLL_MS)
}
