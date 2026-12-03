import { createHash, randomBytes } from 'node:crypto'

import { PNG } from 'pngjs'

import { makeId } from '../../../src/common/ids'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { readJson } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'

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

interface Node {
  text?: string
  accessibilityText?: string
  id?: string
  bounds?: { x: number; y: number; width: number; height: number }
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

/** The screen's size in points: the widest node's bounds. */
export function screenOf(root: Node): { width: number; height: number } {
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

export async function settle(m: any, ms = 1500): Promise<void> {
  await m.waitForAnimationToEnd({ timeout: ms })
}

export async function tap(m: any, text: string): Promise<void> {
  await m.tapOn({ text, retryTapIfNoChange: false })
  await settle(m)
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
    const bar = Math.min(
      ...nodes
        .filter(
          node => node.text === 'Tab Bar' || (node.id ?? '').startsWith('tab-')
        )
        .map(node => node.bounds?.y ?? Infinity)
    )
    const row = nodes.find(
      node =>
        node.bounds != null &&
        [node.text, node.accessibilityText].some(
          said => said != null && pattern.test(said)
        )
    )?.bounds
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

/** What each tab's root page shows, for a surface that cannot read selection. */
const TAB_ROOT = { home: 'Your Home', schedule: 'Upcoming' } as const

/**
 * Opens one of the bottom tabs and waits until it is open. On Android that
 * is the tab reported selected. The iPhone in the cloud is driven through
 * Appium, whose page source carries no `selected` state: the Home tab, open
 * and drawn selected, matched no `{ id: 'tab-home', selected: true }`
 * (run 2026-12-03 03:35). On iOS the tab is open when its root page shows:
 * `Your Home` in Home's header, the Schedule's `Upcoming` pill.
 */
export async function navTab(
  ctx: HarnessContext,
  m: any,
  id: keyof typeof TAB_ROOT
): Promise<void> {
  await m.tapOn({ id: `tab-${id}` })
  if (ctx.surface === 'ios-app')
    await m.assertVisible({ text: `^${TAB_ROOT[id]}$`, timeout: 15000 })
  else
    await m.assertVisible({ id: `tab-${id}`, selected: true, timeout: 15000 })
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
  await navTab(ctx, m, 'schedule')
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
  await navTab(ctx, m, 'home')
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

/** The scoring caret is the surface's accent; the app theme's is iOS blue. */
export const SCORING_CARET: Array<[number, number, number]> = [[52, 211, 153]]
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

/**
 * The most caret pixels the focused search field shows over a few
 * screenshots: the caret blinks, so it is looked for until one shows it.
 */
export async function caretSeen(
  m: any,
  colors: Array<[number, number, number]>
): Promise<number> {
  await settle(m, 1200)
  const root = (await m.hierarchy()) as Node
  const field = labelsOf(root)
    .filter(node => node.label === 'Search players')
    .sort((a, b) => a.w * a.h - b.w * b.h)[0]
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
