import type { EngineBooking } from '../../common/autoScheduler/types'
import { addDays, wallInstant } from '../../common/fieldAvailability'
import type { EventHolds } from '../venues/occupancy'
import { bookingHold } from '../venues/ownership'

/** Whose run reads the calendar, and who owns each of its fields' venues. */
export interface RunRole {
  leagueId: string
  /** Each field's owners, oldest claim first. */
  owners: ReadonlyMap<string, readonly string[]>
}

/**
 * Shares the exact game-build and publish interpretation of the team's
 * calendar. With the run's role, another league's practice on a field is
 * left out of an owner's run and is soft for any other league's, as the
 * snapshot reads every booking.
 */
export function teamEventBookings(
  holds: EventHolds,
  participants: ReadonlySet<string>,
  role?: RunRole
): EngineBooking[] {
  const bookings: EngineBooking[] = []
  for (const { key, fieldId, start, end, leagueId } of holds.fieldHolds) {
    const hold =
      role == null
        ? 'hard'
        : bookingHold(role.owners.get(fieldId) ?? [], role.leagueId, leagueId)
    if (hold === 'none') continue
    bookings.push({
      key: 'practice-field:' + key,
      fieldId,
      size: null,
      teamIds: [],
      ...(leagueId != null && { leagueId }),
      ...(hold === 'soft' && { soft: true }),
      start,
      end
    })
  }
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
