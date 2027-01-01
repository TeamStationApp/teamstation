import { expect } from 'chai'
import { PNG } from 'pngjs'

import { runnerTargets } from '../../../../src/app/scoring/runnerDrag'
import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { GameState } from '../../../../src/common/scoring/state'
import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import { screenshotText } from '../../../core/video'
import { atRest, runnerAt, setTrajectory } from '../../../rigs/fieldPointer'
import { menuSettled } from '../../../rigs/scoring/menuMotion'
import { nativeRunnerGeometry } from '../../../rigs/scoring/runnerFieldGeometry'
import { windowOf } from '../../../rigs/scoring/scorerSheets'
import { fieldDriver } from '../../../rigs/scoring/scoringPage'
import { tapPoint } from '../../../rigs/tapPoint'
import type { ScoringField } from './runnerField'
import { plateOf } from './runnerObservations'

/**
 * Swing in Play's menu offers Double Play while fewer than two are out and a
 * runner is on: a row after Error, with Batter Out's red OUT badge, whose
 * submenu opens to its left, with six ground-ball double plays when a runner
 * is on 1st, 5-4 too with 1st and 2nd occupied, 1-2-3 too with the bases
 * loaded, and Caught out ("Did not tag") with a runner on any base. Choosing
 * a ground double play starts the ball in play with its fielder assumed where
 * he stands and the trajectory to drag. Once it is dragged, the relay plays
 * itself out: the throw to 2nd forces the runner from 1st, the throw to 1st
 * retires the batter, with the credits a hand-scored relay records, and any
 * runner the ground ball moved answers Safe, Out or Back before the play can
 * close. Caught out doubles
 * off the runner who did not tag: one on 1st or 3rd by the catcher's throw to
 * that base (or the baseman's own tag), one on 2nd by whoever the scorer says
 * took the throw (or the catcher's tag), and with several runners on by the
 * defender the scorer drags onto the occupied base he tagged.
 */

interface Point {
  x: number
  y: number
}

/** The ground double plays offered with a runner on 1st alone. */
export const GROUND = ['6-4-3', '4-6-3', '5-4-3', '3-6-3', '1-6-3', '1-4-3']
const ROWS = /^(6-4-3|4-6-3|5-4-3|3-6-3|1-6-3|1-4-3|1-2-3|5-4|Caught out)$/
const CALLED: ScoringAction = { type: 'pitch', call: 'C' }
export const STRIKEOUT: ScoringAction[] = [CALLED, CALLED, CALLED]

/** The steal of 2nd by the runner on 1st, through the API: the seed. */
export function stealSecond(game: GameState): ScoringAction[] {
  return [
    {
      type: 'runnerMovement',
      runner: game.liveData.linescore.offense.first!.id,
      to: '2B',
      reason: 'Steal'
    }
  ]
}

/** Whether Caught out reads "Did not tag" under its label. */
export async function subtextShown(
  field: ScoringField,
  capture: string
): Promise<boolean> {
  if (!field.web) {
    if (await field.showing(/Did not tag/)) return true
    const [{ lines }] = screenshotText([capture])
    return /Did not tag/i.test(lines.join(' '))
  }
  return (await field.page!.evaluate(
    `(() => { const n = document.querySelector('[aria-label="Caught out"]'); return n != null && n.textContent.includes('Did not tag') })()`
  )) as boolean
}

/**
 * On the web, waits until the row labelled `label` stands, its menu grown
 * in; an app's menu is read where it is drawn.
 */
export async function menuStands(
  field: ScoringField,
  label: string
): Promise<void> {
  if (field.web)
    await menuSettled(field.app.web!.page, `[aria-label="${label}"]`)
}

/** Opens Swing in Play's menu and, when it is there, its Double Play submenu. */
export async function openDoublePlays(field: ScoringField): Promise<boolean> {
  await field.tap('Swing in Play')
  await field.shown('Single')
  await menuStands(field, 'Single')

  if (!(await field.showing('Double Play'))) return false
  await field.tap('Double Play')
  await field.shown('Caught out')
  await menuStands(field, 'Caught out')

  return true
}

export async function dismissMore(field: ScoringField): Promise<void> {
  await field.tap('Dismiss More')
  await field.shown('Ball')
}

/**
 * Closes Swing in Play's menu. On a phone the backdrop is tapped high on the
 * screen, above the menu and its submenu: its centre can fall on a panel.
 */
export async function dismissOutcomes(field: ScoringField): Promise<void> {
  if (field.web) {
    // Low on the backdrop: a tall submenu covers its centre.
    const at = (await field.page!.evaluate(`(() => {
      const r = document.querySelector('[aria-label="Dismiss outcomes"]').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height * 0.9 }
    })()`)) as Point
    await field.m.tapOnPoint(tapPoint(at))
  } else {
    const backdrop = await field.app.find('Dismiss outcomes')
    const b = backdrop?.bounds
    if (b == null) throw new Error('Dismiss outcomes is not on screen')
    await field.app.point(b.x + b.width / 2, b.y + b.height * 0.25)
  }
  await field.shown('Ball')
}

