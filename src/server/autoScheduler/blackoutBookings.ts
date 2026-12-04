import type {
  EngineBooking,
  EngineField,
  EngineSeason
} from '../../common/autoScheduler/types'
import {
  type TimedBlackout,
  timedBlackoutIntervals
} from '../../common/blackouts'

/** Timed closures expressed in the engine's existing field and team bookings. */
export function blackoutBookings(
  fields: EngineField[],
  seasons: EngineSeason[],
  from = seasons.map(season => season.settings.startsOn).sort()[0],
  until = seasons
    .map(season => season.settings.endsOn)
    .sort()
    .at(-1) ?? from
): EngineBooking[] {
  const bookings = new Map<string, EngineBooking>()
  function add(
    spans: TimedBlackout[],
    zone: string,
    owner: string,
    fieldId: string | null,
    teamIds: string[]
  ): void {
    for (const span of spans) {
      if (span.date < from || span.date > until) continue
      const intervals = timedBlackoutIntervals([span], zone, span.date)
      for (const [index, { start, end }] of intervals.entries()) {
        const key = `blackout:${owner}:${span.date}:${span.start}${index === 0 ? '' : ':' + start}`
        const existing = bookings.get(key)
        if (existing != null) existing.end = Math.max(existing.end, end)
        else
          bookings.set(key, {
            key,
            start,
            end,
            size: null,
            fieldId,
            teamIds,
            ...(fieldId === null
              ? { holdsManager: false, fieldTimezone: zone }
              : {})
          })
      }
    }
  }
  for (const field of fields) {
    const availability = field.availability
    add(
      availability.timedBlackouts ?? [],
      availability.timezone,
      field.id,
      field.id,
      []
    )
  }
  // A participant may also play in another selected season on a different field.
  const zones = new Set(fields.map(field => field.availability.timezone))
  for (const season of seasons) {
    const teamIds = [...season.participants, ...season.exhibitionTeams]
    for (const zone of zones)
      add(
        season.settings.timedBlackouts ?? [],
        zone,
        `${season.id}:${zone}`,
        null,
        teamIds
      )
  }
  return [...bookings.values()]
}
