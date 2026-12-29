import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { alphaFromGrounds, overGround, topLeft } from './pageAlpha'

type Pixel = [number, number, number, number]

/** A PNG one pixel high. */
function strip(...pixels: Pixel[]): Buffer {
  const png = new PNG({ width: pixels.length, height: 1 })
  png.data = Buffer.from(pixels.flat())
  return PNG.sync.write(png)
}

const pixelsOf = (png: Uint8Array): number[] => [
  ...PNG.sync.read(Buffer.from(png)).data
]

/** The two captures of a page that paints `pixels`. */
const captured = (
  ...pixels: Pixel[]
): { black: Uint8Array; white: Uint8Array } => ({
  black: overGround(strip(...pixels), 0),
  white: overGround(strip(...pixels), 255)
})

describe('a page’s alpha from two grounds', function () {
  it('reads a clear, an opaque and a half-transparent pixel', function () {
    const alpha = alphaFromGrounds(
      captured([0, 0, 0, 0], [200, 10, 10, 255], [200, 10, 10, 128])
    )
    expect(alpha.width).equals(3)
    expect(alpha.height).equals(1)
    expect([...alpha.values]).deep.equals([0, 255, 128])
  })

  it('finds one opaque pixel among clear ones, whatever its colour', function () {
    for (const level of [0, 128, 255]) {
      const { values } = alphaFromGrounds(
        captured([0, 0, 0, 0], [level, level, level, 255], [0, 0, 0, 0])
      )
      expect(Math.max(...values), `a pixel of ${level}`).equals(255)
    }
  })

  it('reads captures whose ground was never drawn as opaque', function () {
    const same = strip([255, 255, 255, 255])
    expect([
      ...alphaFromGrounds({ black: same, white: same }).values
    ]).deep.equals([255])
  })

  it('refuses captures of two sizes', function () {
    expect(() =>
      alphaFromGrounds({
        black: strip([0, 0, 0, 255]),
        white: strip([255, 255, 255, 255], [255, 255, 255, 255])
      })
    ).to.throw('1x1 over black, 2x1 over white')
  })

  it('draws a picture over a ground, leaving its opaque pixels alone', function () {
    const picture = strip([10, 20, 30, 255], [10, 20, 30, 0])
    expect(pixelsOf(overGround(picture, 255))).deep.equals([
      10, 20, 30, 255, 255, 255, 255, 255
    ])
    expect(pixelsOf(overGround(picture, 0))).deep.equals([
      10, 20, 30, 255, 0, 0, 0, 255
    ])
  })

  it('cuts a picture to its top left', function () {
    const picture = strip([1, 2, 3, 255], [4, 5, 6, 255])
    expect(pixelsOf(topLeft(picture, { width: 1, height: 1 }))).deep.equals([
      1, 2, 3, 255
    ])
  })
})
