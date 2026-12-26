import { copyFileSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { expect } from 'chai'

import type { ScoringAction } from '../../../../src/common/scoring/actions'
import type { GameState } from '../../../../src/common/scoring/state'
import type { HarnessContext } from '../../../core/spec'
import { recordScreen, stillFrames } from '../../../core/video'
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
  return (await field.app.web!.page.evaluate(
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
