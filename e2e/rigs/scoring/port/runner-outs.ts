import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import type { HarnessContext, WebSession } from '../../../core/spec'
import type { Page } from '../../../core/web'
import { clearSignInLimits } from '../../coach/coachApp'
import type { FieldDriver } from '../../fieldPointer'
import { scorerApi } from '../../platform/scoringRunner'
import {
  openScoringBrowser,
  requestList,
  type WatchOptions
} from '../scoringPage'
import { enabled, type WebScorer, webScorer } from '../webScorer'

/**
 * The scoring screen of a fresh `scoring-field` world (Owls at Hawks, nine
 * players a side named Player 1 … 9, the Owls' leadoff Jordan K.), in the
 * runner's own Chrome, signed in as the world's scorer through the real
 * password form. Every press, drag and hold is a Mason command; the page
 * is only read: where a control is, whether it shows, which writes it sent.
 */
export interface FieldScorer {
  ctx: HarnessContext
  world: FixtureManifest
  /** The world's game. */
  game: string
  session: WebSession
  m: any
  page: Page
  scorer: WebScorer
  /** The field, pressed and dragged through Mason. */
  field: FieldDriver
  /**
   * The API writes the page sent that are no save (`unexpectedWrite`);
   * needs `observeNetwork`.
   */
  unexpected: string[]
  /** The scorer's API client, signed in once and kept. */
  api: () => Promise<TeamStationClient>
}

export interface FieldScorerOptions extends WatchOptions {
  /** The browser's window. */
  size: { width: number; height: number }
  /** A phone's touch screen at that size: presses are touches. */
  touch?: boolean
  /** How the Owls' leadoff bats; the world has him switch-hit. */
  bats?: 'switch' | 'left' | 'right'
  /** Gives the teams the world's valid or broken pair of logos. */
  logos?: 'valid' | 'broken'
}

/** The time a screen gets to show what a step expects. */
export const STEP_MS = 30000

/** An API write the scoring screen never makes: a write that is no save. */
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

/** The logo paths the world kept for `pair`, or why the stack has none. */
export function logoPaths(
  world: FixtureManifest,
  pair: 'valid' | 'broken'
): { away: string; home: string } {
  const name = pair === 'valid' ? 'Valid' : 'Broken'
  const away = world.ids[`logo${name}Away`]
  const home = world.ids[`logo${name}Home`]
  if (world.ids.pictures !== 'stored' || away == null || home == null)
    throw new BlockedError(
      world.ids.picturesFailure == null
        ? "team logos are files on the stack's Space: the scoring-field world stores none to show or to break"
        : `team logos are files on the stack's Space, and the stack's Space refused the scoring-field world's logos: ${world.ids.picturesFailure}`
    )
  return { away, home }
}

/** The stack's database, for a world's setup the screens cannot make. */
async function setUp(
  ctx: HarnessContext,
  text: string,
  values: unknown[]
): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  await control.sql(text, values)
}

/**
 * Seeds a `scoring-field` world, gives it what `options` asks, and opens its
 * game's scoring screen signed in as the scorer, once the field has drawn.
 */
export async function openFieldScorer(
  ctx: HarnessContext,
  options: FieldScorerOptions
): Promise<FieldScorer> {
  const world = await ctx.fixture('scoring-field')
  const game = world.ids.game
  if (options.bats != null)
    await setUp(ctx, 'update users set bats = $1 where id = $2', [
      options.bats,
      world.ids.awayUser1
    ])
  if (options.logos != null) {
    const { away, home } = logoPaths(world, options.logos)
    await setUp(ctx, 'update teams set logo_path = $1 where id = $2', [
      away,
      world.ids.awayTeam
    ])
    await setUp(ctx, 'update teams set logo_path = $1 where id = $2', [
      home,
      world.ids.homeTeam
    ])
  }
  await clearSignInLimits(ctx)
  const { observeNetwork } = options
  const { session, page } = await openScoringBrowser(ctx, options.size, {
    observeNetwork,
    ...(options.touch === true ? { touch: options.size } : {})
  })
  const { m } = session
  page.setDefaultTimeout(STEP_MS)
  const unexpected = requestList<string>(options, '`unexpected`')
  // Counted from the scoring screen on: the sign-in form's own posts are
  // how the scorer got there, not the screen's writes.
  let scoring = false
  if (observeNetwork === true)
    page.on('request', request => {
      const url = new URL(request.url())
      if (scoring && unexpectedWrite(request.method(), url.pathname))
        unexpected.push(`${request.method()} ${url.pathname}`)
    })
  const scorer = webScorer(session, ctx.stack.origin, { page, observeNetwork })
  await scorer.go('/')
  await ctx.signIn('scorer', m)
  scoring = true
  await scorer.go(`/games/${game}/score`)
  await page.waitForSelector('canvas[data-field-ready="true"]', {
    timeout: 60000
  })
  let client: TeamStationClient | undefined
  return {
    ctx,
    world,
    game,
    session,
    m,
    page,
    scorer,
    field: scorer.field(),
    unexpected,
    api: async () => {
      client ??= await scorerApi(ctx, world)
      return client
    }
  }
}

