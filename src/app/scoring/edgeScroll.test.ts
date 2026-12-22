import { expect } from 'chai'
import { describe, it } from 'mocha'

import { advanceEdgeScroll, edgeScrollVelocity } from './edgeScroll'

describe('edge scrolling', function () {
  it('moves the page by its speed over the frame’s time', function () {
    expect(advanceEdgeScroll(100, 150, 16, 1000)).closeTo(102.4, 1e-9)
    expect(advanceEdgeScroll(100, -38, 100, 1000)).closeTo(96.2, 1e-9)
  })
  it('stops at the top and at the end of the content', function () {
    expect(advanceEdgeScroll(1, -150, 16, 1000)).equals(0)
    expect(advanceEdgeScroll(999, 150, 16, 1000)).equals(1000)
    // Content shorter than the page never scrolls.
    expect(advanceEdgeScroll(0, 150, 16, -40)).equals(0)
  })
  it('leaves the offset as it is at no speed', function () {
    expect(advanceEdgeScroll(321, 0, 16, 1000)).equals(321)
    expect(advanceEdgeScroll(321, 0, 16, 10)).equals(321)
  })
  it('gives no speed inside the band, a slow one up to the edge and more past it', function () {
    expect(edgeScrollVelocity(200, 100, 300)).equals(0)
    expect(edgeScrollVelocity(287, 100, 300)).equals(0)
    expect(edgeScrollVelocity(288, 100, 300)).equals(38)
    expect(edgeScrollVelocity(300, 100, 300)).equals(38)
    expect(edgeScrollVelocity(330, 100, 300)).equals(94)
    expect(edgeScrollVelocity(500, 100, 300)).equals(150)
    expect(edgeScrollVelocity(113, 100, 300)).equals(0)
    expect(edgeScrollVelocity(112, 100, 300)).equals(-38)
    expect(edgeScrollVelocity(70, 100, 300)).equals(-94)
    expect(edgeScrollVelocity(-100, 100, 300)).equals(-150)
  })

  it('goes no further than the content, and pulls back no page already past it', () => {
    expect(advanceEdgeScroll(990, 150, 100, 1000)).equals(1000)
    expect(advanceEdgeScroll(1200, 150, 16, 1000)).equals(1200)
    expect(advanceEdgeScroll(1200, -150, 100, 1000)).closeTo(1185, 1e-9)
  })
})
