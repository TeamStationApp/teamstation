import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  type CardBox,
  fadingRows,
  pixelsBelow,
  shadowDepths,
  shadowReach,
  widestApart
} from './cardShadowLogic'

const PAPER = [245, 247, 241]
/** How much darker than the page each row below a card is. */
const FADE = [13, 10, 8, 5, 3, 2, 1, 0]

/**
 * A window 40 points wide with two cards, the first with its shadow and the
 * second with `second` of its rows, drawn at `scale` pixels a point.
 */
function shot(second: number, scale = 1): Uint8Array {
  const image = new PNG({ width: 40 * scale, height: 60 * scale })
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const row = Math.floor(y / scale)
      const below = row < 30 ? row - 11 : row - 41
      const dark =
        below >= 0 && below < (row < 30 ? FADE.length : second)
          ? FADE[below]
          : 0
      const at = (y * image.width + x) * 4
      PAPER.forEach((channel, i) => {
        image.data[at + i] = channel - dark
      })
      image.data[at + 3] = 255
    }
  return PNG.sync.write(image)
}
const upper: CardBox = { left: 4, right: 36, bottom: 10.4 }
const lower: CardBox = { ...upper, bottom: 40.4 }

describe('a card’s bottom shadow in a screenshot', function () {
  it('reads the same shadow below two cards, at one pixel a point and at two', function () {
    for (const scale of [1, 2]) {
      const png = shot(FADE.length, scale)
      const above = pixelsBelow(png, 40, { ...upper, bottom: 11 })
      const last = pixelsBelow(png, 40, { ...lower, bottom: 41 })
      expect(above).has.length(3)
      expect(above[0]).has.length(8 * scale)
      expect(shadowDepths(above)).deep.equals([13, 13, 13])
      expect(widestApart(last, above)).equals(0)
    }
  })

  it('leaves out the row the card’s edge half covers', function () {
    const [strip] = pixelsBelow(shot(FADE.length), 40, upper)
    expect(strip[0]).deep.equals(PAPER.map(channel => channel - 13))
  })

  it('tells a shadow cut off at the card’s edge, whole or in part', function () {
    const above = pixelsBelow(shot(0), 40, upper)
    const none = pixelsBelow(shot(0), 40, lower)
    expect(shadowDepths(none)).deep.equals([0, 0, 0])
    expect(widestApart(none, above)).equals(13)
    expect(widestApart(pixelsBelow(shot(2), 40, lower), above)).equals(8)
  })

  it('counts the rows a shadow takes to fade', function () {
    const whole = pixelsBelow(shot(0), 40, upper)
    expect(fadingRows(whole)).deep.equals([7, 7, 7])
    expect(fadingRows(pixelsBelow(shot(2), 40, lower))).deep.equals([2, 2, 2])
    expect(fadingRows(pixelsBelow(shot(0), 40, lower))).deep.equals([0, 0, 0])
  })

  it('reads how far below its box a computed shadow draws', function () {
    expect(shadowReach('none')).equals(0)
    expect(shadowReach('rgba(28, 35, 24, 0.1) 0px 2px 6px 0px')).equals(8)
    expect(
      shadowReach(
        'rgba(0, 0, 0, 0.2) 0px 1px 2px 0px, rgb(1, 2, 3) 0px 4px 12px -1.5px'
      )
    ).equals(14.5)
    // One drawn wholly above the box, or inside it, draws nothing below.
    expect(shadowReach('rgb(0, 0, 0) 0px -9px 4px 0px')).equals(0)
    expect(shadowReach('rgb(0, 0, 0) 0px 9px 4px 0px inset')).equals(0)
    expect(() => shadowReach('0 2px 6px red')).throws(/Not a computed/)
  })

  it('refuses a card with no room below it in the window', function () {
    expect(() => pixelsBelow(shot(0), 40, { ...lower, bottom: 55 })).throws(
      /too low/
    )
  })
})
