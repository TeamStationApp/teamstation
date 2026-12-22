import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  addStoredBatting,
  addStoredPitching,
  ADVANCED_BATTING_RATES,
  ADVANCED_PITCHING_RATES,
  type AdvancedBatting,
  advancedBattingLine,
  type AdvancedPitching,
  advancedPitchingLine,
  type AdvancedStats,
  asAdvancedBattingLine,
  asAdvancedPitchingLine,
  emptyAdvancedStats,
  lastBatterFirstPitch,
  type SimpleBatting,
  type SimplePitching
} from './advancedStats'

/** One row's counts as the database hands them over. */
const stored = (value: unknown): unknown => JSON.parse(JSON.stringify(value))
/** What a side's rows add up to, as the server sums them. */
const sumOf = (...rows: Array<AdvancedStats | null>): AdvancedStats | null => {
  let batting: AdvancedBatting | null = null
  let pitching: AdvancedPitching | null = null
  for (const row of rows) {
    batting = addStoredBatting(batting, stored(row?.batting ?? null))
    pitching = addStoredPitching(pitching, stored(row?.pitching ?? null))
  }
  expect(batting == null).equals(pitching == null)
  return batting == null || pitching == null ? null : { batting, pitching }
}

describe('stored advanced counts', function () {
  it('reads back what was stored', function () {
    const stats = emptyAdvancedStats()
    stats.batting.qab = 3
    stats.batting.risp.rbi = 2
    stats.pitching.fps = 7
    stats.pitching.risp.swings = 5
    stats.pitching.risp.pitches = null
    expect(sumOf(stats)).deep.equals(stats)
  })

  it('reads a count the build did not have as 0, and an unknown one as null', function () {
    const empty = emptyAdvancedStats()
    expect(addStoredBatting(null, { risp: {} })).deep.equals(empty.batting)
    expect(addStoredPitching(null, { risp: {} })).deep.equals({
      ...empty.pitching,
      risp: { ...empty.pitching.risp, pitches: null, strikes: null, kl: null }
    })
  })

  it('refuses what is no count', function () {
    const { batting, pitching } = emptyAdvancedStats()
    for (const bad of [-1, 0.5, '1']) {
      expect(() => addStoredBatting(null, { ...batting, qab: bad })).throws()
      expect(() =>
        addStoredPitching(null, {
          ...pitching,
          risp: { ...pitching.risp, kl: bad }
        })
      ).throws()
    }
    for (const bad of ['counts', 3, {}]) {
      expect(() => addStoredBatting(null, bad)).throws()
      expect(() => addStoredPitching(null, bad)).throws()
    }
  })

  it('counts to the first pitch of the last batter', function () {
    expect(lastBatterFirstPitch(80, 1)).equals(80)
    expect(lastBatterFirstPitch(80, 6)).equals(75)
    expect(lastBatterFirstPitch(null, 6)).equals(null)
    expect(lastBatterFirstPitch(80, null)).equals(null)
    expect(lastBatterFirstPitch(0, 0)).equals(null)
  })
})

