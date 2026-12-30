/**
 * Pure layout checks over what a page reports: boxes from
 * `getBoundingClientRect()` and colours from `getComputedStyle`. Each takes
 * what was read and returns a sentence naming the problem, or `undefined`
 * when the layout is right, so a checkpoint's `readBack` throws with it.
 */

/** A box as `getBoundingClientRect()` gives it, in CSS pixels. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

const right = (box: Box): number => box.left + box.width
const bottom = (box: Box): number => box.top + box.height
const middleX = (box: Box): number => box.left + box.width / 2
const middleY = (box: Box): number => box.top + box.height / 2
const px = (n: number): string => `${Math.round(n * 10) / 10}px`

/** How far a pill's right edge may sit past its count's left edge. */
export const BESIDE_OVERLAP = 1

/** The widest gap between a pill and its count that still reads as beside it. */
export const BESIDE_GAP = 24

/**
 * An add pill sits immediately left of its count, on the same row: its right
 * edge at most 1 px past the count's left edge, less than 24 px before it,
 * and the two boxes overlapping vertically.
 */
export function pillBesideCount(
  pill: Box,
  count: Box,
  label = 'the pill'
): string | undefined {
  const sameRow = pill.top < bottom(count) && count.top < bottom(pill)
  if (!sameRow) return `${label} is not on its count's row`
  const gap = count.left - right(pill)
  if (gap < -BESIDE_OVERLAP)
    return `${label} is not left of its count (it overlaps by ${px(-gap)})`
  if (gap >= BESIDE_GAP)
    return `${label} is ${px(gap)} left of its count, not beside it`
  return undefined
}

/** How far artwork's centre may be from its container's, in CSS pixels. */
export const CENTRE_TOLERANCE = 1

/**
 * Artwork is drawn centred in its container (a pill, a disc): it has a size,
 * lies within the container from left to right, and its vertical centre is
 * within `tolerance` of the container's. With `axes: 'both'` its horizontal
 * centre must be too.
 */
export function centredArtwork(
  container: Box,
  art: Box,
  options: {
    label?: string
    tolerance?: number
    axes?: 'vertical' | 'both'
  } = {}
): string | undefined {
  const label = options.label ?? 'the artwork'
  const tolerance = options.tolerance ?? CENTRE_TOLERANCE
  if (art.width <= 0 || art.height <= 0) return `${label} is not drawn`
  if (art.left < container.left || right(art) > right(container))
    return `${label} spills out of its container`
  const dy = middleY(art) - middleY(container)
  if (Math.abs(dy) > tolerance)
    return `${label} is ${px(Math.abs(dy))} ${dy < 0 ? 'above' : 'below'} centre`
  if (options.axes === 'both') {
    const dx = middleX(art) - middleX(container)
    if (Math.abs(dx) > tolerance)
      return `${label} is ${px(Math.abs(dx))} ${dx < 0 ? 'left' : 'right'} of centre`
  }
  return undefined
}

/**
 * Artwork (a badge) stands at the top of its row: it has a size, lies within
 * the row, and its top is within 1 px of `inset` below the row's top.
 */
export function atRowTop(
  row: Box,
  art: Box,
  { inset, label = 'the artwork' }: { inset: number; label?: string }
): string | undefined {
  if (art.width <= 0 || art.height <= 0) return `${label} is not drawn`
  if (
    art.left < row.left ||
    right(art) > right(row) ||
    art.top < row.top ||
    bottom(art) > bottom(row)
  )
    return `${label} spills out of its row`
  const off = art.top - row.top - inset
  if (Math.abs(off) > CENTRE_TOLERANCE)
    return `${label} is ${px(Math.abs(off))} ${off < 0 ? 'above' : 'below'} its row's top line`
  return undefined
}

/** `#1565c0` → `rgb(21, 101, 192)`, as `getComputedStyle` writes a colour. */
export function rgbOf(hex: string): string {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (match == null) throw new Error(`not a #rrggbb colour: ${hex}`)
  return `rgb(${match
    .slice(1)
    .map(pair => parseInt(pair, 16))
    .join(', ')})`
}

/**
 * Every tile read (each one's computed `backgroundColor`) is on its tint, the
 * `#rrggbb` the app's `teamTint`, `leagueTint` or `personTint` gives; at least
 * one tile must have been read.
 */
export function tileTint(
  backgrounds: readonly string[],
  tint: string,
  label = 'the tile'
): string | undefined {
  const expected = rgbOf(tint)
  if (backgrounds.length === 0) return `${label} is not on screen`
  const off = backgrounds.filter(colour => colour !== expected)
  if (off.length > 0)
    return `${label} is ${off.join(', ')}, not its tint ${expected}`
  return undefined
}
