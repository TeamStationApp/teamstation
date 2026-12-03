import { isPlainObject, ownValue } from './types'

/**
 * The rules for games between two divisions of a season: whose home-run
 * limit applies, a run limit, and whether such games are exhibitions.
 * `choose` leaves the answer to game start.
 */
export interface DivisionPair {
  /** Division ids. */
  a: string
  b: string
  homeRuns: 'own' | 'home' | 'lower' | 'higher' | 'choose'
  runLimit: 'off' | { runs: number } | 'choose'
  exhibition: boolean
}

const HOME_RUN_RULES = ['own', 'home', 'lower', 'higher', 'choose'] as const

const asRunLimit = (raw: unknown): DivisionPair['runLimit'] => {
  if (raw === 'choose') return 'choose'
  const runs = isPlainObject(raw) ? ownValue(raw, 'runs') : undefined
  return typeof runs === 'number' && Number.isInteger(runs) && runs >= 1
    ? { runs }
    : 'off'
}

/**
 * A season's division pairs, leniently: an entry without two distinct
 * division ids is dropped, a bad field takes its default (`own`, `off`, not
 * an exhibition), and of two entries joining the same divisions the last
 * is kept.
 */
export function asDivisionPairs(raw: unknown): DivisionPair[] {
  if (!Array.isArray(raw)) return []
  const pairs = new Map<string, DivisionPair>()
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue
    const a = ownValue(entry, 'a')
    const b = ownValue(entry, 'b')
    if (typeof a !== 'string' || typeof b !== 'string') continue
    if (a === '' || b === '' || a === b) continue
    const homeRuns = ownValue(entry, 'homeRuns')
    const exhibition = ownValue(entry, 'exhibition')
    const key = JSON.stringify([a, b].sort())
    pairs.delete(key)
    pairs.set(key, {
      a,
      b,
      homeRuns: (HOME_RUN_RULES as readonly unknown[]).includes(homeRuns)
        ? (homeRuns as DivisionPair['homeRuns'])
        : 'own',
      runLimit: asRunLimit(ownValue(entry, 'runLimit')),
      exhibition: exhibition === true
    })
  }
  return [...pairs.values()]
}

/** The pair joining two divisions, in either order; none within one division. */
export function pairFor(
  pairs: readonly DivisionPair[],
  one: string | null | undefined,
  other: string | null | undefined
): DivisionPair | null {
  if (one == null || other == null || one === other) return null
  return (
    pairs.find(
      pair =>
        (pair.a === one && pair.b === other) ||
        (pair.a === other && pair.b === one)
    ) ?? null
  )
}

/** The lower of two home-run limits, where null is no limit. */
export const lowerHomeRunLimit = (
  x: number | null,
  y: number | null
): number | null => (x == null ? y : y == null ? x : Math.min(x, y))

/** The higher of two home-run limits, where null is no limit. */
export const higherHomeRunLimit = (
  x: number | null,
  y: number | null
): number | null => (x == null || y == null ? null : Math.max(x, y))
