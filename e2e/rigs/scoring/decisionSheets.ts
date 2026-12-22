import {
  dropRunner,
  placeOffered,
  setTrajectory,
  tapFielder
} from '../fieldPointer'
import { pause } from '../platform/scoringRunner'
import {
  basesOf,
  chooseHit,
  gone,
  labelled,
  labelStarts,
  overrideBases,
  type Scoring,
  shown,
  tap
} from './port/home-runs-a'

/**
 * Every decision sheet of the scoring screen, opened as a scorer opens it on
 * a fresh `scoring-field` world, and left by its Cancel: what the decision
 * sheets' scenarios look at each one through.
 */

/** A decision sheet, by the picture it is kept as. */
export type DecisionSheet =
  | 'tiebreaker'
  | 'tiebreaker-runner'
  | 'runner-reasons'
  | 'runner-out'
  | 'passed-ball'
  | 'error-credit'
  | 'who-put-out'

/** A phone's window, which the sheets' pictures are taken in. */
export const PHONE = { width: 390, height: 844 }

const READY = `${labelled('Ball')}:not([aria-disabled="true"])`

/** The sheet's box and opacity, and every option's box. */
const PLACES = `JSON.stringify([...document.querySelectorAll('[data-testid="Scoring sheet"], [data-testid="Scoring sheet"] [role="button"]')].map(node => {
  const { x, y, width, height } = node.getBoundingClientRect()
  let opacity = 1
  for (let over = node; over != null; over = over.parentElement) opacity *= Number(getComputedStyle(over).opacity)
  return [x, y, width, height, opacity]
}))`

/**
 * Waits until the sheet up has stopped moving. The field behind it never
 * holds still, so the page as a whole is no measure of it.
 */
export async function sheetStill(s: Pick<Scoring, 'page'>): Promise<void> {
  const end = Date.now() + 10000
  let last = ''
  for (let same = 0; same < 4;) {
    if (Date.now() > end) throw new Error('The sheet did not come to rest')
    const now = (await s.page.evaluate(PLACES)) as string
    same = now !== '[]' && now === last ? same + 1 : 0
    last = now
    await pause(80)
  }
}

/** Presses Cancel on the sheet up, and waits until `option` has gone. */
export async function cancelSheet(s: Scoring, option: string): Promise<void> {
  await tap(s, 'Cancel')
  await gone(s, option)
}

/** Drags the runner on first to second and drops him on `decision`. */
export async function openReasons(
  s: Scoring,
  decision: 'Safe' | 'Out'
): Promise<string> {
  await shown(s, READY, 30000)
  await dropRunner(s.field, 1, decision)
  const option = labelled(decision === 'Safe' ? 'Steal' : 'Caught Stealing')
  await shown(s, option)
  return option
}

/** The tiebreaker's setup, from the More menu. */
export async function openTiebreaker(s: Scoring): Promise<string> {
  await shown(s, READY, 30000)
  await tap(s, 'More')
  await tap(s, 'Place a Runner (Tiebreaker)')
  const option = labelled('Place runner on base')
  await shown(s, option)
  return option
}

/** The error's credit, of a ball the pitcher fielded. */
export async function openErrorCredit(s: Scoring): Promise<string> {
  await shown(s, READY, 30000)
  await tap(s, 'Swing in Play')
  await tap(s, 'Error')
  await tapFielder(s.field, 'P')
  await setTrajectory(s.field)
  await tap(s, 'Finish defensive play')
  const option = labelStarts('Error by')
  await shown(s, option, 30000)
  return option
}

/** Who put the runner on first out, on a fielder's choice of two hands. */
export async function openWhoPutOut(s: Scoring): Promise<string> {
  await shown(s, READY, 30000)
  await chooseHit(s, "Fielder's Choice")
  const finish = `${labelled('Finish defensive play')}:not([aria-disabled="true"])`
  await shown(s, labelStarts('Tap or drag each defender'), 30000)
  await placeOffered(s.field, 1)
  await shown(s, finish)
  await tap(s, 'Finish defensive play')
  await shown(s, labelStarts('Mark each runner Safe or Out'), 30000)
  await tap(s, 'Out Player 6')
  const option = labelStarts('Putout by')
  await shown(s, option)
  return option
}

/**
 * Opens each decision sheet in turn with a runner on first after a ball,
 * calls `visit` with it up, and cancels it. Who put a runner out comes last:
 * it needs a play of its own.
 */
export async function eachDecisionSheet(
  s: Scoring,
  visit: (sheet: DecisionSheet) => Promise<void>
): Promise<void> {
  await overrideBases(s, basesOf(1))
  // The tiebreaker is set up before the first pitch.
  const setup = await openTiebreaker(s)
  await visit('tiebreaker')
  await tap(s, 'Place runner on base')
  await tap(s, 'Place runner on 2B')
  const runner = labelStarts('Select runner')
  await shown(s, runner)
  await visit('tiebreaker-runner')
  await cancelSheet(s, runner)
  await tap(s, 'Cancel runner placement')
  await gone(s, setup)

  await shown(s, READY, 30000)
  await tap(s, 'Ball')
  const safe = await openReasons(s, 'Safe')
  await visit('runner-reasons')
  await tap(s, 'Passed Ball')
  await shown(s, labelled('YES'))
  await visit('passed-ball')
  await cancelSheet(s, labelled('YES'))
  await gone(s, safe)

  const out = await openReasons(s, 'Out')
  await visit('runner-out')
  await cancelSheet(s, out)

  const credit = await openErrorCredit(s)
  await visit('error-credit')
  await cancelSheet(s, credit)
}

/** The sheet that asks who put a runner out, on its own play. */
export async function whoPutOut(
  s: Scoring,
  visit: (sheet: DecisionSheet) => Promise<void>
): Promise<void> {
  await overrideBases(s, basesOf(1))
  const putout = await openWhoPutOut(s)
  await visit('who-put-out')
  await cancelSheet(s, putout)
}
