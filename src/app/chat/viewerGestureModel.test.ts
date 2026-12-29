import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  closes,
  dragged,
  heldWithin,
  sharpScale,
  shrunk,
  zoomedAbout,
  zoomOf
} from './viewerGestureModel'

describe('the arithmetic of a full-screen photo', () => {
  it('zooms from its fitted size to four times that, and is pressed only a little below it', () => {
    expect(zoomOf(1, 2)).equals(2)
    expect(zoomOf(2, 9)).equals(4)
    expect(zoomOf(2, 0.5)).equals(1)
    expect(zoomOf(1, 0.8)).equals(0.9)
    expect(zoomOf(1, 0)).equals(0.7)
  })

  it('keeps the point under the fingers where it is', () => {
    expect(
      zoomedAbout({ x: 200, y: 400 }, { x: 100, y: 300 }, 1, 2.5)
    ).deep.equals({ x: 350, y: 550 })
    const about = { x: 40, y: 90 }
    const there = zoomedAbout({ x: 10, y: 20 }, about, 2, 3)
    expect(zoomedAbout(there, about, 3, 2)).deep.equals({ x: 10, y: 20 })
  })

  it('leaves no gap beside a photo longer than the window, and a shorter one where it rests', () => {
    expect(heldWithin(700, 195, 800, 390)).equals(400)
    expect(heldWithin(-900, 195, 800, 390)).equals(-10)
    expect(heldWithin(120, 195, 800, 390)).equals(120)
    expect(heldWithin(120, 195, 300, 390)).equals(195)
    // Enlarged past the room it rests in, it is brought within the window.
    expect(heldWithin(0, 300, 800, 844)).equals(400)
    // Where one rule ends the other begins.
    expect(heldWithin(0, 300, 844, 844)).equals(422)
    expect(heldWithin(0, 300, 844.01, 844)).closeTo(422, 0.1)
  })

  it('closes past 120 points or by a fling down, and not otherwise', () => {
    expect(closes(121, 0)).equals(true)
    expect(closes(119, 0)).equals(false)
    expect(closes(30, 801)).equals(true)
    expect(closes(30, 799)).equals(false)
    expect(closes(-30, 2000)).equals(false)
  })

  it('shrinks to 0.85 as the page fades', () => {
    expect([
      dragged(-20, 800),
      dragged(180, 800),
      dragged(900, 800)
    ]).deep.equals([0, 0.5, 1])
    expect(shrunk(0)).equals(1)
    expect(shrunk(1)).equals(0.85)
  })

  it('draws an enlarged photo again only as large as it, the screen or 64 MB can use', () => {
    const fitted = { width: 390, height: 292.5 }
    const of = (width: number, height: number): number | undefined =>
      sharpScale({ width, height, fitted, density: 3 })
    // 12 megapixels: its own pixels.
    expect(of(4032, 3024)).closeTo(4032 / 1170, 0.001)
    // 48 megapixels: what 16 megapixels allow.
    const large = of(8064, 6048)!
    expect(large).closeTo(3.947, 0.001)
    expect(large * large * 1170 * 877.5).closeTo(16e6, 1)
    expect(of(1100, 825), 'smaller than its box').equals(undefined)
    expect(of(0, 0), 'not known').equals(undefined)
    expect(
      sharpScale({
        width: 9000,
        height: 9000,
        fitted: { width: 100, height: 100 },
        density: 1
      })
    ).equals(4)
    expect(
      sharpScale({
        width: 9,
        height: 9,
        fitted: { width: 0, height: 0 },
        density: 1
      })
    ).equals(undefined)
  })
})
