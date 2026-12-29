import { writeFileSync } from 'node:fs'

import { PerspectiveCamera, Vector3 } from 'three'

import {
  applyFieldCamera,
  SCORING_BOTTOM_EXTENSION,
  SCORING_CAMERA
} from '../../../src/app/field/cameraModel'
import { BASES, createPlayers } from '../../../src/app/field/fieldModel'
import { scoringFrame } from '../../../src/app/field/scoringFrame'
import { runnerTargets } from '../../../src/app/scoring/runnerDrag'
import { signedInName, signedOutUnlessAs } from '../../core/accountSession'
import type { FixtureAccount, FixtureManifest } from '../../core/fixtures'
import { masonGap } from '../../core/masonGap'
import type { HarnessContext } from '../../core/spec'
import { clearSignInLimits } from '../coach/coachApp'
import { browserAppOf, openInSafari, type SafariTiming } from '../mobileWeb'
import { tapPoint } from '../tapPoint'

/**
 * The scoring screen in a phone's own browser (Safari on an iPhone), signed
 * in as the `scoring-preview` world's scorer, driven as a scorer's finger
 * drives it: through the accessibility tree the phone reports, with taps and
 * drags at points on the 3D field that the field's own camera model places.
 * Every step is a maestro-d command on the device the run was handed.
 */