/** Waits until `css` matches on the page. */
export async function visible(
  page: Pick<Page, 'waitForSelector'>,
  css: string,
  timeout = STEP_MS
): Promise<void> {
  await page.waitForSelector(css, { timeout })
}

/** Waits until nothing visible matches `css`. */
export async function hidden(
  page: Pick<Page, 'waitForSelector'>,
  css: string,
  timeout = STEP_MS
): Promise<void> {
  await page.waitForSelector(css, { hidden: true, timeout })
}

/** The selector of every element whose label holds `text`. */
export function labelHolding(text: string): string {
  return `[aria-label*=${JSON.stringify(text)}]`
}

/** The selector of the element labelled exactly `label`. */
export function labelled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]`
}

/**
 * Taps `open`, then again while `then` does not show within `ms`, up to
 * `tries` taps in all: a tap that lands while a hint or a re-read redraws
 * the screen opens nothing.
 */
export async function tapUntilShown(
  scorer: Pick<WebScorer, 'press' | 'page'>,
  open: string,
  then: string,
  tries: number,
  ms = 3000
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await scorer.press(open)
    const shown = await scorer.page.waitForSelector(then, { timeout: ms }).then(
      () => true,
      () => false
    )
    if (shown || attempt >= tries) return
  }
}

/**
 * Puts `player` on `base` for each pair, through the scoring menu's
 * Overrides sheet, and applies it.
 */
export async function overrideBases(
  scorer: Pick<WebScorer, 'press' | 'page'>,
  bases: Array<['First base' | 'Second base' | 'Third base', string]>
): Promise<void> {
  if (bases.length === 0) return
  await tapUntilShown(
    scorer,
    enabled('Open scoring menu'),
    labelled('Overrides'),
    4
  )
  // Overrides waits for the screen to settle (a presentation playing, the
  // field still loading), which a busy machine stretches past 30 s.
  await visible(scorer.page, enabled('Overrides'), 90000)
  await scorer.press(enabled('Overrides'), 'Overrides')
  for (const [base, player] of bases) {
    await tapUntilShown(
      scorer,
      enabled(base),
      `[aria-label^=${JSON.stringify(`Choose ${base} `)}]`,
      3
    )
    const label = `Choose ${base} ${player}`
    // Empty and unnumbered players have no suffix; numbered players end in #N.
    await scorer.press(
      `${enabled(label)}, [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
      label
    )
  }
  await scorer.press(enabled('Apply Override'), 'Apply Override')
}

/** Waits until the screen takes the next pitch: Ball is enabled again. */
export async function waitReady(
  page: Pick<Page, 'waitForSelector'>
): Promise<void> {
  await visible(page, enabled('Ball'))
}

/** A selector that must match on the page, or with `absent` must not. */
export interface Shown {
  css: string
  absent?: boolean
}

/**
 * A checkpoint's read-back that every item of `items` is on the page, or
 * with `absent` is not: Mason's own selectors on a browser name no CSS.
 */
export function showing(
  page: Pick<Page, '$'>,
  items: Shown[]
): () => Promise<void> {
  return async () => {
    for (const { css, absent } of items) {
      const found = await page.$(css)
      if (absent === true) expect(found, `${css} is not shown`).equals(null)
      else expect(found, `${css} is shown`).not.equals(null)
    }
  }
}
