import { writeFileSync } from 'node:fs'

import { BASES } from '../../../../src/app/field/fieldModel'
import type { FixtureManifest } from '../../../core/fixtures'
import type { HarnessContext } from '../../../core/spec'
import type { Page } from '../../../core/web'
import {
  dropOfferedRunner,
  type FieldDriver,
  groundPoint,
  placeOffered,
  setTrajectory
} from '../../fieldPointer'
import { THREE_STATE } from '../../fieldScene.cjs'
import { staying } from '../../staying'
import { type Book, bookReader } from '../scorerSheets'
import { enabled, openWebScorer, type WebScorer } from '../webScorer'

/**
 * Ground outs and Out at First on the web scoring screen, in a phone-sized
 * window of the runner's browser, on the `scoring-field` world: Owls at
 * Hawks, nine players a side (the Owls' Jordan K. then Player 2 … 9, the
 * Hawks' Player 1 … 9, playing P to RF in that order), one scorer who keeps
 * score for both. Every press, drag and navigation is a Mason command;
 * the page is only read: what it shows, where the field draws its bases and
 * runners, and what the stack's API kept.
 */

/** The window the scorer's phone gives the page. */
export const PHONE = { width: 402, height: 874 }

/** The world every scenario seeds for itself. */
export const WORLD = 'scoring-field'

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

type Point = [number, number]

/**
 * The page script that answers where each `[x, y, z]` point draws once the
 * field's camera has stopped moving: every point within a pixel of where it
 * stood, frame after frame, for `stillMs`. Read in one script, frame by
 * frame in the page: polled by Mason steps, the wait took longer than a
 * play's correction time. Fails naming the points if they never hold still.
 */
export function steadyPointsScript(
  points: Array<[number, number, number]>,
  stillMs = 600,
  timeoutMs = 6000
): string {
  return `(async () => {
  ${THREE_STATE}
  if (three == null) throw new Error('No field scene: install the scene probe')
  const read = () => ${JSON.stringify(points)}.map(([x, y, z]) => project(x, y, z))
  const start = performance.now()
  let anchor = read()
  let since = start
  for (;;) {
    await new Promise(requestAnimationFrame)
    const now = performance.now()
    const next = read()
    if (next.some((p, i) => Math.abs(p[0] - anchor[i][0]) >= 1 || Math.abs(p[1] - anchor[i][1]) >= 1)) {
      anchor = next
      since = now
    } else if (now - since >= ${stillMs}) return anchor
    if (now - start > ${timeoutMs})
      throw new Error('The field never held still: points ' + JSON.stringify(${JSON.stringify(points)}) + ' last drawn at ' + JSON.stringify(next))
  }
})()`
}

/** Where each point draws once the field holds still: see `steadyPointsScript`. */
async function steadyGroundPoints(
  field: FieldDriver,
  points: Array<[number, number, number]>
): Promise<Point[]> {
  return await field.evaluate<Point[]>(steadyPointsScript(points))
}

/** The field moves the rig makes, replaceable in a unit test. */
export const moves = {
  placeOffered,
  setTrajectory,
  dropOfferedRunner,
  groundPoint,
  steadyGroundPoints
}

/** One scenario's scoring screen, its world and what the server kept. */
export interface Ground {
  ctx: HarnessContext
  world: FixtureManifest
  scorer: WebScorer
  m: any
  page: Page
  field: FieldDriver
  /** The game's book as the stack's API keeps it. */
  book: () => Promise<Book>
}

/**
 * Seeds the world, signs the scorer in through the real password form in a
 * phone-sized window, and opens the game's scoring screen once its field
 * has drawn.
 */
export async function openGround(
  ctx: HarnessContext,
  open: typeof openWebScorer = openWebScorer,
  readBook: typeof bookReader = bookReader
): Promise<Ground> {
  const world = await ctx.fixture(WORLD)
  // Each scenario signs a fresh scorer in twice (the page, the read-back):
  // sign-ins are rate limited, so the stack's limits are cleared first.
  await ctx.stack.control?.rateLimits({
    clear: ['password', 'passwordParameters']
  })
  const scorer = await open(ctx, 'scorer', PHONE)
  await scorer.go(`/games/${world.ids.game}/score`)
  await shown(scorer.page, 'canvas[data-field-ready="true"]')
  const read = readBook(ctx, world.accounts.scorer)
  return {
    ctx,
    world,
    scorer,
    m: scorer.m,
    page: scorer.page,
    field: scorer.field(),
    book: async () => await read(world.ids.game)
  }
}

/** Waits until `css` matches something on the page. */
export async function shown(
  page: Pick<Page, 'waitForSelector'>,
  css: string,
  timeout = 30000
): Promise<void> {
  await page.waitForSelector(css, { timeout })
}

