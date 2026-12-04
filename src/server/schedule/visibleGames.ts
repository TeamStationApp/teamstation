import { type RawBuilder, sql } from 'kysely'

/** Hide games that the scheduler took off calendars, while retaining manual cancellations. */
export function visibleScheduleGame(): RawBuilder<boolean> {
  return sql<boolean>`(games.cancellation_reason is null or games.cancellation_reason not in ('rescheduled','cleared'))`
}
