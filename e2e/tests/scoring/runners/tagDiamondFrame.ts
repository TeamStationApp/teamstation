import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import { stillFrames } from '../../../core/video'
import type { FieldRect } from '../../../rigs/scoring/runnerFieldGeometry'

interface Point {
  x: number
  y: number
}

/** Two areas just outside the resting first-base diamond. The larger marker's
 * left and right tips pass through these areas when a defender approaches.
 * Both scale with the projected first-to-third distance on this field. */
export function tagTipAreas(
  first: Point,
  third: Point,
  viewport: FieldRect
): FieldRect[] {
  const span = first.x - third.x
  expect(span, 'first to the right of third').greaterThan(0)
  return [-0.3, 0.16].map(offset => ({
    x: (first.x + offset * span - viewport.x) / viewport.width,
    y: (first.y - 0.07 * span - viewport.y) / viewport.height,
    width: (0.14 * span) / viewport.width,
    height: (0.14 * span) / viewport.height
  }))
}

/** Fraction filled by bright yellow in the less visible of the two tips.
 * Sampling both sides excludes the single yellow line to the defender. */
export function litTips(png: Buffer, areas: FieldRect[]): number {
  const image = PNG.sync.read(png)
  const yellow = areas.map(area => {
    const x1 = Math.round(area.x * image.width)
    const x2 = Math.round((area.x + area.width) * image.width)
    const y1 = Math.round(area.y * image.height)
    const y2 = Math.round((area.y + area.height) * image.height)
    expect(x1).within(0, x2 - 1)
    expect(y1).within(0, y2 - 1)
    expect(x2).at.most(image.width)
    expect(y2).at.most(image.height)
    let bright = 0
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        const at = (y * image.width + x) * 4
        const red = image.data[at]
        const green = image.data[at + 1]
        const blue = image.data[at + 2]
        if (red > 190 && green > 160 && red - blue > 125 && green - blue > 99)
          bright++
      }
    }
    return bright / ((x2 - x1) * (y2 - y1))
  })
  return Math.min(...yellow)
}

/** Save the actual frame with the strongest pair of lit tips. The resting
 * screenshot is a separate negative control for the displayed field. */
export function saveLitTagFrame(
  video: string,
  areas: FieldRect[],
  rest: Buffer,
  destination: string
): void {
  const resting = litTips(rest, areas)
  expect(resting, 'bright outer tips at rest').lessThan(0.05)
  const dir = mkdtempSync(join(dirname(video), 'tag-drag-'))
  try {
    let best = { file: '', coverage: 0 }
    for (const frame of stillFrames(video, dir, 6)) {
      const coverage = litTips(readFileSync(frame.file), areas)
      if (coverage > best.coverage) best = { file: frame.file, coverage }
    }
    expect(
      best.coverage - resting,
      'both outer tips light during the drag'
    ).greaterThan(0.08)
    copyFileSync(best.file, destination)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
