import assert from 'node:assert/strict'

import { PNG } from 'pngjs'

import { tsBallpark } from '../../../src/app/theme/tsBallpark'

/**
 * The tab-bar rigs' pixel, geometry and frame logic, as values in and
 * values out: screenshots, boxes and decoded frames are handed in, and
 * nothing here reaches a device, a page or maestro-d. The drivers that
 * gather those values stay in `tabBar.ts`, `tabBarLayout.ts` and
 * `tabBarMotion.ts`.
 */

/** A frame in window points, as a hierarchy reports it. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

type Rgb = [number, number, number]

/** The most frequent surface and solid stroke inside a tab's glyph or label. */
export interface PaintedPart {
  paper: Rgb
  ink: Rgb
  contrast: number
}

export function rgb(hex: string): Rgb {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as Rgb
}

function distance(a: Rgb, b: Rgb): number {
  return Math.max(...a.map((channel, i) => Math.abs(channel - b[i])))
}

export function luminance(color: Rgb): number {
  return color.reduce((sum, channel, i) => {
    const s = channel / 255
    return (
      sum +
      [0.2126, 0.7152, 0.0722][i] *
        (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)
    )
  }, 0)
}

/** Sample the most frequent background and solid stroke inside the glyph or the label. */
function paintedPart(
  image: PNG,
  frame: Box,
  slot: Box,
  label: boolean
): PaintedPart {
  const scale = image.width / frame.width
  const fromX = (fraction: number): number =>
    Math.round((slot.x + fraction * slot.width - frame.x) * scale)
  const fromY = (fraction: number): number =>
    Math.round((slot.y + fraction * slot.height - frame.y) * scale)
  const counts = new Map<string, number>()
  for (
    let y = fromY(label ? 0.61 : 0.13);
    y < fromY(label ? 0.85 : 0.58);
    y++
  ) {
    for (let x = fromX(0.2); x < fromX(0.8); x++) {
      const offset = (y * image.width + x) * 4
      const hex = '#' + image.data.subarray(offset, offset + 3).toString('hex')
      counts.set(hex, (counts.get(hex) ?? 0) + 1)
    }
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1])
  // On real glass the background varies while the solid icon has one ink;
  // it can be the most frequent color in a selected SF Symbol. Sample the
  // light TeamStation platter independently of those dark foreground strokes.
  const surface = ranked.find(([hex]) => luminance(rgb(hex)) > 0.45)
  assert(
    surface != null,
    'The light TeamStation platter has no visible surface'
  )
  const paper = rgb(surface[0])
  // Antialiased outlines shade gradually into the paper. Measure a solid
  // interior stroke, requiring repeated pixels in the isolated glyph band.
  const stroke = ranked.find(
    ([hex, count]) =>
      count >= 6 && luminance(rgb(hex)) < luminance(paper) * 0.42
  )
  assert(
    stroke != null,
    'Missing a dark foreground stroke in the ' + (label ? 'label' : 'icon')
  )
  const ink = rgb(stroke[0])
  return {
    paper,
    ink,
    contrast: (luminance(paper) + 0.05) / (luminance(ink) + 0.05)
  }
}

/**
 * The selected and the inactive tab's icon and label, in that order, read
 * from a PNG screenshot of the window `frame`.
 */
export function navigationPaint(
  data: Uint8Array,
  frame: Box,
  selected: Box,
  inactive: Box
): PaintedPart[] {
  const image = PNG.sync.read(Buffer.from(data))
  return [selected, inactive].flatMap(slot =>
    [false, true].map(label => paintedPart(image, frame, slot, label))
  )
}

export function assertOpaqueNavigation(
  parts: PaintedPart[],
  system: boolean
): void {
  const [selectedIcon, selectedLabel, inactiveIcon, inactiveLabel] = parts
  const expectedPaper = rgb(tsBallpark.navOpaqueBackgroundColor)
  const expectedPill = rgb(tsBallpark.navOpaqueSelectedColor)
  for (const part of [inactiveIcon, inactiveLabel])
    assert(
      distance(part.paper, expectedPaper) <= 3,
      'The inactive tab has no opaque theme platter'
    )
  for (const part of [selectedIcon, selectedLabel]) {
    if (system) {
      // UIKit supplies the selected item's opaque fill. Read the painted
      // color from the device rather than hard-coding an OS gray.
      assert(
        distance(part.paper, expectedPaper) > 5,
        'Missing the UIKit selection pill'
      )
      assert(
        distance(part.paper, selectedIcon.paper) <= 3,
        'Inconsistent selected fill across the icon and label'
      )
    } else
      assert(
        distance(part.paper, expectedPill) <= 3,
        'The selection pill has the wrong opaque fill'
      )
  }
  assert(
    distance(selectedIcon.ink, rgb(tsBallpark.navOpaqueActiveColor)) <= 18,
    'The selected icon lost the app tint'
  )
  assert(
    distance(inactiveIcon.ink, rgb(tsBallpark.navOpaqueInactiveColor)) <= 18,
    'The inactive icon lost its high-contrast tint'
  )
  for (const [index, part] of parts.entries())
    assert(
      part.contrast >= 3,
      ['selected icon', 'selected label', 'inactive icon', 'inactive label'][
        index
      ] +
        ' contrast ' +
        part.contrast +
        ' falls below 3:1'
    )
}

