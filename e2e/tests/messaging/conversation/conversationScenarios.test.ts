import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  ANDROID_COMPOSER_CURSOR,
  androidComposerPairStable,
  compareComposerFrames,
  compareIosComposerFrames,
  IOS_COMPOSER_CURSOR
} from './conversationScenarios'

const directory = mkdtempSync(join(tmpdir(), 'composer-frames-'))
let written = 0

/**
 * The Pixel 10's composer band in composition-capture, rows 1300 to 1459 of
 * two adjacent raw frames: the cursor's blink is their only difference, a
 * 5 x 53 stripe at x 206, y 1350 (y 50 here), beneath the placeholder's
 * first glyph.
 */
const PIXEL = {
  off: join(__dirname, 'fixtures', 'pixel10-composer-caret-off.png'),
  on: join(__dirname, 'fixtures', 'pixel10-composer-caret-on.png'),
  composer: { x: 170, y: 21, width: 866, height: 111 },
  viewport: { width: 1080, height: 160 }
}

/**
 * A white frame of `width` x `height` raster pixels; with `stripe`, its
 * `columns` x `rows` painted `rgb`, as a blinking cursor paints them.
 */
function frame(
  width: number,
  height: number,
  stripe?: {
    x: number
    y: number
    columns: number
    rows: number
    rgb: number[]
  }
): string {
  const png = new PNG({ width, height })
  png.data.fill(255)
  if (stripe != null)
    for (let row = stripe.y; row < stripe.y + stripe.rows; row++)
      for (let column = stripe.x; column < stripe.x + stripe.columns; column++)
        png.data.set([...stripe.rgb, 255], (row * width + column) * 4)
  const path = join(directory, String(++written) + '.png')
  writeFileSync(path, PNG.sync.write(png))
  return path
}

after(function () {
  rmSync(directory, { recursive: true, force: true })
})

describe("the composer's blinking cursor between two frames", function () {
  const android = {
    composer: { x: 170, y: 21, width: 866, height: 200 },
    viewport: { width: 1080, height: 240 },
    cursor: ANDROID_COMPOSER_CURSOR
  }
  const stripe = (
    x: number,
    y: number,
    columns: number,
    rows: number
  ): Record<string, unknown> =>
    compareComposerFrames({
      previous: frame(1080, 240),
      current: frame(1080, 240, { x, y, columns, rows, rgb: [128, 203, 196] }),
      ...android
    })

  it("accepts the Pixel 10's recorded cursor, drawn beneath the glyph's anti-aliasing", function () {
    for (const [previous, current] of [
      [PIXEL.off, PIXEL.on],
      [PIXEL.on, PIXEL.off]
    ]) {
      const comparison = compareComposerFrames({
        previous,
        current,
        composer: PIXEL.composer,
        viewport: PIXEL.viewport,
        cursor: ANDROID_COMPOSER_CURSOR
      })
      expect(comparison.accepted).equals(true)
      expect(comparison.reason).equals(
        'android cursor editable caret-sized stripe only'
      )
      expect(comparison.diffBounds).deep.equals([206, 50, 211, 103])
      expect(comparison.maximumStripeWidthPixels).equals(9)
      expect(comparison.maximumStripeHeightPixels).equals(81)
    }
  })

  it('accepts a stripe of any colour up to 9 x 81 pixels', function () {
    expect(stripe(206, 40, 9, 81).accepted).equals(true)
    expect(
      compareComposerFrames({
        previous: frame(1080, 240),
        current: frame(1080, 240, {
          x: 206,
          y: 40,
          columns: 5,
          rows: 53,
          rgb: [200, 40, 40]
        }),
        ...android
      }).accepted
    ).equals(true)
  })

  it('refuses a stripe wider than 9 pixels', function () {
    const comparison = stripe(206, 40, 10, 53)
    expect(comparison.accepted).equals(false)
    expect(comparison.reason).equals('non-caret whole-frame change')
  })

  it('refuses a stripe taller than one composer text line', function () {
    expect(stripe(206, 40, 5, 82).accepted).equals(false)
  })

  it("refuses a change outside the composer's frame", function () {
    expect(stripe(100, 40, 5, 53).accepted).equals(false)
    expect(stripe(206, 5, 5, 53).accepted).equals(false)
  })

  it('refuses a faint change outside the composer, which iOS calls glass shimmer', function () {
    const comparison = compareComposerFrames({
      previous: frame(1080, 240),
      current: frame(1080, 240, {
        x: 20,
        y: 230,
        columns: 50,
        rows: 4,
        rgb: [253, 253, 253]
      }),
      ...android
    })
    expect(comparison.accepted).equals(false)
    expect(comparison.glassShimmerPixels).equals(0)
  })

  it('keeps iOS on its blue cursor and two points plus one pixel', function () {
    const ios = {
      composer: { x: 60, y: 400, width: 280, height: 36 },
      viewport: { width: 393, height: 500 }
    }
    const blink = (columns: number, rgb: number[]): Record<string, unknown> =>
      compareComposerFrames({
        previous: frame(1179, 1500),
        current: frame(1179, 1500, {
          x: 300,
          y: 1210,
          columns,
          rows: 60,
          rgb
        }),
        ...ios,
        cursor: IOS_COMPOSER_CURSOR
      })
    expect(blink(6, [66, 107, 242]).accepted).equals(true)
    expect(blink(6, [66, 107, 242]).maximumStripeWidthPixels).equals(7)
    expect(blink(8, [66, 107, 242]).accepted).equals(false)
    expect(blink(6, [128, 203, 196]).accepted).equals(false)
    expect(
      compareIosComposerFrames({
        previous: frame(1179, 1500),
        current: frame(1179, 1500, {
          x: 300,
          y: 1210,
          columns: 6,
          rows: 60,
          rgb: [66, 107, 242]
        }),
        ...ios
      }).cursor
    ).equals('ios')
  })
})

describe('an adjacent pair of raw Android frames', function () {
  const focused = {
    geometry: { composer: PIXEL.composer },
    viewport: PIXEL.viewport
  }
  const raw = (
    path: string,
    sha256: string
  ): { path: string } & Record<string, unknown> => ({
    path,
    sha256,
    width: 1080,
    height: 160
  })

  it('is settled when its bytes are the same', function () {
    expect(
      androidComposerPairStable(raw('a.raw.jpg', 'x'), raw('b.raw.jpg', 'x'))
    ).equals(true)
  })

  it("is settled when the focused composer's cursor is its only difference", function () {
    const current = raw(PIXEL.on, 'on')
    expect(
      androidComposerPairStable(raw(PIXEL.off, 'off'), current, focused)
    ).equals(true)
    expect(current.comparison).deep.include({ accepted: true })
  })

  it('is not settled, and keeps the reason, when the frames cannot be compared', function () {
    const current = raw(PIXEL.on, 'on')
    expect(
      androidComposerPairStable(raw(PIXEL.off, 'off'), current, {
        ...focused,
        viewport: { width: 999, height: 999 }
      })
    ).equals(false)
    expect(current.comparison).deep.include({ accepted: false })
    expect(
      String((current.comparison as { error?: unknown }).error)
    ).not.equals('undefined')
  })

  it('is not settled unfocused, or from a JPEG, when the bytes differ', function () {
    expect(
      androidComposerPairStable(raw(PIXEL.off, 'off'), raw(PIXEL.on, 'on'))
    ).equals(false)
    expect(
      androidComposerPairStable(
        raw('a.raw.jpg', 'off'),
        raw(PIXEL.on, 'on'),
        focused
      )
    ).equals(false)
  })
})
