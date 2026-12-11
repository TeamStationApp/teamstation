import { expect } from 'chai'
import { describe, it } from 'mocha'

import { EDGE_MARGIN, safeStroke, safeSwipe, safeY } from './swipeSafety'

describe('swipeSafety', function () {
  const SCREEN = { y: 0, height: 2340 }

  it('moves a point near the top or bottom inside the margin', function () {
    expect(safeY(12, SCREEN)).equals(EDGE_MARGIN)
    expect(safeY(2330, SCREEN)).equals(2340 - EDGE_MARGIN)
    // Measured from the screen's own top, wherever it starts.
    expect(safeY(50, { y: 40, height: 800 })).equals(140)
    expect(safeY(830, { y: 40, height: 800 })).equals(740)
  })

  it('leaves a point already inside the margin where it is', function () {
    expect(safeY(100, SCREEN)).equals(100)
    expect(safeY(1200, SCREEN)).equals(1200)
    expect(safeY(2240, SCREEN)).equals(2240)
  })

  it('takes the middle of a screen too short for both margins', function () {
    expect(safeY(10, { y: 0, height: 150 })).equals(75)
  })

  it('keeps both ends of a stroke off the edges', function () {
    expect(safeStroke(2320, 30, SCREEN)).deep.equals([2240, 100])
    expect(safeStroke(1700, 800, SCREEN)).deep.equals([1700, 800])
  })

  it('moves a swipe near the edges inside, and leaves one inside unchanged', function () {
    expect(
      safeSwipe(
        { startX: 500, startY: 2335, endX: 500, endY: 5, duration: 400 },
        SCREEN
      )
    ).deep.equals({
      startX: 500,
      startY: 2240,
      endX: 500,
      endY: 100,
      duration: 400
    })
    const inside = {
      startX: 500,
      startY: 1700,
      endX: 500,
      endY: 800,
      duration: 400
    }
    expect(safeSwipe(inside, SCREEN)).deep.equals(inside)
  })
})