/** Waits until nothing on the page matches `css`. */
export async function gone(
  page: Pick<Page, 'waitForFunction'>,
  css: string,
  timeout = 30000
): Promise<void> {
  await page.waitForFunction(
    (selector: string) => document.querySelector(selector) == null,
    { timeout },
    css
  )
}

/** Whether something on the page matches `css` now. */
export async function present(
  page: Pick<Page, '$'>,
  css: string
): Promise<boolean> {
  return (await page.$(staying(css))) != null
}

/** The pad takes a pitch: its Ball is enabled. */
export async function waitReady(g: Ground): Promise<void> {
  // A page function: no optional chaining, which sucrase compiles to a
  // helper the page does not have.
  await g.page.waitForFunction(
    () => {
      const ball = document.querySelector('[aria-label="Ball"]')
      return ball != null && ball.getAttribute('aria-disabled') !== 'true'
    },
    { timeout: 30000 }
  )
}

/** Presses the control labelled `label`, or its Bottom twin. */
export async function tapEither(g: Ground, label: string): Promise<void> {
  await shown(g.page, `[aria-label="${label}"], [aria-label="Bottom ${label}"]`)
  await g.scorer.click(
    (await present(g.page, `[aria-label="${label}"]`))
      ? label
      : `Bottom ${label}`
  )
}

/** Two frames drawn, so the field has offered its next choices. */
export async function frames(g: Ground): Promise<void> {
  for (let n = 0; n < 2; n++)
    await g.page.evaluate(
      async () =>
        await new Promise(resolve => {
          requestAnimationFrame(resolve)
        })
    )
}

/** The player `presses` places along what the field offers takes the ball. */
export async function place(g: Ground, presses: number): Promise<void> {
  await frames(g)
  await moves.placeOffered(g.field, Math.max(0, presses - 1))
}

export type Base = 'First base' | 'Second base' | 'Third base'

/**
 * Puts each player on his base through the scoring menu's Overrides, as a
 * scorer does.
 */
export async function overrideBases(
  g: Ground,
  bases: Array<[Base, string]>
): Promise<void> {
  // A tap that lands as a hint or a re-read redraws the screen opens no
  // menu: tapped again until the menu shows Overrides.
  for (let attempt = 1; ; attempt++) {
    await g.scorer.click('Open scoring menu')
    const opened = await shown(g.page, '[aria-label="Overrides"]', 3000).then(
      () => true,
      () => false
    )
    if (opened || attempt === 4) break
  }
  // Overrides waits for the screen to settle (the field still loading),
  // which a busy machine stretches.
  await shown(g.page, enabled('Overrides'), 90000)
  await g.scorer.click('Overrides')
  for (const [base, player] of bases) {
    // A tap that lands as the sheet settles opens nothing: tapped again
    // until the base's choices show.
    for (let attempt = 1; ; attempt++) {
      await g.scorer.click(base)
      const opened = await shown(
        g.page,
        `[aria-label^="Choose ${base} "]`,
        3000
      ).then(
        () => true,
        () => false
      )
      if (opened || attempt === 3) break
    }
    const label = `Choose ${base} ${player}`
    // A numbered player's choice ends in his number: "… Player 7 #7".
    await g.scorer.press(
      `${enabled(label)}, [aria-label^=${JSON.stringify(`${label} #`)}]:not([aria-disabled="true"])`,
      label
    )
  }
  await g.scorer.click('Apply Override')
}

