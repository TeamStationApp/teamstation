import type { BattingRow, PitchingRow } from '../../common/api'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'

export interface StatColumn<T> {
  label: string
  /** Typical formatted value; larger actual values expand the whole column. */
  sample?: string
  value: (row: T) => string
  /** Spoken meaning for flags whose visible glyph is not descriptive. */
  accessibilityValue?: (row: T) => string
  /** Bold figures, as a line score's runs are. */
  strong?: boolean
}

export const count = (value: number | null | undefined): string =>
  value == null ? '—' : String(value)
export const average = (value: number | null | undefined): string =>
  value == null ? '—' : value.toFixed(3).replace(/^0/, '')
const decimal = (value: number | undefined): string =>
  value == null ? '—' : value.toFixed(2)
const percentage = (value: number | undefined): string =>
  value == null ? '—' : `${(value * 100).toFixed(1)}%`

/** A figure that is a share of a line's, and its head's usual width. */
const share = <T>(
  label: string,
  of: (row: T) => number | undefined
): StatColumn<T> => ({
  label,
  sample: '99.9%',
  value: row => percentage(of(row))
})
const ratio = <T>(
  label: string,
  of: (row: T) => number | undefined
): StatColumn<T> => ({ label, sample: '9.99', value: row => decimal(of(row)) })
const mean = <T>(
  label: string,
  of: (row: T) => number | undefined
): StatColumn<T> => ({ label, sample: '.999', value: row => average(of(row)) })
const tally = <T>(
  label: string,
  of: (row: T) => number | null | undefined
): StatColumn<T> => ({ label, value: row => count(of(row)) })

/** Every batting column in its order; `battingColumnsFor` drops and adds. */
const allBattingColumns: Array<StatColumn<BattingRow>> = [
  { label: 'GP', value: row => count(row.g) },
  { label: 'PA', value: row => count(row.pa) },
  { label: 'AB', value: row => count(row.ab) },
  { label: 'AVG', sample: '.999', value: row => average(row.rates.avg) },
  { label: 'MBA', sample: '.999', value: row => average(row.rates.mba) },
  { label: 'OBP', sample: '.999', value: row => average(row.rates.obp) },
  { label: 'OPS', sample: '1.999', value: row => average(row.rates.ops) },
  { label: 'SLG', sample: '1.999', value: row => average(row.rates.slg) },
  { label: 'H', value: row => count(row.h) },
  { label: '1B', value: row => count(row.singles) },
  { label: '2B', value: row => count(row.doubles) },
  { label: '3B', value: row => count(row.triples) },
  { label: 'HR', value: row => count(row.hr) },
  { label: 'HRX', value: row => count(row.hrx) },
  { label: 'RBI', value: row => count(row.rbi) },
  { label: 'R', value: row => count(row.r) },
  { label: 'BB', value: row => count(row.bb) },
  { label: 'SO', value: row => count(row.k) },
  { label: 'K-L', value: row => count(row.kl) },
  { label: 'HBP', value: row => count(row.hbp) },
  { label: 'SAC', value: row => count(row.sh) },
  { label: 'SF', value: row => count(row.sf) },
  { label: 'SAC-SL', value: row => count(row.sacSlap) },
  { label: 'ROE', value: row => count(row.roe) },
  { label: 'FC', value: row => count(row.fc) },
  { label: 'SB', value: row => count(row.sb) },
  { label: 'SB%', sample: '100.0%', value: row => percentage(row.rates.sbPct) },
  { label: 'CS', value: row => count(row.cs) },
  { label: 'PIK', value: row => count(row.pik) }
]

