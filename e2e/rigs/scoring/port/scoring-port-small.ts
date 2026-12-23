import { BASES } from '../../../../src/app/field/fieldModel'
import type { ExpectItem } from '../../../core/checkpoint'
import type { FixtureManifest } from '../../../core/fixtures'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import type { Page } from '../../../core/web'
import {
  aimLanding,
  type FieldDriver,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import { THREE_STATE } from '../../fieldScene.cjs'
import { scriptLiteral } from '../../pageScript'
import { tapPoint } from '../../tapPoint'
import {
  fieldDriver,
  openScoringBrowser,
  requestList,
  type WatchOptions
} from '../scoringPage'

/**
 * The web scoring screen on the `scoring-field` world (Owls at Hawks, nine
 * a side, one scorer who keeps score for both), in the runner's browser,
 * as the pitch, lineup and stand-in fielder specs use it. Every press,
 * drag, key and navigation is a Mason command on the browser (a script
 * that acts in the page is Mason's `evalBrowserScript`); the page is
 * only read. Every wait is a condition with a deadline.
 */

/** The Mason web device steps this rig sends. */
export interface WebDevice {
  openBrowser: (options: { url: string }) => Promise<unknown>
  setCookies: (options: { cookies: unknown[] }) => Promise<unknown>
  tapOnPoint: (options: { point: string }) => Promise<unknown>
  tapOn: (options: { text: string; timeout?: number }) => Promise<unknown>
  evalBrowserScript: (options: {
    script: string
    output?: string
  }) => Promise<unknown>
  vars: () => Promise<Record<string, string>>
  pointerDown: (options: {
    x: number
    y: number
    pointerType?: string
  }) => Promise<unknown>
  pointerMove: (options: {
    x: number
    y: number
    steps?: number
    pointerType?: string
  }) => Promise<unknown>
  pointerUp: (options?: Record<string, unknown>) => Promise<unknown>
  pressKey: (options: { key: string }) => Promise<unknown>
  openTab: (options: { url?: string; tabLabel?: string }) => Promise<unknown>
  closeTab: () => Promise<unknown>
  takeScreenshot: (options: { path: string }) => Promise<unknown>
  dragAndDrop: (options: {
    from: { point: string }
    to: { point: string }
    duration?: number
  }) => Promise<unknown>
}

/** The parts of the page this rig reads. */
export type PageReader = Pick<
  Page,
  'evaluate' | 'waitForSelector' | 'waitForFunction' | '$' | 'on'
>

/** One open scoring screen. */
export interface Field {
  ctx: HarnessContext
  m: WebDevice
  page: PageReader
  world: FixtureManifest
  /** The field, pressed and dragged through Mason. */
  field: FieldDriver
  /** Writes the page sent that are no save: none is expected; needs `observeNetwork`. */
  unexpected: string[]
}

export interface FieldOptions extends WatchOptions {
  /** The window; 1200 × 900 by default. */
  size?: { width: number; height: number }
  /** Emulates a touch screen (a phone) at the window's size. */
  touch?: boolean
  /** How the away team's pitcher, Jordan K., bats. */
  bats?: 'switch' | 'left' | 'right'
  /**
   * A script run in the page before its own; only for a row whose
   * assertions need it, since no Mason browser can (mason#80).
   */
  beforeLoad?: string
}

/** The selector of an element labelled exactly `label`. */
export function labelled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]`
}

/** The selector of an enabled control labelled `label`. */
export function enabled(label: string): string {
  return `${labelled(label)}:not([aria-disabled="true"]):not(:disabled)`
}

/** Writes the scoring screen makes: plays, roster changes and analytics. */
export function unexpectedWrite(method: string, path: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return false
  if (!path.startsWith('/api/')) return false
  return !(
    (method === 'POST' && path.endsWith('/events')) ||
    path.endsWith('/swap-sides') ||
    path.endsWith('/roster-players') ||
    path.endsWith('/guest-players') ||
    path === '/api/v1/analytics/events'
  )
}

/** How the scorer is signed in through the API; a unit test gives its own. */
export const signer = {
  signIn: async (
    api: string,
    account: { email: string; password: string }
  ): Promise<string> => {
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    return await signInTestAccount(api, account)
  }
}

/**
 * A fresh `scoring-field` world, its scorer signed in by the session cookie
 * (set by Mason's `setCookies`), and its game's scoring screen opened.
 */
export async function openField(
  ctx: HarnessContext,
  options: FieldOptions = {}
): Promise<Field> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  const world = await ctx.fixture('scoring-field')
  await control.sql('update users set bats = $1 where id = $2', [
    options.bats ?? 'switch',
    world.ids.awayUser1
  ])
  // Every scenario signs a fresh scorer in: sign-ins are rate limited.
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  const origin = ctx.stack.origin
  const token = await signer.signIn(`${origin}/api/v1`, world.accounts.scorer)
  const size = options.size ?? { width: 1200, height: 900 }
  const { session, page } = await openScoringBrowser(ctx, size, {
    observeNetwork: options.observeNetwork,
    ...(options.beforeLoad == null ? {} : { beforeLoad: options.beforeLoad }),
    ...(options.touch === true ? { touch: size } : {})
  })
  const m = session.m as WebDevice
  const unexpected = requestList<string>(options, '`unexpected`')
  if (options.observeNetwork === true)
    page.on('request', request => {
      const url = new URL(request.url())
      if (unexpectedWrite(request.method(), url.pathname))
        unexpected.push(`${request.method()} ${url.pathname}`)
    })
  await m.openBrowser({ url: `${origin}/` })
  await m.setCookies({
    cookies: [
      {
        name: 'ts_session',
        value: token,
        domain: new URL(origin).hostname,
        path: '/',
        secure: origin.startsWith('https:'),
        httpOnly: true
      }
    ]
  })
  await m.openBrowser({ url: `${origin}/games/${world.ids.game}/score` })
  return {
    ctx,
    m,
    page,
    world,
    field: fieldDriver(m),
    unexpected
  }
}

type Box = [number, number, number, number]

/**
 * The box of the last visible match of `css` that a press at its centre
 * reaches: `scroll` when it lies outside the window or under something else
 * (a sheet's footer over the end of its list), null when there is none.
 */
export const LOCATE = `(css) => {
  const all = Array.from(document.querySelectorAll(css)).reverse()
  for (const node of all) {
    if (!node.checkVisibility({ visibilityProperty: true })) continue
    const r = node.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return 'scroll'
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    if (top == null || !node.contains(top)) return 'scroll'
    return [r.x, r.y, r.width, r.height]
  }
  return null
}`

/** Resolves after the page has drawn two more frames. */
export const TWO_FRAMES =
  'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))'

/**
 * Presses the control `css` names once it is on screen, uncovered and
 * still across two drawn frames (a sheet that slides in has stopped), at
 * its centre, through Mason. One outside the window is scrolled to
 * first, as a finger would.
 */
export async function press(
  f: Pick<Field, 'm' | 'page'>,
  css: string,
  what = css,
  timeoutMs = 15000
): Promise<void> {
  const locate = async (): Promise<Box | 'scroll' | null> =>
    (await f.page.evaluate(`(${LOCATE})(${scriptLiteral(css)})`)) as
      Box | 'scroll' | null
  let box: Box | undefined
  await eventually(
    async () => {
      const first = await locate()
      if (first === 'scroll') {
        await f.m.evalBrowserScript({
          script: `const all = Array.from(document.querySelectorAll(${scriptLiteral(css)})).filter(n => n.checkVisibility()); all[all.length - 1].scrollIntoView({ block: 'center' }); return ''`
        })
        throw new Error(`${what} was off screen`)
      }
      await f.page.evaluate(TWO_FRAMES)
      const second = await locate()
      if (
        first == null ||
        second == null ||
        second === 'scroll' ||
        JSON.stringify(first) !== JSON.stringify(second)
      )
        throw new Error(`${what} is not on screen and still to press`)
      box = second
    },
    timeoutMs,
    50
  )
  const [x, y, width, height] = box!
  await f.m.tapOnPoint(tapPoint({ x: x + width / 2, y: y + height / 2 }))
}

/** Presses the enabled control labelled `label`. */
export async function tap(
  f: Pick<Field, 'm' | 'page'>,
  label: string,
  timeoutMs = 15000
): Promise<void> {
  await press(f, enabled(label), label, timeoutMs)
}

/** Presses the element that reads exactly `text`, through Mason's `tapOn`. */
export async function tapText(
  f: Pick<Field, 'm'>,
  text: string,
  timeoutMs = 15000
): Promise<void> {
  const exact = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await f.m.tapOn({ text: `^${exact}$`, timeout: timeoutMs })
}

/** Waits until `css` is on screen. */
export async function shown(
  f: Pick<Field, 'page'>,
  css: string,
  timeoutMs = 15000
): Promise<void> {
  await f.page.waitForSelector(css, { visible: true, timeout: timeoutMs })
}

/** Waits until no `css` is on the page. */
export async function gone(
  f: Pick<Field, 'page'>,
  css: string,
  timeoutMs = 15000
): Promise<void> {
  await f.page.waitForFunction(
    `document.querySelector(${scriptLiteral(css)}) == null`,
    { timeout: timeoutMs }
  )
}

/** Whether `css` names anything on the page now. */
export async function present(
  f: Pick<Field, 'page'>,
  css: string
): Promise<boolean> {
  return (await f.page.$(css)) != null
}

/** Whether the Ball control is disabled now: a picture is playing. */
export async function ballDisabled(f: Pick<Field, 'page'>): Promise<boolean> {
  return (
    (await f.page.evaluate(
      `document.querySelector('[aria-label="Ball"]')?.getAttribute('aria-disabled') ?? null`
    )) === 'true'
  )
}

/** Waits until the pitch controls take a tap again. */
export async function ready(
  f: Pick<Field, 'page'>,
  timeoutMs = 30000
): Promise<void> {
  await f.page.waitForFunction(
    `(() => { const ball = document.querySelector('[aria-label="Ball"]'); return ball != null && ball.getAttribute('aria-disabled') !== 'true' })()`,
    { timeout: timeoutMs }
  )
}

/** Waits until the field draws, ready for a press. */
export async function fieldReady(
  f: Pick<Field, 'page'>,
  timeoutMs = 30000
): Promise<void> {
  await shown(f, 'canvas[data-field-ready="true"]', timeoutMs)
}

/** Runs `script` in the page through Mason: a script that acts. */
export async function act(f: Pick<Field, 'm'>, script: string): Promise<void> {
  await f.m.evalBrowserScript({ script: `${script}; return ''` })
}

/** A picture of the screen in the run's directory. */
export async function picture(
  f: Pick<Field, 'm' | 'ctx'>,
  name: string
): Promise<void> {
  await f.m.takeScreenshot({ path: f.ctx.artifact(`${name}.png`) })
}

/**
 * A checkpoint on the browser: `expect`'s selectors on screen, and
 * `check`, the scenario's own assertions on what it read, as its read-back.
 */
export async function checkpoint(
  f: Pick<Field, 'm' | 'ctx'>,
  id: string,
  check: () => Promise<void>,
  expect: ExpectItem[] = []
): Promise<void> {
  await f.ctx.checkpoint(id, { expect, readBack: check }, f.m)
}

/**
 * Picks the outcome after Swing in Play and plays it as the field asks: a
 * home run lands in the stands beyond centre, anything else is taken by the
 * first player the field offers, where he stands; the trajectory shown is
 * accepted.
 */
export async function chooseHit(f: Field, outcome: string): Promise<void> {
  await tap(f, 'Swing in Play')
  if (outcome === 'Batter Interference') await tap(f, 'Batter Out')
  await tap(f, outcome)
  await fieldReady(f)
  await shown(
    f,
    outcome === 'Home Run'
      ? '[aria-label^="Drag where the ball was hit"]'
      : '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  if (outcome === 'Home Run') await aimLanding(f.field, 0.5, 0.18)
  else await placeOffered(f.field)
  await setTrajectory(f.field)
}

/**
 * Presses `label` until `opens` shows (a press that lands as the screen
 * redraws opens nothing), at most `attempts` times.
 */
export async function tapUntil(
  f: Pick<Field, 'm' | 'page'>,
  label: string,
  opens: string,
  attempts = 4
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await tap(f, label)
    const opened = await f.page
      .waitForSelector(opens, { visible: true, timeout: 3000 })
      .then(
        () => true,
        () => false
      )
    if (opened) return
    if (attempt >= attempts) throw new Error(`${label} never opened ${opens}`)
  }
}

export type Base = 'First base' | 'Second base' | 'Third base'

/** Puts each named player on his base through the menu's Overrides. */
export async function overrideBases(
  f: Field,
  bases: Array<[Base, string]>
): Promise<void> {
  await tapUntil(f, 'Open scoring menu', labelled('Overrides'))
  // Overrides waits for the screen to settle, which a busy machine
  // stretches past 30 s.
  await tap(f, 'Overrides', 90000)
  for (const [base, player] of bases) {
    await tapUntil(f, base, `[aria-label^="Choose ${base} "]`, 3)
    const label = `Choose ${base} ${player}`
    // Numbered players end in their number, `#N`.
    await press(
      f,
      `${enabled(label)}, [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
      label
    )
  }
  await tap(f, 'Apply Override')
}

/** Where ground point (x, z), `y` up, draws, through the field's live camera. */
export async function project(
  f: Pick<Field, 'page'>,
  x: number,
  y: number,
  z: number
): Promise<[number, number]> {
  return (await f.page.evaluate(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: the scene probe is not installed')
    return project(${x}, ${y}, ${z})
  })()`)) as [number, number]
}

