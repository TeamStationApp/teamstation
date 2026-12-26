import type { HarnessContext } from '../../../core/spec'
import type { Page } from '../../../core/web'
import {
  aimLanding,
  type FieldDriver,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import {
  openScoringBrowser,
  requestList,
  type WatchOptions
} from '../scoringPage'
import { type WebScorer, webScorer } from '../webScorer'

/**
 * The scoring screen's field on a fresh `scoring-field` world (Owls at
 * Hawks, nine a side, the Owls' Jordan K. leading off), in the runner's own
 * browser, as its scorer works it: signed in through the real password
 * form, every press, drag and navigation a Mason command, and the page
 * only read. Each wait is a condition with a deadline.
 */

/** A scoring-field game open on the scoring screen. */
export interface FieldGame {
  scorer: WebScorer
  /** For reading only. */
  page: Page
  /** The Mason browser, for checkpoints. */
  m: any
  field: FieldDriver
  gameId: string
  /**
   * API writes the scoring screen should never send, as "METHOD /path";
   * needs `observeNetwork`.
   */
  unexpected: string[]
}

/** What the steps below need of an open game. */
export type GameSteps = Pick<FieldGame, 'scorer' | 'page' | 'field'>

/** A base the Overrides sheet sets, as its control is labelled. */
export type Base = 'First base' | 'Second base' | 'Third base'

/**
 * Whether a request is a write the scoring screen never sends: anything
 * but a read, a posted play, a side swap, a roster or guest player, or an
 * analytics beacon.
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

/** Notes every unexpected write `page` sends into `into`. */
export function watchWrites(page: Pick<Page, 'on'>, into: string[]): void {
  page.on('request', request => {
    const url = new URL(request.url())
    if (unexpectedWrite(request.method(), url.pathname))
      into.push(`${request.method()} ${url.pathname}`)
  })
}

/**
 * Seeds a `scoring-field` world for this scenario, opens the stack's web
 * build at `size` (a touch phone's when `touch`), signs its scorer in and
 * opens the game's scoring screen.
 */
export async function openFieldGame(
  ctx: HarnessContext,
  size = { width: 1200, height: 900 },
  touch = false,
  watch: WatchOptions = {}
): Promise<FieldGame> {
  const world = await ctx.fixture('scoring-field')
  // Sign-ins are rate limited, and a sweep signs many scorers in at once.
  await ctx.stack.control?.rateLimits({
    clear: ['password', 'passwordParameters']
  })
  const { session, page } = await openScoringBrowser(ctx, size, {
    observeNetwork: watch.observeNetwork,
    ...(touch ? { touch: size } : {})
  })
  page.setDefaultTimeout(15000)
  const scorer = webScorer(session, ctx.stack.origin, {
    page,
    observeNetwork: watch.observeNetwork,
    watchWrites: watch.watchWrites,
    watched: { ctx, world }
  })
  await scorer.go('/')
  await ctx.signIn('scorer', session.m)
  // Watched from the scoring screen on: the sign-in's own writes are the
  // password form's, not the scoring screen's.
  const unexpected = requestList<string>(watch, '`unexpected`')
  if (watch.observeNetwork === true) watchWrites(page, unexpected)
  const gameId = world.ids.game
  await scorer.go(`/games/${gameId}/score`)
  return {
    scorer,
    page,
    m: session.m,
    field: scorer.field(),
    gameId,
    unexpected
  }
}

/** Whether `css` shows within `timeout` ms. */
async function showsWithin(
  page: Pick<Page, 'waitForSelector'>,
  css: string,
  timeout: number
): Promise<boolean> {
  return await page.waitForSelector(css, { timeout }).then(
    () => true,
    () => false
  )
}

/**
 * Puts each named player on his base through the scoring menu's Overrides
 * sheet. A tap that lands while the screen redraws opens nothing, so the
 * menu and each base are tapped again until they open.
 */
export async function overrideBases(
  game: GameSteps,
  bases: Array<[Base, string]>
): Promise<void> {
  if (bases.length === 0) return
  const { scorer, page } = game
  for (let attempt = 1; attempt <= 4; attempt++) {
    await scorer.click('Open scoring menu')
    if (await showsWithin(page, '[aria-label="Overrides"]', 3000)) break
  }
  // Overrides waits for the screen to settle (a presentation playing, the
  // field still loading), which a busy machine stretches past 30 s.
  await page.waitForSelector(
    '[aria-label="Overrides"]:not([aria-disabled="true"])',
    { timeout: 90000 }
  )
  await scorer.click('Overrides')
  for (const [base, player] of bases) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await scorer.click(base)
      if (await showsWithin(page, `[aria-label^="Choose ${base} "]`, 3000))
        break
    }
    // Unnumbered players have no suffix; numbered ones end in #N.
    const label = `Choose ${base} ${player}`
    await scorer.press(
      `[aria-label="${label}"]:not([aria-disabled="true"]), [aria-label^="${label} #"]:not([aria-disabled="true"])`,
      label
    )
  }
  await scorer.click('Apply Override')
}

