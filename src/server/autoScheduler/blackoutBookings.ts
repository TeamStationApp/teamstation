import type {
  EngineBooking,
  EngineDivision,
  EngineField
} from '../../common/autoScheduler/types'
import {
  type TimedBlackout,
  timedBlackoutIntervals
} from '../../common/blackouts'

/**
 * Timed closures expressed in the engine's existing field and team bookings. A
 * field's closure for one league of a run closes it for them all.
 */
export function blackoutBookings(
  fields: EngineField[],
  divisions: EngineDivision[],
  from = divisions.map(division => division.settings.startsOn).sort()[0],
  until = divisions
    .map(division => division.settings.endsOn)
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
  for (const field of fields)
    for (const availability of field.availabilityByLeague ?? [
      field.availability
    ])
      if (availability != null)
        add(
          availability.timedBlackouts ?? [],
          availability.timezone,
          field.id,
          field.id,
          []
        )
  // A participant may also play in another selected division on a different field.
  const zones = new Set(fields.map(field => field.availability.timezone))
  for (const division of divisions) {
    const teamIds = division.participants
    for (const zone of zones)
      add(
        division.settings.timedBlackouts ?? [],
        zone,
        `${division.id}:${zone}`,
        null,
        teamIds
      )
  }
  return [...bookings.values()]
}