/** Resolves after the page has drawn ten more frames. */
export const TEN_FRAMES = `(async () => {
  for (let n = 0; n < 10; n++) await new Promise(done => requestAnimationFrame(done))
  return true
})()`

/** The field camera's world matrix, rounded. */
export const CAMERA = `(() => {
  ${THREE_STATE}
  return three == null ? null : three.camera.matrixWorld.toArray().map(v => Math.round(v * 1000)).join(',')
})()`

/**
 * Waits until the field's camera holds still across ten drawn frames, so a
 * point projected through it stays where the field draws it.
 */
export async function cameraStill(
  f: Pick<Field, 'page'>,
  timeoutMs = 15000
): Promise<void> {
  await eventually(
    async () => {
      const before = await f.page.evaluate(CAMERA)
      await f.page.evaluate(TEN_FRAMES)
      const after = await f.page.evaluate(CAMERA)
      if (before == null || before !== after)
        throw new Error('The field camera is still moving')
    },
    timeoutMs,
    50
  )
}

/** Whether a runner (a `player-offense-` figure) stands within 6 of base `base`. */
export async function runnerNear(
  f: Pick<Field, 'page'>,
  base: number
): Promise<boolean> {
  const { x, z } = BASES[base]
  return (await f.page.evaluate(`(() => {
    ${THREE_STATE}
    if (three == null) return false
    let best = Infinity
    three.scene.traverse(o => {
      if (!o.name.startsWith('player-offense-')) return
      best = Math.min(best, (o.position.x - ${x}) ** 2 + (o.position.z - ${z}) ** 2)
    })
    return best < 36
  })()`)) as boolean
}

