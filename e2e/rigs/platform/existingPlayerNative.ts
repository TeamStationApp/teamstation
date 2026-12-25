import { createHash, randomBytes } from 'node:crypto'

import { PNG } from 'pngjs'

import { makeId } from '../../../src/common/ids'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { keyboardOnScreen } from '../../core/keyboard'
import { readJson } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import {
  clearBand,
  type ClearNode,
  clearOf,
  headerBottom,
  tabBarTop
} from '../app/clearView'
import { navTab } from '../app/navTab'

export { headerBottom, tabBarTop }

/**
 * The existing-player specs' navigation on the TeamStation app, as
 * maestro-d steps: the scoring Set Team Rosters, the Falcons' team settings
 * and Player Settings, over the `existing-player` world
 * (`src/server/dev/fixtures/existingPlayer.ts`). Each team's name there is
 * its name and the world's nonce. The app is opened only with
 * `launchApp({ appId, stopApp: true })`, as a phone in the cloud allows.
 */

/** The world's team names, as `EXISTING_PLAYER_TEAMS` has them. */
const TEAMS = {
  falcons: 'Ridgeview Falcons',
  herons: 'Lakeside Herons'
} as const

export function teamName(
  world: FixtureManifest,
  key: keyof typeof TEAMS
): string {
  return `${TEAMS[key]} ${world.nonce}`
}

/** The game's row on the schedule: `Lakeside Herons … @ Ridgeview Falcons …`. */
export function gameRow(world: FixtureManifest): string {
  return `${teamName(world, 'herons')} @ ${teamName(world, 'falcons')}.*`
}

export interface Label {
  label: string
  x: number
  y: number
  w: number
  h: number
}

interface Node extends ClearNode {
  focused?: boolean
  children?: Node[]
}

const flat = (node: Node): Node[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]

/** Every label on screen, with where it is, in points. */
export function labelsOf(root: Node): Label[] {
  return flat(root)
    .map(node => ({
      label: node.text ?? node.accessibilityText ?? '',
      x: node.bounds?.x ?? 0,
      y: node.bounds?.y ?? 0,
      w: node.bounds?.width ?? 0,
      h: node.bounds?.height ?? 0
    }))
    .filter(node => node.label !== '')
}

/**
 * The screen's size in points: the root's own bounds (the application or
 * window), else the widest and tallest node's. Not the tallest node's when
 * the root has bounds: a scroll view's content runs far below the screen
 * (3228 pt on Add Existing Player on an iPhone), which shrank the caret's
 * screenshot scale and sampled the wrong pixels.
 */
export function screenOf(root: Node): { width: number; height: number } {
  if ((root.bounds?.width ?? 0) > 0 && (root.bounds?.height ?? 0) > 0)
    return { width: root.bounds!.width, height: root.bounds!.height }
  let width = 0
  let height = 0
  for (const node of flat(root)) {
    width = Math.max(width, node.bounds?.width ?? 0)
    height = Math.max(height, node.bounds?.height ?? 0)
  }
  return { width, height }
}

export async function labels(m: any): Promise<Label[]> {
  return labelsOf((await m.hierarchy()) as Node)
}

export async function onScreen(m: any, pattern: RegExp): Promise<boolean> {
  return (await labels(m)).some(node => pattern.test(node.label))
}

/**
 * Reads the tree every `pauseMs` until a label matches `pattern` or
 * `timeoutMs` passes. Answers whether one did, and every label read on the
 * way (each once, at most 40), so a miss names what showed instead (an
 * error notice, the screen the sheet went back to).
 */
export async function waitForLabel(
  m: any,
  pattern: RegExp,
  timeoutMs: number,
  pauseMs = 250,
  now: () => number = Date.now
): Promise<{ found: boolean; seen: string[] }> {
  const seen = new Set<string>()
  const until = now() + timeoutMs
  for (;;) {
    for (const { label } of await labels(m)) {
      if (pattern.test(label)) return { found: true, seen: [...seen] }
      if (seen.size < 40) seen.add(label)
    }
    if (now() >= until) return { found: false, seen: [...seen] }
    await new Promise(resolve => setTimeout(resolve, pauseMs))
  }
}

export async function settle(m: any, ms = 1500): Promise<void> {
  await m.waitForAnimationToEnd({ timeout: ms })
}

