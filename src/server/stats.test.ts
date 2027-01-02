import { expect } from 'chai'
import { describe, it } from 'mocha'

import { emptyAdvancedStats } from '../common/advancedStats'
import { emptyStatExtras } from '../common/statExtras'
import { BASEBALL_STAT_FLAGS } from '../common/statFlags'
import { userIdOfGumbo } from '../common/userId'
import {
  advancedTotals,
  battingLines,
  battingRates,
  lastBatterPitches,
  mbaCounts,
  opponentSplits,
  opponentSplitsByUser,
  pitchingLines,
  pitchingRates,
  type StatRow,
  withAdvancedBatting,
  withAdvancedPitching,
  withGameRules
} from './stats'

const ROBIN = 1
const SAM = 2
const TEAM = 'tem_one'

/** One game's stored line, with only the figures a test is about. */
function game(over: Partial<StatRow> = {}): StatRow {
  return {
    userId: userIdOfGumbo(ROBIN),
    teamId: TEAM,
    pa: 0,
    ab: 0,
    h: 0,
    singles: 0,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 0,
    r: 0,
    rbi: 0,
    hbp: 0,
    ci: 0,
    sf: 0,
    sh: 0,
    sb: 0,
    cs: 0,
    pitchBf: 0,
    pitchOuts: 0,
    pitchH: 0,
    pitchHr: 0,
    pitchBb: 0,
    pitchHbp: 0,
    pitchK: 0,
    pitchR: 0,
    pitchEr: 0,
    eraInnings: 6,
    ...over
  }
}