/** The ground ball to the shortstop, the fifth player the field offers. */
export async function groundOut(
  g: Ground,
  contact: 'Swing' | 'Bunt' = 'Swing'
): Promise<void> {
  await waitReady(g)
  await g.scorer.click(`${contact} in Play`)
  await g.scorer.click('Batter Out')
  await g.scorer.click('Ground Out')
  await shown(
    g.page,
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  await moves.placeOffered(g.field, 4)
  await moves.setTrajectory(g.field, contact === 'Swing' ? -10 : undefined)
  await shown(g.page, '[aria-label^="Tap or drag the next defender"]')
}

/** The shortstop holds the ball: the first baseman is third, and takes it. */
export async function batterOutAtFirst(g: Ground): Promise<void> {
  await place(g, 3)
  await tapEither(g, 'Finish defensive play')
}

/**
 * An Out at First fielded by the player `presses` steps along the list the
 * field offers: P, C, 1B, 2B, SS with the whole defense out.
 */
export async function outAtFirst(g: Ground, presses: number): Promise<void> {
  await waitReady(g)
  await g.scorer.click('Swing in Play')
  await g.scorer.click('Batter Out')
  await g.scorer.click('Out at First')
  await shown(
    g.page,
    '[aria-label^="Tap or drag a player to where the ball was fielded"]'
  )
  await place(g, presses)
  await moves.setTrajectory(g.field, -10)
}

/** Clears first base on the home defense, through the roster sheet. */
export async function clearFirstBase(g: Ground): Promise<void> {
  for (const label of [
    'Open scoring menu',
    'Set Team Rosters',
    'Home Team',
    'Defense',
    'Clear 1B',
    'Save Rosters'
  ])
    await g.scorer.click(label)
  await gone(g.page, '[aria-label="Save Rosters"]')
  await shown(g.page, '[aria-label="Assign 1B"]')
}

/** The play stays open for correction for a few seconds. */
export async function correcting(g: Ground): Promise<void> {
  await shown(g.page, '[aria-label="Time to edit play"]')
}

/** The scoreboard reads `outs` outs. */
export async function outsShown(g: Ground, outs: number): Promise<void> {
  await shown(
    g.page,
    `[aria-label*=" ${outs} outs"], [aria-label*=" ${outs} out"]`
  )
}

/** The scoreboard reads Owls `away`, Hawks 0. */
export async function scoreShown(g: Ground, away: number): Promise<void> {
  await shown(g.page, `[aria-label*="Owls ${away} · Hawks 0"]`)
}

/** The next batter, Player `n`, is up. */
export async function batterUp(g: Ground, n: number): Promise<void> {
  await shown(g.page, `[aria-label*="Batter Player ${n}"]`)
}

/** The field moves nobody: every runner has reached his base. */
export async function fieldStill(g: Ground): Promise<void> {
  await shown(g.page, '[aria-label="Baseball field"][data-moving=""]')
}

/** Whether a runner stands within six metres of base `base` (0 home … 3). */
export async function runnerNear(g: Ground, base: number): Promise<boolean> {
  const { x, z } = BASES[base]
  return await g.field.evaluate<boolean>(`(() => {
    ${THREE_STATE}
    if (three == null) return false
    let best = Infinity
    three.scene.traverse(o => {
      if (!o.name.startsWith('player-offense-')) return
      best = Math.min(best, (o.position.x - ${x}) ** 2 + (o.position.z - ${z}) ** 2)
    })
    return best < 36
  })()`)
}

/** Waits until a runner stands at base `base`. */
export async function waitRunnerNear(
  g: Ground,
  base: number,
  timeout = 6000
): Promise<void> {
  const end = Date.now() + timeout
  while (!(await runnerNear(g, base))) {
    if (Date.now() > end) throw new Error(`No runner reached base ${base}`)
    await pause(100)
  }
}

/** A runner stands at base `base`, and is still there `ms` later. */
export async function staysNear(
  g: Ground,
  base: number,
  ms = 300
): Promise<void> {
  const end = Date.now() + ms
  for (;;) {
    if (!(await runnerNear(g, base)))
      throw new Error(`No runner stays at base ${base}`)
    if (Date.now() >= end) return
    await pause(100)
  }
}

/** Nobody stands at base `base`. */
export async function nobodyNear(g: Ground, base: number): Promise<void> {
  if (await runnerNear(g, base))
    throw new Error(`A runner stands at base ${base}`)
}

/**
 * Whether a runner stands at base `base` within `ms`, read in one page
 * script frame by frame: a single Mason step, for a play whose correction
 * time has no room for polling.
 */
export async function runnerSettlesNear(
  g: Ground,
  base: number,
  ms = 1500
): Promise<boolean> {
  const { x, z } = BASES[base]
  return await g.field.evaluate<boolean>(`new Promise(done => {
    ${THREE_STATE}
    const end = performance.now() + ${ms}
    const look = () => {
      let best = Infinity
      if (three != null)
        three.scene.traverse(o => {
          if (!o.name.startsWith('player-offense-')) return
          best = Math.min(best, (o.position.x - ${x}) ** 2 + (o.position.z - ${z}) ** 2)
        })
      if (best < 36) done(true)
      else if (performance.now() > end) done(false)
      else requestAnimationFrame(look)
    }
    look()
  })`)
}

/**
 * Where base `base` draws at height `y`, once the field's camera has stopped
 * moving: two reads 150 ms apart that agree, four times running.
 */
export async function basePoint(
  g: Ground,
  base: number,
  y = 0,
  timeout = 6000
): Promise<Point> {
  const { x, z } = BASES[base]
  const end = Date.now() + timeout
  let last = await moves.groundPoint(g.field, x, z, y)
  for (let steady = 0; steady < 4;) {
    if (Date.now() > end) return last
    await pause(150)
    const next = await moves.groundPoint(g.field, x, z, y)
    steady =
      Math.abs(next[0] - last[0]) < 1 && Math.abs(next[1] - last[1]) < 1
        ? steady + 1
        : 0
    last = next
  }
  return last
}

/**
 * Presses the runner at base `from`, holds him, and lets him go over base
 * `to`: one Mason drag, from where both bases draw once the field holds still.
 */
export async function dragRunner(
  g: Ground,
  from: number,
  to: number
): Promise<void> {
  const [start, end] = await moves.steadyGroundPoints(g.field, [
    [BASES[from].x, 6, BASES[from].z],
    [BASES[to].x, 0, BASES[to].z]
  ])
  const at = ([x, y]: Point): string => `${Math.round(x)},${Math.round(y)}`
  await g.m.dragAndDrop({
    from: { point: at(start) },
    to: { point: at(end) },
    holdDuration: 400,
    duration: 100
  })
}

/** Holds the runner the field offers on his own base and puts him out. */
export async function holdRunnerOut(g: Ground): Promise<void> {
  await frames(g)
  await moves.dropOfferedRunner(g.field, 'Out')
}

/** A picture of the screen in the run directory, for the proving log. */
export async function picture(g: Ground, name: string): Promise<void> {
  await g.m.takeScreenshot({ path: g.ctx.artifact(`${name}.png`) })
}

/** The Batter Out rows the open menu lists, in order. */
export async function batterOutRows(g: Ground): Promise<string[]> {
  return await g.page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]'))
      .map(node => node.getAttribute('aria-label')!)
      .filter(label =>
        [
          'Throw Out',
          'Ground Out',
          'Out at First',
          'Ball Caught',
          'Batter Interference'
        ].includes(label)
      )
  )
}

