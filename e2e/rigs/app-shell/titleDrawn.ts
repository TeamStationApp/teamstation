import { PNG } from 'pngjs'

import {
  type Bounds,
  HEADER_BOTTOM,
  scaleOf,
  screenOf,
  type ViewNode
} from './longListsLogic'

/** How much darker than what is round it a drawn letter is, of 255: a copy faded to a quarter still counts. */
const LEAST_INK = 40

/** How far the darkest pixel in `box`, in the tree's units, is below the one nine in ten are darker than. */
export function inkIn(png: Uint8Array, screen: Bounds, box: Bounds): number {
  const image = PNG.sync.read(Buffer.from(png))
  const across = image.width / screen.width
  const down = image.height / screen.height
  const within = (value: number, most: number): number =>
    Math.max(0, Math.min(most, Math.round(value)))
  const left = within((box.x - screen.x) * across, image.width)
  const right = within((box.x + box.width - screen.x) * across, image.width)
  const top = within((box.y - screen.y) * down, image.height)
  const bottom = within((box.y + box.height - screen.y) * down, image.height)
  const levels: number[] = []
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const at = (y * image.width + x) * 4
      const [r, g, b] = image.data.subarray(at, at + 3)
      levels.push(0.299 * r + 0.587 * g + 0.114 * b)
    }
  if (levels.length === 0) return 0
  levels.sort((a, b) => a - b)
  return levels[Math.floor(levels.length * 0.9)] - levels[0]
}

/**
 * Where a page's title `text` is drawn in the screenshot `png` of the screen
 * `nodes` were read from: on the page, in the header, in both or in neither.
 * The tree alone cannot tell: it holds the header's copy however faint it is.
 */
export function titleDrawn(
  png: Uint8Array,
  nodes: ViewNode[],
  text: string
): 'page' | 'header' | 'both' | 'none' {
  const screen = screenOf(nodes)
  const scale = scaleOf(nodes)
  let page = false
  let header = false
  for (const { text: reads, bounds } of nodes) {
    if (reads !== text || bounds == null) continue
    const middle = (bounds.y + bounds.height / 2 - screen.y) / scale
    if (middle <= 0 || middle >= screen.height / scale) continue
    if (inkIn(png, screen, bounds) < LEAST_INK) continue
    if (middle > HEADER_BOTTOM) page = true
    else header = true
  }
  return page ? (header ? 'both' : 'page') : header ? 'header' : 'none'
}