describe('stats', function () {
  it('adds a player’s games together', function () {
    const [line] = battingLines([
      game({ pa: 4, ab: 3, h: 2, bb: 1, rbi: 2 }),
      game({ pa: 3, ab: 3, h: 1, k: 2 })
    ])
    expect(line.g).equals(2)
    expect(line.pa).equals(7)
    expect(line.ab).equals(6)
    expect(line.h).equals(3)
    expect(line.bb).equals(1)
    expect(line.k).equals(2)
    expect(line.rbi).equals(2)
  })

  it('leaves out somebody who never came to bat or ran', function () {
    expect(battingLines([game({ pitchOuts: 9, pitchBf: 12 })])).deep.equals([])
  })

  it('keeps a runner who scored but never batted', function () {
    // A pinch runner has no plate appearance and a run all the same.
    const [line] = battingLines([game({ r: 1 })])
    expect(line.r).equals(1)
  })

  it('keeps players apart, and sorts by who batted most', function () {
    const lines = battingLines([
      game({ pa: 2 }),
      game({ userId: userIdOfGumbo(SAM), pa: 1 })
    ])
    expect(lines.map(line => line.userId)).deep.equals(
      [ROBIN, SAM].map(userIdOfGumbo)
    )
  })

  it('drops the team when a total spans two of them', function () {
    const [line] = battingLines([
      game({ pa: 1 }),
      game({ teamId: 'tem_two', pa: 1 })
    ])
    expect(line.teamId).equals(null)
  })

  it('breaks equal batting and pitching ranks by case-sensitive canonical id', function () {
    // These Base58 suffixes straddle uppercase/lowercase ordering.
    const ids = [33, 34, 35].map(userIdOfGumbo)
    const rows = ids.map((userId, index) =>
      game({ userId, pa: 3, h: index, pitchBf: 4, pitchOuts: 3 })
    )
    for (const order of [
      rows,
      [...rows].reverse(),
      [rows[1], rows[2], rows[0]]
    ]) {
      expect(battingLines(order)).deep.equals(battingLines(rows))
      expect(pitchingLines(order)).deep.equals(pitchingLines(rows))
      expect(battingLines(order).map(line => line.userId)).deep.equals(ids)
      expect(pitchingLines(order).map(line => line.userId)).deep.equals(ids)
    }
    const leader = game({
      userId: userIdOfGumbo(100),
      pa: 5,
      pitchOuts: 6,
      pitchBf: 8
    })
    expect(battingLines([...rows, leader])[0].userId).equals(leader.userId)
    expect(pitchingLines([...rows, leader])[0].userId).equals(leader.userId)
  })

  it('works out the usual rates from the counts', function () {
    const [line] = battingLines([
      game({ pa: 5, ab: 4, h: 2, singles: 1, doubles: 1, bb: 1 })
    ])
    const rates = battingRates(line)
    expect(rates.avg).equals(0.5)
    // Three total bases over four at-bats.
    expect(rates.slg).equals(0.75)
    // Three times on base out of five chances.
    expect(rates.obp).equals(0.6)
    expect(rates.ops).equals(1.35)
  })

  it('counts a sacrifice against an on-base percentage', function () {
    const [line] = battingLines([game({ pa: 2, ab: 1, h: 1, sf: 1 })])
    expect(battingRates(line).obp).equals(0.5)
  })

  it('gives a walk an on-base percentage but still no average', function () {
    const [line] = battingLines([game({ pa: 1, bb: 1 })])
    const rates = battingRates(line)
    // Not zero: no at-bats is not the same as batting .000.
    expect(rates.avg).equals(undefined)
    expect(rates.obp).equals(1)
  })

  it('adds a pitcher’s games together, most work first', function () {
    const lines = pitchingLines([
      game({ pitchBf: 10, pitchOuts: 6, pitchEr: 1, pitchR: 2, pitchH: 3 }),
      game({ userId: userIdOfGumbo(SAM), pitchBf: 4, pitchOuts: 3 })
    ])
    expect(lines.map(line => line.userId)).deep.equals(
      [ROBIN, SAM].map(userIdOfGumbo)
    )
    expect(lines[0].outs).equals(6)
    expect(lines[0].er).equals(1)
    expect(lines[0].r).equals(2)
  })

  it('divides an ERA by the innings a game here runs', function () {
    // Six innings, not nine: two earned runs in three innings is 4.00 in this
    // league and 6.00 in the majors, and the published figures divide by six.
    const [line] = pitchingLines([
      game({
        pitchOuts: 9,
        pitchEr: 2,
        pitchH: 4,
        pitchBb: 2,
        eraInnings: 6
      })
    ])
    expect(pitchingRates(line).era).equals(4)
    expect(pitchingRates(line).whip).equals(2)
  })

  it('has no ERA for a pitcher who got nobody out', function () {
    const [line] = pitchingLines([game({ pitchBf: 2, pitchEr: 2 })])
    expect(pitchingRates(line).era).equals(undefined)
  })

  it('weights the divisor by the innings thrown under it', function () {
    // Three innings in a six-inning league and three in a nine-inning one: the
    // divisor lands between them rather than on whichever came last.
    const [line] = pitchingLines([
      game({ pitchOuts: 9, pitchEr: 1, eraInnings: 6 }),
      game({ pitchOuts: 9, pitchEr: 1, eraInnings: 9 })
    ])
    expect(line.eraInnings).equals(7.5)
    expect(pitchingRates(line).era).equals(2.5)
  })
})

describe('expanded totals', function () {
  it('sums detail counts and derives rates from denominators even with zero outs', function () {
    const extra = {
      ...emptyStatExtras(),
      appeared: true,
      gs: 1,
      pitches: 12,
      strikes: 8,
      battingKl: 1,
      kl: 2,
      pitchAb: 4,
      lob: 1,
      bk: 1,
      pitchPik: 1,
      pitchCs: 1,
      pitchSb: 2,
      wp: 1,
      roe: 1,
      fc: 1,
      pik: 1,
      firstPa: 5
    }
    const rows = [
      game({ pa: 2, sb: 2, cs: 1, pitchH: 1, extra }),
      game({
        pa: 1,
        pitchH: 2,
        extra: { ...extra, firstPa: 2, pitchAb: 6, pitchSb: 1 }
      })
    ]
    const bat = battingLines(rows)[0]
    expect(bat).includes({ roe: 2, fc: 2, pik: 2, firstPa: 2, kl: 2 })
    expect(battingRates(bat).sbPct).equals(0.667)
    const pitcher = pitchingLines(rows)[0]
    expect(pitcher).includes({
      g: 2,
      gs: 2,
      pitches: 24,
      strikes: 16,
      kl: 4,
      pitchAb: 10,
      lob: 2,
      bk: 2,
      pik: 2,
      cs: 2,
      sb: 3,
      wp: 2
    })
    expect(pitchingRates(pitcher)).deep.equals({ baa: 0.3, sbPct: 0.6 })
  })
  it('keeps legacy detail unknown and nonpitchers absent', function () {
    const rows = [
      game({ pa: 2, pitchBf: 1 }),
      game({ pa: 2, pitchBf: 1, extra: emptyStatExtras() })
    ]
    expect(battingLines(rows)[0].roe).equals(null)
    expect(battingLines(rows)[0].kl).equals(null)
    expect(pitchingLines(rows)[0]).includes({
      gs: null,
      pitches: null,
      strikes: null,
      pitchAb: null
    })
    expect(
      pitchingLines([game({ pa: 2, extra: emptyStatExtras() })])
    ).deep.equals([])
    expect(
      battingLines([game({ extra: { ...emptyStatExtras(), pik: 1 } })])
    ).has.length(1)
  })
})

