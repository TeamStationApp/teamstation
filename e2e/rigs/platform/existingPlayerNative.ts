import { createHash, randomBytes } from 'node:crypto'

import { PNG } from 'pngjs'

import { makeId } from '../../../src/common/ids'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { readJson } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { headerBottom, tabBarTop } from '../app/clearView'
import { navTab } from '../app/navTab'
import { screenBox } from '../app-shell/screenBox'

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

export interface Node {
  type?: string
  text?: string
  accessibilityText?: string
  id?: string
  focused?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Node[]
}

export const flat = (node: Node): Node[] => [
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
 * The screen's size in points, as `screenBox` finds it: a list's content can
 * be far taller than the screen, and a tree can start at a root that has no
 * bounds.
 */
export function screenOf(root: Node): { width: number; height: number } {
  const { width, height } = screenBox(flat(root)) ?? { width: 0, height: 0 }
  return { width, height }
}

/**
 * The phone's own screen, however tall a page scrolled on it is: the root's
 * bounds, or where the root is only a list of windows, as an Android tree's
 * is, those of its largest window. Undefined for a tree without bounds.
 */
export function phoneScreen(root: Node): Node['bounds'] {
  if (root.bounds != null && root.bounds.height > 0) return root.bounds
  const area = ({ bounds }: Node): number =>
    bounds == null ? 0 : bounds.width * bounds.height
  return [...(root.children ?? [])].sort((a, b) => area(b) - area(a))[0]?.bounds
}

/** Every node on screen, from one read of the tree. */
export async function nodesOn(m: any): Promise<Node[]> {
  return flat((await m.hierarchy()) as Node)
}

export async function labels(m: any): Promise<Label[]> {
  return labelsOf((await m.hierarchy()) as Node)
}

export async function onScreen(m: any, pattern: RegExp): Promise<boolean> {
  return (await labels(m)).some(node => pattern.test(node.label))
}

export async function settle(m: any, ms = 1500): Promise<void> {
  await m.waitForAnimationToEnd({ timeout: ms })
}

export async function tap(m: any, text: string): Promise<void> {
  await m.tapOn({ text, retryTapIfNoChange: false })
  await settle(m)
}

/**
 * Taps a page's own section tab. A team's header has a pill that reads Team
 * as the tab does, and by its text alone the pill, listed first, is tapped.
 */
export async function tapSection(m: any, name: string): Promise<void> {
  const tab = flat((await m.hierarchy()) as Node).find(
    node =>
      (node.id ?? '').endsWith('pill-slot') &&
      labelsOf(node).some(({ label }) => label === name)
  )?.bounds
  if (tab == null) {
    await tap(m, name)
    return
  }
  await m.tapOn({
    point: `${Math.round(tab.x + tab.width / 2)},${Math.round(tab.y + tab.height / 2)}`,
    retryTapIfNoChange: false
  })
  await settle(m)
}

/** The bounds of the first node whose text or label `pattern` matches. */
export function boundsOf(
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
 * Drags the page up while the row reading `text` (a whole-text pattern, as
 * `tap` takes it) is under the floating tab bar: `scrollUntilVisible` can
 * stop with the row there, and a touch on it is the bar's.
 */
export async function clearOfTabBar(m: any, text: string): Promise<void> {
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
}

/**
 * Taps the row reading `text` once it is clear of the floating tab bar: a tap
 * under it opens the bar's tab instead (the Schedule tab, the cloud iPhone,
 * 2026-12-03).
 */
export async function tapAboveTabBar(m: any, text: string): Promise<void> {
  await clearOfTabBar(m, text)
  await tap(m, text)
}

/**
 * Puts a scrolled page at the same offset on every run, to a unit of the
 * phone's tree, which is near enough for an Android phone's golden:
 * `scroll` and `scrollUntilVisible` stop wherever their fling ends (the
 * whole of Team Settings and Player Settings sat a few rows off their pins,
 * the cloud Android phone, 2026-12-03). The node reading `anchor` (a
 * whole-text pattern, as `tap` takes it) is dragged until its top is `gap`
 * of the screen's height below the header: the lowest node, in the screen's
 * top third, that reads one of `header`. Each drag is what is still to go
 * plus what the last one lost to the touch slop, slowly, so it hardly
 * flings, and the hierarchy is read again once the page is still: at most
 * three drags, until the anchor is within a unit of its place (a pixel on
 * Android, a point on iOS). A point is three pixels, too coarse for an
 * iPhone's golden: that takes `pinToPixel` (`pinnedPage.ts`).
 */
export async function pinUnderHeader(
  m: any,
  anchor: string,
  { header = ['Back'], gap = 0.05 }: { header?: string[]; gap?: number } = {}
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
    if (Math.abs(off) <= 1 || drag === 3) return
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
  await tapSection(m, page)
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
 * caret in and out, so a screenshot taken mid-fade holds the caret's colour
 * blended into the field's.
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
 * blue, over its white search field.
 */
export const SCORING_CARET: Rgb[] = fadesOver([52, 211, 153], [36, 59, 48])
export const APP_CARET: Rgb[] = fadesOver([67, 107, 240], [255, 255, 255])

/**
 * The shortest upright bar taken for a caret, in points. A caret is as tall
 * as its line; the tallest letter of the field's text is about 12 points.
 */
export const CARET_TALL = 16

/**
 * How many of a field's pixels are a caret's in a screenshot: near one of
 * its colours, and in an upright bar of that colour at least `CARET_TALL`
 * points high. The bar tells it from the placeholder, whose letters' soft
 * edges hold the same colours. `field` and `screen` are in points; the
 * image is the screen in pixels.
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
  const near = (x: number, y: number, [cr, cg, cb]: Rgb): boolean => {
    const at = (y * image.width + x) * 4
    const [r, g, b] = [image.data[at], image.data[at + 1], image.data[at + 2]]
    return Math.abs(r - cr) + Math.abs(g - cg) + Math.abs(b - cb) < 60
  }
  const tall = CARET_TALL * sy
  const barPixels = (color: Rgb): number => {
    let count = 0
    for (let x = x0; x < x1; x++) {
      let run = 0
      for (let y = y0; y <= y1; y++) {
        if (y < y1 && near(x, y, color)) run++
        else {
          if (run >= tall) count += run
          run = 0
        }
      }
    }
    return count
  }
  return Math.max(0, ...colors.map(barPixels))
}

const FIELD_TYPE = /(Text|Search)Field|EditText/

/** Whether two rectangles share any of the screen. */
const overlap = (
  a: NonNullable<Node['bounds']>,
  b: NonNullable<Node['bounds']>
): boolean =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height

/**
 * The rectangle the search field's caret is drawn in: the node reporting
 * focus where it is labelled `label` or lies over a node so labelled (focus
 * left in another input is not this field's), else the largest text-field
 * node so labelled, else the largest. Not the smallest: that is the placeholder's
 * text, inside the input and short of where the caret blinks (iOS).
 */
export function caretField(
  root: Node,
  label = 'Search players'
): Label | undefined {
  const drawn = flat(root).filter(
    node =>
      node.bounds != null && node.bounds.width > 0 && node.bounds.height > 0
  )
  const labelled = drawn
    .filter(node => node.text === label || node.accessibilityText === label)
    .sort(
      (a, b) =>
        b.bounds!.width * b.bounds!.height - a.bounds!.width * a.bounds!.height
    )
  const field =
    drawn.find(
      node =>
        node.focused === true &&
        labelled.some(other => overlap(node.bounds!, other.bounds!))
    ) ??
    labelled.find(node => FIELD_TYPE.test(node.type ?? '')) ??
    labelled[0]
  if (field == null) return undefined
  const { x, y, width: w, height: h } = field.bounds!
  return { label: field.text ?? field.accessibilityText ?? '', x, y, w, h }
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
  // The phone's own screen: Add Player's list, taller than it, is in the tree.
  const screen = screenBox(flat(root))
  if (field == null || screen == null) return 0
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
