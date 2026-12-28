import { sql, type Transaction } from 'kysely'

import { unauthorized } from '../../common/errors'
import type { Database } from '../db/database'

/**
 * How many incorrect invite codes an account has sent, and how long it waits
 * before another is checked. Each incorrect code is kept once, exactly as it
 * was sent, and the count is how many are kept.
 *
 * All of it is under the person's kept account, so an API key and the owner's
 * own sessions share one count.
 */

/** The incorrect codes that start no wait. */
const FREE_CODES = 2
/** The incorrect code whose wait is the last to double. */
const LAST_DOUBLING = 10
const FIRST_WAIT_MIN = 10
const LONGEST_WAIT_MIN = 24 * 60

/**
 * The minutes an account waits after its `incorrect`th incorrect code: none
 * for the first two, 10 after the third, twice as long after each one more,
 * and 24 hours from the eleventh on.
 */
export function waitAfter(incorrect: number): number {
  if (incorrect <= FREE_CODES) return 0
  if (incorrect > LAST_DOUBLING) return LONGEST_WAIT_MIN
  return FIRST_WAIT_MIN * 2 ** (incorrect - FREE_CODES - 1)
}

/**
 * Locks this account's attempts until the transaction ends, so its codes are
 * checked one at a time, and answers when its wait ends, or null when it has
 * had none.
 *
 * The account's own row is locked first, as deleting the account does, so the
 * two take their locks in one order. An account deleted or suspended
 * meanwhile is nobody.
 */
export async function lockAttempts(
  trx: Transaction<Database>,
  userId: string
): Promise<Date | null> {
  const { rows } = await sql<{ waitUntil: Date | null }>`
    insert into invite_code_attempts (user_id)
    select id from users
    where id = ${userId} and disabled_at is null
    for key share
    on conflict (user_id) do update set user_id = excluded.user_id
    returning wait_until as "waitUntil"
  `.execute(trx)
  if (rows.length === 0) throw unauthorized()
  return rows[0].waitUntil
}

/**
 * Counts an incorrect code and answers the seconds of the wait it starts,
 * which is 0 when it starts none. One this account has sent since its count
 * last cleared changes neither the count nor the wait.
 *
 * `trx` holds `lockAttempts`' lock.
 */
export async function countIncorrect(
  trx: Transaction<Database>,
  userId: string,
  code: string,
  now: Date
): Promise<number> {
  const added = await trx
    .insertInto('incorrect_invite_codes')
    .values({ user_id: userId, code })
    .onConflict(conflict => conflict.columns(['user_id', 'code']).doNothing())
    .returning('code')
    .executeTakeFirst()
  if (added == null) return 0
  const { incorrect } = await trx
    .selectFrom('incorrect_invite_codes')
    .select(eb => eb.fn.countAll<string>().as('incorrect'))
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow()
  const waitSec = waitAfter(Number(incorrect)) * 60
  if (waitSec > 0) {
    await trx
      .updateTable('invite_code_attempts')
      .set({ wait_until: new Date(now.getTime() + waitSec * 1000) })
      .where('user_id', '=', userId)
      .execute()
  }
  return waitSec
}

/** Forgets this account's incorrect codes, and its wait with them. */
export async function clearIncorrect(
  trx: Transaction<Database>,
  userId: string
): Promise<void> {
  await trx
    .deleteFrom('incorrect_invite_codes')
    .where('user_id', '=', userId)
    .execute()
  await trx
    .updateTable('invite_code_attempts')
    .set({ wait_until: null })
    .where('user_id', '=', userId)
    .where('wait_until', 'is not', null)
    .execute()
}
