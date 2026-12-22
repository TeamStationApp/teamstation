import type { FixtureManifest } from '../../../core/fixtures'
import { readJson } from '../../../core/readback'
import type { HarnessContext, WebSession } from '../../../core/spec'
import type { Page } from '../../../core/web'
import {
  aimLanding,
  type FieldDriver,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import { THREE_STATE } from '../../fieldScene.cjs'
import { scriptLiteral } from '../../pageScript'
import { requestList, type WatchOptions } from '../scoringPage'
import { enabled, openWebScorer, type WebScorer } from '../webScorer'

/**
 * The scoring screen's field on the stack's web build, in the Mac's Chrome
 * (the field draws in 3D), on a fresh `scoring-field` world: Owls at Hawks,
 * nine a side named Player 1 … 9 (the Owls' first, Jordan K., switch-hits),
 * one scorer who keeps score for both. Every press, drag, key and
 * navigation is a Mason command; the page is only read (where a
 * control is, what the field's scene holds, what the page sent). Each wait
 * is a condition with a deadline.
 */

/** How the Owls' first batter bats. */
export type Bats = 'switch' | 'left' | 'right'

/** A scoring screen open on its own world. */
export interface Scoring {
  ctx: HarnessContext
  world: FixtureManifest
  scorer: WebScorer
  m: any
  page: Page
  session: WebSession
  field: FieldDriver
  /** The score screen's path for the world's game. */
  path: string
  /** Writes the page sent that a scorer's screen never sends; needs `observeNetwork`. */
  unexpected: string[]
  /** Each `POST …/events` body the page sent, parsed, in order; needs `observeNetwork`. */
  saves: Array<Promise<any>>
}

/** The `sql` the world needs: the stack's own database. */
async function sql(
  ctx: HarnessContext,
  text: string,
  values: unknown[]
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new Error('The stack has no control routes to set its world up')
  await control.sql(text, values)
}

/**
 * Whether an API request is a write the scoring screen never sends: a save
 * (`POST …/events`), a side swap, an added or guest player and an analytics
 * beacon are the screen's own; any other non-read is not.
 */
export function unexpectedWrite(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    return false
  if (!path.startsWith('/api/')) return false
  return !(
    (method === 'POST' && path.endsWith('/events')) ||
    path.endsWith('/swap-sides') ||
    path.endsWith('/roster-players') ||
    path.endsWith('/guest-players') ||
    path === '/api/v1/analytics/events'
  )
}

/**
 * Seeds a `scoring-field` world, has the Owls' first batter bat `bats`,
 * signs the scorer in through the real form in a browser of `size`, and
 * opens the game's score screen. With `observeNetwork`, what the page
 * writes from then on is watched (`saves`, `unexpected`).
 */
export async function openScoring(
  ctx: HarnessContext,
  {
    bats = 'switch',
    size = { width: 1200, height: 900 },
    observeNetwork,
    watchWrites,
    reducedMotion
  }: {
    bats?: Bats
    size?: { width: number; height: number }
    reducedMotion?: boolean
  } & WatchOptions = {}
): Promise<Scoring> {
  const world = await ctx.fixture('scoring-field')
  await sql(ctx, 'update users set bats = $1 where id = $2', [
    bats,
    world.ids.awayUser1
  ])
  // Each scenario signs a fresh scorer in: sign-ins are rate limited.
  await ctx.stack.control?.rateLimits({
    clear: ['password', 'passwordParameters']
  })
  const scorer = await openWebScorer(ctx, 'scorer', size, {
    observeNetwork,
    watchWrites,
    world,
    reducedMotion
  })
  const unexpected = requestList<string>({ observeNetwork }, '`unexpected`')
  const saves = requestList<Promise<any>>({ observeNetwork }, '`saves`')
  if (observeNetwork === true)
    scorer.page.on('request', request => {
      const url = new URL(request.url())
      if (!url.pathname.startsWith('/api/')) return
      if (unexpectedWrite(request.method(), url.pathname))
        unexpected.push(`${request.method()} ${url.pathname}`)
      if (request.method() === 'POST' && url.pathname.endsWith('/events'))
        saves.push(
          request
            .fetchPostData()
            .then(body => JSON.parse(body ?? '{}'))
            .catch(() => ({}))
        )
    })
  const path = `/games/${world.ids.game}/score`
  await scorer.go(path)
  return {
    ctx,
    world,
    scorer,
    m: scorer.m,
    page: scorer.page,
    session: scorer.session,
    field: scorer.field(),
    path,
    unexpected,
    saves
  }
}

/** The CSS of an element whose `aria-label` is `label`. */
export function labelled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]`
}

/** The CSS of an element whose `aria-label` starts with `start`. */
export function labelStarts(start: string): string {
  return `[aria-label^=${JSON.stringify(start)}]`
}

/** The CSS of an element whose `aria-label` holds `part`. */
export function labelHolds(part: string): string {
  return `[aria-label*=${JSON.stringify(part)}]`
}

/** Waits until `css` matches an element on the page, or fails after `timeout`. */
export async function shown(
  s: Pick<Scoring, 'page'>,
  css: string,
  timeout = 15000
): Promise<void> {
  await s.page.waitForSelector(css, { timeout })
}

/** Waits until nothing on the page matches `css`, or fails after `timeout`. */
export async function gone(
  s: Pick<Scoring, 'page'>,
  css: string,
  timeout = 15000
): Promise<void> {
  await s.page.waitForFunction(
    `document.querySelector(${scriptLiteral(css)}) == null`,
    { timeout }
  )
}

/** How many elements on the page match `css` now. */
export async function count(
  s: Pick<Scoring, 'page'>,
  css: string
): Promise<number> {
  return (await s.page.evaluate(
    `document.querySelectorAll(${scriptLiteral(css)}).length`
  )) as number
}

/** Presses the visible, enabled control labelled `label`, once it is still. */
export async function tap(s: Scoring, label: string): Promise<void> {
  await s.scorer.click(label)
}

/** Presses Undo, whatever it would undo. */
export async function undo(s: Scoring): Promise<void> {
  await s.scorer.press(
    `${labelStarts('Undo ')}:not([aria-disabled="true"])`,
    'Undo'
  )
}

/** The hit guide's bearing and where its landing marker stands, or null. */
export const GUIDE = `(() => {
  ${THREE_STATE}
  if (three == null) return null
  const arc = three.scene.getObjectByName('ball-arc')
  if (arc == null) return null
  const marker = arc.getObjectByName('destination-marker')
  if (marker == null) return null
  return { bearing: Number(arc.userData.bearing), x: marker.position.x, z: marker.position.z }
})()`

export interface Guide {
  bearing: number
  x: number
  z: number
}

/** The hit guide, once the field draws one. */
export async function readGuide(
  s: Pick<Scoring, 'page'>,
  timeout = 15000
): Promise<Guide> {
  const handle = await s.page.waitForFunction(GUIDE, { timeout })
  return (await handle.jsonValue()) as Guide
}

/** The expression that is true when the field's scene holds an object named `name`. */
export function sceneHolds(name: string): string {
  return `(() => {
  ${THREE_STATE}
  return three != null && three.scene.getObjectByName(${scriptLiteral(name)}) != null
})()`
}

/** Waits until the field's scene holds `name` (or, `held` false, no longer does). */
export async function sceneHas(
  s: Pick<Scoring, 'page'>,
  name: string,
  held = true,
  timeout = 15000
): Promise<void> {
  const holds = sceneHolds(name)
  await s.page.waitForFunction(held ? holds : `!${holds}`, { timeout })
}

/** Waits for the page to draw `frames` more frames. */
export async function afterFrames(
  s: Pick<Scoring, 'page'>,
  frames: number
): Promise<void> {
  await s.page.evaluate(
    `new Promise(done => { let n = ${frames}; const next = () => (--n <= 0 ? done(true) : requestAnimationFrame(next)); requestAnimationFrame(next) })`
  )
}

/**
 * Has the browser lay the page out at `viewport` (the session's own
 * emulation), and waits until the page is that wide and has drawn twice.
 */
export async function resize(
  s: Pick<Scoring, 'page' | 'session'>,
  viewport: { width: number; height: number }
): Promise<void> {
  await s.session.resize(viewport)
  await s.page.waitForFunction(`window.innerWidth === ${viewport.width}`, {
    timeout: 15000
  })
  await afterFrames(s, 2)
}

/** Keeps a picture of the screen as `<name>.png` in the run directory. */
export async function shot(s: Scoring, name: string): Promise<void> {
  await s.m.takeScreenshot({ path: s.ctx.artifact(`${name}.png`) })
}

/** The bases a test fills through Overrides, and who stands on each. */
export type BaseChoice = ['First base' | 'Second base' | 'Third base', string]

/**
 * Taps `label`, then waits up to three seconds for `then`: tapped again
 * (at most `attempts` times in all) when a tap that landed as the screen
 * redrew opened nothing. Answers whether `then` showed.
 */
export async function tapUntil(
  s: Scoring,
  label: string,
  then: string,
  attempts: number
): Promise<boolean> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await s.scorer.press(
      `${labelled(label)}:not([aria-disabled="true"])`,
      label
    )
    const opened = await shown(s, then, 3000).then(
      () => true,
      () => false
    )
    if (opened) return true
  }
  return false
}

/** Puts `bases`' players on their bases through the scoring menu's Overrides. */
export async function overrideBases(
  s: Scoring,
  bases: BaseChoice[]
): Promise<void> {
  if (bases.length === 0) return
  await tapUntil(s, 'Open scoring menu', labelled('Overrides'), 4)
  // Overrides waits for the screen to settle (a presentation playing, the
  // field still loading), which a busy machine stretches.
  await shown(s, `${labelled('Overrides')}:not([aria-disabled="true"])`, 90000)
  await s.scorer.press(enabled('Overrides'), 'Overrides')
  for (const [base, player] of bases) {
    await tapUntil(s, base, labelStarts(`Choose ${base} `), 3)
    const label = `Choose ${base} ${player}`
    // Empty and unnumbered players have no suffix; numbered ones end in #N.
    await s.scorer.press(
      `${labelled(label)}:not([aria-disabled="true"]), ${labelStarts(`${label} #`)}:not([aria-disabled="true"])`,
      label
    )
  }
  await s.scorer.press(enabled('Apply Override'), 'Apply Override')
}

/**
 * Swing in Play and `outcome`, then the field: a home run lands in the
 * stands beyond center; anything else is taken by the first player the
 * field offers, where he stands; the trajectory shown is accepted.
 */
export async function chooseHit(s: Scoring, outcome: string): Promise<void> {
  await tap(s, 'Swing in Play')
  await tap(s, outcome)
  await shown(s, 'canvas[data-field-ready="true"]')
  await shown(
    s,
    labelStarts(
      outcome === 'Home Run'
        ? 'Drag where the ball was hit'
        : 'Tap or drag a player to where the ball was fielded'
    )
  )
  if (outcome === 'Home Run') await aimLanding(s.field, 0.5, 0.18)
  else await placeOffered(s.field)
  await setTrajectory(s.field)
}

/** Presses and holds the pointer at `at`. */
export async function pressAt(
  s: Pick<Scoring, 'm'>,
  at: [number, number]
): Promise<void> {
  await s.m.pointerDown({ x: Math.round(at[0]), y: Math.round(at[1]) })
}

/** Moves the held pointer to `at` in `steps` moves. */
export async function moveTo(
  s: Pick<Scoring, 'm'>,
  at: [number, number],
  steps = 1
): Promise<void> {
  await s.m.pointerMove({
    x: Math.round(at[0]),
    y: Math.round(at[1]),
    steps
  })
}

/** Lets go of the held pointer. */
export async function release(s: Pick<Scoring, 'm'>): Promise<void> {
  await s.m.pointerUp({})
}

/**
 * The scorer's API answer for `path`, signed in through the API: what the
 * server keeps, for a read-back.
 */
export async function apiRead(
  s: Pick<Scoring, 'ctx' | 'world'>,
  path: string,
  signIn: (
    api: string,
    account: { email: string; password: string }
  ) => Promise<string> = async (api, account) =>
    await (
      await import('../../../../src/test/passwordFixtures')
    ).signInTestAccount(api, account)
): Promise<any> {
  await s.ctx.stack.control?.rateLimits({
    clear: ['password', 'passwordParameters']
  })
  const token = await signIn(
    `${s.ctx.stack.origin}/api/v1`,
    s.world.accounts.scorer
  )
  return await readJson(s.ctx.stack.origin, `/api/v1${path}`, {
    headers: { authorization: `Bearer ${token}` }
  })
}

/** Closes the scenario's browser. */
export async function close(s: Pick<Scoring, 'session'>): Promise<void> {
  await s.session.close()
}

/** Runs `work` on a scoring screen opened with `options`, and closes it. */
export async function withScoring(
  ctx: HarnessContext,
  options: Parameters<typeof openScoring>[1],
  work: (s: Scoring) => Promise<void>,
  open: typeof openScoring = openScoring
): Promise<void> {
  const s = await open(ctx, options)
  let failed = false
  try {
    await work(s)
    await s.scorer.finished()
  } catch (error) {
    failed = true
    throw error
  } finally {
    // A failed scenario's browser stays up: the harness screenshots it for
    // the failure's evidence, then closes it itself.
    if (!failed) await close(s).catch(() => undefined)
  }
}

/** The bases the Owls' `mask` fills (bit 0 first … bit 2 third), each with Player 6, 7 or 8. */
export function basesOf(mask: number): BaseChoice[] {
  return (['First base', 'Second base', 'Third base'] as const).flatMap(
    (base, index): BaseChoice[] =>
      (mask & (1 << index)) !== 0 ? [[base, `Player ${index + 6}`]] : []
  )
}

/** The runners `mask` puts on base: 6 on first, 7 on second, 8 on third. */
export function runnersOf(mask: number): number[] {
  return [6, 7, 8].filter((_, index) => (mask & (1 << index)) !== 0)
}

/**
 * A straight stroke from `from` to `to`, moved whole (its displacement
 * kept) so both ends lie at least `margin` inside a `width` × `height`
 * window, as far as the stroke fits.
 */
export function strokeInside(
  from: [number, number],
  to: [number, number],
  [width, height]: [number, number],
  margin = 8
): [[number, number], [number, number]] {
  const shift = (a: number, b: number, size: number): number => {
    const low = Math.min(a, b)
    const high = Math.max(a, b)
    if (low < margin) return margin - low
    if (high > size - margin) return size - margin - high
    return 0
  }
  const dx = shift(from[0], to[0], width)
  const dy = shift(from[1], to[1], height)
  return [
    [from[0] + dx, from[1] + dy],
    [to[0] + dx, to[1] + dy]
  ]
}

/** Two boxes that share no area. */
export function apart(
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number }
): boolean {
  return (
    a.right <= b.left ||
    b.right <= a.left ||
    a.bottom <= b.top ||
    b.bottom <= a.top
  )
}
