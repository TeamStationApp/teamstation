import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../coach/coachApp'
import {
  aimLanding,
  type FieldDriver,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import { scriptLiteral } from '../../pageScript'
import { requestList, type WatchOptions } from '../scoringPage'
import { openWebScorer, type WebScorer } from '../webScorer'

/**
 * Plays on the 3D scoring field of the web scorer, as a scorer makes them:
 * the `scoring-field` world (Owls at Hawks, nine a side, Jordan K. leading
 * off for the Owls), seeded for the scenario alone and opened on its game's
 * scoring screen, signed in as its scorer through the real password form.
 * Every press, drag, key and style change is a Mason command; the page
 * is only read.
 */

/** The Undo button, whatever it is about to take back. */
export const UNDO = '[aria-label^="Undo "]'
/** The undo history the Undo button opens when held. */
export const HISTORY = '[data-testid="scoring-tag-history"]'
/** The field once it has drawn. */
export const FIELD_READY = 'canvas[data-field-ready="true"]'

/** The selector of anything whose label holds `text`. */
export function labelHas(text: string): string {
  return `[aria-label*=${JSON.stringify(text)}]`
}

/** The selector of anything whose label starts with `text`. */
export function labelStarts(text: string): string {
  return `[aria-label^=${JSON.stringify(text)}]`
}

/** The selector of anything labelled `text` exactly. */
export function labelIs(text: string): string {
  return `[aria-label=${JSON.stringify(text)}]`
}

/** The count as the scoreboard's label words it. */
export function countOf(balls: number, strikes: number, outs: number): string {
  return `${balls} balls ${strikes} strikes ${outs} outs`
}

/**
 * Whether an API request is a write the scorer never asked for: anything
 * but a posted play, a side swap, a roster or guest player, or analytics.
 */
export function strayWrite(method: string, path: string): boolean {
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

/** A page script that adds a style sheet, sent through Mason. */
export function styleScript(css: string): string {
  return `(() => { const style = document.createElement('style'); style.textContent = ${scriptLiteral(css)}; document.head.appendChild(style); return 'styled' })()`
}

export type Base = 'First base' | 'Second base' | 'Third base'

export interface FieldPlaysOptions extends WatchOptions {
  /** The browser's window; 1200 × 900 unless given. */
  size?: { width: number; height: number }
  /** How Jordan K., the first batter, bats; the world's switch otherwise. */
  bats?: 'right' | 'left'
}

export interface FieldPlays {
  ctx: HarnessContext
  scorer: WebScorer
  m: any
  page: WebScorer['page']
  field: FieldDriver
  /** Writes the scorer never asked for, as `METHOD /path`; needs `observeNetwork`. */
  stray: string[]
  /** Presses the enabled control labelled `label`. */
  click: (label: string) => Promise<void>
  /** Waits until `css` is in the page. */
  shown: (css: string, timeout?: number) => Promise<void>
  /** Waits until `css` is gone from the page, or hidden. */
  gone: (css: string, timeout?: number) => Promise<void>
  /** Whether `css` is in the page now. */
  has: (css: string) => Promise<boolean>
  /** The labels of every match of `css`, in page order. */
  labels: (css: string) => Promise<string[]>
  /** Waits until Ball takes a press again: the last play has settled. */
  ready: () => Promise<void>
  /** Holds Undo down long enough to open its history, and waits for it. */
  holdUndo: () => Promise<void>
  /** Adds a style sheet to the page, through Mason. */
  style: (css: string) => Promise<void>
  /** Chooses a hit's outcome and places it, as the scorer does by default. */
  chooseHit: (outcome: string) => Promise<void>
  /** Puts players on bases through the scoring menu's Overrides. */
  overrideBases: (bases: Array<[Base, string]>) => Promise<void>
  /** A checkpoint on this browser whose read-back is `check`. */
  verify: (id: string, check: () => Promise<void> | void) => Promise<void>
}

/** Asks `check` until it answers true, or fails naming `what`. */
export async function until(
  check: () => Promise<boolean>,
  what: string,
  timeout = 15000,
  stepMs = 100
): Promise<void> {
  const end = Date.now() + timeout
  for (;;) {
    if (await check()) return
    if (Date.now() >= end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
}

/**
 * Plays made on a scorer already open on the game's scoring screen; `stray`
 * is kept only with `observeNetwork`, on a scorer opened with it.
 */
export function fieldPlays(
  ctx: HarnessContext,
  scorer: WebScorer,
  asked: WatchOptions = {}
): FieldPlays {
  const { m, page } = scorer
  const stray = requestList<string>(asked, '`stray`')
  if (asked.observeNetwork === true)
    page.on('request', request => {
      const url = new URL(request.url())
      if (strayWrite(request.method(), url.pathname))
        stray.push(`${request.method()} ${url.pathname}`)
    })
  const field = scorer.field()
  const shown = async (css: string, timeout = 30000): Promise<void> => {
    await page.waitForSelector(css, { timeout })
  }
  const gone = async (css: string, timeout = 30000): Promise<void> => {
    await page.waitForSelector(css, { hidden: true, timeout })
  }
  const has = async (css: string): Promise<boolean> =>
    (await page.$(css)) != null
  /** Taps `label` until `css` shows, for a tap a redraw swallows. */
  const tapUntil = async (
    label: string,
    css: string,
    attempts: number
  ): Promise<void> => {
    for (let attempt = 1; ; attempt++) {
      await scorer.click(label)
      const opened = await shown(css, 3000).then(
        () => true,
        () => false
      )
      if (opened || attempt === attempts) return
    }
  }
  const plays: FieldPlays = {
    ctx,
    scorer,
    m,
    page,
    field,
    stray,
    click: async label => {
      await scorer.click(label)
    },
    shown,
    gone,
    has,
    labels: async css =>
      await page.$$eval(css, nodes =>
        nodes.map(node => String(node.getAttribute('aria-label')))
      ),
    ready: async () => {
      await page.waitForFunction(
        () => {
          const ball = document.querySelector('[aria-label="Ball"]')
          return ball != null && ball.getAttribute('aria-disabled') !== 'true'
        },
        { timeout: 30000 }
      )
    },
    holdUndo: async () => {
      await shown(UNDO)
      await m.longPressOn({ css: UNDO, duration: 1100 })
      await shown(HISTORY)
    },
    style: async css => {
      await m.evalBrowserScript({ script: styleScript(css), output: 'styled' })
    },
    chooseHit: async outcome => {
      await scorer.click('Swing in Play')
      if (outcome === 'Batter Interference') await scorer.click('Batter Out')
      await scorer.click(outcome)
      await shown(FIELD_READY)
      await shown(
        outcome === 'Home Run'
          ? labelStarts('Drag where the ball was hit')
          : labelStarts('Tap or drag a player to where the ball was fielded')
      )
      // A home run lands in the stands beyond center; anything else is
      // taken by the first player the field offers, where he stands.
      if (outcome === 'Home Run') await aimLanding(field, 0.5, 0.18)
      else await placeOffered(field)
      await setTrajectory(field)
    },
    overrideBases: async bases => {
      // A tap that lands while the screen redraws opens no menu.
      await tapUntil('Open scoring menu', labelIs('Overrides'), 4)
      // Overrides waits for the field to settle, which a busy machine
      // stretches past 30 s.
      await shown('[aria-label="Overrides"]:not([aria-disabled="true"])', 90000)
      await scorer.click('Overrides')
      for (const [base, player] of bases) {
        await tapUntil(base, labelStarts(`Choose ${base} `), 3)
        const label = `Choose ${base} ${player}`
        // A numbered player's choice ends in his number.
        await scorer.press(
          `${labelIs(label)}:not([aria-disabled="true"]), [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
          label
        )
      }
      await scorer.click('Apply Override')
    },
    verify: async (id, check) => {
      await ctx.checkpoint(
        id,
        {
          readBack: async () => {
            await check()
          }
        },
        m
      )
    }
  }
  return plays
}

/**
 * A fresh `scoring-field` world's game on the scoring screen, in this
 * machine's browser at `size`, signed in as the world's scorer.
 */
export async function openFieldPlays(
  ctx: HarnessContext,
  options: FieldPlaysOptions = {}
): Promise<FieldPlays> {
  const world = await ctx.fixture('scoring-field')
  if (options.bats != null) {
    const control = ctx.stack.control
    if (control == null)
      throw new BlockedError('needs a stack whose database can be set up')
    await control.sql('update users set bats = $1 where id = $2', [
      options.bats,
      world.ids.awayUser1
    ])
  }
  // Every scenario signs a fresh scorer in: sign-ins are rate limited.
  await clearSignInLimits(ctx)
  const scorer = await openWebScorer(
    ctx,
    'scorer',
    options.size ?? { width: 1200, height: 900 },
    {
      observeNetwork: options.observeNetwork,
      watchWrites: options.watchWrites,
      world
    }
  )
  const plays = fieldPlays(ctx, scorer, options)
  await scorer.go(`/games/${world.ids.game}/score`)
  await plays.shown(FIELD_READY, 60000)
  await plays.ready()
  return plays
}

/** Runs `body` on a fresh game's field, closing the browser after a pass. */
export async function withFieldPlays(
  ctx: HarnessContext,
  options: FieldPlaysOptions,
  body: (plays: FieldPlays) => Promise<void>
): Promise<void> {
  const plays = await openFieldPlays(ctx, options)
  await body(plays)
  await plays.scorer.finished()
  // A failed scenario's browser stays up for the harness's evidence.
  await plays.scorer.session.close()
}
