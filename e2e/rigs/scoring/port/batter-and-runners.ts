import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import type { HarnessContext } from '../../../core/spec'
import type { Page } from '../../../core/web'
import { clearSignInLimits } from '../../coach/coachApp'
import { atRest, type FieldDriver, groundPoint } from '../../fieldPointer'
import { requestList, type WatchOptions } from '../scoringPage'
import { openWebScorer, type WebScorer } from '../webScorer'

/**
 * The scoring screen's batter and runners on the web scorer, in the
 * runner's browser: a fresh `scoring-field` world (Owls at Hawks, the away
 * pitcher Jordan K. a switch hitter leading off, then Player 2 … 9), its
 * scorer signed in through the real password form, the game's scoring
 * screen open. Every press and drag is a Mason command; the page is
 * only read.
 */

export type Bats = 'switch' | 'left' | 'right'
export type Point = [number, number]

export interface FieldGame {
  scorer: WebScorer
  page: Page
  m: any
  world: FixtureManifest
  /** Writes to the API the scoring screen sent that are no save; needs `observeNetwork`. */
  unexpected: string[]
}

/** Whether a request the page sent is a write the scoring screen never makes. */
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

/** The selector of a control whose label is exactly `label`. */
export function labelled(label: string): string {
  return `[aria-label=${JSON.stringify(label)}]`
}

/** The selector of a control whose label holds `fragment`. */
export function labelHolding(fragment: string): string {
  return `[aria-label*=${JSON.stringify(fragment)}]`
}

/** The batter Jordan K. shown at the plate batting from `side`. */
export function jordanBats(side: 'left' | 'right'): string {
  return [
    labelHolding(`Batter Jordan K ${side} handed`),
    labelHolding(`Batter Jordan K. ${side} handed`)
  ].join(', ')
}

/**
 * Seeds a fresh `scoring-field` world with its leadoff batter batting
 * `bats`, signs its scorer in and opens the game's scoring screen in a
 * browser of `size`, once its pitch controls are ready.
 */
export async function openFieldGame(
  ctx: HarnessContext,
  {
    bats = 'switch',
    size = { width: 1200, height: 900 },
    observeNetwork,
    watchWrites
  }: {
    bats?: Bats
    size?: { width: number; height: number }
  } & WatchOptions = {}
): Promise<FieldGame> {
  const world = await ctx.fixture('scoring-field')
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('needs a stack whose database can be set up')
  await control.sql('update users set bats = $1 where id = $2', [
    bats,
    world.ids.awayUser1
  ])
  await clearSignInLimits(ctx)
  const scorer = await openWebScorer(ctx, 'scorer', size, {
    observeNetwork,
    watchWrites,
    world
  })
  const unexpected = requestList<string>({ observeNetwork }, '`unexpected`')
  if (observeNetwork === true)
    scorer.page.on('request', request => {
      const url = new URL(request.url())
      if (unexpectedWrite(request.method(), url.pathname))
        unexpected.push(`${request.method()} ${url.pathname}`)
    })
  await scorer.go(`/games/${world.ids.game}/score`)
  await shown(scorer.page, 'canvas[data-field-ready="true"]', 60000)
  await waitReady(scorer.page)
  return { scorer, page: scorer.page, m: scorer.m, world, unexpected }
}