export interface Point {
  x: number
  y: number
  /** How long the move to this point takes, in ms. */
  duration?: number
  /** How long the finger rests here, in ms. */
  pause?: number
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface Node {
  text?: string
  type?: string
  id?: string
  enabled?: boolean
  bounds?: Bounds
  children?: Node[]
}

/** Where each defender stands before a play, by position (`1B`, `SS`, …). */
export const DEFENDERS: Record<string, { x: number; z: number }> =
  Object.fromEntries(
    createPlayers().map(player => [player.id, player.position])
  )

/** Why a finger cannot stay down while the screen is read. */
export const HELD_FINGER = masonGap(
  'touch-held-read',
  'maestro-d releases every touch it starts; this step reads the screen with the finger still down'
)

export function flatten(node: Node | undefined): Node[] {
  if (node == null) return []
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

export function center(bounds: Bounds): Point {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
}

/** Whether every point of `points` lies, in order, on the line from the first to the last. */
export function collinear(points: Point[], tolerance = 2): boolean {
  const first = points[0]
  const last = points[points.length - 1]
  const dx = last.x - first.x
  const dy = last.y - first.y
  const length = Math.hypot(dx, dy)
  if (length === 0) return points.every(p => p.x === first.x && p.y === first.y)
  let along = 0
  for (const p of points) {
    const t = ((p.x - first.x) * dx + (p.y - first.y) * dy) / length
    const off = Math.abs((p.x - first.x) * dy - (p.y - first.y) * dx) / length
    if (off > tolerance || t < along - tolerance) return false
    along = t
  }
  return true
}

const round = (p: Point): string => `${Math.round(p.x)},${Math.round(p.y)}`

/**
 * The path `dragPath` draws for `points`, moving in `duration` ms. It shares
 * its time among the legs by their length and rests nowhere, so a point's
 * `pause` is drawn as the finger trembling a pixel either way, for as long,
 * at the stroke's own speed.
 */
export function stroke(
  points: Point[],
  duration: number
): { path: Point[]; duration: number } {
  let length = 0
  for (let i = 1; i < points.length; i++)
    length += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y
    )
  const speed = length / duration
  const path: Point[] = []
  let rests = 0
  for (const p of points) {
    path.push(p)
    const pause = p.pause ?? 0
    if (pause <= 0) continue
    rests += pause
    const trembles = Math.max(1, Math.round((pause * speed) / 2))
    for (let i = 0; i < trembles; i++)
      path.push({ x: p.x + 1, y: p.y }, { x: p.x, y: p.y })
  }
  return { path, duration: duration + rests }
}

/**
 * A finger pressed at `points[0]`, held `hold` ms, moved through the rest,
 * and lifted: a tap for one point; a held drag (`dragAndDrop`) when it rests
 * before moving, a swipe when it moves at once. A path that turns, or rests
 * on the way, is one unbroken stroke through every point (`dragPath`):
 * drawing it straight would be another gesture.
 */
export async function gesture(
  m: any,
  points: Point[],
  hold = 500
): Promise<void> {
  if (points.length === 1) {
    await m.tapOnPoint(tapPoint(points[0]))
    return
  }
  const duration = points
    .slice(1)
    .reduce((sum, p) => sum + (p.duration ?? 850), 0)
  if (!collinear(points) || points.some(p => (p.pause ?? 0) > 0)) {
    const drawn = stroke(points, duration)
    await m.dragPath({
      points: drawn.path.map(p => `${Math.round(p.x)}, ${Math.round(p.y)}`),
      holdDuration: hold,
      duration: drawn.duration
    })
    return
  }
  const from = points[0]
  const to = points[points.length - 1]
  if (hold >= 300) {
    await m.dragAndDrop({
      from: { point: round(from) },
      to: { point: round(to) },
      holdDuration: hold,
      duration
    })
    return
  }
  await m.swipe({
    startX: Math.round(from.x),
    startY: Math.round(from.y),
    endX: Math.round(to.x),
    endY: Math.round(to.y),
    duration
  })
}

export interface FieldGeometry {
  field: Bounds
  /** Where ground point (x, z), `y` up, draws on the phone's screen. */
  project: (x: number, z: number, y?: number) => Point
  /** The centres of the Safe and Out targets for a runner going to `base`. */
  targets: (base: number) => Record<string, Point>
}

/**
 * The field's camera as the scoring screen sets it, over `field`'s bounds:
 * fitted through `scoringFrame`, as `ScoringScreen` and `FieldScene` fit it.
 * The scoring route sets `viewport-fit=cover`, so Safari can report
 * safe-area insets to it. They are zero here only because the scoring page is
 * portrait-only and cannot scroll, so Safari's toolbar stays shown: the frame
 * is the web's with zero insets, and the canvas is the field's own bounds.
 * Anywhere that does not hold (landscape, or the toolbar collapsed), the
 * projection must take the page's insets.
 *
 * Valid for phone fields only: on a phone the field spans the scoring root,
 * so the frame built from the field's size is the app's own. A side-column
 * layout narrows the field below the root, which the field's bounds cannot
 * show; every `scoring/phone-web/*` scenario runs on an iPhone, where the
 * side column never applies.
 */
export function fieldGeometry(field: Bounds): FieldGeometry {
  const frame = scoringFrame({
    width: field.width,
    height: field.height,
    insets: { top: 0, bottom: 0, left: 0, right: 0 },
    platform: 'web'
  })
  const camera = new PerspectiveCamera()
  applyFieldCamera(camera, {
    width: field.width,
    height: field.height,
    view: 'home',
    zoom: SCORING_CAMERA.zoom,
    tilt: SCORING_CAMERA.cameraTilt,
    heightOffset: SCORING_CAMERA.cameraHeight,
    bottomExtension: SCORING_BOTTOM_EXTENSION,
    frame: frame.camera
  })
  const project = (x: number, z: number, y = 0.7): Point => {
    const p = new Vector3(x, y, z).project(camera)
    return {
      x: field.x + ((p.x + 1) / 2) * field.width,
      y: field.y + ((1 - p.y) / 2) * field.height
    }
  }
  const targets = (base: number): Record<string, Point> => {
    const at = BASES[base % 4]
    const p = project(at.x, at.z, 9)
    const result = runnerTargets(
      { x: p.x - field.x, y: p.y - field.y },
      field.width,
      field.height,
      base
    )
    return Object.fromEntries(
      Object.entries(result).map(([key, rect]) => [
        key,
        {
          x: field.x + rect.x + rect.width / 2,
          y: field.y + rect.y + rect.height / 2
        }
      ])
    )
  }
  return { field, project, targets }
}

export interface PhoneScorer {
  m: any
  world: FixtureManifest
  nodes: () => Promise<Node[]>
  /** The bounds of the first enabled node whose text `pattern` matches. */
  find: (pattern: RegExp) => Promise<Bounds>
  tap: (text: string) => Promise<void>
  visible: (text: string, timeout?: number) => Promise<void>
  absent: (text: string) => Promise<void>
  touch: (point: Point) => Promise<void>
  gesture: (points: Point[], hold?: number) => Promise<void>
  geometry: () => Promise<FieldGeometry>
  orient: (orientation: 'portrait' | 'landscape') => Promise<void>
  /** The screen and its hierarchy, kept in the run directory, numbered. */
  shot: (label: string) => Promise<void>
  log: (message: string) => void
  /**
   * Opens the world's next unscored game at its scoring screen and waits for
   * its first pitch; `restart` quits and opens the browser first. A hint
   * shown over it (its OK) is dismissed unless `dismiss` is false.
   */
  freshGame: (options?: {
    restart?: boolean
    dismiss?: boolean
  }) => Promise<string>
  /** Writes what the scenario did to `steps.txt`. */
  finish: () => void
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Signs the browser on the `browser` role's phone out of any earlier run's
 * session, whoever it names. Every world's scorer has the same display
 * name, so a session left behind (a run that ended with edits unsent, whose
 * Sign out asks first) would otherwise pass `ctx.signIn` as the new scorer.
 * A page still loading shows neither the account button nor the form, which
 * reads as signed out: so it counts as out only once the form is drawn, and
 * the account page is opened again until it is. Throws after three looks.
 */
async function signedOut(
  m: any,
  origin: string,
  timing: SafariTiming
): Promise<void> {
  for (let look = 1; look <= 3; look++) {
    await openInSafari(m, `${origin}/account`, timing)
    await signedOutUnlessAs(m, undefined)
    const form: boolean = await m
      .assertVisible({ text: 'Sign in to TeamStation', timeout: 15000 })
      .then(
        () => true,
        () => false
      )
    if (form) return
  }
  throw new Error('The account page never showed the sign-in form')
}

/**
 * Seeds `scoring-preview`, opens the phone's browser, signs its scorer in
 * through the real form, and returns the scorer's hands.
 */
export async function openPhoneScorer(
  ctx: HarnessContext,
  role = 'browser',
  timing: SafariTiming = {}
): Promise<PhoneScorer> {
  const world = await ctx.fixture('scoring-preview')
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  await clearSignInLimits(ctx)
  const m = await ctx.mobileBrowser(role, `${origin}/account`)
  await signedOut(m, origin, timing)
  const signIn = async (): Promise<FixtureAccount> => {
    await openInSafari(m, `${origin}/sign-in`, timing)
    return await ctx.signIn('scorer', m)
  }
  const account = await signIn()
  await sessionKept(m, origin, timing, account, async () => {
    // Each sign-in is fresh against the stack's sign-in limits.
    await clearSignInLimits(ctx)
    await signIn()
  })
  return phoneScorer(ctx, m, world, origin, timing)
}

/**
 * Waits until the scorer's session outlives a Safari restart. Safari keeps a
 * new session's cookie only some time after signing in, and every page the
 * scorer opens starts Safari afresh (openInSafari), so a page opened straight
 * after the sign-in can come back signed out. The account page, opened
 * through that restart, shows the session kept when its account button names
 * `account`; otherwise (the sign-in form, or a page that never drew either)
 * the scorer signs in again, up to three sign-ins in all.
 */
async function sessionKept(
  m: any,
  origin: string,
  timing: SafariTiming,
  account: FixtureAccount,
  signIn: () => Promise<void>
): Promise<void> {
  for (let signIns = 1; ; signIns++) {
    await openInSafari(m, `${origin}/account`, timing)
    const name = await signedInName(m, 15000)
    // '' is an account button whose name the browser left unread.
    if (name === '' || (name != null && name === account.displayName)) return
    if (signIns === 3)
      throw new Error(
        `Safari never kept the signed-in session across a restart (${signIns} sign-ins; the account page last showed ${name ?? 'no account'})`
      )
    await signIn()
  }
}

/** The scorer's hands on a browser already signed in. */
export function phoneScorer(
  ctx: HarnessContext,
  m: any,
  world: FixtureManifest,
  origin: string,
  timing: SafariTiming = {}
): PhoneScorer {
  const report: string[] = []
  let serial = 0
  let played = 0
  const nodes = async (): Promise<Node[]> => flatten(await m.hierarchy())
  const find = async (pattern: RegExp): Promise<Bounds> => {
    const node = (await nodes()).find(
      n => pattern.test(n.text ?? '') && n.enabled !== false
    )
    if (node?.bounds == null)
      throw new Error(`Missing visible control ${String(pattern)}`)
    return node.bounds
  }
  const log = (message: string): void => {
    report.push(message)
  }
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text: `^${text}$`, enabled: true, timeout: 10000 })
  }
  const visible = async (text: string, timeout = 15000): Promise<void> => {
    await m.assertVisible({ text, enabled: true, timeout })
  }
  const absent = async (text: string): Promise<void> => {
    await m.assertNotVisible({ text })
  }
  const shot = async (label: string): Promise<void> => {
    const stem = `${String(++serial).padStart(2, '0')}-${label}`
    await m.takeScreenshot({ path: ctx.artifact(`${stem}.png`) })
    writeFileSync(
      ctx.artifact(`${stem}.json`),
      JSON.stringify(await m.hierarchy(), null, 2)
    )
    log(`Captured ${label}`)
  }
  const { appId } = browserAppOf(ctx.surface)
  return {
    m,
    world,
    nodes,
    find,
    tap,
    visible,
    absent,
    touch: async point => {
      await gesture(m, [point], 80)
    },
    gesture: async (points, hold) => {
      await gesture(m, points, hold)
    },
    geometry: async () => fieldGeometry(await find(/^Baseball field\b/)),
    orient: async orientation => {
      await m.setOrientation(orientation)
    },
    shot,
    log,
    freshGame: async (options = {}) => {
      const game = world.ids[`game${++played}`]
      if (game == null)
        throw new Error(`scoring-preview has no game ${played} to open`)
      if (options.restart === true) {
        await m.stopApp({ appId })
        await m.launchApp({ appId })
      }
      await openInSafari(m, `${origin}/games/${game}/score`, timing)
      await visible('^Swing in Play$', 30000)
      if (
        options.dismiss !== false &&
        (await nodes()).some(n => n.text === 'OK')
      )
        await tap('OK')
      return game
    },
    finish: () => {
      writeFileSync(ctx.artifact('steps.txt'), report.join('\n') + '\n')
    }
  }
}

