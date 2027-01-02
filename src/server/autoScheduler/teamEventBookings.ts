import type { EngineBooking } from '../../common/autoScheduler/types'
import { addDays, wallInstant } from '../../common/fieldAvailability'
import type { EventHolds } from '../venues/occupancy'
import { bookingHold } from '../venues/ownership'

/** Whose run reads the calendar, and who owns each of its fields' venues. */
export interface RunRole {
  leagueId: string
  /** Each field's owners, oldest claim first. */
  owners: ReadonlyMap<string, readonly string[]>
  /**
   * The run's leagues that use each field, in a run of several: `leagueId`
   * alone when left out.
   */
  users?: ReadonlyMap<string, readonly string[]>
  /**
   * The run's leagues, in a build with practices of several: a booking of any
   * of them holds its field, whichever of them use it.
   */
  run?: ReadonlySet<string>
}

/**
 * The leagues whose own bookings hold a run's fields hard: all of them, in a
 * run of several asked for with practices, whether or not a division has any
 * (`Snapshot.practices`). The build, its edits and its publication all read it
 * here.
 */
export function runHolds(
  leagueIds: readonly string[],
  withPractices: boolean
): Pick<RunRole, 'run'> {
  return withPractices && leagueIds.length > 1
    ? { run: new Set(leagueIds) }
    : {}
}

const HOLDS = ['none', 'soft', 'hard'] as const

/**
 * How a run treats another league's booking on a field: as `bookingHold` has
 * it for the league of the run that must respect it most, of those that use
 * the field, since the engine reads one hold for them all.
 */
export function runHold(
  { leagueId, owners, users, run }: RunRole,
  fieldId: string,
  other: string | null | undefined
): (typeof HOLDS)[number] {
  if (other != null && run?.has(other) === true) return 'hard'
  const holds = (users?.get(fieldId) ?? [leagueId]).map(league =>
    HOLDS.indexOf(bookingHold(owners.get(fieldId) ?? [], league, other))
  )
  return HOLDS[Math.max(0, ...holds)]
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
    const hold = role == null ? 'hard' : runHold(role, fieldId, leagueId)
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
