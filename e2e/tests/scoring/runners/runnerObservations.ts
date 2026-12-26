import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  unlinkSync
} from 'node:fs'
import { dirname, join } from 'node:path'

import { expect } from 'chai'

import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { GameState } from '../../../../src/common/scoring/state'
import { checkMotion, type MotionSamples, seriesOf } from '../../../core/motion'
import type { HarnessContext } from '../../../core/spec'
import { recordScreen, stillFrames } from '../../../core/video'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import type { ScoringField } from './runnerField'

interface Point {
  x: number
  y: number
}

/** Keep the gesture measurements together with their recording. */
export async function recorded<T>(
  ctx: HarnessContext,
  field: ScoringField,
  name: string,
  action: (start: number) => Promise<T>
): Promise<{ file: string; result: T }> {
  let result!: T
  const { file } = await recordScreen(field.m, ctx.runDir, name, async () => {
    result = await action(Date.now())
  })
  return { file, result }
}

/** Save the frames requested from a single decode of the gesture video. */
export function saveFrames(
  video: string,
  wanted: Array<{ at: number; path: string }>
): void {
  const dir = mkdtempSync(join(dirname(video), 'gesture-frames-'))
  const frames = stillFrames(video, dir, 6)
  try {
    expect(frames.length, 'gesture frames in the recording').to.be.greaterThan(
      0
    )
    for (const { at, path } of wanted) {
      const nearest = frames.reduce((a, b) =>
        Math.abs(a.atSec - at) <= Math.abs(b.atSec - at) ? a : b
      )
      copyFileSync(nearest.file, path)
    }
  } finally {
    for (const frame of frames) unlinkSync(frame.file)
    rmdirSync(dir)
  }
}

/** Where the nameplate of whoever plays `position` is drawn on the page. */
export async function plateOf(
  field: ScoringField,
  position: string
): Promise<Point | null> {
  return (await field.page!.evaluate(
    `(() => { const n = document.querySelector('[data-nameplate][data-position="${position}"]'); if (n == null) return null; const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`
  )) as Point | null
}

/** Steals of the next base by the runner on each of `bases`, in order. */
export function stealing(
  ...bases: number[]
): (game: GameState) => ScoringAction[] {
  return game => {
    const offense = game.liveData.linescore.offense
    const holders = [offense.first, offense.second, offense.third]
    return bases.map(base => ({
      type: 'runnerMovement',
      runner: holders[base - 1]!.id,
      to: (['2B', '3B', 'home'] as const)[base - 1],
      reason: 'Steal'
    }))
  }
}

/** Taps Undo, which names the step it takes back. */
export async function undo(field: ScoringField): Promise<string> {
  const [label] = await field.labels(/^Undo (?!.*Nothing)/)
  if (label == null) throw new Error('Nothing to undo')
  await field.tap(label)
  return label
}

/**
 * Where each figure on the field was, frame by frame, by its name. `drawn` is
 * a place the screen showed; the others the scene held between two drawings.
 */
export type FieldPath = Record<
  string,
  Array<{ x: number; z: number; drawn: boolean }>
>

/**
 * The figures' places from just before `act` until `ms` after it (web only),
 * read on every frame of the page and again as the field draws it. The page's
 * frame has where a motion starts, before its first step; only the drawn one
 * is sure to have where it ends, for the state it ends in replaces it before
 * the page's next frame.
 */
