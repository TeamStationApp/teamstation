import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asBattingRow, asPitchingRow } from '../../common/api'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  withAdvancedBatting,
  withAdvancedPitching
} from '../../test/advancedLines'
import {
  advancedBattingColumnsFor,
  advancedPitchingColumnsFor,
  battingColumns,
  battingColumnsFor,
  pitchingColumns,
  pitchingColumnsFor,
  rispBattingColumnsFor,
  rispPitchingColumnsFor,
  type StatColumn,
  statColumnWidths,
  textWidth
} from './statColumns'

/** Each column's label and its figure for `row`, as a table cell draws it. */
function formatted<T>(
  row: T,
  columns: Array<StatColumn<T>>
): Array<{ label: string; value: string }> {
  return columns.map(column => ({
    label: column.label,
    value: column.value(row)
  }))
}

export const battingFixture = asBattingRow({
  userId: userIdOfGumbo(101),
  gumboId: 101,
  shortName: 'Alex L',
  teamId: 'demo-hawks',
  g: 2,
  pa: 8,
  ab: 6,
  h: 3,
  singles: 1,
  doubles: 1,
  triples: 0,
  hr: 1,
  bb: 1,
  k: 2,
  kl: 1,
  r: 2,
  rbi: 3,
  hbp: 1,
  sb: 2,
  cs: 1,
  sf: 0,
  sh: 0,
  roe: 0,
  fc: 1,
  pik: 0,
  rates: { avg: 0.5, obp: 0.625, ops: 1.792, slg: 1.167, sbPct: 0.667 }
})
export const pitchingFixture = asPitchingRow({
  userId: userIdOfGumbo(102),
  gumboId: 102,
  shortName: 'Babe R',
  teamId: 'demo-hawks',
  g: 2,
  gs: 1,
  ip: '5.2',
  outs: 17,
  bf: 25,
  pitches: 82,
  strikes: 53,
  h: 4,
  hr: 1,
  hbp: 1,
  r: 3,
  er: 2,
  bb: 2,
  k: 6,
  kl: 2,
  lob: 3,
  bk: 0,
  pik: 1,
  cs: 1,
  sb: 2,
  wp: 1,
  rates: { era: 2.12, whip: 1.06, baa: 0.182, sbPct: 0.667 }
})

describe('expanded statistics columns', function () {
  it('formats every batting statistic in the requested order', function () {
    expect(battingColumns.map(c => c.label).join(' ')).equals(
      'GP PA AB AVG OBP OPS SLG H 1B 2B 3B HR RBI R BB SO K-L HBP SAC SF ROE FC SB SB% CS PIK'
    )
    expect(
      formatted(battingFixture, battingColumns).map(c => c.value)
    ).deep.equals([
      '2',
      '8',
      '6',
      '.500',
      '.625',
      '1.792',
      '1.167',
      '3',
      '1',
      '1',
      '0',
      '1',
      '3',
      '2',
      '1',
      '2',
      '1',
      '1',
      '0',
      '0',
      '0',
      '1',
      '2',
      '66.7%',
      '1',
      '0'
    ])
  })
  it('formats every pitching statistic with unavailable official decisions', function () {
    expect(pitchingColumns.map(c => c.label).join(' ')).equals(
      'IP GP GS BF #P S W L SV SVO BS SV% H R ER BB SO K-L HBP ERA WHIP LOB BK PIK CS SB SB% WP BAA'
    )
    expect(
      formatted(pitchingFixture, pitchingColumns).map(c => c.value)
    ).deep.equals([
      '5.2',
      '2',
      '1',
      '25',
      '82',
      '53',
      '—',
      '—',
      '—',
      '—',
      '—',
      '—',
      '4',
      '3',
      '2',
      '2',
      '6',
      '2',
      '1',
      '2.12',
      '1.06',
      '3',
      '0',
      '1',
      '1',
      '2',
      '66.7%',
      '1',
      '.182'
    ])
  })
  it('has LBFP straight after #P where each row is one game, and nowhere else', function () {
    const single = pitchingColumnsFor(BASEBALL_STAT_FLAGS, { singleGame: true })
    expect(single.map(c => c.label).join(' ')).equals(
      pitchingColumns
        .map(c => c.label)
        .join(' ')
        .replace('#P S', '#P LBFP S')
    )
    const lbfp = single.find(c => c.label === 'LBFP')!
    expect(lbfp.value({ ...pitchingFixture, lbfp: 71 })).equals('71')
    expect(lbfp.value({ ...pitchingFixture, lbfp: 0 })).equals('0')
    // A total, and a game whose pitches are not all known, have none.
    expect(lbfp.value({ ...pitchingFixture, lbfp: null })).equals('—')
    expect(lbfp.value({ ...pitchingFixture, lbfp: undefined })).equals('—')
    for (const columns of [
      pitchingColumns,
      pitchingColumnsFor(BASEBALL_STAT_FLAGS, {}),
      pitchingColumnsFor(BASEBALL_STAT_FLAGS, { singleGame: false })
    ])
      expect(columns.map(c => c.label)).not.includes('LBFP')
  })
  it('allows a head at least the width of its letters', function () {
    expect(textWidth('LBFP', 12)).equals(36)
    expect(textWidth('LBFP', 12, 1)).equals(39)
  })
  it('distinguishes missing detail and denominators from recorded zero', function () {
    const batting = formatted(
      asBattingRow({ ...battingFixture, roe: null, rates: {} }),
      battingColumns
    )
    expect(batting.find(c => c.label === 'AVG')?.value).equals('—')
    expect(batting.find(c => c.label === 'ROE')?.value).equals('—')
    expect(batting.find(c => c.label === 'SB%')?.value).equals('—')
    const pitching = formatted(
      asPitchingRow({ ...pitchingFixture, pitches: null, rates: {} }),
      pitchingColumns
    )
    for (const label of ['#P', 'ERA', 'WHIP', 'BAA', 'SB%'])
      expect(pitching.find(c => c.label === label)?.value).equals('—')
  })
})

