import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { BoxScore } from '../../../src/common/api'
import { type SeenBoxRead, unaskedReads } from './boxReadsLogic'

/** A box built `second` seconds into the game, or one still pending. */
const box = (second: number | 'pending'): BoxScore => ({
  batting: [],
  pitching: [],
  stats:
    second === 'pending'
      ? { status: 'pending', detail: null, builtAt: null }
      : {
          status: 'built',
          detail: null,
          builtAt: new Date(second * 1000).toISOString()
        }
})
/** A read answered 0.1 s after it went out. */
const read = (at: number, answer?: BoxScore): SeenBoxRead => ({
  at,
  end: { at: at + 0.1, box: answer }
})
const opening = read(0, box(1))

describe('the box reads a page had no reason for', () => {
  it('names a read that follows neither a build nor a late wait', () => {
    expect(unaskedReads([opening], [], [])).deep.equals([0])
    expect(
      unaskedReads([opening, read(10.2, box(10)), read(12, box(10))], [10], [9])
    ).deep.equals([0, 12])
  })

  it('takes one late read after a play no build was announced for, a wait apart', () => {
    const late = [opening, read(16, box(1)), read(18, box(1))]
    expect(unaskedReads(late, [], [10])).deep.equals([0, 18])
    expect(unaskedReads([opening, read(14, box(1))], [], [10])).deep.equals([
      0, 14
    ])
    // The build was announced: its own read answers the play.
    expect(
      unaskedReads(
        [opening, read(11, box(11)), read(17.2, box(11))],
        [11],
        [10]
      )
    ).deep.equals([0, 17.2])
  })

  it('takes one late read after a build’s own read that lacks the build', () => {
    for (const lacking of [box(1), box('pending'), undefined]) {
      const own = read(11, lacking)
      const reads = [opening, own, read(17.1, lacking), read(23.3, lacking)]
      expect(unaskedReads(reads, [11], [10])).deep.equals([0, 23.3])
      expect(
        unaskedReads([opening, own, read(16, box(11))], [11], [10]),
        'too soon'
      ).deep.equals([0, 16])
    }
  })

  it('compares a build’s own read with the box had as the build was announced', () => {
    // The first build's read answers with the second, announced after it.
    const second = [
      opening,
      read(11, box(12)),
      read(12, box(12)),
      read(18.2, box(12))
    ]
    expect(unaskedReads(second, [11, 11.5], [10])).deep.equals([0])
    // That answer came after the second notice: the page did not have it.
    const slow = { at: 11, end: { at: 11.8, box: box(12) } }
    expect(
      unaskedReads([opening, slow, ...second.slice(2)], [11, 11.5], [10])
    ).deep.equals([0, 18.2])
    // One still out says nothing.
    expect(
      unaskedReads([opening, { at: 11 }, read(18, box(12))], [11], [10])
    ).deep.equals([0, 18])
  })
})
