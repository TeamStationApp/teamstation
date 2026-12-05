import { asBoolean } from 'cleaners'

import { asCalendarDate, isRecord } from './groupCreation'
import { MAX_SETUP_SEASONS } from './seasonScheduling'

export interface ClearSelection {
  seasonIds: string[]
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
  pendingRequests: number
  reviewToken: string
}

export function asClearSelection(raw: unknown): ClearSelection {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.seasonIds) ||
    raw.seasonIds.length === 0 ||
    raw.seasonIds.length > MAX_SETUP_SEASONS ||
    !raw.seasonIds.every(
      (id: unknown): id is string => typeof id === 'string' && id.length > 0
    )
  )
    throw new TypeError('Choose the seasons to clear')
  const from = asCalendarDate(raw.from)
  const until = asCalendarDate(raw.until)
  if (from > until)
    throw new TypeError('The end date must be on or after the start date')
  const games = asBoolean(raw.games)
  const practices = asBoolean(raw.practices)
  if (!games && !practices)
    throw new TypeError('Choose games, practices, or both')
  return {
    seasonIds: [...new Set(raw.seasonIds)],
    from,
    until,
    games,
    practices
  }
}
