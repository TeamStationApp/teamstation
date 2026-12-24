import { PNG } from 'pngjs'

/** Where a card lies in the window, in its points. */
export interface CardBox {
  left: number
  right: number
  bottom: number
}

/** How far below a card its shadow is looked for, in points. */
export const SHADOW_DEPTH = 8

type Rgb = [number, number, number]

/** The widest a channel of `a` is from the same of `b`. */
const apart = (a: Rgb, b: Rgb): number =>
  Math.max(...a.map((channel, at) => Math.abs(channel - b[at])))

/**
 * The pixels of `shot`, a PNG of a window `width` points wide, straight down
 * from the bottom of `card`, under a quarter, a half and three quarters of
 * its width. The row its edge may only half cover is left out.
 */
export function pixelsBelow(
  shot: Uint8Array,
  width: number,
  card: CardBox
): Rgb[][] {
  const image = PNG.sync.read(Buffer.from(shot))
  const scale = image.width / width
  const top = Math.ceil(card.bottom * scale)
  const rows = Math.floor(SHADOW_DEPTH * scale)
  if (top + rows > image.height)
    throw new Error(`The card ends at ${card.bottom}, too low to look below it`)
  return [0.25, 0.5, 0.75].map(part => {
    const x = Math.round((card.left + part * (card.right - card.left)) * scale)
    return Array.from({ length: rows }, (_row, down): Rgb => {
      const at = ((top + down) * image.width + x) * 4
      return [image.data[at], image.data[at + 1], image.data[at + 2]]
    })
  })
}

/**
 * How much darker than where it ends each strip of `pixelsBelow` starts: 0
 * where a card has no shadow, or one that is cut off at its edge.
 */
export const shadowDepths = (strips: Rgb[][]): number[] =>
  strips.map(strip => apart(strip[0], strip[strip.length - 1]))

/** The widest any pixel of `a` is from the one at the same place in `b`. */
export const widestApart = (a: Rgb[][], b: Rgb[][]): number =>
  Math.max(
    ...a.flatMap((strip, at) =>
      strip.map((pixel, down) => apart(pixel, b[at][down]))
    )
  )