describe('statistics columns by the games’ rules', function () {
  const IPRIDE: StatFlags = {
    stealing: false,
    hitBatter: false,
    bunting: false,
    balk: false,
    wildPitch: false,
    illegalPitch: true,
    homeRunLimit: true,
    sacrificeSlap: true,
    mba: true
  }
  const labels = <T>(columns: Array<StatColumn<T>>): string =>
    columns.map(column => column.label).join(' ')

  it('draws Baseball’s columns as they always were', function () {
    expect(battingColumnsFor(BASEBALL_STAT_FLAGS)).deep.equals(battingColumns)
    expect(pitchingColumnsFor(BASEBALL_STAT_FLAGS)).deep.equals(pitchingColumns)
  })

  it('draws iPride’s columns: MBA, HRX, SAC-SL and ILP, without the rules it lacks', function () {
    expect(labels(battingColumnsFor(IPRIDE))).equals(
      'GP PA AB AVG MBA OBP OPS SLG H 1B 2B 3B HR HRX RBI R BB SO K-L SF SAC-SL ROE FC'
    )
    expect(labels(pitchingColumnsFor(IPRIDE))).equals(
      'IP GP GS BF #P S W L SV SVO BS SV% H R ER BB SO K-L ERA WHIP LOB ILP BAA'
    )
  })

  it('formats the new figures, and an unknown one as a dash', function () {
    const row = asBattingRow({
      ...battingFixture,
      hrx: 2,
      sacSlap: 1,
      rates: { ...battingFixture.rates, mba: 0.75 }
    })
    const batting = formatted(row, battingColumnsFor(IPRIDE))
    const value = (label: string): string | undefined =>
      batting.find(c => c.label === label)?.value
    expect([value('MBA'), value('HRX'), value('SAC-SL')]).deep.equals([
      '.750',
      '2',
      '1'
    ])
    expect(
      formatted(asBattingRow(battingFixture), battingColumnsFor(IPRIDE)).find(
        c => c.label === 'MBA'
      )?.value
    ).equals('—')
    const pitching = (ilp: number | null): string | undefined =>
      formatted(
        asPitchingRow({ ...pitchingFixture, ilp }),
        pitchingColumnsFor(IPRIDE)
      ).find(c => c.label === 'ILP')?.value
    expect(pitching(3)).equals('3')
    expect(pitching(null)).equals('—')
  })

  it('shows each rule’s column on its own', function () {
    const only = (change: Partial<StatFlags>): string =>
      labels(battingColumnsFor({ ...BASEBALL_STAT_FLAGS, ...change })) +
      ' / ' +
      labels(pitchingColumnsFor({ ...BASEBALL_STAT_FLAGS, ...change }))
    expect(only({ balk: false })).not.includes(' BK ')
    expect(only({ wildPitch: false })).not.includes(' WP ')
    expect(only({ bunting: false }).split(' / ')[0]).not.includes(' SAC ')
    expect(only({ hitBatter: false })).not.includes('HBP')
    expect(only({ sacrificeSlap: true })).includes(' SF SAC-SL ')
    expect(only({ homeRunLimit: true })).includes(' HR HRX ')
  })
})