/** The field steps `chooseHit` takes, which a unit test stands in for. */
export interface HitSteps {
  aim: (field: FieldDriver) => Promise<void>
  place: (field: FieldDriver) => Promise<void>
  trajectory: (field: FieldDriver) => Promise<void>
}

const HIT_STEPS: HitSteps = {
  // A home run lands in the stands beyond center.
  aim: async field => {
    await aimLanding(field, 0.5, 0.18)
  },
  // Anything else is taken by the first player the field offers.
  place: async field => {
    await placeOffered(field)
  },
  trajectory: async field => {
    await setTrajectory(field)
  }
}

/**
 * Swings in play for `outcome`, places where the ball went, and accepts
 * the trajectory shown.
 */
export async function chooseHit(
  game: GameSteps,
  outcome: string,
  steps: HitSteps = HIT_STEPS
): Promise<void> {
  const { scorer, page, field } = game
  await scorer.click('Swing in Play')
  if (outcome === 'Batter Interference') await scorer.click('Batter Out')
  await scorer.click(outcome)
  await page.waitForSelector('canvas[data-field-ready="true"]')
  await page.waitForSelector(
    outcome === 'Home Run'
      ? '[aria-label^="Drag where the ball was hit"]'
      : '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  if (outcome === 'Home Run') await steps.aim(field)
  else await steps.place(field)
  await steps.trajectory(field)
}

/** Waits until the next pitch can be thrown: Ball is enabled. */
export async function waitReady(
  page: Pick<Page, 'waitForFunction'>
): Promise<void> {
  await page.waitForFunction(
    () => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return ball != null && ball.getAttribute('aria-disabled') !== 'true'
    },
    { timeout: 30000 }
  )
}

/** Presses the latest Undo the screen offers. */
export async function undo(game: Pick<GameSteps, 'scorer'>): Promise<void> {
  await game.scorer.press('[aria-label^="Undo "]', 'Undo')
}

/**
 * Ends the defensive play: Finish when the screen offers it, or nothing
 * when the out left no runner and the play ended by itself.
 */
export async function finishDefense(
  game: Pick<GameSteps, 'scorer' | 'page'>
): Promise<'finished' | 'ended'> {
  const shown = await game.page.waitForSelector(
    '[aria-label="Finish defensive play"]:not([aria-disabled="true"]), [aria-label^="Undo Out by"]',
    { visible: true }
  )
  const label = await shown?.evaluate(node => node.getAttribute('aria-label'))
  if (label !== 'Finish defensive play') return 'ended'
  await game.scorer.click('Finish defensive play')
  return 'finished'
}

/**
 * Holds until `ms` have passed, asking `check` every `stepMs`; fails as
 * soon as it answers false, naming `what`.
 */
export async function stays(
  check: () => Promise<boolean>,
  ms: number,
  what: string,
  stepMs = 250
): Promise<void> {
  const start = Date.now()
  for (;;) {
    if (!(await check()))
      throw new Error(
        `${what} went away after ${Date.now() - start} ms of ${ms}`
      )
    if (Date.now() - start >= ms) return
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

/** Whether `css` matches anything on the page now. */
export async function present(
  page: Pick<Page, '$'>,
  css: string
): Promise<boolean> {
  return (await page.$(css)) != null
}

/** A label's text as a Mason selector matches it: its regex characters escaped. */
export function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
