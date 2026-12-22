import {
  advancedBattingLine,
  advancedPitchingLine,
  type AdvancedStats,
  emptyAdvancedStats
} from '../common/advancedStats'
import type { BattingRow, PitchingRow } from '../common/api'

type Counts<T> = Partial<Omit<T, 'risp'>> & {
  risp?: Partial<T extends { risp: infer R } ? R : never>
}

/** A batting row with these advanced counts, as the server answers it. */
export function withAdvancedBatting(
  row: BattingRow,
  counts: Counts<AdvancedStats['batting']> = {}
): BattingRow {
  const { batting } = emptyAdvancedStats()
  return {
    ...row,
    advanced: advancedBattingLine(
      { ...row, k: row.k ?? 0, sf: row.sf ?? 0, ci: 0 },
      { ...batting, ...counts, risp: { ...batting.risp, ...counts.risp } }
    )
  }
}

export function withAdvancedPitching(
  row: PitchingRow,
  counts: Counts<AdvancedStats['pitching']> = {}
): PitchingRow {
  const { pitching } = emptyAdvancedStats()
  return {
    ...row,
    advanced: advancedPitchingLine(
      { ...row, pitches: row.pitches ?? null, strikes: row.strikes ?? null },
      { ...pitching, ...counts, risp: { ...pitching.risp, ...counts.risp } }
    )
  }
}