describe('advanced statistics columns', function () {
  const labels = <T>(columns: Array<StatColumn<T>>): string =>
    columns.map(column => column.label).join(' ')
  /** Each column as "label figure", in order. */
  const figures = <T>(row: T, columns: Array<StatColumn<T>>): string[] =>
    formatted(row, columns).map(({ label, value }) => `${label} ${value}`)
  const batter = withAdvancedBatting(battingFixture, {
    qab: 5,
    pitchedPa: 8,
    pitchedQab: 5,
    hardKnown: 4,
    hhb: 3,
    battedBalls: 4,
    ld: 2,
    fb: 1,
    gb: 1,
    lob: 3,
    twoOutRbi: 2,
    ps: 34,
    twoStrikeThree: 2,
    sixPitch: 1,
    gidp: 1,
    risp: {
      pa: 4,
      ab: 3,
      h: 2,
      singles: 1,
      doubles: 1,
      rbi: 3,
      k: 1,
      bb: 1
    }
  })
  const pitcher = withAdvancedPitching(pitchingFixture, {
    ipPitches: 82,
    ipOuts: 17,
    pitchedBf: 25,
    bfPitches: 82,
    threePitchBf: 10,
    leadoffOut: 4,
    firstTwoOut: 2,
    cleanInnings: 1,
    shortInnings: 2,
    noWalkInnings: 3,
    firstPitchKnown: 25,
    fps: 15,
    fpsOut: 9,
    fpsWalk: 1,
    fpsHit: 3,
    walksScored: 1,
    leadoffWalks: 1,
    leadoffWalksScored: 0,
    swingKnown: 80,
    swingMisses: 8,
    hardKnown: 15,
    hhb: 6,
    battedBalls: 16,
    ld: 4,
    fb: 4,
    gb: 8,
    groundOuts: 6,
    airOuts: 4,
    babipHits: 3,
    babipBalls: 15,
    risp: {
      pitches: 30,
      strikes: 18,
      kl: 1,
      bf: 8,
      pitchedBf: 8,
      bfPitches: 30,
      ab: 7,
      h: 2,
      hr: 0,
      bb: 1,
      k: 3,
      hbp: 0,
      swingKnown: 30,
      swings: 14,
      swingMisses: 3,
      firstPitchKnown: 8,
      fps: 5
    }
  })

  it('formats every advanced batting statistic in order', function () {
    expect(
      figures(batter, advancedBattingColumnsFor(BASEBALL_STAT_FLAGS))
    ).deep.equals([
      'GP 2',
      'PA 8',
      'AB 6',
      'QAB 5',
      'QAB% 62.5%',
      'PA/BB 8.00',
      'BB/K 0.50',
      'C% 66.7%',
      'HHB 3',
      'LD% 50.0%',
      'FB% 25.0%',
      'GB% 25.0%',
      'BABIP .667',
      'BA/RISP .667',
      'LOB 3',
      '2OUTRBI 2',
      'XBH 2',
      'TB 7',
      'PS 34',
      'PS/PA 4.25',
      '2S+3 2',
      '2S+3% 25.0%',
      '6+ 1',
      '6+% 12.5%',
      'AB/HR 6.00',
      'GIDP 1',
      'GITP 0',
      'CI 0'
    ])
  })

  it('formats every advanced pitching statistic in order', function () {
    expect(
      figures(pitcher, advancedPitchingColumnsFor(BASEBALL_STAT_FLAGS))
    ).deep.equals([
      'IP 5.2',
      'BF 25',
      'P/IP 14.47',
      'P/BF 3.28',
      '<3% 40.0%',
      'LOO 4',
      '1ST2OUT 2',
      '123INN 1',
      '<13 2',
      'S% 64.6%',
      'FPS% 60.0%',
      'FPSO% 60.0%',
      'FPSW% 6.7%',
      'FPSH% 20.0%',
      'BB/INN 0.35',
      '0BBINN 3',
      'BBS 1',
      'LOBB 1',
      'LOBBS 0',
      'SM% 10.0%',
      'K/BF 0.24',
      'K/BB 3.00',
      'WEAK% 60.0%',
      'HHB% 40.0%',
      'GO/AO 1.50',
      'HR 1',
      'LD% 25.0%',
      'FB% 25.0%',
      'GB% 50.0%',
      'BABIP .200',
      'BA/RISP .286'
    ])
  })

  it('formats the scoring-position tables in order', function () {
    expect(
      figures(batter, rispBattingColumnsFor(BASEBALL_STAT_FLAGS))
    ).deep.equals([
      'PA 4',
      'AB 3',
      'H 2',
      '1B 1',
      '2B 1',
      '3B 0',
      'HR 0',
      'TB 3',
      'RBI 3',
      'SO 1',
      'BB 1',
      'HBP 0',
      'SAC 0',
      'SF 0',
      'ROE 0',
      'AVG .667',
      'OBP .750',
      'SLG 1.000',
      'OPS 1.750'
    ])
    expect(
      figures(pitcher, rispPitchingColumnsFor(BASEBALL_STAT_FLAGS))
    ).deep.equals([
      '#P 30',
      'BF 8',
      'AB 7',
      'H 2',
      'BB 1',
      'SO 3',
      'K-L 1',
      'HBP 0',
      'SW 14',
      'SM 3',
      'HR 0',
      'FPS 5',
      'BAA .286',
      'S% 60.0%',
      'P/BF 3.75',
      'SM% 10.0%',
      'K/BB 3.00',
      'K/BF 0.38'
    ])
  })

  it('draws a dash for a line none of whose games is counted, and for what is unknown', function () {
    const uncounted = asBattingRow({ ...battingFixture, advanced: null })
    expect(figures(uncounted, advancedBattingColumnsFor(BASEBALL_STAT_FLAGS)))
      .includes('PA 8')
      .and.includes('QAB —')
      .and.includes('QAB% —')
    expect(
      figures(uncounted, rispBattingColumnsFor(BASEBALL_STAT_FLAGS)).every(
        figure => figure.endsWith(' —')
      )
    ).equals(true)
    const unread = withAdvancedPitching(
      { ...pitchingFixture, pitches: null, strikes: null },
      { risp: { bf: 2, pitches: null, strikes: null, kl: null } }
    )
    expect(figures(unread, advancedPitchingColumnsFor(BASEBALL_STAT_FLAGS)))
      .includes('S% —')
      .and.includes('P/IP —')
      .and.includes('LOO 0')
    expect(figures(unread, rispPitchingColumnsFor(BASEBALL_STAT_FLAGS)))
      .includes('#P —')
      .and.includes('BF 2')
      .and.includes('K-L —')
  })

  it('hides what the rules have not: HBP and SAC with a runner in scoring position', function () {
    const slowpitch = {
      ...BASEBALL_STAT_FLAGS,
      hitBatter: false,
      bunting: false,
      stealing: false
    }
    expect(labels(rispBattingColumnsFor(slowpitch))).equals(
      labels(rispBattingColumnsFor(BASEBALL_STAT_FLAGS)).replace(' HBP SAC', '')
    )
    expect(labels(rispPitchingColumnsFor(slowpitch))).equals(
      labels(rispPitchingColumnsFor(BASEBALL_STAT_FLAGS)).replace(' HBP', '')
    )
    for (const columnsFor of [
      advancedBattingColumnsFor,
      advancedPitchingColumnsFor
    ])
      expect(labels(columnsFor(slowpitch) as never)).equals(
        labels(columnsFor(BASEBALL_STAT_FLAGS) as never)
      )
  })
})