export async function tap(m: any, text: string): Promise<void> {
  await m.tapOn({ text, retryTapIfNoChange: false })
  await settle(m)
}

/** The bounds of the first node whose text or label `pattern` matches. */
function boundsOf(
  nodes: Node[],
  pattern: RegExp
): NonNullable<Node['bounds']> | undefined {
  return nodes.find(
    node =>
      node.bounds != null &&
      node.bounds.height > 0 &&
      [node.text, node.accessibilityText].some(
        said => said != null && pattern.test(said)
      )
  )?.bounds
}

/**
 * Taps the row reading `text` (a whole-text pattern, as `tap` takes it)
 * once it is clear of the floating tab bar, dragging the page up first
 * while it is not: `scrollUntilVisible` can stop with the row under the
 * bar, and a tap there opens the bar's tab instead (the Schedule tab, the
 * cloud iPhone, 2026-12-03).
 */
export async function tapAboveTabBar(m: any, text: string): Promise<void> {
  const pattern = new RegExp(`^(?:${text})$`, 's')
  for (let drag = 0; drag < 3; drag++) {
    const root = (await m.hierarchy()) as Node
    const nodes = flat(root)
    const bar = tabBarTop(nodes)
    const row = boundsOf(nodes, pattern)
    if (row == null || !Number.isFinite(bar) || row.y + row.height < bar - 8)
      break
    const x = Math.round(screenOf(root).width / 2)
    const from = Math.round(bar - row.height)
    await m.swipe({
      startX: x,
      startY: from,
      endX: x,
      endY: Math.round(from - (row.y + row.height - bar) - row.height * 2),
      duration: 1000
    })
    await settle(m)
  }
  await tap(m, text)
}

/** Where `pinUnderHeader` pins: under which header labels, how far below. */
export interface PinOptions {
  header?: string[]
  gap?: number
}

/** The drags `pinUnderHeader` makes before it gives up. */
export const PIN_DRAGS = 8

/**
 * Puts a scrolled page at the same offset on every run, for its golden:
 * `scroll` and `scrollUntilVisible` stop wherever their fling ends (the
 * whole of Team Settings and Player Settings sat a few rows off their pins,
 * the cloud Android phone, 2026-12-03). The node reading `anchor` (a
 * whole-text pattern, as `tap` takes it) is dragged until its top is `gap`
 * of the screen's height below the header: the lowest node, in the screen's
 * top third, that reads one of `header`. Each drag is what is still to go
 * plus what the last one lost to the touch slop, slowly, so it hardly
 * flings, and the hierarchy is read again once the page is still, until
 * the anchor is within a unit of its place (a pixel on Android, a point on
 * iOS). A page that has not got there after `PIN_DRAGS` drags throws, with
 * how far off the anchor still is: three were not always enough (the
 * Player Settings form left under the section pills, the cloud iPhone).
 */
export async function pinUnderHeader(
  m: any,
  anchor: string,
  { header = ['Back'], gap = 0.05 }: PinOptions = {}
): Promise<void> {
  const wanted = new RegExp(`^(?:${anchor})$`, 's')
  const heads = header.map(text => new RegExp(`^(?:${text})$`, 's'))
  await m.scrollUntilVisible({ element: { text: anchor } })
  // What a drag loses before the page moves, a touch slop's worth (8 dp on
  // Android, about 10 pt on iOS), until a drag has measured it.
  let slop: number | undefined
  let last: { y: number; way: number; length: number } | undefined
  for (let drag = 0; ; drag++) {
    const root = (await m.hierarchy()) as Node
    const nodes = flat(root)
    const screen = screenOf(root)
    const row = boundsOf(nodes, wanted)
    if (row == null)
      throw new Error(`No ${anchor} on screen to pin under the header`)
    const cap = Math.round(screen.height * 0.05)
    slop = slop ?? Math.round(screen.width * 0.02)
    if (last != null) {
      // Moved, but short: what it fell short by is the slop. Not moved at
      // all: the slop is longer than that drag.
      const moved = last.way * (last.y - row.y)
      if (moved > 0 && moved <= last.length)
        slop = Math.min(last.length - moved, cap)
      else if (moved <= 0) slop = Math.min(last.length + 1, cap)
    }
    const top = headerBottom(nodes, heads, screen)
    if (top === 0)
      throw new Error(`No header (${header.join(', ')}) to pin ${anchor} under`)
    const off = row.y - Math.round(top + screen.height * gap)
    if (Math.abs(off) <= 1) return
    if (drag === PIN_DRAGS)
      throw new Error(
        `${anchor} is still ${off} from its place under the header after ${PIN_DRAGS} drags`
      )
    const way = Math.sign(off)
    const bar = Math.min(tabBarTop(nodes), screen.height * 0.9)
    const margin = Math.round(screen.height * 0.04)
    // Up from just above the tab bar, or down from just under the header.
    const from = way > 0 ? bar - margin : top + margin
    const to =
      way > 0
        ? Math.max(top, from - Math.abs(off) - slop)
        : Math.min(bar, from + Math.abs(off) + slop)
    const length = Math.round(Math.abs(to - from))
    const x = Math.round(screen.width / 2)
    await m.swipe({
      startX: x,
      startY: Math.round(from),
      endX: x,
      endY: Math.round(to),
      duration: Math.min(4000, Math.max(1000, length * 4))
    })
    await settle(m, 3000)
    last = { y: row.y, way, length }
  }
}