/** Every pitching column in its order; `pitchingColumnsFor` drops and adds. */
const allPitchingColumns: Array<StatColumn<PitchingRow>> = [
  { label: 'IP', sample: '99.2', value: row => row.ip },
  { label: 'GP', value: row => count(row.g) },
  { label: 'GS', value: row => count(row.gs) },
  { label: 'BF', value: row => count(row.bf) },
  { label: '#P', sample: '999', value: row => count(row.pitches) },
  { label: 'LBFP', sample: '99', value: row => count(row.lbfp) },
  { label: 'S', sample: '999', value: row => count(row.strikes) },
  // Official scorer decisions are not present in the stored game record.
  ...['W', 'L', 'SV', 'SVO', 'BS', 'SV%'].map(label => ({
    label,
    sample: label === 'SV%' ? '100.0%' : '99',
    value: () => '—'
  })),
  { label: 'H', value: row => count(row.h) },
  { label: 'R', value: row => count(row.r) },
  { label: 'ER', value: row => count(row.er) },
  { label: 'BB', value: row => count(row.bb) },
  { label: 'SO', value: row => count(row.k) },
  { label: 'K-L', value: row => count(row.kl) },
  { label: 'HBP', value: row => count(row.hbp) },
  { label: 'ERA', sample: '9.99', value: row => decimal(row.rates.era) },
  { label: 'WHIP', sample: '9.99', value: row => decimal(row.rates.whip) },
  { label: 'LOB', value: row => count(row.lob) },
  { label: 'BK', value: row => count(row.bk) },
  { label: 'ILP', value: row => count(row.ilp) },
  { label: 'PIK', value: row => count(row.pik) },
  { label: 'CS', value: row => count(row.cs) },
  { label: 'SB', value: row => count(row.sb) },
  { label: 'SB%', sample: '100.0%', value: row => percentage(row.rates.sbPct) },
  { label: 'WP', value: row => count(row.wp) },
  { label: 'BAA', sample: '.999', value: row => average(row.rates.baa) }
]

/** The advanced batting columns: a dash where no game has been counted. */
const advancedBattingColumns: Array<StatColumn<BattingRow>> = [
  tally('GP', row => row.g),
  tally('PA', row => row.pa),
  tally('AB', row => row.ab),
  tally('QAB', row => row.advanced?.qab),
  share('QAB%', row => row.advanced?.rates.qabPct),
  ratio('PA/BB', row => row.advanced?.rates.paPerBb),
  ratio('BB/K', row => row.advanced?.rates.bbPerK),
  share('C%', row => row.advanced?.rates.contactPct),
  tally('HHB', row => row.advanced?.hhb),
  share('LD%', row => row.advanced?.rates.ldPct),
  share('FB%', row => row.advanced?.rates.fbPct),
  share('GB%', row => row.advanced?.rates.gbPct),
  mean('BABIP', row => row.advanced?.rates.babip),
  mean('BA/RISP', row => row.advanced?.rates.baRisp),
  tally('LOB', row => row.advanced?.lob),
  tally('2OUTRBI', row => row.advanced?.twoOutRbi),
  tally('XBH', row => row.advanced?.xbh),
  tally('TB', row => row.advanced?.tb),
  { ...tally('PS', row => row.advanced?.ps), sample: '999' },
  ratio('PS/PA', row => row.advanced?.rates.psPerPa),
  tally('2S+3', row => row.advanced?.twoStrikeThree),
  share('2S+3%', row => row.advanced?.rates.twoStrikeThreePct),
  tally('6+', row => row.advanced?.sixPitch),
  share('6+%', row => row.advanced?.rates.sixPitchPct),
  ratio('AB/HR', row => row.advanced?.rates.abPerHr),
  tally('GIDP', row => row.advanced?.gidp),
  tally('GITP', row => row.advanced?.gitp),
  tally('CI', row => row.advanced?.ci)
]

/** The advanced pitching columns, as the batting ones. */
const advancedPitchingColumns: Array<StatColumn<PitchingRow>> = [
  { label: 'IP', sample: '99.2', value: row => row.ip },
  tally('BF', row => row.bf),
  { ...ratio('P/IP', row => row.advanced?.rates.pPerIp), sample: '99.99' },
  ratio('P/BF', row => row.advanced?.rates.pPerBf),
  share('<3%', row => row.advanced?.rates.threePitchPct),
  tally('LOO', row => row.advanced?.leadoffOut),
  tally('1ST2OUT', row => row.advanced?.firstTwoOut),
  tally('123INN', row => row.advanced?.cleanInnings),
  tally('<13', row => row.advanced?.shortInnings),
  share('S%', row => row.advanced?.rates.strikePct),
  share('FPS%', row => row.advanced?.rates.fpsPct),
  share('FPSO%', row => row.advanced?.rates.fpsOutPct),
  share('FPSW%', row => row.advanced?.rates.fpsWalkPct),
  share('FPSH%', row => row.advanced?.rates.fpsHitPct),
  ratio('BB/INN', row => row.advanced?.rates.bbPerInn),
  tally('0BBINN', row => row.advanced?.noWalkInnings),
  tally('BBS', row => row.advanced?.walksScored),
  tally('LOBB', row => row.advanced?.leadoffWalks),
  tally('LOBBS', row => row.advanced?.leadoffWalksScored),
  share('SM%', row => row.advanced?.rates.swMissPct),
  ratio('K/BF', row => row.advanced?.rates.kPerBf),
  ratio('K/BB', row => row.advanced?.rates.kPerBb),
  share('WEAK%', row => row.advanced?.rates.weakPct),
  share('HHB%', row => row.advanced?.rates.hhbPct),
  ratio('GO/AO', row => row.advanced?.rates.goAo),
  tally('HR', row => row.hr),
  share('LD%', row => row.advanced?.rates.ldPct),
  share('FB%', row => row.advanced?.rates.fbPct),
  share('GB%', row => row.advanced?.rates.gbPct),
  mean('BABIP', row => row.advanced?.rates.babip),
  mean('BA/RISP', row => row.advanced?.rates.baRisp)
]

