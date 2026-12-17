import type { LeagueTimes } from '../../common/leagueTimesSummary'

/**
 * The field's league times as its list last read them, handed to the
 * league's screen the list opens. That screen draws them as it comes and,
 * for one of the league's admins, starts the league's copy beside its own
 * read rather than after it. Only the next league's screen to open takes
 * them, whichever field it is for.
 */
let handed: { venueId: string; fieldId: string; times: LeagueTimes } | undefined

/** Hands the list's answer to the league's screen it is about to open. */
export function handLeagueTimes(
  venueId: string,
  fieldId: string,
  times: LeagueTimes
): void {
  handed = { venueId, fieldId, times }
}

/** What was handed for the field, still there to take. */
export function handedLeagueTimes(
  venueId: string,
  fieldId: string
): LeagueTimes | undefined {
  return handed?.venueId === venueId && handed.fieldId === fieldId
    ? handed.times
    : undefined
}

/** Takes what was handed for the field, leaving nothing for the next. */
export function takeHandedLeagueTimes(
  venueId: string,
  fieldId: string
): LeagueTimes | undefined {
  const times = handedLeagueTimes(venueId, fieldId)
  handed = undefined
  return times
}

/** Whether the viewer can set the league's times for the field. */
export function editsLeague(times: LeagueTimes, leagueId: string): boolean {
  return (
    times.leagues.find(row => row.leagueId === leagueId)?.canEdit ??
    times.viewerLeagues.some(row => row.leagueId === leagueId)
  )
}
