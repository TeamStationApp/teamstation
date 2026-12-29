import assert from 'node:assert/strict'

import { PNG } from 'pngjs'

/**
 * How transparent a page is, from opaque captures: Mason's screenshot has no
 * transparent background, so the page is captured over a black and over a
 * white ground, and what a pixel lets through of each says its alpha.
 */

/** The two captures of one page: over a black ground, and over a white one. */
export interface Grounds {
  black: Uint8Array
  white: Uint8Array
}

/** Each pixel's alpha, row by row. */
export interface Alpha {
  width: number
  height: number
  values: Uint8Array
}

const read = (png: Uint8Array): PNG => PNG.sync.read(Buffer.from(png))

/**
 * A pixel of alpha `a` shows `(255 - a)` more over white than over black, in
 * every channel; the largest of the three answers counts. Grounds that were
 * never drawn leave two equal captures, which read as opaque: a check for
 * transparency fails on them instead of passing.
 */
export function alphaFromGrounds({ black, white }: Grounds): Alpha {
  const dark = read(black)
  const light = read(white)
  assert(
    dark.width === light.width && dark.height === light.height,
    `the captures differ in size: ${dark.width}x${dark.height} over black, ${light.width}x${light.height} over white`
  )
  const values = new Uint8Array(dark.width * dark.height)
  for (let i = 0; i < values.length; i++) {
    let alpha = 0
    for (let channel = 0; channel < 3; channel++) {
      const at = i * 4 + channel
      alpha = Math.max(alpha, 255 - (light.data[at] - dark.data[at]))
    }
    values[i] = Math.min(255, alpha)
  }
  return { width: dark.width, height: dark.height, values }
}

/** A PNG with alpha drawn over a grey ground of `level` (0 black, 255 white), opaque. */
export function overGround(png: Uint8Array, level: number): Buffer {
  const image = read(png)
  for (let i = 0; i < image.data.length; i += 4) {
    const alpha = image.data[i + 3] / 255
    for (let channel = i; channel < i + 3; channel++)
      image.data[channel] = Math.round(
        image.data[channel] * alpha + level * (1 - alpha)
      )
    image.data[i + 3] = 255
  }
  return PNG.sync.write(image)
}

/** The top left `size` of a PNG. */
export function topLeft(
  png: Uint8Array,
  size: { width: number; height: number }
): Buffer {
  const cut = new PNG(size)
  PNG.bitblt(read(png), cut, 0, 0, size.width, size.height, 0, 0)
  return PNG.sync.write(cut)
}
