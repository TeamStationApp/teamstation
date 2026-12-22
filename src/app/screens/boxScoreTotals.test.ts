import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asBattingRow, asPitchingRow } from '../../common/api'
import { userIdOfGumbo } from '../../common/userId'
import { battingTotals, pitchingTotals } from './boxScoreTotals'

const batter = (
  id: number,
  line: { ab: number; h: number; r?: number; bb?: number; k?: number },
  divisionAvg: number | null = null
): ReturnType<typeof asBattingRow> =>
  asBattingRow({
    userId: userIdOfGumbo(id),
    shortName: `Batter ${id}`,
    teamId: 'away',
    pa: line.ab + (line.bb ?? 0),
    ab: line.ab,
    h: line.h,
    singles: line.h,
    doubles: 0,
    triples: 0,
    hr: id === 1 ? 1 : 0,
    bb: line.bb ?? 0,
    k: line.k ?? 0,
    r: line.r ?? 0,
    hbp: id === 2 ? 1 : 0,
    rbi: id,
    rates: {},
    divisionAvg
  })

const pitcher = (
  id: number,
  outs: number,
  ip: string
): ReturnType<typeof asPitchingRow> =>
  asPitchingRow({
    userId: userIdOfGumbo(id),
    teamId: 'home',
    ip,
    outs,
    bf: outs + 2,
    h: 1,
    hr: id === 10 ? 1 : 0,
    hbp: 0,
    r: id === 10 ? 2 : 0,
    er: id === 10 ? 1 : 0,
    bb: 1,
    k: outs - 1,
    rates: {}
  })

describe('box score totals arithmetic', function () {
  it('sums each batting count, and averages the summed hits over the summed at-bats', function () {
    const total = battingTotals([
      batter(1, { ab: 3, h: 2, r: 1, k: 1 }, 0.4),
      batter(2, { ab: 4, h: 1, bb: 1, k: 2 }, 0.1),
      batter(3, { ab: 2, h: 0, r: 1 }, 0.25)
    ])
    expect(total).deep.include({
      userId: null,
      teamId: 'away',
      ab: 9,
      h: 3,
      r: 2,
      rbi: 6,
      bb: 1,
      k: 3,
      hr: 1,
      hbp: 1,
      pa: 10
    })
    expect(total.divisionAvg).equals(3 / 9)
    // Not the mean of the division averages on the rows.
    expect(total.divisionAvg).not.equals((0.4 + 0.1 + 0.25) / 3)
  })

  it('adds nothing for a batter in the order who has not come to the plate', function () {
    // The empty line the box score draws for a batter yet to bat.
    const waiting = {
      ...batter(7, { ab: 0, h: 0 }),
      userId: null,
      hr: 0,
      rbi: 0
    }
    const total = battingTotals([batter(1, { ab: 3, h: 1 }), waiting])
    expect(total).deep.include({ ab: 3, h: 1, pa: 3, hr: 1, rbi: 1 })
    expect(total.divisionAvg).equals(1 / 3)
  })

  it('has no average with no at-bats', function () {
    const total = battingTotals([batter(4, { ab: 0, h: 0, bb: 2 })])
    expect(total.divisionAvg).equals(null)
    expect(total.bb).equals(2)
    expect(battingTotals([]).teamId).equals(null)
  })

  it('sums pitching counts and adds innings as outs', function () {
    const total = pitchingTotals([pitcher(10, 4, '1.1'), pitcher(11, 5, '1.2')])
    expect(total).deep.include({
      ip: '3.0',
      outs: 9,
      bf: 13,
      h: 2,
      r: 2,
      er: 1,
      bb: 2,
      k: 7,
      hr: 1,
      hbp: 0,
      teamId: 'home'
    })
    expect(pitchingTotals([pitcher(12, 7, '2.1')]).ip).equals('2.1')
    expect(pitchingTotals([]).ip).equals('0.0')
  })
  it('sums pitches and strikes independently and preserves unknown counts', function () {
    const one = { ...pitcher(10, 4, '1.1'), pitches: 23, strikes: 15 }
    const two = { ...pitcher(11, 5, '1.2'), pitches: 31, strikes: 20 }
    expect(pitchingTotals([one, two])).includes({ pitches: 54, strikes: 35 })
    expect(pitchingTotals([one, { ...two, strikes: null }])).includes({
      pitches: 54,
      strikes: null
    })
    expect(pitchingTotals([one, { ...two, pitches: null }])).includes({
      pitches: null,
      strikes: 35
    })
    expect(pitchingTotals([])).includes({ pitches: 0, strikes: 0 })
  })
  it('totals no LBFP, one pitcher’s or several', function () {
    const one = { ...pitcher(10, 4, '1.1'), pitches: 23, lbfp: 20 }
    const two = { ...pitcher(11, 5, '1.2'), pitches: 31, lbfp: 27 }
    expect(pitchingTotals([one])).includes({ pitches: 23, lbfp: null })
    expect(pitchingTotals([one, two])).includes({ pitches: 54, lbfp: null })
  })
  it('adds the game’s rule counts, an older line’s as none', function () {
    const total = battingTotals([
      { ...batter(1, { ab: 3, h: 1 }), hrx: 1, sacSlap: 2 },
      { ...batter(2, { ab: 2, h: 0 }), hrx: undefined, sacSlap: undefined }
    ])
    expect(total).deep.include({ hrx: 1, sacSlap: 2 })
    const one = { ...pitcher(10, 4, '1.1'), ilp: 2 }
    const two = { ...pitcher(11, 5, '1.2'), ilp: 1 }
    expect(pitchingTotals([one, two]).ilp).equals(3)
    expect(pitchingTotals([one, { ...two, ilp: null }]).ilp).equals(null)
  })
  it('adds the Team line’s runs and earned runs, and nothing else of it', function () {
    const pitchers = [pitcher(10, 4, '1.1'), pitcher(11, 5, '1.2')]
    const total = pitchingTotals(pitchers, { r: 2, er: 1 })
    expect(total).deep.include({ r: 4, er: 2, outs: 9, ip: '3.0', h: 2 })
    expect(pitchingTotals(pitchers)).deep.include({ r: 2, er: 1 })
  })
})