/** Waits until a runner stands at base `base`. */
export async function runnerReaches(
  f: Pick<Field, 'page'>,
  base: number,
  timeoutMs = 10000
): Promise<void> {
  await eventually(
    async () => {
      if (!(await runnerNear(f, base)))
        throw new Error(`No runner reached base ${base}`)
    },
    timeoutMs,
    100
  )
}

/**
 * Presses the runner at `from` and moves him over `to`, still pressed, so
 * the page can be read mid-drag; `release` lets him go.
 */
export async function holdRunner(
  f: Pick<Field, 'm' | 'page'>,
  from: number,
  to: number,
  pointerType: 'mouse' | 'touch' = 'touch'
): Promise<{ release: () => Promise<void> }> {
  await cameraStill(f)
  const [fx, fy] = await project(f, BASES[from].x, 6, BASES[from].z)
  const [tx, ty] = await project(f, BASES[to].x, 0, BASES[to].z)
  await f.m.pointerDown({ x: Math.round(fx), y: Math.round(fy), pointerType })
  let held = true
  const release = async (): Promise<void> => {
    if (!held) return
    held = false
    await f.m.pointerUp({ pointerType })
  }
  try {
    await f.m.pointerMove({
      x: Math.round(tx),
      y: Math.round(ty),
      steps: 8,
      pointerType
    })
  } catch (error) {
    await release().catch(() => undefined)
    throw error
  }
  return { release }
}