describe('advanced totals', function () {
  /** A game's row with one quality at-bat of `pitchedPa`, and its pitches. */
  const counted = (pitchedPa: number, over: Partial<StatRow> = {}): StatRow => {
    const advanced = emptyAdvancedStats()
    Object.assign(advanced.batting, { qab: 1, pitchedQab: 1, pitchedPa })
    Object.assign(advanced.pitching, { fps: 1, firstPitchKnown: pitchedPa })
    return game({
      pa: pitchedPa,
      pitchBf: pitchedPa,
      extra: emptyStatExtras(),
      advancedBatting: advanced.batting,
      advancedPitching: advanced.pitching,
      ...over
    })
  }

  it('sums the counts, then rates them, rather than averaging rates', function () {
    const rows = [counted(1, { ci: 1 }), counted(3, { ci: 1 })]
    const totals = advancedTotals(rows)
    const { advanced } = withAdvancedBatting(battingLines(rows)[0], totals)
    expect(advanced).deep.include({ qab: 2, pitchedPa: 4, ci: 2 })
    expect(advanced?.rates.qabPct).equals(0.5)
    expect(
      withAdvancedPitching(pitchingLines(rows)[0], totals).advanced?.rates
        .fpsPct
    ).equals(0.5)
  })

  it('keeps players apart, and says nothing where none of the games is counted', function () {
    const sam = userIdOfGumbo(SAM)
    const rows = [
      counted(2),
      // Built before the counts, and before any detail at all.
      game({
        pa: 4,
        pitchBf: 2,
        advancedBatting: null,
        advancedPitching: null
      }),
      game({ userId: sam, pa: 3, pitchBf: 3 })
    ]
    const totals = advancedTotals(rows)
    const [robin, other] = battingLines(rows)
    expect(robin.pa).equals(6)
    expect(withAdvancedBatting(robin, totals).advanced?.rates.qabPct).equals(
      0.5
    )
    expect(withAdvancedBatting(other, totals)).deep.equals({ advanced: null })
    const pitcher = pitchingLines(rows).find(line => line.userId === sam)!
    expect(withAdvancedPitching(pitcher, totals)).deep.equals({
      advanced: null
    })
  })

  it('adds nothing to a line it was not asked for', function () {
    const rows = [counted(2)]
    expect(withAdvancedBatting(battingLines(rows)[0], undefined)).deep.equals(
      {}
    )
    expect(withAdvancedPitching(pitchingLines(rows)[0], undefined)).deep.equals(
      {}
    )
  })

  it('gives LBFP to a line one pitching row makes, and to no other', function () {
    const robin = userIdOfGumbo(ROBIN)
    const pitched = (lbfp: number | null): StatRow =>
      game({ pitchBf: 3, extra: { ...emptyStatExtras(), pitches: 20, lbfp } })
    const batted = game({ pa: 2, extra: emptyStatExtras() })
    const of = (...rows: StatRow[]): unknown =>
      lastBatterPitches(rows).get(robin)
    expect(of(pitched(17))).equals(17)
    expect(of(pitched(null))).equals(null)
    expect(of(game({ pitchBf: 3 }))).equals(null)
    // Merged from two ids: he batted under the other, or pitched under both.
    expect(of(pitched(17), batted)).equals(17)
    expect(of(batted, pitched(17))).equals(17)
    expect(of(pitched(17), pitched(9))).equals(null)
    expect(of(batted)).equals(undefined)
    expect(pitchingLines([pitched(17), pitched(9)])[0].pitches).equals(40)
  })
})