/**
 * Ends the play: with nobody on it closes once its correction time is up.
 * Finish at-bat may show a moment after the out: pressed whenever it does,
 * until Player 2 is up.
 */
export async function nextBatter(g: Ground, timeout = 30000): Promise<void> {
  const end = Date.now() + timeout
  while (!(await present(g.page, '[aria-label*="Batter Player 2"]'))) {
    if (Date.now() > end)
      throw new Error('Player 2 never came up to bat after the out')
    if (await present(g.page, '[aria-label="Finish at-bat"]'))
      await g.scorer.click('Finish at-bat')
    await pause(250)
  }
}

/** A player's name in the world, by his gumbo id. */
export function nameOf(world: FixtureManifest, gumbo: number): string {
  for (let i = 1; i <= 9; i++) {
    if (world.ids[`home${i}`] === String(gumbo)) return `Player ${i}`
    if (world.ids[`away${i}`] === String(gumbo))
      return i === 1 ? 'Jordan K.' : `Player ${i}`
  }
  return String(gumbo)
}

interface SavedCredit {
  credit: string
  position: { abbreviation: string }
  player?: { id: number }
}
interface SavedPlay {
  about?: { atBatIndex: number }
  runners?: Array<{
    details: { runner: { id: number }; event?: string }
    movement: { isOut: boolean; outBase?: string | null }
    credits?: SavedCredit[]
  }>
}

/** The plays a book holds, its open at-bat last, each at-bat once. */
export function playsOf(book: Book): SavedPlay[] {
  const byIndex = new Map<number, SavedPlay>()
  for (const play of [...book.plays, book.currentPlay] as SavedPlay[]) {
    if (play?.about == null) continue
    byIndex.set(play.about.atBatIndex, play)
  }
  return [...byIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p)
}

/**
 * The fielding box score of `book`, a line per credit: putouts and assists
 * by position, and the player credited (nobody for a stand-in); and its
 * outs, for the proving log.
 */
export function boxLines(
  world: FixtureManifest,
  book: Book
): { credits: string[]; outs: string[] } {
  const plays = playsOf(book)
  const credits = plays.flatMap(play =>
    (play.runners ?? []).flatMap(runner =>
      (runner.credits ?? []).map(
        credit =>
          `${credit.credit === 'f_putout' ? 'PO' : credit.credit === 'f_assist' ? 'A' : credit.credit} ${credit.position.abbreviation} ${credit.player == null ? '(nobody)' : nameOf(world, credit.player.id)}`
      )
    )
  )
  const outs = plays.flatMap(play =>
    (play.runners ?? [])
      .filter(runner => runner.movement.isOut)
      .map(
        runner =>
          `${nameOf(world, runner.details.runner.id)} ${runner.details.event ?? ''}, out at ${runner.movement.outBase ?? ''}`
      )
  )
  return { credits, outs }
}

/**
 * The box score the server kept, once it holds an out, written to the run
 * directory as `box-<name>.txt`: its credit lines.
 */
export async function boxScore(
  g: Ground,
  name: string,
  timeout = 15000
): Promise<string[]> {
  const end = Date.now() + timeout
  for (;;) {
    const { credits, outs } = boxLines(g.world, await g.book())
    if (outs.length > 0 || Date.now() > end) {
      writeFileSync(
        g.ctx.artifact(`box-${name}.txt`),
        [...outs.map(out => `out: ${out}`), ...credits].join('\n') + '\n'
      )
      return credits
    }
    await pause(250)
  }
}
