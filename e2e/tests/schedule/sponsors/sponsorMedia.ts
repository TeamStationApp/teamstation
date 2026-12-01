import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { expect } from 'chai'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

import { encode, frameTimes, videoSize } from '../../../core/video'

/**
 * The pictures and clips the sponsor specs upload, made in memory (PNG and
 * JPEG) or by the video layer's own encoder (`e2e/core/video.ts`), and what
 * a stored video is: its codec from its MP4 boxes, its size and frame rate
 * from the video layer.
 */

const COLORS: Record<string, [number, number, number]> = {
  blue: [0, 0, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  orange: [255, 165, 0],
  navy: [0, 0, 128],
  gray: [128, 128, 128],
  teal: [0, 128, 128],
  white: [255, 255, 255]
}

/** A test pattern's four quadrants, whose corners show where a picture is cropped. */
const PATTERN: Array<[number, number, number]> = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0]
]

/** RGBA pixels of `color`, or of the four-quadrant pattern for 'pattern'. */
export function pixels(width: number, height: number, color: string): Buffer {
  const data = Buffer.alloc(width * height * 4)
  const solid = COLORS[color]
  if (solid == null && color !== 'pattern')
    throw new Error(`no colour "${color}"`)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] =
        solid ?? PATTERN[(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)]
      const at = (y * width + x) * 4
      data[at] = r
      data[at + 1] = g
      data[at + 2] = b
      data[at + 3] = 255
    }
  return data
}

/** A still picture at `path`: a PNG or, by its extension, a JPEG. */
export function picture(
  path: string,
  width: number,
  height: number,
  color: string
): string {
  const data = pixels(width, height, color)
  mkdirSync(dirname(path), { recursive: true })
  if (/\.jpe?g$/i.test(path)) {
    writeFileSync(path, jpeg.encode({ data, width, height }, 90).data)
    return path
  }
  const png = new PNG({ width, height })
  data.copy(png.data)
  writeFileSync(path, PNG.sync.write(png))
  return path
}

/**
 * A `seconds`-long H.264 MP4 of `width` × `height` at `path`, a colour a
 * second, made by the video layer's encoder at its 30 frames a second.
 */
export function clip(
  path: string,
  seconds: number,
  width: number,
  height: number,
  scratch: string
): string {
  const colors = ['blue', 'orange', 'teal', 'red']
  const images = colors.map(
    color =>
      jpeg.encode({ data: pixels(width, height, color), width, height }, 80)
        .data
  )
  // A colour a second, each until the next; the encoder holds the last
  // for half a second and repeats it once, which ends the clip at `seconds`.
  const painted = Array.from({ length: seconds }, (_, at) => ({
    image: new Uint8Array(images[at % images.length]),
    at
  }))
  mkdirSync(dirname(path), { recursive: true })
  encode(painted, path, scratch)
  return path
}

/** The four-letter type of each sample entry in an MP4's `stsd` boxes. */
export function sampleEntries(bytes: Buffer): string[] {
  const found: string[] = []
  for (
    let at = bytes.indexOf('stsd', 0, 'latin1');
    at >= 0;
    at = bytes.indexOf('stsd', at + 4, 'latin1')
  )
    if (at + 20 <= bytes.length)
      found.push(bytes.toString('latin1', at + 16, at + 20))
  return found
}

/** The video codec an MP4 holds, as ffprobe names it, or the box's own type. */
export function codecOf(bytes: Buffer): string | undefined {
  const entries = sampleEntries(bytes)
  if (entries.some(type => type === 'avc1' || type === 'avc3')) return 'h264'
  if (entries.some(type => type === 'hvc1' || type === 'hev1')) return 'hevc'
  return entries[0]
}

/** What a stored video is: its codec, size and frame rate. */
export function probe(path: string): {
  codec: string | undefined
  width: number
  height: number
  fps: number
} {
  const { width, height } = videoSize(path)
  const times = frameTimes(path)
  const span = times.length > 1 ? times[times.length - 1] - times[0] : 0
  return {
    codec: codecOf(readFileSync(path)),
    width,
    height,
    fps: span > 0 ? (times.length - 1) / span : 0
  }
}

/** A PNG's size, from its header. */
export function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('latin1'), 'a PNG').equals('PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * What Chrome's `datetime-local` segments take, typed from the month:
 * `MMDDYYYYhhmm` and A or P.
 */
export function dateTimeKeys(when: {
  month: number
  day: number
  year: number
  hour: number
  minute: number
}): string {
  const two = (value: number): string => String(value).padStart(2, '0')
  const twelve = when.hour % 12 === 0 ? 12 : when.hour % 12
  return [
    two(when.month),
    two(when.day),
    String(when.year),
    two(twelve),
    two(when.minute),
    when.hour < 12 ? 'A' : 'P'
  ].join('')
}
