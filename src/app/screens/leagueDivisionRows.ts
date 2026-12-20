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
 * bottom (a season by its own dates). Seasonless divisions come from the
 * league's children; their team counts from its team-division pairs.
 */
export function divisionTabEntries(
  seasons: SeasonSummary[] | undefined,
  children: PublicGroup[],
  teamDivisions: Array<{ teamId: string; divisionIds: string[] }>
): DivisionTabEntry[] {
  if (seasons == null) return []
  const teams = new Map<string, number>()
  for (const pair of teamDivisions)
    for (const id of pair.divisionIds) teams.set(id, (teams.get(id) ?? 0) + 1)
  const entries: DivisionTabEntry[] = [
    ...seasons.map(season => ({
      kind: 'season' as const,
      startsOn: season.startsOn,
      season
    })),
    ...children
      .filter(child => child.kind === 'division' && child.season == null)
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
  return entries.sort((a, b) =>
    a.startsOn === b.startsOn ? 0 : a.startsOn < b.startsOn ? 1 : -1
  )
}
