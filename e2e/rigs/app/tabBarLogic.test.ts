import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { type Box, chatTabPixelCount, rgb } from './tabBarLogic'

/** A PNG of `width` by `height` pixels, each painted by `paint`. */
function png(
  width: number,
  height: number,
  paint: (x: number, y: number) => string
): Buffer {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgb(paint(x, y))
      const at = 4 * (y * width + x)
      image.data[at] = r
      image.data[at + 1] = g
      image.data[at + 2] = b
      image.data[at + 3] = 255
    }
  return PNG.sync.write(image)
}

/** A 100 by 50 point window at twice the scale. */
const FRAME: Box = { x: 0, y: 0, width: 100, height: 50 }

describe('the Chat tab pixel count', function () {
  const chat: Box = { x: 60, y: 10, width: 20, height: 30 }

  it('counts no badge on a light tab', function () {
    const shot = png(200, 100, () => '#F4F4F4')
    expect(chatTabPixelCount(shot, FRAME, chat)).deep.equals({
      red: 0,
      lightFraction: 1
    })
  })

  it('counts a red badge in square points', function () {
    // A 10 by 10 pixel badge at twice the scale: 25 square points.
    const shot = png(200, 100, (x, y) =>
      x >= 140 && x < 150 && y >= 20 && y < 30 ? '#FF3B30' : '#F4F4F4'
    )
    const counted = chatTabPixelCount(shot, FRAME, chat)
    expect(counted.red).equals(25)
    expect(counted.lightFraction).closeTo(2300 / 2400, 1e-9)
  })

  it('ignores a badge outside the Chat frame', function () {
    const shot = png(200, 100, (x, y) =>
      x < 20 && y < 20 ? '#FF3B30' : '#F4F4F4'
    )
    expect(chatTabPixelCount(shot, FRAME, chat).red).equals(0)
  })
})
