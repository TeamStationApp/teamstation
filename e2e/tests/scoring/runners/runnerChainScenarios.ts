import { expect } from 'chai'

import { runnerTargets } from '../../../../src/app/scoring/runnerDrag'
import { tapPoint } from '../../../rigs/tapPoint'
import type { ScoringField } from './runnerField'

/**
 * A runner dragged one base toward a base another runner holds pushes that
 * runner on toward the next base, as far as the drag has come, and so on
 * down the chain of occupied bases. Once the dragged runner is Safe or Out,
 * every pushed runner answers Safe, Out or Back at once; Back only once the
 * runner behind him is out. The chain applies lead runner first.
 */

interface Point {
  x: number
  y: number
}

const point = (at: Point): string => `${Math.round(at.x)},${Math.round(at.y)}`

interface Stroke {
  /** Seconds into the recording at which the stroke reached each point. */
  at: number[]
  /** The web page's samples of the watched nameplate, on the same clock. */
  samples: Array<{ t: number; plate: Point | null }>
}

/**
 * The page script that keeps where `position`'s nameplate is on every frame,
 * and when the pointer went down, until `window.__plateSamples` is called.
 */
const plateSampler = (position: string): string => `(() => {
  const seen = []
  let pressed = null
  let on = true
  const press = () => {
    if (pressed == null) pressed = performance.now()
  }
  window.addEventListener('pointerdown', press, true)
  const frame = () => {
    if (!on) return
    const node = document.querySelector('[data-nameplate][data-position="${position}"]')
    const r = node == null ? null : node.getBoundingClientRect()
    seen.push({ t: performance.now(), plate: r == null ? null : { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
    requestAnimationFrame(frame)
  }
  window.__plateSamples = () => {
    on = false
    window.removeEventListener('pointerdown', press, true)
    return { pressed, seen }
  }
  frame()
})()`

/**
 * One slow stroke through `points` with nothing else pressed, recorded from
 * `recordingStart` (Date.now() when the recording began): when it reached
 * each point, by the rule `dragPath` shares its duration by, and on the
 * web, where `watch`'s nameplate was while it ran.
 */
export async function stroke(
  field: ScoringField,
  points: Point[],
  recordingStart: number,
  watch?: string
): Promise<Stroke> {
  const holdDuration = 300
  const duration = 6000
  const legs = points
    .slice(1)
    .map((at, index) =>
      Math.hypot(at.x - points[index].x, at.y - points[index].y)
    )
  const total = legs.reduce((sum, leg) => sum + leg, 0)
  // Sampled in the page: Mason runs one step at a time, so nothing can be read
  // through it while the stroke is under way.
  const sampled = field.web && watch != null
  if (sampled) await field.page!.evaluate(plateSampler(watch))
  const start = (Date.now() - recordingStart) / 1000
  let samples: Stroke['samples'] = []
  try {
    await field.m.dragPath({
      points: points.map(point),
      holdDuration,
      duration
    })
  } finally {
    if (sampled) {
      const { pressed, seen } = (await field.page!.evaluate(
        'window.__plateSamples()'
      )) as { pressed: number | null; seen: Stroke['samples'] }
      // The page's clock is another machine's: both start at the press.
      if (pressed != null)
        samples = seen.map(({ t, plate }) => ({
          t: start + (t - pressed) / 1000,
          plate
        }))
    }
  }
  let along = 0
  const at = [start + holdDuration / 1000]
  for (const leg of legs) {
    along += leg
    at.push(start + (holdDuration + (duration * along) / total) / 1000)
  }
  return { at, samples }
}

/** The sample taken nearest `t`. */
export function sampleAt(
  samples: Stroke['samples'],
  t: number
): Point | null | undefined {
  expect(
    samples.length,
    'field positions measured during the stroke'
  ).to.be.greaterThan(0)
  let best: Stroke['samples'][number] | undefined
  for (const sample of samples)
    if (best == null || Math.abs(sample.t - t) < Math.abs(best.t - t))
      best = sample
  return best?.plate
}

/** How far `at` is along the line from `from` to `to`, as a share of it. */
export const share = (from: Point, to: Point, at: Point): number => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  return ((at.x - from.x) * dx + (at.y - from.y) * dy) / (dx * dx + dy * dy)
}

/**
 * Drags the runner on `base` one base on and drops him on Safe or Out: down
 * on the runner, along to the next base (where the drop targets appear) and
 * onto the target, one stroke.
 */
export async function dropRunner(
  field: ScoringField,
  base: number,
  decision: 'Safe' | 'Out'
): Promise<void> {
  const shape = await field.field()
  const from = shape.base(base, 3)
  const next = shape.base(base + 1, 3)
  const rect = shape.rect
  const anchor = shape.base(base + 1, 9)
  const targets = runnerTargets(
    { x: anchor.x - rect.x, y: anchor.y - rect.y },
    rect.width,
    rect.height,
    base + 1
  )
  const target = targets[decision === 'Safe' ? 'safe' : 'out']
  await field.m.dragPath({
    points: [
      point(from),
      point(next),
      point({
        x: rect.x + target.x + target.width / 2,
        y: rect.y + target.y + target.height / 2
      })
    ],
    holdDuration: 300,
    duration: 2000
  })
}

/** Taps whoever plays `position` where he stands. */
async function tapFielder(
  field: ScoringField,
  position: string
): Promise<void> {
  const at = (await field.field()).fielder(position, 5)
  await field.m.tapOnPoint(tapPoint(at))
}

/** Caught Stealing: the catcher throws to `receiver`, who makes the tag. */
export async function caughtStealing(
  field: ScoringField,
  receiver: string
): Promise<void> {
  await field.shown('Caught Stealing')
  await field.tap('Caught Stealing')
  await field.shown(/^Tap or drag a player to where the ball was fielded/)
  await tapFielder(field, 'C')
  await field.shown(/^Tap or drag the next defender/)
  await tapFielder(field, receiver)
  // Done: the receiver made the tag.
  await field.shown('Finish defensive play')
  await field.tap('Finish defensive play')
}

/** The stored game, read as the scorekeeper, signed in once per scenario. */
export async function gameEvents(field: ScoringField): Promise<unknown> {
  return await field.readBook()
}

/**
 * The steals the stored game's open at-bat records, in order:
 * reason, from and to base, and whether he was out.
 */
export const moves = (game: unknown): string[] =>
  (
    (
      game as {
        currentPlay: {
          runners?: Array<{
            movement: { start: unknown; end: unknown; isOut: boolean }
            details: { movementReason?: string }
          }>
        } | null
      }
    ).currentPlay?.runners ?? []
  )
    .filter(runner =>
      /stolen_base|caught_stealing/.test(runner.details.movementReason ?? '')
    )
    .map(
      runner =>
        `${runner.details.movementReason} ${String(runner.movement.start)}-${String(runner.movement.end)}${runner.movement.isOut ? ' out' : ''}`
    )