/** Batting with a runner in scoring position. */
const rispBattingColumns: Array<StatColumn<BattingRow>> = [
  tally('PA', row => row.advanced?.risp.pa),
  tally('AB', row => row.advanced?.risp.ab),
  tally('H', row => row.advanced?.risp.h),
  tally('1B', row => row.advanced?.risp.singles),
  tally('2B', row => row.advanced?.risp.doubles),
  tally('3B', row => row.advanced?.risp.triples),
  tally('HR', row => row.advanced?.risp.hr),
  tally('TB', row => row.advanced?.risp.tb),
  tally('RBI', row => row.advanced?.risp.rbi),
  tally('SO', row => row.advanced?.risp.k),
  tally('BB', row => row.advanced?.risp.bb),
  tally('HBP', row => row.advanced?.risp.hbp),
  tally('SAC', row => row.advanced?.risp.sh),
  tally('SF', row => row.advanced?.risp.sf),
  tally('ROE', row => row.advanced?.risp.roe),
  mean('AVG', row => row.advanced?.risp.rates.avg),
  mean('OBP', row => row.advanced?.risp.rates.obp),
  { ...mean('SLG', row => row.advanced?.risp.rates.slg), sample: '1.999' },
  { ...mean('OPS', row => row.advanced?.risp.rates.ops), sample: '1.999' }
]

/** Pitching with a runner in scoring position. */
const rispPitchingColumns: Array<StatColumn<PitchingRow>> = [
  { ...tally('#P', row => row.advanced?.risp.pitches), sample: '999' },
  tally('BF', row => row.advanced?.risp.bf),
  tally('AB', row => row.advanced?.risp.ab),
  tally('H', row => row.advanced?.risp.h),
  tally('BB', row => row.advanced?.risp.bb),
  tally('SO', row => row.advanced?.risp.k),
  tally('K-L', row => row.advanced?.risp.kl),
  tally('HBP', row => row.advanced?.risp.hbp),
  tally('SW', row => row.advanced?.risp.swings),
  tally('SM', row => row.advanced?.risp.swingMisses),
  tally('HR', row => row.advanced?.risp.hr),
  tally('FPS', row => row.advanced?.risp.fps),
  mean('BAA', row => row.advanced?.risp.rates.baa),
  share('S%', row => row.advanced?.risp.rates.strikePct),
  ratio('P/BF', row => row.advanced?.risp.rates.pPerBf),
  share('SM%', row => row.advanced?.risp.rates.swMissPct),
  ratio('K/BB', row => row.advanced?.risp.rates.kPerBb),
  ratio('K/BF', row => row.advanced?.risp.rates.kPerBf)
]

/** Whether a column's label is drawn under these flags. */
function shown(label: string, flags: StatFlags): boolean {
  switch (label) {
    case 'MBA':
      return flags.mba
    case 'HRX':
      return flags.homeRunLimit
    case 'SAC-SL':
      return flags.sacrificeSlap
    case 'ILP':
      return flags.illegalPitch
    case 'SAC':
      return flags.bunting
    case 'HBP':
      return flags.hitBatter
    case 'BK':
      return flags.balk
    case 'WP':
      return flags.wildPitch
    case 'SB':
    case 'SB%':
    case 'CS':
    case 'PIK':
      return flags.stealing
    default:
      return true
  }
}

/**
 * The batting columns a table draws for games played under these flags:
 * MBA after AVG, HRX after HR and SAC-SL after SF where the rules count
 * them, and no SAC, HBP or stealing column where they have none.
 */
