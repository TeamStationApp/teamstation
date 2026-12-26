import { expect } from 'chai'

import {
  mediaAvailable,
  mediaGrid,
  mediaRows,
  mediaTileSide
} from './mediaTileLayout'

describe('media tile layout', () => {
  it('takes a third of a phone, 120 points beside a pointer and at most 160', () => {
    const side = (windowWidth: number, finePointer = false): number =>
      mediaTileSide({ windowWidth, finePointer })
    expect(side(390)).equals(130)
    expect(side(320)).equals(107)
    expect(side(1024)).equals(160)
    expect(side(1280, true)).equals(120)
    expect(side(390, true)).equals(120)
  })

  it('gives two tiles or more at least two columns, and one tile the room there is', () => {
    const grid = (
      count: number,
      side: number,
      available: number
    ): [number, number] => {
      const answer = mediaGrid({ count, side, available, gap: 4 })
      return [answer.columns, answer.side]
    }
    expect(grid(10, 130, 249)).deep.equals([2, 122])
    expect(grid(10, 130, 247)).deep.equals([2, 121])
    expect(grid(10, 120, 328)).deep.equals([2, 120])
    expect(grid(10, 160, 328)).deep.equals([2, 160])
    expect(grid(10, 130, 400)).deep.equals([3, 130])
    expect(grid(10, 130, 397.6), 'an exact fit, rounded').deep.equals([3, 129])
    expect(grid(2, 130, 900), 'no more than there are').deep.equals([2, 130])
    expect(grid(1, 130, 249)).deep.equals([1, 130])
    expect(grid(1, 130, 90)).deep.equals([1, 90])
    expect(grid(3, 130, -5)).deep.equals([2, 0])
  })

  it('has the room of the row, less what stands beside the bubble', () => {
    const room = (rowWidth: number, beside: number): number =>
      mediaAvailable({ maxWidth: 273, rowWidth, beside, inset: 24 })
    expect(room(358, 40)).equals(249)
    expect(room(288, 40)).equals(224)
    expect(room(288, 72)).equals(192)
    expect(room(20, 72)).equals(0)
  })

  it('fills the rows in order', () => {
    expect(mediaRows([1, 2, 3, 4, 5], 2)).deep.equals([[1, 2], [3, 4], [5]])
    expect(mediaRows([], 2)).deep.equals([])
  })
})
