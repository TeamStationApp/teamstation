import { statSync } from 'node:fs'

import { toolPath } from '../../core/tools'
import { makeRunTool, type RunTool } from '../../core/video'

/**
 * When the scoring board was up again, read off pictures taken one after
 * another at the end of a device's own run of steps. An iPhone takes seconds
 * to read its screen's tree while scoring is drawn, some far longer than
 * others, so a wait on the tree times the phone's reader and not the app.
 */

/** Whether `picture` shows the scoring board: its own pitch buttons' words. */
export function boardPictured(
  picture: string,
  run: RunTool = makeRunTool()
): boolean {
  const read = run(toolPath('tesseract'), [picture, 'stdout', '--psm', '11'])
  if (read.status !== 0)
    throw new Error(`tesseract could not read the screen: ${read.stderr}`)
  return /\b(BUNT|CALLED|SWING)\b/.test(read.stdout)
}

/**
 * When the run that took `pictures` had answered, at the latest, ms since
 * 1970: Mason's client saves them one by one after the answer, so the first
 * one saved was not yet there before it.
 */
export function answeredBy(pictures: string[]): number {
  return Math.min(...pictures.map(picture => statSync(picture).mtimeMs))
}

/**
 * How long after the run was asked for the first picture with the board was
 * taken, at most: the run's `elapsedMs` less the steps after that picture.
 * `pictures` gives each picture's place among the run's `count` steps, in
 * order, and whether the board is on it. Undefined when none shows it. A run
 * that did not answer a time for every step is taken at its whole length.
 */
export function boardUpBy(
  elapsedMs: number,
  count: number,
  steps: Array<{ durationMs: number }> | undefined,
  pictures: Array<{ step: number; board: boolean }>
): number | undefined {
  const first = pictures.find(picture => picture.board)
  if (first == null) return undefined
  if (steps?.length !== count) return elapsedMs
  return steps
    .slice(first.step + 1)
    .reduce((left, step) => left - step.durationMs, elapsedMs)
}

/**
 * Whether the board was surely not up `deadlineMs` after the run's first
 * step, the tap that sends the request: a picture before the first with the
 * board has the steps between the two alone taking that long. The tap's own
 * time is left out, as the request goes out somewhere within it. The time in no step is the harness's own and is never
 * laid to the app: where only `boardUpBy` is past the deadline, the pictures
 * settle nothing.
 */
export function boardMissed(
  deadlineMs: number,
  steps: Array<{ durationMs: number }> | undefined,
  pictures: Array<{ step: number; board: boolean }>
): boolean {
  const first = pictures.findIndex(picture => picture.board)
  const without = first < 0 ? pictures : pictures.slice(0, first)
  const last = without.at(-1)
  if (last == null || steps == null || steps.length < last.step) return false
  return (
    steps.slice(1, last.step).reduce((sum, step) => sum + step.durationMs, 0) >=
    deadlineMs
  )
}