export function assertNormalNavigation(
  normal: PaintedPart[],
  opaque: PaintedPart[]
): void {
  assert(
    distance(normal[0].paper, opaque[0].paper) > 3,
    'The mounted selected pill kept its opaque surface'
  )
  assert(
    distance(normal[2].ink, opaque[2].ink) > 8,
    'The mounted inactive icon kept its high-contrast tint'
  )
}

/**
 * The painted badge and background within Chat's accessible tab frame, from
 * a PNG screenshot of the window `frame`: `red` in square points of badge
 * red, `lightFraction` the share of light pixels.
 */
export function chatTabPixelCount(
  data: Uint8Array,
  frame: Box,
  chat: Box
): { red: number; lightFraction: number } {
  const shot = PNG.sync.read(Buffer.from(data))
  const scale = shot.width / frame.width
  let red = 0
  let light = 0
  let count = 0
  for (
    let y = Math.round((chat.y - frame.y) * scale);
    y < (chat.y - frame.y + chat.height) * scale;
    y++
  ) {
    for (
      let x = Math.round((chat.x - frame.x) * scale);
      x < (chat.x - frame.x + chat.width) * scale;
      x++
    ) {
      const i = 4 * (y * shot.width + x)
      const [r, g, b] = shot.data.subarray(i, i + 3)
      if (r > 200 && g < 110 && b < 110) red++
      if (r > 180 && g > 180 && b > 180) light++
      count++
    }
  }
  return { red: red / (scale * scale), lightFraction: light / count }
}

/**
 * Where the selected Home glyph is read in a recording: the band through the
 * icon from the expanded slot's left to the compact slot's right, in the
 * recording's pixels, turned a quarter clockwise so that `video.frames`'
 * strip down the turned crop's middle is a row band across the bar.
 */
export interface GlyphCrop {
  x: number
  y: number
  width: number
  height: number
  turn: 'cw'
}

export function compactSnapCrop(
  window: Box,
  full: Box,
  compact: Box,
  videoWidth: number
): { crop: GlyphCrop; scale: number } {
  const scale = videoWidth / window.width
  const left = full.x + full.width / 8 - window.x
  const top = full.y + full.height / 8 - window.y
  const right = compact.x + compact.width - window.x
  return {
    scale,
    crop: {
      x: Math.round(left * scale),
      y: Math.round(top * scale),
      width: Math.round((right - left) * scale),
      height: Math.round((full.height / 2) * scale),
      turn: 'cw'
    }
  }
}

/** One decoded frame of the turned crop: `video.frames`' grayscale strip. */
export interface GrayStrip {
  width: number
  height: number
  data: Uint8Array
}

/**
 * The app theme's green Home glyph (#2B4221) in grayscale, and how far video
 * compression may move it. A grayscale frame cannot tell the green from
 * another mid-dark gray, so the band is the glyph's own row through the bar.
 */
export const HOME_GLYPH_GRAY = 55
const GLYPH_TOLERANCE = 23

/**
 * The Home glyph's horizontal centre, in window points, in each frame. Each
 * row of a turned strip is one column of the crop, left to right.
 */
export function homeGlyphCenters(
  frames: GrayStrip[],
  crop: GlyphCrop,
  scale: number,
  window: Box
): number[] {
  return frames.map((frame, index) => {
    let sum = 0
    let count = 0
    for (let row = 0; row < frame.height; row++)
      for (let column = 0; column < frame.width; column++) {
        const value = frame.data[row * frame.width + column]
        if (Math.abs(value - HOME_GLYPH_GRAY) < GLYPH_TOLERANCE) {
          sum += row
          count++
        }
      }
    assert(count >= 8, `Home glyph faded in frame ${index + 1}`)
    return window.x + (crop.x + sum / count) / scale
  })
}

/**
 * Track the selected Home glyph across the recording's frames. A fade or a
 * position between the expanded and compact endpoints is an animated frame.
 */
export function assertCompactSnap(
  centers: number[],
  full: Box,
  compact: Box
): void {
  assert(centers.length >= 6, 'captured full frames around the transition')
  const first = centers[0]
  const final = centers[centers.length - 1]
  assert(
    Math.abs(first - (full.x + full.width / 2)) < 9 &&
      Math.abs(final - (compact.x + compact.width / 2)) < 9 &&
      final - first > 12,
    'captured expanded and compact Home positions'
  )
  const changed = centers.findIndex(center => Math.abs(center - first) > 2)
  assert(
    changed >= 1 && centers.length - changed >= 3,
    'captured the change and resting compact frames'
  )
  for (const [index, center] of centers.entries()) {
    assert(
      Math.abs(center - (index < changed ? first : final)) <= 2,
      `Home passed through an intermediate position in frame ${index + 1}`
    )
  }
}