/**
 * Runs `steps` on a fresh scorer, keeping a `failure` screen when a step
 * fails and the steps taken either way.
 */
export async function withPhoneScorer(
  ctx: HarnessContext,
  steps: (scorer: PhoneScorer) => Promise<void>,
  timing: SafariTiming = {}
): Promise<void> {
  const scorer = await openPhoneScorer(ctx, 'browser', timing)
  try {
    await steps(scorer)
  } catch (error) {
    await scorer.shot('failure').catch(() => undefined)
    throw error
  } finally {
    scorer.finish()
  }
}

/**
 * Places the fielder who took the ball: the pitcher dragged out to the
 * field's middle, then, once the trajectory control waits (it does not move
 * on its own), the trajectory dragged down a little and let go.
 */
export async function fieldAndTrajectory(s: PhoneScorer): Promise<void> {
  await s.visible('Tap or drag a player to where the ball was fielded')
  const g = await s.geometry()
  await s.gesture([
    g.project(0, -18.44, 6),
    { x: g.field.x + g.field.width / 2, y: g.field.y + g.field.height * 0.61 }
  ])
  await s.visible('Drag up and down for ball trajectory')
  await s.shot('trajectory-before-movement')
  await pause(1300)
  await s.shot('trajectory-still-waiting')
  const start = {
    x: g.field.x + g.field.width / 2,
    y: g.field.y + g.field.height * 0.55
  }
  await s.gesture([start, { x: start.x, y: start.y + 35 }])
}

