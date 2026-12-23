import { asBoolean } from 'cleaners'

import { MAX_SETUP_DIVISIONS } from './divisionScheduling'
import { asCalendarDate, isRecord } from './groupCreation'

export interface ClearSelection {
  divisionIds: string[]
  from: string
  until: string
  games: boolean
  practices: boolean
}
export interface ClearCounts {
  games: { cleared: number; kept: number }
  practices: { deleted: number }
}

export interface ClearReview extends ClearCounts {
  /** The waiting game requests the person's side sent or already accepted. */
  pendingRequests: number
  /**
   * Games between two divisions left because the other team's league is not
   * the person's to clear: those on the schedule, and those waiting for
   * approval that they may not withdraw. And those leagues' names.
   */
  interleagueLeft: { games: number; leagueNames: string[] }
  reviewToken: string
}

export function asClearSelection(raw: unknown): ClearSelection {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.divisionIds) ||
    raw.divisionIds.length === 0 ||
    raw.divisionIds.length > MAX_SETUP_DIVISIONS ||
    !raw.divisionIds.every(
      (id: unknown): id is string => typeof id === 'string' && id.length > 0
    )
  )
    throw new TypeError('Choose the divisions to clear')
  const from = asCalendarDate(raw.from)
  const until = asCalendarDate(raw.until)
  if (from > until)
    throw new TypeError('The end date must be on or after the start date')
  const games = asBoolean(raw.games)
  const practices = asBoolean(raw.practices)
  if (!games && !practices)
    throw new TypeError('Choose games, practices, or both')
  return {
    divisionIds: [...new Set(raw.divisionIds)],
    from,
    until,
    games,
    practices
  }
}