/**
 * Taps the row reading `text` (a whole-text pattern) on a page pinned with
 * `pinUnderHeader(m, anchor, options)`, once its whole box is clear of the
 * header `options.header` names and of the tab and system bars
 * (`clearBand`): a row under the pinned pills takes the tap as the pill's.
 * A row not clear is pinned again once; still not clear, it throws with
 * where the row is and the band, rather than tap the pills.
 */
export async function tapUnderHeader(
  m: any,
  text: string,
  anchor: string,
  options: PinOptions = {}
): Promise<void> {
  const pattern = new RegExp(`^(?:${text})$`, 's')
  const heads = (options.header ?? ['Back']).map(
    label => new RegExp(`^(?:${label})$`, 's')
  )
  for (let pinned = 0; ; pinned++) {
    const root = (await m.hierarchy()) as Node
    const nodes = flat(root)
    const band = clearBand(nodes, screenOf(root), heads)
    const row = boundsOf(nodes, pattern)
    if (row != null && clearOf(row, band)) break
    if (pinned === 1) {
      const where =
        row == null ? 'not on screen' : `at y ${row.y}–${row.y + row.height}`
      throw new Error(
        `${text} is not clear of the header and bars after a re-pin (${where}, band ${Math.round(band.top)}–${Math.round(band.bottom)})`
      )
    }
    await pinUnderHeader(m, anchor, options)
  }
  await tap(m, text)
}

/** The bottom edge of the node reading `text` (a whole-text pattern), if shown. */
export async function bottomOf(
  m: any,
  text: string
): Promise<number | undefined> {
  const row = boundsOf(
    flat((await m.hierarchy()) as Node),
    new RegExp(`^(?:${text})$`, 's')
  )
  return row == null ? undefined : row.y + row.height
}

/**
 * Whether a tree shows a soft keyboard up: a node of the input method's
 * window (Android's IME, `…inputmethod…` or Samsung's `honeyboard` in its
 * id), a Keyboard node on screen (iOS, `keyboardOnScreen`), or the focused
 * field's bottom lifted from `restBottom`, where it sat before the tap, by
 * a fifth of the screen or more: less than any soft keyboard's height, more
 * than a sheet settling moves it.
 */
export function keyboardShownIn(root: Node, restBottom?: number): boolean {
  const nodes = flat(root)
  if (nodes.some(node => /inputmethod|honeyboard/i.test(node.id ?? '')))
    return true
  if (keyboardOnScreen(root)) return true
  if (restBottom == null) return false
  const field = nodes.find(
    node => node.focused === true && node.bounds != null
  )?.bounds
  if (field == null) return false
  return restBottom - (field.y + field.height) >= screenOf(root).height / 5
}

/**
 * Whether the phone shows a soft keyboard now (`keyboardShownIn`). Android's
 * `hideKeyboard` sends Back, which closes a Modal sheet when no keyboard is
 * up to take it (Add to Roster, opened with the field focused and no
 * keyboard showing), so a spec asks first.
 */
export async function keyboardShown(
  m: any,
  restBottom?: number
): Promise<boolean> {
  return keyboardShownIn((await m.hierarchy()) as Node, restBottom)
}