export async function fieldDuring(
  field: ScoringField,
  act: () => Promise<unknown>,
  ms = 3000
): Promise<FieldPath> {
  const page = field.page!
  await page.evaluate(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No scoring camera')
    const { scene } = three
    const path = {}
    let on = true
    const at = three.camera.position.clone()
    const sample = drawn => {
      scene.traverse(node => {
        if (!node.name.startsWith('player-')) return
        node.getWorldPosition(at)
        ;(path[node.name] = path[node.name] || []).push({ x: at.x, z: at.z, drawn })
      })
    }
    const drawn = scene.onAfterRender
    scene.onAfterRender = (...args) => {
      drawn.apply(scene, args)
      sample(true)
    }
    const frame = () => {
      if (!on) return
      sample(false)
      requestAnimationFrame(frame)
    }
    window.__fieldPathDone = () => {
      on = false
      scene.onAfterRender = drawn
      return path
    }
    frame()
  })()`)
  await act()
  await new Promise(resolve => setTimeout(resolve, ms))
  return (await page.evaluate('window.__fieldPathDone()')) as FieldPath
}

/** How near a runner stands to his base: he leads off nearly 3 from it. */
export const AT_BASE = 3
/** How near the catcher is to a place: he crouches only 4 behind the plate. */
export const AT_PLATE = 1

/**
 * How many figures ran from `from` to `to` (within `near` of each): each was
 * drawn at one, then between the two, then at the other.
 */
export function ranBetween(
  path: FieldPath,
  from: { x: number; z: number },
  to: { x: number; z: number },
  near = 1.5
): number {
  const away = (
    a: { x: number; z: number },
    b: { x: number; z: number }
  ): number => Math.hypot(a.x - b.x, a.z - b.z)
  return Object.values(path).filter(points => {
    const left = points.findIndex(point => away(point, from) <= near)
    if (left < 0) return false
    const after = points.slice(left)
    const reached = after.findIndex(point => away(point, to) <= near)
    return (
      reached > 0 &&
      after
        .slice(0, reached)
        .some(point => away(point, from) > near && away(point, to) > near)
    )
  }).length
}

/**
 * How many runners were drawn at `base`, then well away from it, then nearer
 * to it again. One put out there walks off once, and nothing brings him back.
 * Only the drawn places count: when a new state comes in, the scene has a
 * throw's runner where that throw started until the picture places him, just
 * before the field is drawn.
 */
export function cameBack(
  path: FieldPath,
  base: { x: number; z: number }
): number {
  return Object.entries(path).filter(([name, points]) => {
    if (!name.startsWith('player-offense-')) return false
    const away = points
      .filter(({ drawn }) => drawn)
      .map(({ x, z }) => Math.hypot(x - base.x, z - base.z))
    // The batter's own way to first passes 2.5 from the plate.
    const there = away.findIndex(distance => distance <= 2)
    if (there < 0) return false
    let farthest = 0
    return away.slice(there).some(distance => {
      farthest = Math.max(farthest, distance)
      return farthest - distance > 8
    })
  }).length
}

/**
 * `act` with the page's clocks, timers and transitions at a tenth of their
 * speed. A busy page draws a 160 ms growth in two or three frames, which looks
 * like a jump; slowed, every frame is a small step of the same motion.
 */
async function inSlowMotion<T>(
  page: NonNullable<ScoringField['page']>,
  act: () => Promise<T>
): Promise<T> {
  try {
    await page.evaluate(`(() => {
      const { requestAnimationFrame, setTimeout } = window
      const now = performance.now.bind(performance)
      const start = now()
      const slow = time => start + (time - start) / 10
      performance.now = () => slow(now())
      // A transition starts in the frame that changes the style. Listing them
      // applies that change, so each is slowed before its first step is drawn.
      const slowed = new Set()
      const slowDown = () => {
        for (const motion of document.getAnimations()) {
          if (slowed.has(motion)) continue
          slowed.add(motion)
          motion.playbackRate = 0.1
        }
      }
      // A frame's own time still runs at full speed: read the clock.
      window.requestAnimationFrame = draw =>
        requestAnimationFrame(() => {
          draw(slow(now()))
          slowDown()
        })
      let on = true
      const frame = () => {
        if (!on) return
        slowDown()
        requestAnimationFrame(frame)
      }
      frame()
      window.setTimeout = (run, ms = 0, ...rest) =>
        setTimeout(run, ms * 10, ...rest)
      window.__fullSpeed = () => {
        on = false
        for (const motion of slowed) motion.playbackRate = 1
        delete performance.now
        Object.assign(window, { requestAnimationFrame, setTimeout })
      }
    })()`)
    return await act()
  } finally {
    await page.evaluate('window.__fullSpeed?.()')
  }
}

/**
 * The boxes a menu's panel or a pop-up stands in, clear and at their settled
 * size throughout, and the clear backdrop: what is in them is what moves.
 */
const STANDING = [
  'Dismiss outcomes',
  / outcomes$/,
  / options$/,
  /^Pushed runner decision for /
]

/**
 * What changes at once and is not the menu's or a pop-up's motion: the badge
 * of a row the pointer comes to or leaves, a dot while it is there, with the
 * room it leaves the row's text, and what Undo would take back.
 */
const AT_ONCE = ['scoring-menu-label', 'Double play', 'OUT', /^Undo /]

/** How many different strengths `label` was drawn at between clear and full. */
function partWay(samples: MotionSamples, label: string): number {
  const counts = [...seriesOf(samples)].map(([id, series]) => {
    if (samples.tracks[id].label !== label) return 0
    const strengths = series.flatMap(box =>
      box != null && box[4] > 0.02 && box[4] < 0.95 ? [box[4]] : []
    )
    return new Set(strengths).size
  })
  return Math.max(0, ...counts)
}

/**
 * On the web, `act` with no element snapping or popping in or out. `moves` is
 * something that must be seen part-way in or out, so a check that sampled no
 * motion fails. `ignore` names what moves for another reason.
 */
export async function smoothly(
  ctx: HarnessContext,
  field: ScoringField,
  label: string,
  moves: string,
  act: () => Promise<unknown>,
  ignore: Array<string | RegExp> = []
): Promise<void> {
  if (!field.web) {
    await act()
    return
  }
  const page = field.page!
  const report = await inSlowMotion(
    page,
    async () =>
      await checkMotion(page, label, act, {
        dir: ctx.artifact('motion'),
        quietMs: 100,
        maxMs: 15000,
        ignore: [...STANDING, ...AT_ONCE, ...ignore],
        strip: false
      })
  )
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  expect(partWay(samples, moves), `${label}: ${moves} part-way`).at.least(3)
  expect(
    report.flags.map(flag => flag.detail),
    label
  ).deep.equals([])
}