/** The Double Play submenu's rows on screen, in screen order. */
export async function rowsShown(field: ScoringField): Promise<string[]> {
  const rows = await field.labels(ROWS)
  expect(rows, 'Double Play submenu for occupied bases').to.include(
    'Caught out'
  )
  return rows
}

export const point = (at: Point): string =>
  `${Math.round(at.x)},${Math.round(at.y)}`

interface StoredPlay {
  result: { eventType: string }
  matchup: { batter: { id: number } }
  runners: Array<{
    movement: {
      start: string | null
      end: string | null
      outNumber?: number | null
      isOut: boolean
    }
    details: { movementReason?: string | null; runner: { id: number } }
    credits: Array<{
      credit: string
      player?: { id: number }
      position?: { abbreviation?: string }
    }>
  }>
}

/** The stored game, read as the scorekeeper, signed in once per scenario. */
export async function storedPlays(
  field: ScoringField
): Promise<{ plays: StoredPlay[]; currentPlay: StoredPlay | null }> {
  return await field.readBook()
}

/**
 * A stored play as a scorer would compare two: its result, and each runner
 * by the base he left, where he ended, which out he was, why, and who was
 * credited by position. Ids, times and sequence numbers are left out.
 */
export function normalized(play: StoredPlay): unknown {
  return {
    eventType: play.result.eventType,
    runners: play.runners.map(runner => ({
      start: runner.movement.start,
      end: runner.movement.end,
      outNumber: runner.movement.outNumber ?? null,
      isOut: runner.movement.isOut,
      reason: runner.details.movementReason ?? null,
      credits: runner.credits.map(
        credit => `${credit.credit} ${credit.position?.abbreviation ?? '?'}`
      )
    }))
  }
}

/** The scoreboard exposes a summary on web and draws two red out lamps on iOS. */
export async function outsShown(field: ScoringField): Promise<number | null> {
  if (!field.web) {
    const nodes = await field.app.nodes()
    const window = windowOf(nodes)
    if (window == null) return null
    const { outLamps } = nativeRunnerGeometry(nodes, 'ios')
    const shot = PNG.sync.read(Buffer.from(await field.m.screenshot()))
    let count = 0
    for (const lamp of outLamps) {
      const x = Math.round(((lamp.x - window.x) * shot.width) / window.width)
      const y = Math.round(((lamp.y - window.y) * shot.height) / window.height)
      const i = (y * shot.width + x) * 4
      const [red, green, blue] = shot.data.subarray(i, i + 3)
      // Both states are red. Reject an occluded lamp or a moved scoreboard.
      if (!(red > 1.5 * green && red > 1.5 * blue)) return null
      if (red > 120) count++
    }
    return count
  }
  const found = (await field.labels(/ \d+ outs /)).map(label =>
    Number(/ (\d+) outs /.exec(label)![1])
  )
  return found[0] ?? null
}

export async function waitForOuts(
  field: ScoringField,
  count: number
): Promise<void> {
  await eventually(async () => {
    expect(await outsShown(field), 'outs on the scoreboard').to.equal(count)
  }, 60000)
}

/** Whether a runner is drawn on base `n` (web only: its R`n` nameplate). */
export async function runnerDrawn(
  field: ScoringField,
  n: number
): Promise<boolean> {
  return (await plateOf(field, `R${n}`)) != null
}

/** The trajectory as the scorer drags it, to `angle`, and accepted. */
export async function dragTrajectory(
  field: ScoringField,
  angle = 55
): Promise<void> {
  await field.shown(/^Drag up and down for ball trajectory/)

  if (field.web) {
    await setTrajectory(
      {
        ...fieldDriver(field.m),
        drag: async (from, to) => {
          await field.m.dragPath({
            points: [from, to].map(
              ([x, y]) => `${Math.round(x)},${Math.round(y)}`
            ),
            holdDuration: 100,
            duration: 600
          })
        }
      },
      angle
    )
    return
  }
  const [summary] = await field.labels(/-?\d+°/)
  const shown = Number(/(-?\d+)°/.exec(summary ?? '45°')![1])
  const rect = (await field.field()).rect
  const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  await field.m.dragPath({
    points: [
      point(centre),
      point({ x: centre.x, y: centre.y - (angle - shown) * 2 })
    ],
    holdDuration: 100,
    duration: 600
  })
}

/** Swing in Play, Double Play, then `kind`. */
export async function chooseDoublePlay(
  field: ScoringField,
  kind: string
): Promise<void> {
  expect(await openDoublePlays(field), 'Double Play').equals(true)
  await field.tap(kind)
}

