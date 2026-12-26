import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { middleLight } from './heroSlugs'

/** A picture 20 by 10: dark on its left half, light on its right. */
function halves(): Buffer {
  const image = new PNG({ width: 20, height: 10 })
  for (let at = 0; at < 200; at++)
    image.data.fill(at % 20 < 10 ? 40 : 240, at * 4, at * 4 + 3)
  return PNG.sync.write(image)
}

describe('the brightness of a part of a picture', () => {
  it('is the middle one of that part, whatever a few letters in it show', () => {
    const png = halves()
    expect(middleLight(png, { left: 0, top: 0, right: 10, bottom: 10 })).equals(
      40
    )
    expect(middleLight(png, { left: 10, top: 2, right: 20, bottom: 8 })).equals(
      240
    )
    // Some of the light half is in it, but less than half of it.
    expect(middleLight(png, { left: 2, top: 0, right: 14, bottom: 10 })).equals(
      40
    )
  })
})
