import { compareNames } from '../../common/nameOrder'

/**
 * One of a league's divisions, as Add existing division's "In <League>"
 * section ranks and searches them.
 */
export interface ExistingDivision {
  id: string
  name: string
  /** Its start date, or null when it has none. */
  startsOn: string | null
  endsOn: string | null
  /** The season it is in now, or null for one reporting to its league. */
  seasonName: string | null
}

/**
 * Every division, ranked: those with no date first, then newest to oldest by
 * start date, then by name. A new array.
 */
export function rankExistingDivisions(
  divisions: readonly ExistingDivision[]
): ExistingDivision[] {
  return [...divisions].sort((a, b) => {
    if (a.startsOn == null || b.startsOn == null) {
      if (a.startsOn != null) return 1
      if (b.startsOn != null) return -1
    } else if (a.startsOn !== b.startsOn) {
      return a.startsOn < b.startsOn ? 1 : -1
    }
    return compareNames(a.name, b.name)
  })
}

/**
 * The ranked divisions a search keeps: each whose name or season contains
 * every word typed, case ignored, in rank order. All of them when nothing is
 * typed.
 */
export function searchExistingDivisions(
  ranked: readonly ExistingDivision[],
  query: string
): ExistingDivision[] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '')
  if (words.length === 0) return [...ranked]
  return ranked.filter(division => {
    const text = `${division.name} ${division.seasonName ?? ''}`.toLowerCase()
    return words.every(word => text.includes(word))
  })
}