describe('advanced figures', function () {
  /** One row's counts: those given, and 0 for the rest. */
  const counts = (
    batting: Partial<AdvancedBatting> = {},
    pitching: Partial<AdvancedPitching> = {}
  ): AdvancedStats => {
    const empty = emptyAdvancedStats()
    return {
      batting: { ...empty.batting, ...batting },
      pitching: { ...empty.pitching, ...pitching }
    }
  }
  const bat = (over: Partial<SimpleBatting> = {}): SimpleBatting => ({
    pa: 0,
    ab: 0,
    h: 0,
    singles: 0,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 0,
    sf: 0,
    ci: 0,
    ...over
  })
  const pit = (over: Partial<SimplePitching> = {}): SimplePitching => ({
    pitches: 0,
    strikes: 0,
    outs: 0,
    bf: 0,
    bb: 0,
    k: 0,
    ...over
  })
  const { batting: noBatting, pitching: noPitching } = emptyAdvancedStats()

  it('works out each batting rate from its own counts', function () {
    const { batting } = counts({
      pitchedPa: 16,
      pitchedQab: 6,
      battedBalls: 10,
      ld: 5,
      fb: 3,
      gb: 2,
      ps: 60,
      twoStrikeThree: 4,
      sixPitch: 2,
      risp: { ...noBatting.risp, ab: 6, h: 2 }
    })
    const line = advancedBattingLine(
      bat({
        pa: 20,
        ab: 15,
        h: 6,
        singles: 3,
        doubles: 1,
        triples: 1,
        hr: 1,
        bb: 4,
        k: 5,
        sf: 1,
        ci: 1
      }),
      batting
    )
    expect(line).deep.include({ ps: 60, ci: 1, xbh: 3, tb: 12 })
    expect(line.rates).deep.equals({
      qabPct: 0.375,
      paPerBb: 5,
      bbPerK: 0.8,
      contactPct: 0.667,
      ldPct: 0.5,
      fbPct: 0.3,
      gbPct: 0.2,
      babip: 0.5,
      baRisp: 0.333,
      psPerPa: 3.75,
      twoStrikeThreePct: 0.25,
      sixPitchPct: 0.125,
      abPerHr: 15
    })
    expect(Object.keys(line.rates)).to.have.members([...ADVANCED_BATTING_RATES])
  })

  it('works out a batter’s line with a runner in scoring position', function () {
    const { batting } = counts({
      risp: {
        ...noBatting.risp,
        pa: 11,
        ab: 8,
        h: 4,
        singles: 1,
        doubles: 1,
        triples: 1,
        hr: 1,
        bb: 1,
        hbp: 1,
        sf: 1
      }
    })
    const { risp } = advancedBattingLine(bat(), batting)
    expect(risp).deep.include({
      pa: 11,
      tb: 10,
      rates: { avg: 0.5, obp: 0.545, slg: 1.25, ops: 1.795 }
    })
  })

  it('works out each pitching rate from its own counts', function () {
    const { pitching } = counts(
      {},
      {
        ipPitches: 90,
        ipOuts: 15,
        pitchedBf: 25,
        bfPitches: 95,
        threePitchBf: 10,
        firstPitchKnown: 24,
        fps: 15,
        fpsOut: 9,
        fpsWalk: 3,
        fpsHit: 3,
        swingKnown: 80,
        swingMisses: 8,
        hardKnown: 12,
        hhb: 4,
        battedBalls: 16,
        ld: 4,
        fb: 4,
        gb: 8,
        groundOuts: 6,
        airOuts: 4,
        babipHits: 3,
        babipBalls: 12,
        risp: {
          ...noPitching.risp,
          bf: 8,
          pitchedBf: 5,
          bfPitches: 20,
          ab: 6,
          h: 3,
          bb: 1,
          k: 2,
          swingKnown: 20,
          swings: 10,
          swingMisses: 3,
          pitches: 25,
          strikes: 15
        }
      }
    )
    const line = advancedPitchingLine(
      pit({ pitches: 100, strikes: 64, outs: 18, bf: 28, bb: 4, k: 7 }),
      pitching
    )
    expect(line.rates).deep.equals({
      pPerIp: 18,
      pPerBf: 3.8,
      threePitchPct: 0.4,
      strikePct: 0.64,
      fpsPct: 0.625,
      fpsOutPct: 0.6,
      fpsWalkPct: 0.2,
      fpsHitPct: 0.2,
      bbPerInn: 0.667,
      swMissPct: 0.1,
      kPerBf: 0.25,
      kPerBb: 1.75,
      weakPct: 0.667,
      hhbPct: 0.333,
      goAo: 1.5,
      ldPct: 0.25,
      fbPct: 0.25,
      gbPct: 0.5,
      babip: 0.25,
      baRisp: 0.5
    })
    expect(Object.keys(line.rates)).to.have.members([
      ...ADVANCED_PITCHING_RATES
    ])
    expect(line.risp.rates).deep.equals({
      baa: 0.5,
      strikePct: 0.6,
      pPerBf: 4,
      swMissPct: 0.15,
      kPerBb: 2,
      kPerBf: 0.25
    })
  })

  it('leaves out every rate that divides by nothing, or by what is unknown', function () {
    const batting = advancedBattingLine(bat(), noBatting)
    expect([batting.rates, batting.risp.rates]).deep.equals([{}, {}])
    const pitching = advancedPitchingLine(pit(), noPitching)
    expect([pitching.rates, pitching.risp.rates]).deep.equals([{}, {}])
    expect(
      advancedPitchingLine(pit({ pitches: null, strikes: null }), {
        ...noPitching,
        risp: { ...noPitching.risp, pitches: null, strikes: null }
      }).rates
    ).deep.equals({})
    // A walk alone gives an on-base percentage and no slugging to add to it.
    expect(
      advancedBattingLine(bat(), {
        ...noBatting,
        risp: { ...noBatting.risp, pa: 1, bb: 1 }
      }).risp.rates
    ).deep.equals({ obp: 1 })
  })

  it('makes the weak and the hard hit balls 100% together', function () {
    for (let hhb = 0; hhb <= 7; hhb++) {
      const { rates } = advancedPitchingLine(
        pit(),
        counts({}, { hardKnown: 7, hhb }).pitching
      )
      expect(rates.weakPct! + rates.hhbPct!, `${hhb} of 7`).closeTo(1, 1e-9)
    }
  })

  it('counts P/IP over the games with pitches alone', function () {
    const pitched = counts({}, { ipPitches: 45, ipOuts: 9 })
    const both = sumOf(pitched, counts())!
    const rate = (stats: AdvancedStats, outs: number): number | undefined =>
      advancedPitchingLine(pit({ pitches: null, outs }), stats.pitching).rates
        .pPerIp
    expect(rate(pitched, 9)).equals(15)
    expect(rate(both, 24)).equals(15)
  })

  it('counts QAB% over the plate appearances with pitches, and QAB over all counted', function () {
    const total = sumOf(
      counts({ qab: 2, pitchedPa: 4, pitchedQab: 2 }),
      counts({ qab: 1 }),
      null
    )!
    const line = advancedBattingLine(bat({ pa: 9, bb: 1 }), total.batting)
    expect(line.qab).equals(3)
    expect(line.rates.qabPct).equals(0.5)
    expect(line.rates.paPerBb).equals(9)
  })

  it('sums rows with counts and without, and has none when no row has', function () {
    expect(sumOf(null, null)).equals(null)
    const one = counts(
      { qab: 1, risp: { ...noBatting.risp, rbi: 2 } },
      { fps: 3, risp: { ...noPitching.risp, pitches: 6, kl: 1 } }
    )
    expect(sumOf(null, one, null)).deep.equals(one)
    const total = sumOf(one, one)!
    expect(total.batting.qab).equals(2)
    expect(total.batting.risp.rbi).equals(4)
    expect(total.pitching.fps).equals(6)
    expect(total.pitching.risp).deep.include({ pitches: 12, strikes: 0, kl: 2 })
    // One game's unknown count leaves the total's unknown.
    const unknown = counts(
      {},
      { risp: { ...noPitching.risp, pitches: null, strikes: null, kl: null } }
    )
    expect(sumOf(one, unknown)!.pitching.risp).deep.include({
      pitches: null,
      strikes: null,
      kl: null
    })
  })

  it('reads an answered line back, and a count an older server lacks as 0', function () {
    const batting = advancedBattingLine(
      bat({ pa: 4, ab: 4, h: 1, hr: 1 }),
      counts({ qab: 1, pitchedPa: 4, pitchedQab: 1 }).batting
    )
    const pitching = advancedPitchingLine(
      pit({ pitches: 9, strikes: 6 }),
      counts({}, { fps: 2, firstPitchKnown: 3 }).pitching
    )
    const sent = (value: unknown): unknown => JSON.parse(JSON.stringify(value))
    expect(asAdvancedBattingLine(sent(batting))).deep.equals(batting)
    expect(asAdvancedPitchingLine(sent(pitching))).deep.equals(pitching)

    const { qab, risp, ...older } = batting
    const read = asAdvancedBattingLine({ ...older, risp: { rates: {} } })
    expect(read.qab).equals(0)
    expect(read.risp).deep.equals({ ...noBatting.risp, tb: 0, rates: {} })
    expect(() =>
      asAdvancedBattingLine({ ...batting, rates: { qabPct: '50%' } })
    ).throws()
  })

  it('reads past what a later server adds, of any kind, and still refuses a bad count of its own', function () {
    const later = <T extends { rates: object; risp: { rates: object } }>(
      line: T
    ): unknown => {
      const added = { share: 0.5, byInning: { first: 1 }, note: 'new' }
      return {
        ...line,
        ...added,
        rates: { ...line.rates, ...added },
        risp: {
          ...line.risp,
          ...added,
          rates: { ...line.risp.rates, ...added }
        }
      }
    }
    const batting = advancedBattingLine(bat({ pa: 1 }), noBatting)
    const pitching = advancedPitchingLine(pit(), noPitching)
    expect(asAdvancedBattingLine(later(batting))).deep.equals(batting)
    expect(asAdvancedPitchingLine(later(pitching))).deep.equals(pitching)
    expect(() => asAdvancedBattingLine({ ...batting, qab: 0.5 })).throws()
    expect(() => asAdvancedPitchingLine({ ...pitching, fps: {} })).throws()
  })
})
