import type { SeasonRef } from '../../common/seasons'

/** A season on Home's Seasons list. */
export interface HomeSeason {
  id: string
  name: string
  leagueId: string | null
  leaguePictureUrl: string | null
  /** How many of the user's divisions it holds. */
  divisions: number
}

/**
 * The seasons that hold Home's divisions, each once, in the order their first
 * division comes. A division with no season adds none.
 */
export function homeSeasons(
  divisions: ReadonlyArray<{
    season?: SeasonRef | null
    leagueId?: string | null
    leaguePictureUrl?: string | null
  }>
): HomeSeason[] {
  const seasons = new Map<string, HomeSeason>()
  for (const division of divisions) {
    const season = division.season
    if (season == null) continue
    const held = seasons.get(season.id)
    if (held != null) {
      held.divisions += 1
      continue
    }
    seasons.set(season.id, {
      id: season.id,
      name: season.name,
      leagueId: division.leagueId ?? null,
      leaguePictureUrl: division.leaguePictureUrl ?? null,
      divisions: 1
    })
  }
  return [...seasons.values()]
}