/**
 * Turns the phone sideways and back: scoring and its rosters are portrait
 * only, so a sideways phone is asked to turn back ("Rotate to portrait to
 * continue scoring"), and the notice goes once it is upright (Paul,
 * 2026-12-01).
 */
export async function rotateNotice(
  s: PhoneScorer,
  label: string
): Promise<void> {
  await s.orient('landscape')
  await s.visible('^Rotate to portrait')
  await s.shot(label)
  await s.orient('portrait')
  await s.absent('^Rotate to portrait')
}

/** Drags the runner on `base` onto the next base's Safe or Out target. */
export async function dragRunner(
  s: PhoneScorer,
  base: number,
  decision: 'safe' | 'out'
): Promise<void> {
  const g = await s.geometry()
  const at = BASES[base]
  await s.gesture([g.project(at.x, at.z, 6), g.targets(base + 1)[decision]])
}

/** Cancels a runner's move: its targets and its reasons are gone. */
export async function cancelRunner(s: PhoneScorer): Promise<void> {
  await s.touch(center(await s.find(/^Cancel$/)))
  await s.absent('^(Safe|Out) drag target$')
  await s.absent('^Runner (advance|out)$')
}

/**
 * A sheet's scrolling swipe, quick: a slow one rests on the row's text long
 * enough for Safari to start selecting it instead of scrolling.
 */
