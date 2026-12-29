import type { ReplayPitchingTotals } from '../../common/replay/replayBoxScore'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'

/** Compact batting and pitching headers shared by replay and TV. */
export const replayBattingLabels = ['AB', 'R', 'H', 'RBI', 'BB', 'SO']
export const replayPitchingLabels = [
  'IP',
  'H',
  'R',
  'ER',
  'BB',
  'SO',
  'HBP',
  '#P',
  'S'
]
export const replayBoxLabels = [
  ...replayBattingLabels,
  ...replayPitchingLabels,
  'E'
]

/** A pitching line's figures, a pitcher's or a side's totals. */
type PitchingFigures = Omit<ReplayPitchingTotals, 'outs'>

const PITCHING_FIGURES: Record<
  string,
  (line: PitchingFigures) => string | number
> = {
  IP: line => line.ip,
  H: line => line.h,
  R: line => line.r,
  ER: line => line.er,
  BB: line => line.bb,
  SO: line => line.k,
  HBP: line => line.hbp ?? '—',
  '#P': line => line.pc ?? '—',
  S: line => line.strikes ?? '—'
}

/**
 * Whether a game's rules call for a replay or TV column: HBP is hidden where
 * a hit batter is a ball or a strike, as on the game page's box score.
 */
function shown(label: string, flags: StatFlags): boolean {
  return label !== 'HBP' || flags.hitBatter
}

/** The pitching headers a game's rules call for; Baseball's by default. */
export function replayPitchingLabelsFor(
  flags: StatFlags = BASEBALL_STAT_FLAGS
): string[] {
  return replayPitchingLabels.filter(label => shown(label, flags))
}

/** A pitching line's figures under those headers, in their order. */
export function replayPitchingFigures(
  line: PitchingFigures,
  flags: StatFlags = BASEBALL_STAT_FLAGS
): Array<string | number> {
  return replayPitchingLabelsFor(flags).map(label =>
    PITCHING_FIGURES[label](line)
  )
}

/** The box key's columns a game's rules call for. */
export function replayBoxLabelsFor(
  flags: StatFlags = BASEBALL_STAT_FLAGS
): string[] {
  return replayBoxLabels.filter(label => shown(label, flags))
}
