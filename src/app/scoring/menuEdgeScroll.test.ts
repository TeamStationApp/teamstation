import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type EdgeList,
  edgeScrolled,
  edgeSpeed,
  overflows,
  rowUnder
} from './menuEdgeScroll'

const list: EdgeList = { x: 10, y: 100, width: 180, height: 300, content: 500 }

describe('a menu scrolled by a finger held near its end', function () {
  it('scrolls down near the bottom, up near the top, and not between or outside', function () {
    const down = edgeSpeed(list, 100, 390)
    expect(down).greaterThan(0)
    expect(edgeSpeed(list, 100, 110)).equals(-down)
    for (const [x, y] of [
      [100, 250],
      [100, 359],
      [100, 141],
      [5, 390],
      [195, 390],
      [100, 401],
      [100, 99]
    ])
      expect(edgeSpeed(list, x, y), `${x}, ${y}`).equals(0)
  })
  it('leaves a list whose rows fit alone, and a middle to a very short one', function () {
    const fits = { ...list, content: 300.5 }
    expect(overflows(fits)).equals(false)
    expect(edgeSpeed(fits, 100, 390)).equals(0)
    const short = { ...list, height: 60 }
    expect(edgeSpeed(short, 100, 110)).lessThan(0)
    expect(edgeSpeed(short, 100, 130)).equals(0)
    expect(edgeSpeed(short, 100, 150)).greaterThan(0)
  })
  it('moves by the time that passed, late frames too, and stops at both ends', function () {
    const speed = edgeSpeed(list, 100, 390)
    let even = 0
    for (const ms of [16, 16, 16, 16])
      even = edgeScrolled(list, even, speed, ms)
    let late = 0
    for (const ms of [16, 40, 8]) late = edgeScrolled(list, late, speed, ms)
    expect(late).closeTo(even, 1e-9)
    expect(even).closeTo(20, 1e-9)
    expect(edgeScrolled(list, 195, speed, 1000)).equals(200)
    expect(edgeScrolled(list, 5, -speed, 1000)).equals(0)
  })
  it('knows which row is under a point of the content', function () {
    const tops = [0, 44, 88]
    expect([-1, 0, 43, 44, 90].map(y => rowUnder(tops, y))).deep.equals([
      -1, 0, 0, 1, 2
    ])
  })
})
