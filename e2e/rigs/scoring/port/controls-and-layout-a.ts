import type { FixtureManifest } from '../../../core/fixtures'
import { emulateMedia } from '../../../core/meshSession'
import { BlockedError } from '../../../core/result'
import type { HarnessContext, WebSession } from '../../../core/spec'
import type { Page } from '../../../core/web'
import type { FieldDriver } from '../../fieldPointer'
import { THREE_STATE } from '../../fieldScene.cjs'
import { scriptLiteral } from '../../pageScript'
import {
  fieldDriver,
  openScoringBrowser,
  pageFor,
  requestList,
  type WatchOptions
} from '../scoringPage'
import { enabled, pressControl } from '../webScorer'

/**
 * The scoring screen's controls and layout on the `scoring-field` world
 * (Owls at Hawks, nine a side, one scorer who keeps score for both), in the
 * runner's own browser. Every press, drag and navigation is a Mason
 * command; the page is only read: where a control is, what the field's
 * scene holds, what the screen says.
 */

export const WORLD = 'scoring-field'

/** A box on the page, as `getBoundingClientRect` gives it. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
  bottom: number
  right: number
}

export interface Point {
  x: number
  y: number
}

/** A request the stack's fault server refuses: by method and path, with a status. */
export interface Refusal {
  method: string
  pattern: string
  status: number
}

/** The game's own read refused, as a game that cannot be read. */
export function gameUnreadable(game: string): Refusal {
  return { method: 'GET', pattern: `^/api/v1/games/${game}$`, status: 404 }
}

/** The two teams' roster reads refused, as a roster outage. */
export function rosterOutage(teams: string[]): Refusal {
  return {
    method: 'GET',
    pattern: `^/api/v1/teams/(${teams.join('|')})/roster$`,
    status: 503
  }
}

/** A write to the API that is not a scorer's save: none is expected. */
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
 * A page expression: `css` is on the page and no animation or transition runs
 * on it or on anything it is in, so its box is where it settles. Two equal
 * reads would not do: a busy page can go that long without drawing a frame.
 */
export function settledScript(css: string): string {
  return `(() => {
    const node = document.querySelector(${scriptLiteral(css)})
    return node != null && !document.getAnimations().some(
      animation => animation.playState === 'running' && animation.effect?.target?.contains(node)
    )
  })()`
}

