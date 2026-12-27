import { PNG } from 'pngjs'

import { tsBallpark } from '../../../src/app/theme/tsBallpark'
import { type Box, rgb } from '../app/tabBarLogic'

/** How a field's border is drawn: dashed while it is read-only. */
export type FieldBorder = 'solid' | 'dashed'

/** The part of each end of the top edge left out: its rounded corners. */
const CORNER = 0.15

/**
 * How a field's top border is drawn in a PNG screenshot of the whole screen.
 * `screen` and `field` are boxes in the hierarchy's units. A picture that is
 * neither clearly solid nor clearly dashed throws, so it never passes.
 */
export function fieldBorder(
  data: Uint8Array,
  screen: Box,
  field: Box
): FieldBorder {
  const image = PNG.sync.read(Buffer.from(data))
  const scale = image.width / screen.width
  const top = Math.round((field.y - screen.y) * scale)
  const left = Math.round((field.x - screen.x + field.width * CORNER) * scale)
  const right = Math.round(
    (field.x - screen.x + field.width * (1 - CORNER)) * scale
  )
  if (top < 1 || left < 0 || right > image.width || top + 12 > image.height)
    throw new Error('The field’s top edge is not on the screen')
  const ink = rgb(tsBallpark.inputBorderColor)
  const paper = rgb(tsBallpark.inputBackgroundColor)
  const span = paper.map((channel, i) => channel - ink[i])
  const length = span.reduce((sum, part) => sum + part * part, 0)
  // How far a pixel lies from the paper (0) to the border's colour (1).
  const inkAt = (x: number, y: number): number => {
    const at = (y * image.width + x) * 4
    return (
      span.reduce(
        (sum, part, i) => sum + part * (paper[i] - image.data[at + i]),
        0
      ) / length
    )
  }
  // A line one pixel thick can fall across two rows, half in each.
  const inked = (x: number, y: number): boolean => {
    const amount = inkAt(x, y)
    return amount > 0.4 && amount < 1.25
  }

  let drawn = 0
  let thick = 1
  let gap = 0
  const gaps: number[] = []
  for (let x = left; x < right; x++) {
    const first = [top - 1, top, top + 1].find(y => inked(x, y))
    if (first == null) {
      gap++
      continue
    }
    drawn++
    if (gap > 0) gaps.push(gap)
    gap = 0
    let rows = 1
    while (rows < 8 && inked(x, first + rows)) rows++
    thick = Math.max(thick, rows)
  }
  if (gap > 0) gaps.push(gap)

  const share = drawn / (right - left)
  const wide = gaps.filter(width => width >= thick)
  if (share >= 0.98 && wide.length === 0) return 'solid'
  if (share >= 0.3 && share <= 0.7 && wide.length >= 3) return 'dashed'
  const widths = gaps.length === 0 ? 'none' : gaps.join(', ')
  throw new Error(
    `The field’s top edge is neither solid nor dashed: ${Math.round(share * 100)}% drawn, gaps of ${widths} pixels, ${thick} thick`
  )
}
