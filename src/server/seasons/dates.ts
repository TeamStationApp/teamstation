import { type Kysely, sql } from 'kysely'

import type { Database } from '../db/database'

/**
 * Every pending participation or parent request that names one of these
 * divisions, whose dates the request's terms carried, is superseded: the
 * terms no longer say what accepting would agree to. Called with each
 * division whose effective dates changed.
 */
export async function supersedeDatedRequests(
  trx: Kysely<Database>,
  divisionIds: readonly string[],
  at: Date
): Promise<void> {
  if (divisionIds.length === 0) return
  const ids = [...new Set(divisionIds)]
  await trx
    .updateTable('group_requests')
    .set({ status: 'superseded', resolved_at: at })
    .where('kind', 'in', ['participation', 'parent'])
    .where('status', '=', 'pending')
    .where(eb =>
      eb.or([
        eb(sql<string>`terms->>'divisionId'`, 'in', ids),
        sql<boolean>`(terms->'preview'->'expected') ?| ${sql.val(
          ids.map(id => `division:${id}`)
        )}::text[]`
      ])
    )
    .execute()
}
