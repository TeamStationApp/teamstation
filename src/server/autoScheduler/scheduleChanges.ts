import type { Kysely } from 'kysely'

import type { Database } from '../db/database'

/** A division can have practices and pending changes without any game settings. */
export async function markSchedulesChanged(
  db: Kysely<Database>,
  divisionIds: Iterable<string>,
  at: Date
): Promise<void> {
  const ids = [...new Set(divisionIds)].sort()
  if (ids.length === 0) return
  await db
    .insertInto('division_schedule_sends')
    .values(
      ids.map(divisionId => ({ division_id: divisionId, changed_at: at }))
    )
    .onConflict(oc => oc.column('division_id').doUpdateSet({ changed_at: at }))
    .execute()
}