/** The selector for a control whose label is exactly `label`. */
export function labelled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]`
}

/** The setup statements that put the world in the state a scenario opens on. */
export function setupStatements(
  world: FixtureManifest,
  options: FieldOptions
): Array<[string, unknown[]]> {
  const statements: Array<[string, unknown[]]> = []
  if (options.bats != null)
    statements.push([
      'update users set bats = $1 where id = $2',
      [options.bats, world.ids.awayUser1]
    ])
  // A scored game: its score set and its start long past, so its scoreboard
  // is no longer open (an open one offers Score).
  if (options.awayScore != null)
    statements.push([
      "update games set away_score = $1, home_score = 0, start_at = now() - interval '1 day' where id = $2",
      [options.awayScore, world.ids.game]
    ])
  if (options.awayName != null)
    statements.push([
      'update teams set name = $1 where id = $2',
      [options.awayName, world.ids.awayTeam]
    ])
  // A camera live on the game, which began five minutes ago: its Videos
  // show the camera with the live pill.
  if (options.liveVideo != null)
    statements.push(
      [
        "update games set start_at = now() - interval '5 minutes' where id = $1",
        [world.ids.game]
      ],
      [
        "insert into videos (id, game_id, kind, title, storage, status, start_at, start_at_source) values ($1, $2, 'live', 'Home Plate', 'local', 'live', now() - interval '5 minutes', 'liveSession')",
        [options.liveVideo, world.ids.game]
      ]
    )
  return statements
}

/** The page script that samples `expression` each frame for `ms`. */
export function sampleScript(expression: string, ms: number): string {
  return `(async () => {
  const values = []
  const start = performance.now()
  while (performance.now() - start < ${ms}) {
    await new Promise(requestAnimationFrame)
    values.push(${expression})
  }
  return values
})()`
}

/** The page script that answers `body` with the field's `three` state in scope. */
export function sceneScript(body: string): string {
  return `(() => {
  ${THREE_STATE}
  if (three == null) throw new Error('No field scene: the scene probe is not installed')
  ${body}
})()`
}

export interface FieldOptions extends WatchOptions {
  /** The window, and whether it is a phone's touch screen. */
  size: { width: number; height: number }
  touch?: boolean
  /** The away pitcher's batting side; the world's is `switch`. */
  bats?: 'switch' | 'left' | 'right'
  /** The game scored, with the away side on this many runs. */
  awayScore?: number
  /** The away team's name, in place of the world's Owls. */
  awayName?: string
  /** A live camera on the game, by this video id. */
  liveVideo?: string
  /** What the stack refuses before the page opens. */
  refuse?: 'game' | 'rosters'
  /** The page to open, after `/games/<game>`; `/score` by default. */
  path?: string
}

/** A held pointer: pressed, moved and let go as separate Mason commands. */
export interface HeldPointer {
  down: (at: Point) => Promise<void>
  move: (to: Point, steps?: number) => Promise<void>
  up: () => Promise<void>
}

/** The parts of a Mason browser the scoring page is driven through. */
export interface FieldDevice {
  openLink: (options: { link: string }) => Promise<unknown>
  tapOnPoint: (options: { point: string }) => Promise<unknown>
  pointerDown: (options: Record<string, unknown>) => Promise<unknown>
  pointerMove: (options: Record<string, unknown>) => Promise<unknown>
  pointerUp: (options: Record<string, unknown>) => Promise<unknown>
  takeScreenshot: (options: { path: string }) => Promise<unknown>
  evalBrowserScript: (options: {
    script: string
    output: string
  }) => Promise<unknown>
  vars: () => Promise<Record<string, string>>
  dragAndDrop: (options: any) => Promise<unknown>
}

/** What a scenario has open: the world, the browser, and how it is driven. */
export class ScoringField {
  /** Writes to the API that are no save; needs `observeNetwork`. */
  readonly unexpected: string[]
  private refusing = false
  /**
   * Whether writes are counted: from the game's page on, so the sign-in
   * form's own writes, before it, are not.
   */
  watching = false

  constructor(
    readonly ctx: HarnessContext,
    readonly world: FixtureManifest,
    readonly session: WebSession,
    asked: WatchOptions = {},
    /** The page as it is read: the session's Mason page unless given. */
    readonly page: Page = pageFor(session, asked)
  ) {
    this.unexpected = requestList(asked, '`unexpected`')
    if (asked.observeNetwork === true)
      page.on('request', request => {
        const url = new URL(request.url())
        if (this.watching && unexpectedWrite(request.method(), url.pathname))
          this.unexpected.push(`${request.method()} ${url.pathname}`)
      })
  }

  get m(): FieldDevice {
    return this.session.m as FieldDevice
  }

  /** The field, driven through Mason. */
  get field(): FieldDriver {
    return fieldDriver(this.session.m)
  }

  /** The game's page address, with `suffix` after it. */
  gamePath(suffix = ''): string {
    return `/games/${this.world.ids.game}${suffix}`
  }

  async go(path: string): Promise<void> {
    await this.m.openLink({ link: `${this.ctx.stack.origin}${path}` })
  }

  /** Presses the visible, enabled control labelled `label`, once it is still. */
  async click(label: string): Promise<void> {
    await this.page.waitForSelector(enabled(label), {
      visible: true,
      timeout: 30000
    })
    await pressControl(this.session.m, this.page, enabled(label), label)
  }

  /** Presses the visible control `css` names, once it is still. */
  async press(css: string, what = css): Promise<void> {
    await this.page.waitForSelector(css, { visible: true, timeout: 30000 })
    await pressControl(this.session.m, this.page, css, what)
  }

  /** Waits until `css` is on the page. */
  async shown(css: string, timeout = 30000): Promise<void> {
    await this.page.waitForSelector(css, { timeout })
  }

  /** Waits until nothing matches `css`. */
  async gone(css: string, timeout = 30000): Promise<void> {
    await this.page.waitForSelector(css, { hidden: true, timeout })
  }

  /** Waits until the page script `expression` is true. */
  async until(expression: string, timeout = 30000): Promise<void> {
    await this.page.waitForFunction(expression, { timeout })
  }

  /** Whether anything matches `css` now. */
  async has(css: string): Promise<boolean> {
    return (await this.page.$(css)) != null
  }

  /** The box of the first match of `css`. */
  async rect(css: string): Promise<Rect> {
    return (await this.page.evaluate(
      `(() => { const n = document.querySelector(${scriptLiteral(css)}); if (n == null) throw new Error(${scriptLiteral(`No element ${css}`)}); const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right } })()`
    )) as Rect
  }

  /** The centre of `label` once nothing moves it: a menu's rows grow into place. */
  async centre(label: string): Promise<Point> {
    await this.until(settledScript(labelled(label)))
    const r = await this.rect(labelled(label))
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }

  /** The value of the page script `expression`. */
  async read<T>(expression: string): Promise<T> {
    return (await this.page.evaluate(expression)) as T
  }

  /** `body`'s answer with the field's `three` state (scene, camera, gl) in scope. */
  async scene<T>(body: string): Promise<T> {
    return await this.read<T>(sceneScript(body))
  }

  /** `expression` read every frame for `ms`. */
  async sample<T>(expression: string, ms: number): Promise<T[]> {
    return await this.read<T[]>(sampleScript(expression, ms))
  }

  /**
   * The rect of `css` once it holds still: two reads 100 ms apart within
   * half a pixel, within `timeout`.
   */
  async still(css: string, timeout = 10000): Promise<Rect> {
    const end = Date.now() + timeout
    let last = await this.rect(css)
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 100))
      const next = await this.rect(css)
      const moved = (['x', 'y', 'width', 'height'] as const).some(
        key => Math.abs(next[key] - last[key]) >= 0.5
      )
      if (!moved) return next
      if (Date.now() > end) throw new Error(`${css} never held still`)
      last = next
    }
  }

  /** A pointer held down between commands: a mouse, or a finger. */
  pointer(kind: 'mouse' | 'touch'): HeldPointer {
    const type = kind === 'touch' ? { pointerType: 'touch' } : {}
    const at = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y) })
    return {
      down: async p => {
        await this.m.pointerDown({ ...at(p), ...type })
      },
      move: async (p, steps) => {
        await this.m.pointerMove({
          ...at(p),
          ...type,
          ...(steps == null ? {} : { steps })
        })
      },
      up: async () => {
        await this.m.pointerUp({ ...type })
      }
    }
  }

  /** Sets the browser's reduced-motion preference, as the viewer's system would. */
  async reducedMotion(on: boolean): Promise<void> {
    await emulateMedia(this.session.m, {
      'prefers-reduced-motion': on ? 'reduce' : 'no-preference'
    })
  }

  /** A picture of the screen in the run directory. */
  async shot(name: string): Promise<void> {
    await this.m.takeScreenshot({ path: this.ctx.artifact(`${name}.png`) })
  }

  /** Has the stack's fault server refuse `rule`, or nothing for null. */
  async refuse(rule: Refusal | null): Promise<void> {
    const control = this.ctx.stack.control
    if (control == null)
      throw new BlockedError(
        'needs a stack whose fault server can refuse requests'
      )
    await control.call('PUT', 'refuse', rule)
    this.refusing = rule != null
  }

  /** Lifts any refusal this scenario set. */
  async close(): Promise<void> {
    if (this.refusing) await this.refuse(null)
  }

  /** The score bug's Ball is enabled: the screen takes a pitch. */
  async ready(): Promise<void> {
    await this.until(
      `(() => { const n = document.querySelector('[aria-label="Ball"]'); return n != null && n.getAttribute('aria-disabled') !== 'true' })()`
    )
  }
}

/**
 * A fresh `scoring-field` world set up as `options` asks, the stack's web
 * build in a browser at `options.size`, the scorer signed in through the real password form, and the
 * game's scoring screen (or `options.path`) open.
 */
export async function openField(
  ctx: HarnessContext,
  options: FieldOptions
): Promise<ScoringField> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  const world = await ctx.fixture(WORLD)
  for (const [text, values] of setupStatements(world, options))
    await control.sql(text, values)
  const { session, page } = await openScoringBrowser(ctx, options.size, {
    observeNetwork: options.observeNetwork,
    ...(options.touch === true ? { touch: options.size } : {})
  })
  page.setDefaultTimeout(30000)
  const field = new ScoringField(ctx, world, session, options, page)
  await field.go('/')
  await control.rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
  await ctx.signIn('scorer', session.m)
  if (options.refuse === 'game')
    await field.refuse(gameUnreadable(world.ids.game))
  if (options.refuse === 'rosters')
    await field.refuse(rosterOutage([world.ids.awayTeam, world.ids.homeTeam]))
  field.watching = true
  await field.go(field.gamePath(options.path ?? '/score'))
  return field
}

/** Opens the field, runs `body` on it, and lifts what it refused. */
export async function withField(
  ctx: HarnessContext,
  options: FieldOptions,
  body: (field: ScoringField) => Promise<void>
): Promise<void> {
  const field = await openField(ctx, options)
  try {
    await body(field)
  } finally {
    await field.close()
  }
}

/**
 * Puts players on bases through the scoring menu's Overrides sheet, as a
 * scorer does: each base, then its player, then Apply Override.
 */
export async function overrideBases(
  field: ScoringField,
  bases: Array<['First base' | 'Second base' | 'Third base', string]>
): Promise<void> {
  await field.click('Open scoring menu')
  // Overrides waits for the screen to settle (the field still loading).
  await field.shown(
    '[aria-label="Overrides"]:not([aria-disabled="true"])',
    90000
  )
  await field.click('Overrides')
  for (const [base, player] of bases) {
    await field.click(base)
    const label = `Choose ${base} ${player}`
    // Unnumbered players have no suffix; numbered players end in #N.
    await field.press(
      `${labelled(label)}:not([aria-disabled="true"]), [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
      label
    )
  }
  await field.click('Apply Override')
}

/** The screen waits for where the ball was fielded, after a hit's outcome. */
export const FIELDED_PROMPT =
  '[aria-label^="Tap or drag a player to where the ball was fielded"]'

/** The screen waits for the ball's trajectory. */
export const TRAJECTORY_PROMPT =
  '[aria-label^="Drag up and down for ball trajectory."]'

/** The field has drawn. */
export const FIELD_READY = 'canvas[data-field-ready="true"]'
