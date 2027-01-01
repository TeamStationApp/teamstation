import { expect } from 'chai'
import { describe, it } from 'mocha'

import { mostTakenInAFrame, pageEndFaults, type PageFrame } from './pageEnd'

describe('how the draft page goes along with its end', function () {
  // Read from the board: the end goes 256 px, the last 76 of them with the page.
  const eased = [814, 800, 771, 752, 742, 739, 738]
  /** The offsets in frames `ms` apart, the first of them drawn twice. */
  const every = (ms: number, offsets: number[]): PageFrame[] =>
    [offsets[0], ...offsets].map((y, at) => [1000 + at * ms, y])
  const faults = (offsets: number[], ms = 16.7): string[] =>
    pageEndFaults(every(ms, offsets), 994, 738)

  it('passes a page its end takes along on the ease', function () {
    expect(faults(eased)).deep.eq([])
  })

  it('passes one drawn half as often', function () {
    expect(faults([814, 771, 742, 738], 33.3)).deep.eq([])
  })

  it('fails the same steps in frames that took half as long', function () {
    expect(faults([814, 771, 742, 738])).deep.eq([
      'the page moves 43 px in a frame of 16.7 ms, where the ease moves it 35.6 at most'
    ])
  })

  for (const jump of [36, 43, 50])
    it(`fails a jump of ${jump} px on its way, in a frame of 16.7 ms`, function () {
      const to = 814 - jump
      const found = faults([814, to, to - 5, to - 8, 739, 738])
      expect(found[0]).contain(
        `the page moves ${jump} px in a frame of 16.7 ms`
      )
    })

  it('counts a slow frame for no more than the app’s clock does', function () {
    expect(faults([814, 750, 742, 738], 90)).deep.eq([
      'the page moves 64 px in a frame of 90.0 ms, where the ease moves it 58.6 at most'
    ])
  })

  it('fails a jump to the new end in one frame', function () {
    expect(faults([814, 738])).deep.eq([
      'the page moves in 1 frames',
      'the page moves 76 px in a frame of 16.7 ms, where the ease moves it 35.6 at most'
    ])
  })

  it('fails a jump with eased frames around it', function () {
    expect(faults([814, 812, 740, 739, 738])).deep.eq([
      'the page moves 72 px in a frame of 16.7 ms, where the ease moves it 35.6 at most'
    ])
  })

  it('fails a page that goes past its end and back', function () {
    expect(faults([814, 780, 750, 730, 738])).deep.eq([
      'the page goes past its new end, 738',
      'the page goes back'
    ])
  })

  it('fails a page that goes back on its way', function () {
    expect(faults([814, 790, 795, 765, 738])).deep.eq(['the page goes back'])
  })

  it('fails a page that stops short of its end', function () {
    expect(faults([814, 790, 770, 760])).deep.eq([
      'the page ends at 760, not at its new end, 738'
    ])
  })

  it('fails when the page had no need to move', function () {
    expect(pageEndFaults(every(16.7, [700]), 994, 738)).deep.eq([
      'the page could stay at 700: its new end is at 738'
    ])
  })

  it('lets a frame move the page less, the later its end reaches it', function () {
    const most = [200, 128, 76, 30].map(taken => mostTakenInAFrame(256, taken))
    expect(most).deep.eq([...most].sort((a, b) => b - a))
    expect(most[3]).lt(30)
    // The fastest 34 ms of the ease, over its middle.
    expect(most[0]).closeTo(256 * 0.396, 1)
  })
})
