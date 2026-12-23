import { BASES } from '../../../../src/app/field/fieldModel'
import { initialHitTarget } from '../../../../src/app/field/trajectoryGuide'
import type { FixtureManifest } from '../../../core/fixtures'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import type { HTTPRequest } from '../../../core/web'
import { clearSignInLimits } from '../../coach/coachApp'
import {
  type FieldDriver,
  groundPoint,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import { THREE_STATE } from '../../fieldScene.cjs'
import { scriptLiteral } from '../../pageScript'
import { requestList, type WatchOptions } from '../scoringPage'
import { openWebScorer, type WebScorer } from '../webScorer'

/**
 * The scoring screen in the runner's own browser, on a fresh `scoring-field`
 * world (Owls at Hawks, one unscored game, one scorer who keeps score for
 * both): what the save queue, its banner and the field's leaving runners
 * are proved on. Every press, drag, key and navigation is a Mason
 * command; the page is only read. "No connection" and "held saves" are the
 * stack's fault server holding every API request (`api-hang`); a refused
 * save is its refusal of the game's posted plays, in the server's words.
 */

export const WORLD = 'scoring-field'

/** The window the scoring screen opens in, unless a scenario names one. */
export const DESKTOP = { width: 1200, height: 900 }

/** A phone's window, as the field's leaving-runner scenarios draw it. */
export const PHONE = { width: 402, height: 874 }

export interface HeldCount {
  balls: number
  strikes: number
  outs: number
}

export interface Setup extends WatchOptions {
  /** The address to open, given the world's game id. */
  path: (game: string) => string
  /** The game scored (0–0) and started a day ago, so it offers no Score. */
  scored?: boolean
  /** The away team one the scorer may not see. */
  hiddenOpponent?: boolean
  size?: { width: number; height: number }
}

/** A write the scoring screen sends that is not a save, a swap or a player. */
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

/** The setup statements a world needs before the browser opens. */
export function setupStatements(
  world: FixtureManifest,
  setup: Setup
): Array<[string, unknown[]]> {
  const statements: Array<[string, unknown[]]> = []
  if (setup.scored === true)
    statements.push([
      "update games set away_score = 0, home_score = 0, start_at = now() - interval '1 day' where id = $1",
      [world.ids.game]
    ])
  if (setup.hiddenOpponent === true) {
    const scorer = world.accounts.scorer.userId
    statements.push(
      [
        'delete from scope_roles where user_id = $1 and scope_id = $2',
        [scorer, world.ids.awayTeam]
      ],
      [
        'delete from memberships where user_id = $1 and team_id = $2',
        [scorer, world.ids.awayTeam]
      ]
    )
  }
  return statements
}

/** The world's gumbo id for a player the tests number 101–109 (away) or 201–209 (home). */
export function playerId(world: FixtureManifest, number: number): string {
  const side = number < 200 ? 'away' : 'home'
  const id = world.ids[`${side}${number % 100}`]
  if (id == null) throw new Error(`The world has no player ${number}`)
  return id
}

/** The page expression that names an element `css` matches, or none. */
export function present(css: string): string {
  return `document.querySelector(${scriptLiteral(css)}) != null`
}

/** The scoring screen opened for one scenario: its world, browser and stack. */
export class ScoringWeb {
  readonly ctx: HarnessContext
  readonly world: FixtureManifest
  readonly scorer: WebScorer
  /** Writes the page sent that the screen never should; needs `observeNetwork`. */
  readonly unexpected: string[]
  private token: string | undefined
  private hanging = false
  private refusing = false
  /** Signs the scorer in to the API; a unit test gives its own. */
  signIn = async (
    api: string,
    account: { email: string; password: string }
  ): Promise<string> => {
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    return await signInTestAccount(api, account)
  }

  constructor(
    ctx: HarnessContext,
    world: FixtureManifest,
    scorer: WebScorer,
    asked: WatchOptions = {}
  ) {
    this.ctx = ctx
    this.world = world
    this.scorer = scorer
    this.unexpected = requestList(asked, '`unexpected`')
    if (asked.observeNetwork === true)
      scorer.page.on('request', (request: HTTPRequest) => {
        const url = new URL(request.url())
        if (unexpectedWrite(request.method(), url.pathname))
          this.unexpected.push(`${request.method()} ${url.pathname}`)
      })
  }

  get m(): any {
    return this.scorer.m
  }

  get page(): WebScorer['page'] {
    return this.scorer.page
  }

  get game(): string {
    return this.world.ids.game
  }

  /** The game's page, and its Score, scoring and full scoring screens. */
  path(tail = ''): string {
    return `/games/${this.game}${tail}`
  }

  field(): FieldDriver {
    return this.scorer.field()
  }

  /** Presses the visible, enabled control labelled `label`. */
  async tap(label: string): Promise<void> {
    await this.scorer.click(label)
  }

  /** Waits for an element `css` names. */
  async shown(css: string, timeout = 15000): Promise<void> {
    await this.page.waitForSelector(css, { timeout })
  }

  /** Waits until no element `css` names is on the page. */
  async gone(css: string, timeout = 15000): Promise<void> {
    await this.page.waitForFunction(`!(${present(css)})`, { timeout })
  }

  /** Whether an element `css` names is on the page now. */
  async has(css: string): Promise<boolean> {
    return (await this.page.evaluate(present(css))) === true
  }

  /** Waits until the page's address is `path`. */
  async at(path: string, timeout = 15000): Promise<void> {
    await this.page.waitForFunction(
      `location.pathname === ${scriptLiteral(path)}`,
      { timeout }
    )
  }

  /** Waits until the page's text says `text`. */
  async says(text: string, timeout = 15000): Promise<void> {
    await this.page.waitForFunction(
      `document.body.innerText.includes(${scriptLiteral(text)})`,
      { timeout }
    )
  }

  /** The page's address. */
  async pathname(): Promise<string> {
    return String(await this.page.evaluate('location.pathname'))
  }

  /** The label of the first element `css` names, or null. */
  async label(css: string): Promise<string | null> {
    return (await this.page.evaluate(
      `(() => { const n = document.querySelector(${scriptLiteral(css)}); return n == null ? null : n.getAttribute('aria-label') })()`
    )) as string | null
  }

  /** The browser's Back. */
  async back(): Promise<void> {
    await this.m.back()
  }

  /** A key, as Mason names it (`escape`, `enter`). */
  async key(key: string): Promise<void> {
    await this.m.pressKey({ key })
  }

  /** The screen as it is, kept in the run directory as `<name>.png`. */
  async shot(name: string): Promise<void> {
    await this.m.takeScreenshot({ path: this.ctx.artifact(`${name}.png`) })
  }

  /**
   * No answer from the API at all, as with no connection: the stack's fault
   * server holds every request until let go.
   */
  async hang(on: boolean): Promise<void> {
    const setFault = this.ctx.stack.setFault
    if (setFault == null)
      throw new BlockedError('needs a stack whose fault server can be set')
    await setFault(on ? 'api-hang' : null)
    this.hanging = on
  }

  /** The server refuses this game's saves: a 403, "Not yours to score". */
  async refuseSaves(on: boolean): Promise<void> {
    const control = this.ctx.stack.control
    if (control == null)
      throw new BlockedError(
        'needs a stack whose fault server can refuse requests'
      )
    await control.call(
      'PUT',
      'refuse',
      on
        ? {
            method: 'POST',
            pattern: `^/api/v1/games/${this.game}/events$`,
            status: 403,
            body: { code: 'forbidden', message: 'Not yours to score' }
          }
        : null
    )
    this.refusing = on
  }

  /** The scorer's API answer for `path`. */
  async api(path: string): Promise<any> {
    if (this.token == null) {
      await clearSignInLimits(this.ctx)
      this.token = await this.signIn(
        `${this.ctx.stack.origin}/api/v1`,
        this.world.accounts.scorer
      )
    }
    return await readJson(this.ctx.stack.origin, `/api/v1${path}`, {
      headers: { authorization: `Bearer ${this.token}` }
    })
  }

  /** The game's current count, as the server holds it. */
  async serverCount(): Promise<HeldCount | undefined> {
    const events = await this.api(`/games/${this.game}/events`)
    return (events?.currentPlay as { count?: HeldCount } | null)?.count
  }

  /**
   * Whether the server has the game's sides swapped, read from its database:
   * the API holds every request while the scenario keeps it offline.
   */
  async serverSwapped(): Promise<boolean> {
    const control = this.ctx.stack.control
    if (control == null)
      throw new BlockedError('needs a stack whose database can be read')
    const { rows } = await control.sql(
      'select home_team_id from games where id = $1',
      [this.game]
    )
    return rows[0]?.home_team_id !== this.world.ids.homeTeam
  }

  /** The short names of the players a scenario made on either team. */
  async createdPlayers(): Promise<string[]> {
    const seeded = new Set(
      Object.entries(this.world.ids)
        .filter(([key]) => /^(away|home)User\d$/.test(key))
        .map(([, id]) => id)
    )
    const names: string[] = []
    for (const team of [this.world.ids.awayTeam, this.world.ids.homeTeam]) {
      const roster = (await this.api(`/teams/${team}/roster`)) as Array<{
        userId: string | number
        shortName: string
      }>
      for (const entry of roster)
        if (!seeded.has(String(entry.userId))) names.push(entry.shortName)
    }
    return names
  }

  /**
   * Whether reloading the page raises the browser's leave warning: the page
   * reloads itself, and Mason's `javascriptDialog` waits `timeoutMs` for
   * a beforeunload. One that opens is dismissed, so the page stays as it
   * was; with none, the reload goes ahead.
   */
  async unloadAsked(timeoutMs = 4000): Promise<boolean> {
    await this.m.evalBrowserScript({
      script: 'setTimeout(() => location.reload(), 0); return "null"'
    })
    try {
      await this.m.run([
        { javascriptDialog: { type: 'beforeunload', timeout: timeoutMs } }
      ])
    } catch {
      return false
    }
    await this.m.run([{ answerJavascriptDialog: { accept: false } }])
    return true
  }

  /** From the game's page: its Score pill, then Full game scoring. */
  async startScoring(): Promise<void> {
    await this.tap('Score')
    await this.at(this.path('/score-game'))
    await this.tap('Full game scoring')
    await this.at(this.path('/score'))
  }

  /** Lets the server go, and closes the browser unless the scenario failed. */
  async close(failed: boolean): Promise<void> {
    if (this.hanging) await this.hang(false).catch(() => undefined)
    if (this.refusing) await this.refuseSaves(false).catch(() => undefined)
    // A failed scenario's browser stays up: the harness screenshots it for
    // the failure's evidence, then closes it itself.
    if (!failed) await this.scorer.session.close().catch(() => undefined)
  }
}

/** Seeds a fresh world, sets it up, and opens `setup.path` signed in as its scorer. */
export async function openScoring(
  ctx: HarnessContext,
  setup: Setup
): Promise<ScoringWeb> {
  const world = await ctx.fixture(WORLD)
  const control = ctx.stack.control
  const statements = setupStatements(world, setup)
  if (statements.length > 0 && control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  for (const [text, values] of statements) await control!.sql(text, values)
  await clearSignInLimits(ctx)
  const scorer = await openWebScorer(ctx, 'scorer', setup.size ?? DESKTOP, {
    observeNetwork: setup.observeNetwork,
    watchWrites: setup.watchWrites,
    world
  })
  const scoring = new ScoringWeb(ctx, world, scorer, setup)
  await scorer.go(setup.path(world.ids.game))
  return scoring
}

/** Runs `body` on the scoring screen, and lets the server and browser go after. */
export async function withScoring(
  ctx: HarnessContext,
  setup: Setup,
  body: (s: ScoringWeb) => Promise<void>
): Promise<void> {
  const s = await openScoring(ctx, setup)
  let failed = false
  try {
    await body(s)
    await s.scorer.finished()
  } catch (error) {
    failed = true
    throw error
  } finally {
    await s.close(failed)
  }
}

/**
 * Asks `check` until it answers true, or fails after `timeoutMs` naming
 * `what` and the last answer `describe` gives.
 */
export async function until(
  check: () => Promise<boolean>,
  what: string,
  timeoutMs = 20000,
  stepMs = 200,
  describe: () => Promise<string> = async () => ''
): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) {
      const last = await describe()
      throw new Error(`${what}${last === '' ? '' : `: ${last}`}`)
    }
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

/** Fails if `check` answers true at any time over the next `forMs`. */
export async function never(
  check: () => Promise<boolean>,
  what: string,
  forMs = 1000,
  stepMs = 100
): Promise<void> {
  const end = Date.now() + forMs
  for (;;) {
    if (await check()) throw new Error(what)
    if (Date.now() >= end) return
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

/* The field, read through the scene probe and driven through Mason. */

/** The ids of the offense players the field draws, sorted. */
export async function offenseDrawn(field: FieldDriver): Promise<string[]> {
  const ids = await field.evaluate<string[]>(`(() => {
    ${THREE_STATE}
    if (three == null) return []
    const ids = []
    three.scene.traverse(obj => {
      if (!obj.name.startsWith('player-offense-')) return
      for (let node = obj; node != null; node = node.parent) if (!node.visible) return
      ids.push(obj.name.slice('player-offense-'.length))
    })
    return ids
  })()`)
  return [...ids].sort()
}

/** Waits until the field draws exactly the offense players `ids`. */
export async function onlyOffense(
  field: FieldDriver,
  ids: string[],
  timeoutMs = 10000
): Promise<void> {
  const wanted = JSON.stringify([...ids].sort())
  let drawn: string[] = []
  await until(
    async () => {
      drawn = await offenseDrawn(field)
      return JSON.stringify(drawn) === wanted
    },
    `The field never drew offense ${wanted} alone`,
    timeoutMs,
    100,
    async () => `drawn ${JSON.stringify(drawn)}`
  )
}

/** Whether an offense player stands within 6 m of base `base`. */
export async function runnerNearBase(
  field: FieldDriver,
  base: number
): Promise<boolean> {
  const { x, z } = BASES[base]
  return await field.evaluate<boolean>(`(() => {
    ${THREE_STATE}
    if (three == null) return false
    let best = Infinity
    three.scene.traverse(obj => {
      if (!obj.name.startsWith('player-offense-')) return
      best = Math.min(best, (obj.position.x - ${x}) ** 2 + (obj.position.z - ${z}) ** 2)
    })
    return best < 36
  })()`)
}

/** Waits until the field's camera stops moving, so projected points hold. */
export async function cameraAtRest(
  field: FieldDriver,
  steadyMs = 600,
  timeoutMs = 6000
): Promise<void> {
  const read = async (): Promise<string> =>
    JSON.stringify(
      await field.evaluate<number[]>(`(() => {
        ${THREE_STATE}
        return three == null ? [] : three.camera.matrixWorld.toArray().map(v => Math.round(v * 1000))
      })()`)
    )
  let last = await read()
  let since = Date.now()
  // A camera still drifting at the deadline is used where it is, as a
  // scorer would press it.
  await until(
    async () => {
      const next = await read()
      if (next !== last) {
        last = next
        since = Date.now()
      }
      return Date.now() - since >= steadyMs
    },
    'The field camera never came to rest',
    timeoutMs,
    150
  ).catch(() => undefined)
}

/** The Ball button is enabled: the screen takes the next pitch. */
export const READY = '[aria-label="Ball"]:not([aria-disabled="true"])'

type Base = 'First base' | 'Second base' | 'Third base'

/** Presses `label` until `opens` shows, up to `tries` times. */
export async function tapUntil(
  s: ScoringWeb,
  label: string,
  opens: string,
  tries: number
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await s.tap(label)
    const opened = await s.shown(opens, 3000).then(
      () => true,
      () => false
    )
    if (opened || attempt >= tries) return
  }
}

/** Puts `player` on each base through the scoring menu's Overrides. */
export async function overrideBases(
  s: ScoringWeb,
  bases: Array<[Base, string]>
): Promise<void> {
  // A tap that lands as a hint or a re-read redraws the screen opens no
  // menu: tapped again until the menu shows Overrides.
  await tapUntil(s, 'Open scoring menu', '[aria-label="Overrides"]', 4)
  // Overrides waits for the screen to settle, which a busy machine stretches.
  await s.shown('[aria-label="Overrides"]:not([aria-disabled="true"])', 90000)
  await s.tap('Overrides')
  for (const [base, player] of bases) {
    await tapUntil(s, base, `[aria-label^="Choose ${base} "]`, 3)
    const label = `Choose ${base} ${player}`
    // Numbered players' choices end in their number.
    await s.scorer.press(
      `[aria-label="${label}"]:not([aria-disabled="true"]), [aria-label^="${label} #"]:not([aria-disabled="true"])`,
      label
    )
  }
  await s.tap('Apply Override')
}

type Point = [number, number]

/**
 * A home run aimed in the park or over the fence, as the scorer drags it:
 * pressed on the field, moved by the offset from the guide's start to the
 * landing, held until the screen names the home run's type, and let go.
 */
export async function homeRun(s: ScoringWeb, outside: boolean): Promise<void> {
  const field = s.field()
  await s.shown(READY, 30000)
  await s.tap('Swing in Play')
  await s.tap('Home Run')
  await s.shown('[aria-label^="Drag where the ball was hit"]')
  const origin = await groundPoint(field, -32, -25)
  const start = initialHitTarget('R')
  const initial = await groundPoint(field, start.x, start.z, 0.7)
  const target = await groundPoint(
    field,
    0,
    outside ? -133 : -100,
    outside ? 8 : 0.7
  )
  const to: Point = [
    origin[0] + target[0] - initial[0],
    origin[1] + target[1] - initial[1]
  ]
  await s.m.pointerDown({ x: Math.round(origin[0]), y: Math.round(origin[1]) })
  try {
    await s.m.pointerMove({
      x: Math.round(to[0]),
      y: Math.round(to[1]),
      steps: 10
    })
    await s.shown(
      `[aria-label="Home run type: ${outside ? 'Home Run' : 'In-the-park Home Run'}"]`
    )
  } finally {
    await s.m.pointerUp({})
  }
  await setTrajectory(field)
  await s.shown('[aria-label*="Batter Player 2"]', 45000)
}

/** The score line, Owls `runs` to the Hawks' none. */
export function scoreLine(runs: number): string {
  return `[aria-label*="Owls ${runs} · Hawks 0"]`
}

/**
 * The old drag-back handle stood in the home queue, well behind the batter:
 * a press held there and dragged to third changes nothing.
 */
export async function noHandleAtHome(
  s: ScoringWeb,
  runs: number
): Promise<void> {
  const field = s.field()
  const distance = 1.2 + 15 * 0.61
  const from = await groundPoint(
    field,
    -distance / Math.SQRT2,
    -distance / Math.SQRT2,
    6
  )
  const to = await groundPoint(field, BASES[3].x, BASES[3].z)
  await s.m.dragAndDrop({
    from: { point: `${Math.round(from[0])},${Math.round(from[1])}` },
    to: { point: `${Math.round(to[0])},${Math.round(to[1])}` },
    holdDuration: 400,
    duration: 100
  })
  await never(
    async () =>
      (await s.page.evaluate(
        "document.documentElement.outerHTML.includes('Runner did not advance')"
      )) === true,
    'A drag from the home queue sent a runner back',
    1000
  )
  await s.shown(scoreLine(runs))
}

/**
 * The runner at third dragged home and dropped on the Safe target the
 * screen shows while he is held there.
 */
export async function dragHomeSafe(s: ScoringWeb): Promise<void> {
  const field = s.field()
  await cameraAtRest(field)
  const from = await groundPoint(field, BASES[3].x, BASES[3].z, 6)
  const to = await groundPoint(field, BASES[0].x, BASES[0].z, 0)
  await s.m.pointerDown({
    x: Math.round(from[0]),
    y: Math.round(from[1]),
    pointerType: 'touch'
  })
  try {
    await s.m.pointerMove({
      x: Math.round(to[0]),
      y: Math.round(to[1]),
      steps: 10,
      pointerType: 'touch'
    })
    await s.shown('[aria-label="Safe drag target"]', 10000)
    const safe = (await s.page.evaluate(
      `(() => { const r = document.querySelector('[aria-label="Safe drag target"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`
    )) as Point
    await s.m.pointerMove({
      x: Math.round(safe[0]),
      y: Math.round(safe[1]),
      pointerType: 'touch'
    })
  } finally {
    await s.m.pointerUp({ pointerType: 'touch' })
  }
}

/** A single, fielded by the first player the field offers where he stands. */
export async function single(s: ScoringWeb): Promise<void> {
  await s.tap('Swing in Play')
  await s.tap('Single')
  await s.shown('canvas[data-field-ready="true"]')
  await s.shown(
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  const field = s.field()
  await placeOffered(field)
  await setTrajectory(field)
}
