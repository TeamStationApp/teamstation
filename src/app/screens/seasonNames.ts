import { seasonBeside, type SeasonRef } from '../../common/seasons'

/** `<season> · <division>`, e.g. "Spring 2027 · C"; the division alone else. */
export function divisionInSeason(
  divisionName: string,
  season: SeasonRef | null | undefined
): string {
  const named = seasonBeside(divisionName, season)
  return named == null ? divisionName : `${named} · ${divisionName}`
}
