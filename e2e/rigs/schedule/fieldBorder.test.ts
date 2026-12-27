import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { tsBallpark } from '../../../src/app/theme/tsBallpark'
import { rgb } from '../app/tabBarLogic'
import { fieldBorder } from './fieldBorder'

const SCREEN = { x: 0, y: 0, width: 200, height: 100 }
const FIELD = { x: 20, y: 30, width: 80, height: 48 }
const INK = rgb(tsBallpark.inputBorderColor)
const PAPER = rgb(tsBallpark.inputBackgroundColor)

/**
 * A screen at `scale` pixels to a point holding a field whose top edge is
 * drawn where `drawn` says, by the point along the edge. `offset` moves the
 * edge down by part of a pixel, shading the rows it falls across.
 */
function shot(
  scale: number,
  drawn: (point: number) => boolean,
  offset = 0
): Buffer {
  const image = new PNG({
    width: Math.round(SCREEN.width * scale),
    height: Math.round(SCREEN.height * scale)
  })
  const from = Math.round(FIELD.y * scale) + offset
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const along = x / scale - FIELD.x
      const cover = Math.max(
        0,
        Math.min(y + 1, from + Math.max(1, scale)) - Math.max(y, from)
      )
      const amount =
        along >= 0 && along < FIELD.width && drawn(along) ? cover : 0
      const at = (y * image.width + x) * 4
      for (let i = 0; i < 3; i++)
        image.data[at + i] = Math.round(
          PAPER[i] + (INK[i] - PAPER[i]) * Math.min(1, amount)
        )
      image.data[at + 3] = 255
    }
  return PNG.sync.write(image)
}

const whole = (): boolean => true
const dashes = (point: number): boolean => point % 6 < 3
const read = (data: Buffer): string => fieldBorder(data, SCREEN, FIELD)

describe('fieldBorder', function () {
  for (const scale of [1, 2.625, 3]) {
    it(`tells solid from dashed at ${scale} pixels to a point`, function () {
      expect(read(shot(scale, whole))).equals('solid')
      expect(read(shot(scale, dashes))).equals('dashed')
    })
  }

  it('reads a hierarchy given in pixels', function () {
    const pixels = (box: typeof FIELD): typeof FIELD => ({
      x: box.x * 3,
      y: box.y * 3,
      width: box.width * 3,
      height: box.height * 3
    })
    expect(fieldBorder(shot(3, dashes), pixels(SCREEN), pixels(FIELD))).equals(
      'dashed'
    )
  })

  it('reads an edge that falls between two rows of pixels', function () {
    expect(read(shot(1, whole, 0.5))).equals('solid')
    expect(read(shot(1, dashes, 0.5))).equals('dashed')
    expect(read(shot(2.625, whole, 0.4))).equals('solid')
  })

  it('leaves the rounded corners out', function () {
    const straight = (point: number): boolean => point > 9 && point < 71
    expect(read(shot(3, straight))).equals('solid')
  })

  it('refuses a solid edge with one real gap', function () {
    const broken = (point: number): boolean => point < 40 || point > 43
    expect(() => read(shot(3, broken))).to.throw('neither solid nor dashed')
  })

  it('refuses an edge that is missing, and one another colour', function () {
    expect(() => read(shot(3, () => false))).to.throw('0% drawn')
    const black = PNG.sync.read(shot(3, whole))
    for (let at = 0; at < black.data.length; at++)
      if (at % 4 !== 3) black.data[at] = 0
    expect(() => read(PNG.sync.write(black))).to.throw('0% drawn')
  })

  it('refuses a field whose top edge is off the screen', function () {
    expect(() =>
      fieldBorder(shot(1, whole), SCREEN, { ...FIELD, y: -10 })
    ).to.throw('not on the screen')
  })
})
