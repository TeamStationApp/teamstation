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

/**
 * Every pending parent request that links a division into this season is
 * superseded: its terms gave the season's dates, which the division would
 * take on accepting, and they have changed. Called when they do.
 */
export async function supersedeSeasonRequests(
  trx: Kysely<Database>,
  seasonId: string,
  at: Date
): Promise<void> {
  await trx
    .updateTable('group_requests')
    .set({ status: 'superseded', resolved_at: at })
    .where('kind', '=', 'parent')
    .where('status', '=', 'pending')
    .where(
      sql<boolean>`(terms->'preview'->'expected') ? ${`season:${seasonId}`}`
    )
    .execute()
}