/**
 * A golden allowance for the phone's own status bar, which no selector
 * reaches (a hierarchy holds the app's windows only) and a phone in the
 * cloud cannot fix: its clock, with or without seconds, its signal, battery
 * and notification icons change from session to session.
 */
export const STATUS_BAR_VARIES = {
  maxDifferingPercent: 0.5,
  reason:
    "the phone's own status bar: a cloud phone's clock, signal, battery and notification icons change between sessions, and no selector reaches it"
} as const

/** The app kind of the surface the scenario runs on. */
export function appKind(ctx: HarnessContext): string {
  return ctx.surface === 'android-app'
    ? 'teamstation-android'
    : 'teamstation-ios'
}

/**
 * The phone, with the app the runner launched fresh and pointed at the
 * stack, signed in as `role` of the world seeded last.
 */
export async function signedInPhone(
  ctx: HarnessContext,
  role: string
): Promise<{ m: any; appId: string; account: FixtureAccount }> {
  const appId = ctx.app(appKind(ctx))
  const m = await ctx.attach('phone', { appId })
  const account = await ctx.signIn(role)
  return { m, appId, account }
}

/**
 * Puts the keyboard away before a candidate is chosen from a search list.
 * On iOS that is the driver's `hideKeyboard`. On Android it is not done:
 * the driver puts the keyboard away with Back, and in Add Player's modal
 * Back reached the modal and closed it (run 2026-12-02 07:24). The lists
 * keep a tap while the keyboard is up (`keyboardShouldPersistTaps`), so
 * the row is tapped with the keyboard still up.
 */
export async function keyboardAwayForChoice(
  ctx: HarnessContext,
  m: any
): Promise<void> {
  if (ctx.surface === 'ios-app') await m.hideKeyboard()
}

/** Out of scoring, or anywhere else, to the app's tabs. */
export async function home(m: any, appId: string): Promise<void> {
  await m.launchApp({ appId, stopApp: true })
  await settle(m, 3000)
}

/** From the schedule, the game's scoring and its Set Team Rosters sheet. */
export async function openRosters(
  ctx: HarnessContext,
  m: any,
  world: FixtureManifest
): Promise<void> {
  await navTab(m, 'schedule', ctx.surface)
  await tap(m, gameRow(world))
  await tap(m, 'Score')
  await tap(m, 'Full game scoring')
  await settle(m, 3000)
  await tap(m, 'Open scoring menu')
  await tap(m, 'Set Team Rosters')
}

/** From Home to a Falcons page: `Manage` (team settings) or `Team`. */
export async function openFalcons(
  ctx: HarnessContext,
  m: any,
  appId: string,
  world: FixtureManifest,
  page: 'Manage' | 'Team'
): Promise<void> {
  await home(m, appId)
  await navTab(m, 'home', ctx.surface)
  const falcons = teamName(world, 'falcons')
  if (!(await onScreen(m, new RegExp(falcons)))) await tap(m, 'More teams')
  await tap(m, falcons)
  await settle(m, 3000)
  await tap(m, page)
}

/** The Falcons' team settings, scrolled to Create Player. */
export async function openFalconsSettings(
  ctx: HarnessContext,
  m: any,
  appId: string,
  world: FixtureManifest
): Promise<void> {
  await openFalcons(ctx, m, appId, world, 'Manage')
  await m.scrollUntilVisible({ element: { text: 'Create Player' } })
}

type Rgb = [number, number, number]

/**
 * `color` as it is drawn at each of `alphas` over `under`. iOS fades its
 * caret in and out: a screenshot taken mid-fade holds the caret's colour
 * blended into the field's (row E7 on an iPhone caught the scoring accent
 * at about a quarter over the dark input, never at full).
 */
export function fadesOver(
  color: Rgb,
  under: Rgb,
  alphas: number[] = [0.25, 0.5, 0.75, 1]
): Rgb[] {
  return alphas.map(
    alpha =>
      color.map((channel, i) =>
        Math.round(under[i] + alpha * (channel - under[i]))
      ) as Rgb
  )
}

/**
 * The scoring caret is the surface's accent (`#34d399`), seen at any point
 * of its fade over the scoring input (`#243b30`); the app theme's is iOS
 * blue.
 */