describe('stats by the game’s rules', function () {
  const MBA_FLAGS = { ...BASEBALL_STAT_FLAGS, mba: true }
  const extra = (
    over: Partial<ReturnType<typeof emptyStatExtras>>
  ): ReturnType<typeof emptyStatExtras> => ({
    ...emptyStatExtras(),
    ...over
  })

  it('counts MBA over the softball games, and only where the flags ask', function () {
    const rows = [
      game({
        ab: 4,
        h: 2,
        pa: 4,
        softballGame: true,
        extra: extra({ roe: 1 })
      }),
      game({ ab: 2, h: 1, pa: 2, extra: extra({ roe: 1 }) })
    ]
    const user = userIdOfGumbo(ROBIN)
    const [line] = battingLines(rows)
    const counts = mbaCounts(rows).get(user)
    expect(counts).deep.equals({ ab: 4, h: 2, roe: 1 })
    expect(battingRates(line, MBA_FLAGS, counts).mba).equals(0.75)
    expect(battingRates(line, BASEBALL_STAT_FLAGS, counts)).not.has.key('mba')
    expect(battingRates(line, MBA_FLAGS)).not.has.key('mba')

    // An old row's unknown reach on error leaves no MBA.
    const old = [game({ ab: 3, h: 1, pa: 3, softballGame: true, extra: null })]
    expect(mbaCounts(old).get(user)?.roe).equals(null)
    expect(
      battingRates(battingLines(old)[0], MBA_FLAGS, mbaCounts(old).get(user))
    ).not.has.key('mba')

    // No at-bats, no MBA.
    const walks = [
      game({ pa: 1, bb: 1, softballGame: true, extra: extra({ roe: 0 }) })
    ]
    expect(
      battingRates(
        battingLines(walks)[0],
        MBA_FLAGS,
        mbaCounts(walks).get(user)
      )
    ).not.has.key('mba')

    // The counts stay off the line, which every route spreads.
    for (const key of Object.keys(line))
      expect(['mbaAb', 'mbaH', 'mbaRoe']).not.includes(key)
    expect(line).to.include.keys('hrx')
  })

  it('divides ERA by the locked basis, weighted by outs', function () {
    const [seven] = pitchingLines([
      game({ pitchOuts: 3, pitchBf: 3, pitchEr: 1, eraInnings: 7 })
    ])
    expect(pitchingRates(seven).era).equals(7)
    const [both] = pitchingLines([
      game({ pitchOuts: 3, pitchBf: 3, eraInnings: 7 }),
      game({ pitchOuts: 3, pitchBf: 3, eraInnings: 6 })
    ])
    expect(both.eraInnings).equals(6.5)
  })

  it('sums the rules’ counts', function () {
    const [batting] = battingLines([
      game({ pa: 1, ab: 1, extra: extra({ hrx: 1 }) }),
      game({ pa: 1, extra: extra({ hrx: 0 }) }),
      // A row built before the counts existed adds none.
      game({ pa: 1, ab: 1, extra: null })
    ])
    expect(batting.hrx).equals(1)
    const [pitching] = pitchingLines([
      game({ pitchBf: 1, extra: extra({ ilp: 1 }) }),
      game({ pitchBf: 1, extra: extra({ ilp: 2 }) })
    ])
    expect(pitching.ilp).equals(3)
    expect(pitchingLines([game({ pitchBf: 1, extra: null })])[0].ilp).equals(
      null
    )
  })

  describe('the split by opponent division', function () {
    const against = (
      divisionId: string | null,
      divisionName: string | null,
      over: Partial<StatRow> = {}
    ): StatRow =>
      game({
        pa: 2,
        ab: 2,
        h: 1,
        softballGame: true,
        extra: extra({ roe: 1 }),
        opponentDivisionId: divisionId,
        opponentDivisionName: divisionName,
        startAt: '2026-05-01T17:00:00.000Z',
        ...over
      })

    it('splits by division, in order of name, with each MBA', function () {
      const splits = opponentSplits([
        against('div_c', 'Division C'),
        against('div_a', 'Division A', { h: 0, extra: extra({ roe: 0 }) })
      ])
      expect(splits).deep.equals([
        {
          divisionId: 'div_a',
          divisionName: 'Division A',
          startAt: '2026-05-01T17:00:00.000Z',
          ab: 2,
          h: 0,
          roe: 0,
          mba: 0
        },
        {
          divisionId: 'div_c',
          divisionName: 'Division C',
          startAt: '2026-05-01T17:00:00.000Z',
          ab: 2,
          h: 1,
          roe: 1,
          mba: 1
        }
      ])
    })

    it('gives no split for one division, and leaves out games with none recorded', function () {
      expect(
        opponentSplits([
          against('div_c', 'Division C'),
          against('div_c', 'Division C')
        ])
      ).equals(undefined)
      expect(
        opponentSplits([against('div_c', 'Division C'), against(null, null)])
      ).equals(undefined)
    })

    it('leaves out a game he did not bat in', function () {
      const pitchedOnly = { pa: 0, ab: 0, h: 0, pitchBf: 9, extra: null }
      expect(
        opponentSplits([
          against('div_c', 'Division C'),
          against('div_a', 'Division A', pitchedOnly)
        ])
      ).equals(undefined)
      const splits = opponentSplits([
        against('div_c', 'Division C'),
        against('div_a', 'Division A'),
        against('div_a', 'Division A', {
          ...pitchedOnly,
          startAt: '2026-07-01T17:00:00Z'
        })
      ])
      expect(
        splits?.map(split => [split.divisionId, split.startAt])
      ).deep.equals([
        ['div_a', '2026-05-01T17:00:00.000Z'],
        ['div_c', '2026-05-01T17:00:00.000Z']
      ])
    })

    it('dates each entry by its latest game', function () {
      const splits = opponentSplits([
        against('div_c', 'Division C', {
          startAt: new Date('2026-05-01T17:00:00Z')
        }),
        against('div_c', 'Division C', {
          startAt: '2026-06-01T17:00:00Z'
        }),
        against('div_a', 'Division A', { startAt: null })
      ])
      expect(splits?.map(split => split.startAt)).deep.equals([
        null,
        '2026-06-01T17:00:00.000Z'
      ])
    })

    it('leaves out a Baseball game', function () {
      expect(
        opponentSplits([
          against('div_c', 'Division C'),
          against('div_a', 'Division A', { softballGame: false })
        ])
      ).equals(undefined)
    })

    it('keeps two divisions of one name apart, by id', function () {
      const splits = opponentSplits([
        against('div_c26', 'Division C'),
        against('div_a', 'Division A'),
        against('div_c25', 'Division C')
      ])
      expect(splits?.map(split => split.divisionId)).deep.equals([
        'div_a',
        'div_c25',
        'div_c26'
      ])
    })

    it('splits each player who splits, in one pass', function () {
      const robin = userIdOfGumbo(ROBIN)
      const sam = userIdOfGumbo(SAM)
      const kim = userIdOfGumbo(3)
      const rows = [
        against('div_c', 'Division C'),
        against('div_a', 'Division A'),
        against('div_c', 'Division C', { userId: sam }),
        against('div_a', 'Division A', { userId: sam }),
        against('div_c', 'Division C', { userId: kim })
      ]
      let visits = 0
      const counted: Iterable<StatRow> = {
        *[Symbol.iterator]() {
          for (const row of rows) {
            visits++
            yield row
          }
        }
      }
      const splits = opponentSplitsByUser(counted)
      expect(visits).equals(rows.length)
      expect([...splits.keys()]).deep.equals([robin, sam])
      expect(splits.get(robin)).deep.equals(
        opponentSplits(rows.filter(row => row.userId === robin))
      )
      expect(splits.get(sam)).deep.equals(
        opponentSplits(rows.filter(row => row.userId === sam))
      )
    })
  })

  it('reads each row by its game’s locked rules', function () {
    const row = (gameId: string): StatRow & { gameId: string } => ({
      ...game({ eraInnings: 5 }),
      gameId
    })
    const [softball, baseball, missing] = withGameRules(
      [row('softball'), row('baseball'), row('missing')],
      new Map([
        ['softball', { softball: true }],
        ['baseball', { softball: false }]
      ])
    )
    expect(softball).deep.equals({
      ...row('softball'),
      softballGame: true,
      eraInnings: 7
    })
    expect(baseball).deep.equals(row('baseball'))
    expect(missing).deep.equals(row('missing'))
  })
})