export function battingColumnsFor(
  flags: StatFlags
): Array<StatColumn<BattingRow>> {
  return allBattingColumns.filter(column => shown(column.label, flags))
}

/**
 * The pitching columns for these flags: ILP in BK's place where the
 * infraction is an illegal pitch, and no HBP, WP or stealing column where
 * the rules have none. LBFP only where each row is one game (`singleGame`):
 * a pitch count at one game's last batter does not add up over several.
 */
export function pitchingColumnsFor(
  flags: StatFlags,
  { singleGame = false }: { singleGame?: boolean } = {}
): Array<StatColumn<PitchingRow>> {
  return allPitchingColumns.filter(
    column =>
      shown(column.label, flags) && (column.label !== 'LBFP' || singleGame)
  )
}

/** The advanced batting columns for games played under these flags. */
export function advancedBattingColumnsFor(
  flags: StatFlags
): Array<StatColumn<BattingRow>> {
  return advancedBattingColumns.filter(column => shown(column.label, flags))
}

export function advancedPitchingColumnsFor(
  flags: StatFlags
): Array<StatColumn<PitchingRow>> {
  return advancedPitchingColumns.filter(column => shown(column.label, flags))
}

/**
 * The columns of a table of plate appearances with a runner in scoring
 * position, without HBP and SAC where the rules have none.
 */
export function rispBattingColumnsFor(
  flags: StatFlags
): Array<StatColumn<BattingRow>> {
  return rispBattingColumns.filter(column => shown(column.label, flags))
}

export function rispPitchingColumnsFor(
  flags: StatFlags
): Array<StatColumn<PitchingRow>> {
  return rispPitchingColumns.filter(column => shown(column.label, flags))
}

/** One order and one format for the team tables and the player's cards. */
export const battingColumns = battingColumnsFor(BASEBALL_STAT_FLAGS)

export const pitchingColumns = pitchingColumnsFor(BASEBALL_STAT_FLAGS)

/** A quarter rem separates adjacent figures; the first column has no gutter. */
export const STAT_COLUMN_GAP_REM = 0.25
/** Between a compact table's columns, whose widths have no slack in them. */
export const COMPACT_COLUMN_GAP_REM = 0.45

/** Conservative glyph advances for the app's proportional text fonts. */
export function textWidth(
  text: string,
  fontSize: number,
  letterSpacing = 0
): number {
  let em = 0
  for (const character of text) {
    if (/[0-9]/.test(character)) em += 0.65
    else if (character === '.') em += 0.3
    else if (/[MW%—–]/.test(character)) em += 1
    else if (character === 'I' || character === '-') em += 0.4
    else em += 0.75
  }
  return em * fontSize + Math.max(0, text.length - 1) * letterSpacing
}

/** The same text's real advances, near enough to sit figures close together. */
function fittedTextWidth(text: string, fontSize: number): number {
  let em = 0
  for (const character of text) {
    if (/[0-9]/.test(character)) em += 0.62
    else if (character === '.') em += 0.28
    else if (/[MW%—–]/.test(character)) em += 1.1
    else if (character === 'I' || character === '-') em += 0.36
    else if (/[A-Z#]/.test(character)) em += 0.68
    else em += 0.56
  }
  // A little over, for the bold of a total row.
  return em * fontSize * 1.08
}

/**
 * Compact columns, as wide as what they hold now: the head and the rows, and
 * no room kept for a figure nobody on the page has.
 */
export function fittedColumnWidths<T>(
  columns: Array<StatColumn<T>>,
  rows: T[],
  fontSize: number,
  fontScale = 1
): number[] {
  const size = fontSize * fontScale
  return columns.map(column =>
    Math.max(
      fittedTextWidth(column.label, size),
      ...rows.map(row => fittedTextWidth(column.value(row), size))
    )
  )
}

/** Shared by the header and every row so outliers never shift a column. */
export function statColumnWidths<T>(
  columns: Array<StatColumn<T>>,
  rows: T[],
  fontSize: number,
  headingSize = fontSize,
  headingSpacing = 0,
  fontScale = 1
): number[] {
  fontSize *= fontScale
  headingSize *= fontScale
  headingSpacing *= fontScale
  return columns.map(column => {
    let width = Math.max(
      textWidth(column.label, headingSize, headingSpacing),
      textWidth(column.sample ?? '99', fontSize)
    )
    for (const row of rows)
      width = Math.max(width, textWidth(column.value(row), fontSize))
    return width
  })
}
