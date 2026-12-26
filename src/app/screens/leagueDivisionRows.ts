import { compareNames } from '../../common/nameOrder'
import type { PublicGroup } from '../../common/publicGroups'
import type { SeasonSummary } from '../../common/seasons'

/** A seasonless division as the League page's Divisions tab draws it. */
export interface LeagueDivision {
  id: string
  name: string
  imageUrl: string | null
  leaguePictureUrl: string | null
  teams: number
  startsOn: string
}

/** One entry of the Divisions tab: a season and its divisions, or a division with none. */
export type DivisionTabEntry =
  | { kind: 'season'; startsOn: string; season: SeasonSummary }
  | { kind: 'division'; startsOn: string; division: LeagueDivision }

/**
 * The league's seasons and its divisions that report to it with no season, in
 * one list, most recent first: by start date, newest at the top, oldest at the
 * bottom (a season by its own dates); of those that start together, the
 * seasons first, as they come, then the divisions by name. Seasonless
 * divisions come from the league's children; their team counts from the
 * league's read, which counts the teams of other leagues that play in them
 * too.
 *
 * `stale`: the seasons are of an earlier read than the children, which then
 * say where each division is. A season keeps only those still in it, and a
 * division no season here holds is listed by itself, so none is listed twice
 * or left out. One the children do not name at all has left the league, unless
 * the seasons are `stored`: the children may then be the phone's older copy,
 * and it stays in its season.
 */
export function divisionTabEntries(
  seasons: SeasonSummary[] | undefined,
  children: PublicGroup[],
  divisionTeams: Array<{ divisionId: string; teams: number }> = [],
  stale: boolean | 'stored' = false
): DivisionTabEntry[] {
  if (seasons == null) return []
  const held = new Set<string>()
  if (stale !== false) {
    const placed = new Map(children.map(child => [child.id, child.season?.id]))
    seasons = seasons.map(season => ({
      ...season,
      divisions: season.divisions.filter(({ id }) => {
        if (!placed.has(id)) return stale === 'stored'
        if (placed.get(id) !== season.id) return false
        held.add(id)
        return true
      })
    }))
  }
  const teams = new Map(divisionTeams.map(row => [row.divisionId, row.teams]))
  const entries: DivisionTabEntry[] = [
    ...seasons.map(season => ({
      kind: 'season' as const,
      startsOn: season.startsOn,
      season
    })),
    ...children
      .filter(
        child =>
          child.kind === 'division' &&
          (child.season == null || (stale !== false && !held.has(child.id)))
      )
      .map(child => ({
        kind: 'division' as const,
        startsOn: child.startsOn ?? '',
        division: {
          id: child.id,
          name: child.name,
          imageUrl: child.imageUrl,
          leaguePictureUrl: child.leaguePictureUrl ?? null,
          teams: teams.get(child.id) ?? 0,
          startsOn: child.startsOn ?? ''
        }
      }))
  ]
  return entries.sort((a, b) => {
    if (a.startsOn !== b.startsOn) return a.startsOn < b.startsOn ? 1 : -1
    if (a.kind === 'division' && b.kind === 'division')
      return compareNames(a.division.name, b.division.name)
    return a.kind === b.kind ? 0 : a.kind === 'season' ? -1 : 1
  })
}