const SCROLL_MS = 300

/** The Overrides sheet's pinned footer button, over the end of its list. */
const OVERRIDES_BAR = 'Apply Override'

/**
 * Taps a sheet's row once it is in the web view. Safari reports rows
 * scrolled out of sight, even those under its toolbar, so the sheet is
 * scrolled until the row is inside the field's frame first. The Overrides
 * sheet pins its Apply Override bar over the end of its list, and Safari
 * reports a row under that bar too, so a row is touched only above it.
 * A numbered player's row ends in its number (`Choose First base Player 6 #6`).
 */
export async function tapInSheet(s: PhoneScorer, label: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const g = await s.geometry()
    const nodes = await s.nodes()
    const node = nodes.find(
      n =>
        (n.text === label || n.text?.startsWith(`${label} #`) === true) &&
        n.enabled !== false
    )
    if (node?.bounds == null) throw new Error(`Missing sheet row ${label}`)
    const b = node.bounds
    const top = g.field.y + 160
    const fieldBottom = g.field.y + g.field.height - 25
    const bar =
      label === OVERRIDES_BAR ? undefined : overridesBar(nodes, g.field)
    // The 12-pt margin is the roster sheet's, above its own footer.
    const bottom = bar == null ? fieldBottom : Math.min(fieldBottom, bar.y - 12)
    if (b.y >= top && b.y + b.height / 2 <= bottom) {
      await s.touch(center(b))
      return
    }
    // Both ends inside the list: a swipe that starts on the sheet's pinned
    // Apply or Cancel bar under its last rows scrolls nothing.
    const lower = top + (bottom - top) * 0.7
    const upper = top + 40
    const x = g.field.x + g.field.width / 2
    await s.gesture(
      [
        { x, y: b.y < top ? upper : lower },
        { x, y: b.y < top ? lower : upper, duration: SCROLL_MS }
      ],
      80
    )
  }
  throw new Error(`Cannot scroll to sheet row ${label}`)
}

/**
 * The Overrides sheet's Apply Override bar when it is on the screen, enabled
 * or not (it is disabled until a change is made): the topmost such node.
 */
function overridesBar(nodes: Node[], field: Bounds): Bounds | undefined {
  let bar: Bounds | undefined
  for (const node of nodes) {
    const b = node.bounds
    if (node.text !== OVERRIDES_BAR || b == null) continue
    if (b.y + b.height <= field.y || b.y >= field.y + field.height) continue
    if (bar == null || b.y < bar.y) bar = b
  }
  return bar
}

/**
 * Touches a row of the roster sheet once it is clear of the sheet's
 * footer: the Back or Cancel and Save Rosters bar lies over the end of the list, so
 * a row scrolled "into view" under it would take the touch from the bar.
 */
export async function tapInRosterSheet(
  s: PhoneScorer,
  label: string
): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const nodes = await s.nodes()
    const node = nodes.find(n => n.text === label && n.enabled !== false)
    const footer = nodes.find(n => n.text === 'Save Rosters')?.bounds
    if (node?.bounds == null) throw new Error(`Missing roster row ${label}`)
    if (footer == null) throw new Error('The roster sheet has no Save Rosters')
    const b = node.bounds
    const bottom = footer.y - 12
    if (b.y + b.height <= bottom) {
      await s.touch(center(b))
      return
    }
    const x = footer.x + footer.width / 2
    await s.gesture(
      [
        { x, y: bottom - 20 },
        { x, y: bottom - 260, duration: SCROLL_MS }
      ],
      80
    )
  }
  throw new Error(`Cannot scroll roster row ${label} above the footer`)
}

/** Puts Player 6, 7 and 8 on first, second and third through Overrides. */
export async function loadBases(s: PhoneScorer): Promise<void> {
  await s.tap('Open scoring menu')
  await s.tap('Overrides')
  for (const [base, name] of [
    ['First base', 'Player 6'],
    ['Second base', 'Player 7'],
    ['Third base', 'Player 8']
  ]) {
    await tapInSheet(s, base)
    await tapInSheet(s, `Choose ${base} ${name}`)
  }
  await tapInSheet(s, 'Apply Override')
}
