import type { EngineBooking } from '../../common/autoScheduler/types'
import { addDays, wallInstant } from '../../common/fieldAvailability'
import type { EventHolds } from '../venues/occupancy'

/** Shares the exact game-build and publish interpretation of the team's calendar. */
export function teamEventBookings(
  holds: EventHolds,
  participants: ReadonlySet<string>
): EngineBooking[] {
  const bookings: EngineBooking[] = []
  for (const { key, fieldId, start, end } of holds.fieldHolds)
    bookings.push({
      key: 'practice-field:' + key,
      fieldId,
      size: null,
      teamIds: [],
      start,
      end
    })
  for (const { key, teamId, start, end } of holds.teamHolds)
    bookings.push({
      key: 'team-event:' + key,
      fieldId: null,
      size: null,
      teamIds: [teamId],
      start,
      end
    })
  const days = new Set<string>()
  for (const { teamId, date, timezone } of holds.practiceDays) {
    const key = 'practice-day:' + teamId + ':' + date + ':' + timezone
    if (!participants.has(teamId) || days.has(key)) continue
    days.add(key)
    bookings.push({
      key,
      fieldId: null,
      size: null,
      teamIds: [teamId],
      holdsManager: false,
      start: wallInstant(date, '00:00', timezone),
      end: wallInstant(addDays(date, 1), '00:00', timezone)
    })
  }
  return bookings
}