export const SCORING_CARET: Rgb[] = fadesOver([52, 211, 153], [36, 59, 48])
export const APP_CARET: Array<[number, number, number]> = [[67, 107, 240]]

/**
 * How many of a field's pixels are near a caret colour in a screenshot.
 * `field` and `screen` are in points; the image is the screen in pixels.
 */
export function caretPixels(
  png: Buffer,
  field: Pick<Label, 'x' | 'y' | 'w' | 'h'>,
  screen: { width: number; height: number },
  colors: Array<[number, number, number]>
): number {
  const image = PNG.sync.read(png)
  const sx = image.width / screen.width
  const sy = image.height / screen.height
  const x0 = Math.max(0, Math.floor(field.x * sx))
  const y0 = Math.max(0, Math.floor(field.y * sy))
  const x1 = Math.min(image.width, Math.ceil((field.x + field.w) * sx))
  const y1 = Math.min(image.height, Math.ceil((field.y + field.h) * sy))
  let count = 0
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const at = (y * image.width + x) * 4
      const [r, g, b] = [image.data[at], image.data[at + 1], image.data[at + 2]]
      if (
        colors.some(
          ([cr, cg, cb]) =>
            Math.abs(r - cr) + Math.abs(g - cg) + Math.abs(b - cb) < 60
        )
      )
        count++
    }
  return count
}

const FIELD_TYPE = /(Text|Search)Field|EditText/

/**
 * The rectangle the search field's caret is drawn in: the node reporting
 * focus, else the largest text-field node labelled `label`, else the
 * largest node so labelled. Not the smallest: that is the placeholder's
 * text, inside the input and short of where the caret blinks (iOS).
 */
export function caretField(
  root: Node,
  label = 'Search players'
): Label | undefined {
  const nodes = flat(root).filter(
    node =>
      node.bounds != null && node.bounds.width > 0 && node.bounds.height > 0
  )
  const labelled = nodes
    .filter(node => node.text === label || node.accessibilityText === label)
    .sort(
      (a, b) =>
        b.bounds!.width * b.bounds!.height - a.bounds!.width * a.bounds!.height
    )
  const node =
    nodes.find(node => node.focused === true) ??
    labelled.find(node => FIELD_TYPE.test(node.type ?? '')) ??
    labelled[0]
  if (node == null) return undefined
  const { x, y, width: w, height: h } = node.bounds!
  return { label: node.text ?? node.accessibilityText ?? '', x, y, w, h }
}

/**
 * The most caret pixels the focused search field (`caretField`) shows over
 * a few screenshots: the caret blinks, so it is looked for until one shows
 * it.
 */
export async function caretSeen(
  m: any,
  colors: Array<[number, number, number]>
): Promise<number> {
  await settle(m, 1200)
  const root = (await m.hierarchy()) as Node
  const field = caretField(root)
  if (field == null) return 0
  const screen = screenOf(root)
  let most = 0
  for (let attempt = 0; attempt < 6 && most <= 30; attempt++) {
    const png = (await m.screenshot()) as Buffer
    most = Math.max(most, caretPixels(png, field, screen, colors))
    if (most <= 30) await new Promise(resolve => setTimeout(resolve, 250))
  }
  return most
}

/**
 * The stack's API as a world account, for setup and read-back. Its session
 * is written straight onto the stack's database, as `createSession` writes
 * one (the token's SHA-256 is what is kept), so no app or client code is
 * reached from here.
 */
export async function apiAs(
  ctx: HarnessContext,
  account: Pick<FixtureAccount, 'userId'>
): Promise<
  (path: string, init?: { method: string; body: unknown }) => Promise<unknown>
> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  const token = randomBytes(32).toString('base64url')
  await control.sql(
    `insert into auth_sessions (id, user_id, token_hash, user_agent, expires_at)
       values ($1, $2, $3, 'e2e read-back', now() + interval '1 hour')`,
    [
      makeId('authSession'),
      account.userId,
      createHash('sha256').update(token).digest('hex')
    ]
  )
  return async (path, init) =>
    await readJson(ctx.stack.origin, `/api/v1${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        ...(init == null ? {} : { 'content-type': 'application/json' })
      },
      ...(init == null
        ? {}
        : { method: init.method, body: JSON.stringify(init.body) })
    })
}