/** Waits until `css` is on the page, or fails naming it. */
export async function shown(
  page: Pick<Page, 'waitForSelector'>,
  css: string,
  timeout = 15000
): Promise<void> {
  try {
    await page.waitForSelector(css, { timeout })
  } catch (error) {
    throw new Error(
      `${css} was not shown within ${timeout} ms: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** Whether anything matching `css` is on the page now. */
export async function present(
  page: Pick<Page, '$'>,
  css: string
): Promise<boolean> {
  return (await page.$(css)) != null
}

/** Waits until the pitch controls take a press again: Ball is enabled. */
export async function waitReady(
  page: Pick<Page, 'waitForFunction'>,
  timeout = 30000
): Promise<void> {
  await page.waitForFunction(
    () => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return ball != null && ball.getAttribute('aria-disabled') !== 'true'
    },
    { timeout }
  )
}

/**
 * Opens the scoring menu's Overrides and puts each named player on his
 * base, then applies them. A tap that lands as the screen redraws opens
 * nothing, so the menu and each base are pressed again until they open.
 */
export async function overrideBases(
  game: Pick<FieldGame, 'scorer' | 'page'>,
  bases: Array<['First base' | 'Second base' | 'Third base', string]>
): Promise<void> {
  const { scorer, page } = game
  const opens = async (css: string, timeout: number): Promise<boolean> =>
    await page.waitForSelector(css, { timeout }).then(
      () => true,
      () => false
    )
  for (let attempt = 1; ; attempt++) {
    await scorer.click('Open scoring menu')
    if ((await opens(labelled('Overrides'), 3000)) || attempt === 4) break
  }
  // Overrides waits for the screen to settle (the field still loading).
  await shown(
    page,
    `${labelled('Overrides')}:not([aria-disabled="true"])`,
    90000
  )
  await scorer.click('Overrides')
  for (const [base, player] of bases) {
    for (let attempt = 1; ; attempt++) {
      await scorer.click(base)
      if (
        (await opens(
          `[aria-label^=${JSON.stringify(`Choose ${base} `)}]`,
          3000
        )) ||
        attempt === 3
      )
        break
    }
    const label = `Choose ${base} ${player}`
    // An unnumbered player has no suffix; a numbered one ends in #N.
    await scorer.press(
      `${labelled(label)}:not([aria-disabled="true"]), [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
      label
    )
  }
  await scorer.click('Apply Override')
}

/** Bases loaded with Player 6, 7 and 8 of the Owls. */
export const LOADED: Array<
  ['First base' | 'Second base' | 'Third base', string]
> = [
  ['First base', 'Player 6'],
  ['Second base', 'Player 7'],
  ['Third base', 'Player 8']
]

/**
 * Where a drag across the plate starts and ends for a batter batting
 * `bats`: from his own box, 4 ft beside the plate at the height of his
 * label, to 7 ft past it on the other side, as the field's camera draws it.
 */
export async function acrossPlate(
  field: FieldDriver,
  bats: 'left' | 'right'
): Promise<{ start: Point; end: Point }> {
  const sign = bats === 'right' ? -1 : 1
  return {
    start: await groundPoint(field, sign * 4, 0, 6),
    end: await groundPoint(field, -sign * 7, 0, 6)
  }
}

/** Drags from `from` to `to` on the field, then waits until it is at rest. */
export async function dragOnField(
  field: FieldDriver,
  from: Point,
  to: Point
): Promise<void> {
  await field.drag(from, to)
  await atRest(field)
}

/** The page's computed style of the label and subtitle of a choice. */
export interface ChoiceCopy {
  text: string | null
  subtitleSize: string
  align: string
}

/** What the first control labelled `label` reads, and how its last line is set. */
export async function choiceCopy(
  page: Pick<Page, '$eval'>,
  label: string
): Promise<ChoiceCopy> {
  return await page.$eval(labelled(label), button => ({
    text: button.textContent,
    subtitleSize: getComputedStyle(button.lastElementChild!).fontSize,
    align: getComputedStyle(button.lastElementChild!).textAlign
  }))
}

/** The background colour of the first child of the control labelled `label`. */
export async function fillOf(
  page: Pick<Page, '$eval'>,
  label: string
): Promise<string> {
  return await page.$eval(
    labelled(label),
    node => getComputedStyle(node.firstElementChild!).backgroundColor
  )
}

/** Saves a picture of the screen in the run's directory. */
export async function shot(
  ctx: Pick<HarnessContext, 'artifact'>,
  m: { takeScreenshot: (options: { path: string }) => Promise<unknown> },
  name: string
): Promise<void> {
  await m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
}

/** Runs `work` on a fresh field game, and closes its browser after. */
export async function withFieldGame(
  ctx: HarnessContext,
  options: Parameters<typeof openFieldGame>[1],
  work: (game: FieldGame) => Promise<void>,
  open: typeof openFieldGame = openFieldGame
): Promise<void> {
  const game = await open(ctx, options)
  let failed = false
  try {
    await work(game)
    await game.scorer.finished()
  } catch (error) {
    failed = true
    throw error
  } finally {
    // A failed scenario's browser stays up for the harness's screenshot.
    if (!failed) await game.scorer.session.close().catch(() => undefined)
  }
}
