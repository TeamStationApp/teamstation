import { type RawBuilder, sql, type Transaction } from 'kysely'

import { makeId } from '../../common/ids'
import { MAIN_FIELD } from '../../common/venues'
import { lockKeys } from '../db/advisoryLocks'
import type { Database } from '../db/database'

/**
 * Gives a venue with no live field its `Main field`, sizeless, so every game
 * and practice there can name a field. A venue with a live field is left as
 * it is. It runs under the venue's lock, the one adding and deleting a field
 * take, so a field added or deleted beside it cannot leave the venue with
 * none or with a second `Main field`.
 */
export async function ensureMainField(
  trx: Transaction<Database>,
  venueId: string
): Promise<void> {
  await lockKeys(trx, [`venue:${venueId}`])
  await sql`insert into venue_fields (id, venue_id, name, sizes)
    select ${makeId('venueField')}::text, ${venueId}::text, ${sql.lit(MAIN_FIELD)}, '{}'::text[]
    where not exists (
      select 1 from venue_fields where venue_id = ${venueId} and deleted_at is null
    )`.execute(trx)
}

/**
 * Whether the venue's name alone names the field row `fieldAlias`: the row
 * is live, still named `Main field`, and its venue has no other live field.
 * One probe of the venue's live fields for each row a reader returns. Null
 * where a left join found no field.
 */
export function byVenueSql(fieldAlias: string): RawBuilder<boolean | null> {
  const field = (column: string): RawBuilder<unknown> =>
    sql.ref(`${fieldAlias}.${column}`)
  return sql<
    boolean | null
  >`(${field('deleted_at')} is null and ${field('name')} = ${sql.lit(MAIN_FIELD)} and not exists (
    select 1 from venue_fields main_sibling
    where main_sibling.venue_id = ${field('venue_id')}
      and main_sibling.id <> ${field('id')}
      and main_sibling.deleted_at is null
  ))`
}