/** The page's own clock, `performance.now()`. */
export async function pageNow(f: Pick<Field, 'page'>): Promise<number> {
  return (await f.page.evaluate('performance.now()')) as number
}

/**
 * Waits until the page's clock reads `at` or later: for an assertion about
 * what the page did over a stretch of its own time.
 */
export async function pageClockPasses(
  f: Pick<Field, 'page'>,
  at: number,
  timeoutMs = 15000
): Promise<void> {
  await f.page.waitForFunction(`performance.now() >= ${Number(at)}`, {
    timeout: timeoutMs,
    polling: 50
  })
}

/**
 * A page script that keeps, on `window.qaEnabledAt`, each page time the
 * Ball control went from disabled to enabled.
 */
export const WATCH_BALL = `(() => {
  window.qaEnabledAt = []
  let was = null
  const look = () => {
    const ball = document.querySelector('[aria-label="Ball"]')
    const now = ball == null ? null : ball.getAttribute('aria-disabled') !== 'true'
    if (now === true && was === false) window.qaEnabledAt.push(performance.now())
    was = now
  }
  look()
  new MutationObserver(look).observe(document.body, { subtree: true, attributes: true, childList: true, attributeFilter: ['aria-disabled'] })
})()`

/** The page times the Ball control came back since `WATCH_BALL`. */
export async function ballEnabledAt(f: Pick<Field, 'page'>): Promise<number[]> {
  const times = (await f.page.evaluate('window.qaEnabledAt')) as
    number[] | undefined
  return times ?? []
}
