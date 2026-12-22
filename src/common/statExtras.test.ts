import { expect } from 'chai'
import { describe, it } from 'mocha'

import { emptyAdvancedStats } from './advancedStats'
import {
  addStatCount,
  asStatCount,
  asStatExtras,
  emptyStatExtras,
  inningsPitched
} from './statExtras'

describe('expanded statistic details', function () {
  it('retains complete counts and cleans absent detail as unknown', function () {
    const extra = emptyStatExtras()
    expect(asStatExtras(extra)).deep.equals(extra)
    expect(asStatExtras({}).pitches).equals(null)
    expect(asStatCount(0)).equals(0)
    for (const value of [-1, 0.5, NaN, Infinity, '1'])
      expect(() => asStatCount(value)).throws()
  })
  it('reads the counts the rules added as 0 on a row built before them', function () {
    const { ilp, hrx, sacSlap, ...older } = emptyStatExtras()
    expect([ilp, hrx, sacSlap]).deep.equals([0, 0, 0])
    expect(asStatExtras(older)).deep.include({ ilp: 0, hrx: 0, sacSlap: 0 })
    expect(asStatExtras({ ...older, ilp: 2, hrx: 1, sacSlap: 3 })).deep.include(
      { ilp: 2, hrx: 1, sacSlap: 3 }
    )
    for (const key of ['ilp', 'hrx', 'sacSlap'])
      expect(() => asStatExtras({ ...older, [key]: -1 }), key).throws()
  })
  it('reads a row built before LBFP and the advanced counts as unknown', function () {
    const { lbfp, advanced, ...older } = emptyStatExtras()
    expect([lbfp, advanced]).deep.equals([null, null])
    expect(asStatExtras(older)).deep.include({ lbfp: null, advanced: null })
    const counted = { ...older, lbfp: 41, advanced: emptyAdvancedStats() }
    expect(asStatExtras(counted)).deep.equals(counted)
    expect(() => asStatExtras({ ...older, lbfp: -1 })).throws()
    expect(() => asStatExtras({ ...older, advanced: {} })).throws()
  })
  it('propagates unknown totals', function () {
    expect(addStatCount(2, 3)).equals(5)
    expect(addStatCount(null, 3)).equals(null)
    expect(addStatCount(2, undefined)).equals(null)
  })
})

describe('innings pitched', function () {
  it('writes innings the way a box score does', function () {
    expect(inningsPitched(0)).equals('0.0')
    expect(inningsPitched(5)).equals('1.2')
    expect(inningsPitched(18)).equals('6.0')
  })
})
