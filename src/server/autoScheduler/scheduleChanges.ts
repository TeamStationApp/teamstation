import type { Kysely } from 'kysely'

import type { Database } from '../db/database'

/** A season can have practices and pending changes without any game settings. */
export async function markSchedulesChanged(
  db: Kysely<Database>,
  seasonIds: Iterable<string>,
  at: Date
): Promise<void> {
  const ids = [...new Set(seasonIds)].sort()
  if (ids.length === 0) return
  await db
    .insertInto('season_schedule_sends')
    .values(ids.map(seasonId => ({ season_id: seasonId, changed_at: at })))
    .onConflict(oc => oc.column('season_id').doUpdateSet({ changed_at: at }))
    .execute()
}