describe('compact statistics widths', function () {
  it('preserves room for complete values and headings at larger accessibility sizes', function () {
    const normal = statColumnWidths(
      pitchingColumns,
      [pitchingFixture],
      0.875,
      0.6875,
      0.05
    )
    const larger = statColumnWidths(
      pitchingColumns,
      [pitchingFixture],
      0.875,
      0.6875,
      0.05,
      2
    )
    for (let i = 0; i < normal.length; i++)
      expect(larger[i]).at.least(normal[i] * 2)
  })

  it('reserves space for numeric formats and headings without uniform wide columns', function () {
    const widths = statColumnWidths(
      battingColumns,
      [battingFixture],
      0.875,
      0.6875,
      0.05
    )
    const width = (label: string): number =>
      widths[battingColumns.findIndex(c => c.label === label)]
    expect(width('PA')).lessThan(width('AVG'))
    expect(width('AVG')).lessThan(width('OPS'))
    expect(width('OPS')).lessThan(width('SB%'))
    expect(width('PA')).lessThan(1.5)
    expect(width('SB%')).lessThan(3.75)
  })
  it('expands one shared column for outliers, including innings and percentages', function () {
    const regular = statColumnWidths(pitchingColumns, [pitchingFixture], 0.8125)
    const large = statColumnWidths(
      pitchingColumns,
      [
        {
          ...pitchingFixture,
          ip: '1234.2',
          pitches: 123456,
          rates: { ...pitchingFixture.rates, era: 123.45, sbPct: 1 }
        }
      ],
      0.8125
    )
    for (const label of ['IP', '#P', 'ERA']) {
      const index = pitchingColumns.findIndex(c => c.label === label)
      expect(large[index], label).greaterThan(regular[index])
    }
    const percent = pitchingColumns.findIndex(c => c.label === 'SB%')
    expect(large[percent]).equals(regular[percent])
  })
  it('sizes empty tables, unavailable figures and wide headings', function () {
    const columns = [
      { label: 'WHIP', value: () => '—' },
      { label: 'K-L', value: () => '–' },
      { label: 'I', sample: '', value: () => '' }
    ]
    const empty = statColumnWidths(columns, [], 0.875)
    const unknown = statColumnWidths(columns, [{}], 0.875)
    expect(unknown).deep.equals(empty)
    expect(empty[0]).greaterThan(empty[1])
    expect(empty[2]).greaterThan(0)
  })
})
