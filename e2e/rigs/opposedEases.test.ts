import { expect } from 'chai'
import { describe, it } from 'mocha'

import type {
  Box,
  MotionFlag,
  MotionFrame,
  MotionSamples
} from '../core/motion'
import { opposedEases } from './opposedEases'

const CARD = 'early-warnings'

/** A card at `[top, height]` in each frame. */
function card(...places: Array<[number, number] | null>): MotionSamples {
  return {
    viewport: { width: 1280, height: 900 },
    tracks: { a: { label: CARD, text: false } },
    frames: places.map((place, i): MotionFrame => {
      if (place === null) return { t: i * 50, boxes: {} }
      const box: Box = [0, place[0], 600, place[1], 1, 1]
      return { t: i * 50, boxes: { a: box } }
    })
  }
}

/** What the checker says of the card's bottom from the first frame to the next. */
function snap(
  from: number,
  to: number,
  more: Partial<MotionFlag> = {}
): MotionFlag {
  return {
    kind: 'snap',
    elements: [CARD],
    tracks: ['a'],
    frames: [0, 1],
    times: [0, 50],
    edge: 'bottom',
    from,
    to,
    px: Math.abs(to - from),
    detail: `${CARD}'s bottom jumped`,
    ...more
  }
}

describe('opposedEases', () => {
  it('takes a card that opens as the row above it closes', () => {
    // As recorded: 25.9 px taller, and 11.9 px up.
    const flag = snap(3524.5, 3538.5)
    expect(
      opposedEases([flag], card([3348.1, 176.4], [3336.2, 202.3]), CARD)
    ).deep.equals([flag])
  })

  it('takes the reverse, a card that closes as the row above it opens', () => {
    const flag = snap(300, 286)
    expect(
      opposedEases([flag], card([100, 200], [112, 174]), CARD)
    ).deep.equals([flag])
  })

  it('leaves a jump of one edge, with the other still', () => {
    // The height alone, then the top alone.
    expect(
      opposedEases([snap(300, 314)], card([100, 200], [100, 214]), CARD)
    ).deep.equals([])
    expect(
      opposedEases([snap(300, 314)], card([100, 200], [114, 200]), CARD)
    ).deep.equals([])
  })

  it('leaves a top and a height that move the same way', () => {
    expect(
      opposedEases([snap(300, 314)], card([100, 200], [107, 207]), CARD)
    ).deep.equals([])
  })

  it('takes 16 px together, and leaves anything larger', () => {
    const most = snap(300, 316)
    expect(opposedEases([most], card([100, 200], [90, 226]), CARD)).deep.equals(
      [most]
    )
    expect(
      opposedEases([snap(300, 316.5)], card([100, 200], [90, 226.5]), CARD)
    ).deep.equals([])
  })

  it('leaves every other flag of the same frame', () => {
    const places = card([100, 200], [90, 224])
    const others: MotionFlag[] = [
      snap(100, 90, { edge: 'top' }),
      snap(300, 314, { kind: 'reduced-slide' }),
      snap(300, 314, { elements: ['interleague-table'] }),
      snap(300, 314, { elements: [CARD, 'interleague-table'] }),
      snap(300, 314, { from: undefined }),
      snap(300, 314, { to: undefined }),
      snap(300, 314, { frames: [0, 2] }),
      snap(300, 314, { frames: [0] }),
      // Of another box than the card's.
      snap(500, 514),
      snap(300, 330)
    ]
    expect(opposedEases(others, places, CARD)).deep.equals([])
  })

  it('leaves a card that was not there in both frames', () => {
    expect(
      opposedEases([snap(300, 314)], card(null, [90, 224]), CARD)
    ).deep.equals([])
    expect(
      opposedEases([snap(300, 314)], card([100, 200], null), CARD)
    ).deep.equals([])
  })
})