/** Taps whoever plays `position` where he stands. */
export async function tapFielder(
  field: ScoringField,
  position: string
): Promise<void> {
  const at = (await field.field()).fielder(position, 5)
  await field.m.tapOnPoint(tapPoint(at))
}

/** Holds the runner standing on `base` and lets go on the Out beside him. */
export async function holdRunnerOut(
  field: ScoringField,
  base: number
): Promise<void> {
  const driver = field.web ? fieldDriver(field.m) : null
  if (driver != null) await atRest(driver)
  const shape = await field.field()
  const runner = driver == null ? null : await runnerAt(driver, base)
  const at =
    runner == null ? shape.base(base, 3) : { x: runner[0], y: runner[1] }
  const rect = shape.rect
  const anchor = shape.base(base, 9)
  const out = runnerTargets(
    { x: anchor.x - rect.x, y: anchor.y - rect.y },
    rect.width,
    rect.height,
    base
  ).out
  await field.m.dragPath({
    points: [
      point(at),
      point({ x: at.x + 1, y: at.y }),
      point({
        x: rect.x + out.x + out.width / 2,
        y: rect.y + out.y + out.height / 2
      })
    ],
    holdDuration: 600,
    duration: 1500
  })
}

export const DOUBLE_PLAY = 'grounded_into_double_play'

/** The stored game's plays, once there are more than `after` and the last is a double play. */
export async function doublePlayStored(
  ctx: HarnessContext,
  field: ScoringField,
  after: number
): Promise<StoredPlay> {
  let found: StoredPlay | undefined
  await eventually(async () => {
    const { plays } = await storedPlays(field)
    expect(plays.length, 'plays stored').greaterThan(after)
    expect(plays.at(-1)?.result.eventType).equals(DOUBLE_PLAY)
    found = plays.at(-1)
  }, 30000)
  return found!
}

/**
 * Drags whoever plays `position` from where he stands to where the ball was
 * caught: `up` points up the screen, `right` to the right, at a fielder's
 * height so the grab's lift is the drop's too.
 */
export async function placeCatch(
  field: ScoringField,
  position: string,
  up: number,
  right = 0
): Promise<void> {
  await field.shown(/^Tap or drag a player to where the ball was fielded/)

  const at = (await field.field()).fielder(position, 5)
  await field.m.dragPath({
    points: [point(at), point({ x: at.x + right, y: at.y - up })],
    holdDuration: 100,
    duration: 600
  })
}

/** The last stored play, once there are more than `after`. */
export async function lastStored(
  ctx: HarnessContext,
  field: ScoringField,
  after: number,
  check: (play: StoredPlay) => void
): Promise<StoredPlay> {
  let found: StoredPlay | undefined
  await eventually(async () => {
    const { plays } = await storedPlays(field)
    expect(plays.length, 'plays stored').greaterThan(after)
    found = plays.at(-1)!
    check(found)
  }, 30000)
  return found!
}

/** The runner who left `base` in `play`: out there, credited by position. */
export function doubledOff(play: StoredPlay, base: string): string[] {
  const runner = play.runners.find(found => found.movement.start === base)
  expect(runner, `the runner from ${base}`).not.equals(undefined)
  expect(runner!.movement.isOut, `the runner from ${base} out`).equals(true)
  return runner!.credits.map(
    credit => `${credit.credit} ${credit.position?.abbreviation}`
  )
}

/** Where the element labelled `label` is drawn, or null. */
export async function boundsOf(
  field: ScoringField,
  label: string
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  if (field.web)
    return await field.page!.evaluate((wanted: string) => {
      const node = [...document.querySelectorAll('[aria-label]')].find(
        found =>
          found.getAttribute('aria-label') === wanted &&
          found.getClientRects().length > 0
      )
      if (node == null) return null
      const r = node.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }, label)
  const { flatten, labelOf } = await import('../../../rigs/coach/coachApp')
  const node = flatten(await field.m.hierarchy()).find(
    found => labelOf(found) === label && found.bounds != null
  )
  return node?.bounds ?? null
}

export const NEXT_DEFENDER =
  'Tap or drag the next defender, or hit Done to finish the out.'

export const TAG_INSTRUCTION =
  'Drag the defender who tagged a base to that base.'

/** Each out of a stored play, in order: which it was, and who made it. */
export function outsOf(play: StoredPlay): Array<[number | null, string[]]> {
  return play.runners
    .filter(runner => runner.movement.isOut)
    .map(runner => [
      runner.movement.outNumber ?? null,
      runner.credits.map(
        credit => `${credit.credit} ${credit.position?.abbreviation ?? '?'}`
      )
    ])
}

/** The names of the runners waiting for Safe, Out or Back. */
export async function asked(field: ScoringField): Promise<string[]> {
  return (await field.labels(/^Safe /)).map(label => label.slice(5))
}
