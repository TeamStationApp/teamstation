import type { SeasonRef } from '../../common/seasons'

/**
 * A division's season, as the labels that put the two together name it:
 * Home's second line and the League page's team chips. A season named as its
 * division, as every season the migration and a league's own default make
 * is, adds nothing to the division's name, so it is left out.
 */
export function seasonBeside(
  divisionName: string,
  season: SeasonRef | null | undefined
): string | undefined {
  return season == null || season.name === divisionName
    ? undefined
    : season.name
}

/** `<season> · <division>`, e.g. "Spring 2027 · C"; the division alone else. */
export function divisionInSeason(
  divisionName: string,
  season: SeasonRef | null | undefined
): string {
  const named = seasonBeside(divisionName, season)
  return named == null ? divisionName : `${named} · ${divisionName}`
}
