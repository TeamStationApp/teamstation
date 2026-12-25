import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import type { ViewNode } from './longListsLogic'
import { inkIn, titleDrawn } from './titleDrawn'

const SCREEN = { x: 0, y: 0, width: 402, height: 874 }
const PAGE = { x: 16, y: 126, width: 120, height: 34 }
const HEADER = { x: 64, y: 71, width: 265, height: 23 }

/** A screen half the tree's size, light, with a letter of `level` in each box. */
function shot(...letters: Array<[typeof PAGE, number]>): Buffer {
  const image = new PNG({ width: 201, height: 437 })
  image.data.fill(246)
  for (const [box, level] of letters)
    for (let y = box.y / 2 + 4; y < box.y / 2 + 9; y++)
      for (let x = box.x / 2 + 2; x < box.x / 2 + 8; x++) {
        const at = (Math.floor(y) * image.width + Math.floor(x)) * 4
        image.data.fill(level, at, at + 3)
      }
  return PNG.sync.write(image)
}
const nodes: ViewNode[] = [
  { id: 'root', bounds: SCREEN },
  { text: 'Notifications', bounds: PAGE },
  { text: 'Notifications', bounds: HEADER },
  { text: 'Notifications' },
  { text: 'Notifications', bounds: { ...PAGE, y: 2000 } }
]
const drawn = (...letters: Array<[typeof PAGE, number]>): string =>
  titleDrawn(shot(...letters), nodes, 'Notifications')

describe('where a title is drawn', function () {
  it('measures the ink in a box, and none where nothing is drawn', function () {
    expect(inkIn(shot([PAGE, 30]), SCREEN, PAGE)).closeTo(216, 1)
    expect(inkIn(shot(), SCREEN, PAGE)).equals(0)
    expect(inkIn(shot(), SCREEN, { ...PAGE, width: 0 })).equals(0)
  })

  it('tells one title from two, though the tree always holds both', function () {
    expect(drawn([PAGE, 30])).equals('page')
    expect(drawn([HEADER, 30])).equals('header')
    // The header's copy left half faded, as an iPhone drew it.
    expect(drawn([PAGE, 30], [HEADER, 115])).equals('both')
    expect(drawn()).equals('none')
  })
})
