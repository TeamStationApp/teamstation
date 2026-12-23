import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

/** A decoded image: one RGBA quad per pixel, whatever the file stored. */
export interface Raster {
  format: 'PNG' | 'JPEG'
  /** The channels the file itself stored, e.g. `RGB`. */
  mode: string
  width: number
  height: number
  data: Buffer
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const PNG_END = Buffer.from('IEND', 'ascii')
const PNG_MODES: Record<number, string> = {
  0: 'L',
  2: 'RGB',
  3: 'P',
  4: 'LA',
  6: 'RGBA'
}

/**
 * Both decoders forgive a file that stops early, and a capture cut short is
 * exactly what these checks exist to catch, so the end of each is proved.
 */
export function decodeRaster(bytes: Buffer): Raster {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    assert(
      bytes.subarray(-8, -4).equals(PNG_END),
      'Truncated PNG: no end chunk'
    )
    const { width, height, data } = PNG.sync.read(bytes)
    const mode = PNG_MODES[bytes[25]] ?? 'unknown'
    return { format: 'PNG', mode, width, height, data }
  }
  assert(
    bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
    'Unknown image codec'
  )
  assert(
    bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217,
    'Truncated JPEG: no end marker'
  )
  const { width, height, data } = jpeg.decode(bytes, {
    tolerantDecoding: false,
    useTArray: true
  })
  return {
    format: 'JPEG',
    mode: 'RGB',
    width,
    height,
    data: Buffer.from(data)
  }
}

export function encodePng(
  width: number,
  height: number,
  data: Uint8Array
): Buffer {
  const png = new PNG({ width, height })
  png.data = Buffer.from(data)
  return PNG.sync.write(png)
}

/** Writes a JPEG as PNG and proves the PNG holds exactly the same pixels. */
export function pngFromJpeg(bytes: Buffer): {
  png: Buffer
  decodedPixelsEqual: true
  decodedPixelSha256: string
} {
  const before = decodeRaster(bytes)
  const png = encodePng(before.width, before.height, before.data)
  const after = decodeRaster(png)
  assert(
    after.width === before.width &&
      after.height === before.height &&
      after.data.equals(before.data),
    'PNG conversion changed the decoded pixels'
  )
  return {
    png,
    decodedPixelsEqual: true,
    decodedPixelSha256: createHash('sha256').update(before.data).digest('hex')
  }
}

/** Rounds a half to the even neighbour, so a box on .5 stays where it was. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value)
  const gap = value - floor
  if (gap !== 0.5) return Math.round(value)
  return floor % 2 === 0 ? floor : floor + 1
}

/**
 * The most a still glass surface's channels move from one native frame to
 * the next: iOS 27's glass header and keyboard edge shimmer over unchanged
 * content (11 levels measured on an iPhone 15); anything that moves changes
 * far more.
 */
export const GLASS_SHIMMER_LEVELS = 16

/**
 * Whether two frames of one size show the same still screen: every pixel
 * that differs keeps its alpha and moves at most GLASS_SHIMMER_LEVELS in
 * each colour channel.
 */
export function stillApartFromGlass(a: Raster, b: Raster): boolean {
  if (a.width !== b.width || a.height !== b.height) return false
  for (let at = 0; at < a.data.length; at += 4) {
    if (a.data[at + 3] !== b.data[at + 3]) return false
    for (let channel = 0; channel < 3; channel++)
      if (
        Math.abs(a.data[at + channel] - b.data[at + channel]) >
        GLASS_SHIMMER_LEVELS
      )
        return false
  }
  return true
}

/**
 * The largest amount any red, green or blue channel moves between two frames
 * of one size, or undefined when their sizes differ or any pixel's alpha
 * differs (0 for identical pixels).
 */
export function maxChannelDelta(a: Raster, b: Raster): number | undefined {
  if (a.width !== b.width || a.height !== b.height) return undefined
  let most = 0
  for (let at = 0; at < a.data.length; at += 4) {
    if (a.data[at + 3] !== b.data[at + 3]) return undefined
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.abs(a.data[at + channel] - b.data[at + channel])
      if (delta > most) most = delta
    }
  }
  return most
}
