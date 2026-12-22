import { asBoolean, asObject, asOptional } from 'cleaners'

import { type AdvancedStats, asAdvancedStats } from './advancedStats'
import { asStatCount } from './statCount'

export { asStatCount }

/**
 * A count added after rows were first stored. A row without it was built
 * before it existed, which only a Baseball game's row can be (every other
 * game is rebuilt), so a missing count is 0, not unknown.
 */
function asAddedCount(raw: unknown): number {
  return asStatCount(raw) ?? 0
}

export const asStatExtras = asObject({
  firstPa: asStatCount,
  roe: asStatCount,
  fc: asStatCount,
  pik: asStatCount,
  appeared: asOptional(asBoolean, false),
  gs: asStatCount,
  pitches: asStatCount,
  kl: asStatCount,
  battingKl: asStatCount,
  strikes: asStatCount,
  pitchAb: asStatCount,
  lob: asStatCount,
  bk: asStatCount,
  pitchPik: asStatCount,
  pitchCs: asStatCount,
  pitchSb: asStatCount,
  wp: asStatCount,
  /** Illegal pitches, the pitcher's where the rules call them so. */
  ilp: asOptional(asAddedCount, 0),
  /** Home runs over the limit: each an at-bat and an out. */
  hrx: asOptional(asAddedCount, 0),
  /** Sacrifice slaps: plate appearances that are no at-bat. */
  sacSlap: asOptional(asAddedCount, 0),
  /**
   * His pitch count at the first pitch to the last batter he threw to: one
   * pitcher's in one game, never summed.
   */
  lbfp: asStatCount,
  /**
   * The counts behind the advanced stats. Null on a row not yet built with
   * them, and on every row read without asking for them (`statRows`).
   */
  advanced: (raw: unknown): AdvancedStats | null =>
    raw == null ? null : asAdvancedStats(raw)
})
export type StatExtras = ReturnType<typeof asStatExtras>

export function emptyStatExtras(): StatExtras {
  return {
    firstPa: null,
    roe: 0,
    fc: 0,
    pik: 0,
    appeared: false,
    gs: null,
    pitches: 0,
    kl: 0,
    battingKl: 0,
    strikes: 0,
    pitchAb: 0,
    lob: 0,
    bk: 0,
    pitchPik: 0,
    pitchCs: 0,
    pitchSb: 0,
    wp: 0,
    ilp: 0,
    hrx: 0,
    sacSlap: 0,
    lbfp: null,
    advanced: null
  }
}

export function addStatCount(
  a: number | null,
  b: number | null | undefined
): number | null {
  return a == null || b == null ? null : a + b
}

/** `5.2`, the way an innings-pitched column is always written. */
export function inningsPitched(outs: number): string {
  return `${Math.floor(outs / 3)}.${outs % 3}`
}
