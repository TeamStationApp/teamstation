import type { Kysely, Transaction } from 'kysely'

import type { GoogleConfirmAccount } from '../../../common/api'
import { forbidden, unauthorized, unavailable } from '../../../common/errors'
import { makeId } from '../../../common/ids'
import { openRowOf } from '../../admin/people'
import { lockKeys } from '../../db/advisoryLocks'
import { atomic } from '../../db/atomic'
import type { Database } from '../../db/database'
import { AGE_COLUMNS, bandOfRow } from '../../users/age'
import { findUserByEmail } from '../emails'
import {
  createSession,
  type NewSession,
  type SessionOptions
} from '../sessions'
import { enableSignIn, settleAccount } from '../settleAccount'
import { type ReturnedAttempt, spendAttempt } from './attempts'

/** Never says an age: whoever reads it may not know what the account holds. */
export const GOOGLE_NOT_AVAILABLE =
  "Google sign-in isn't available here. Use a sign-in code instead."

/** Said of every attempt that cannot be finished, whatever ended it. */
export const GOOGLE_EXPIRED =
  'That Google sign-in has expired. Please try again'

/** Reads of a link and its account before giving up on them agreeing. */
const LINK_ROUNDS = 5

/** What came of an attempt: somebody is signed in, or is asked first. */
export type GoogleSettled =
  | {
      status: 'signedIn'
      userId: string
      createdAccount: boolean
      session: NewSession
    }
  | { status: 'confirm'; account: GoogleConfirmAccount }

export interface GoogleSettleOptions {
  /** The account the person was shown and tapped to link. */
  linkTo?: string
  /** The device's own age range says under 13. */
  deviceUnder13?: boolean
  userAgent?: string
  session?: SessionOptions
}

/**
 * Who a Google account signs in, decided in one transaction:
 *
 * 1. the account its subject is linked to;
 * 2. else the account its address is on, once the person has tapped to link
 *    it, and until then a question that spends nothing;
 * 3. else a new account.
 *
 * Every refusal is made before the question is asked, and again after the
 * tap, since the account can change in between.
 *
 * Rows are locked in one order, the account, its links, the attempt, which is
 * the order unlinking and `deleteAccount` write them in, so none of the three
 * waits for another that waits for it. An attempt gone or spent when its turn
 * comes undoes the sign-in.
 */
export async function settleGoogle(
  db: Kysely<Database>,
  attempt: Pick<ReturnedAttempt, 'id' | 'account'>,
  options: GoogleSettleOptions = {}
): Promise<GoogleSettled> {
  const { subject, email, name } = attempt.account
  return await atomic(db, async trx => {
    await lockKeys(trx, [`google:${subject}`, `email:${email}`])

    const signIn = async (
      userId: string,
      createdAccount = false
    ): Promise<GoogleSettled> => {
      if (!(await spendAttempt(trx, attempt.id)))
        throw unauthorized(GOOGLE_EXPIRED)
      const session = await createSession(
        trx,
        userId,
        options.userAgent,
        options.session
      )
      return { status: 'signedIn', userId, createdAccount, session }
    }
    const link = async (userId: string): Promise<void> => {
      await trx
        .insertInto('google_links')
        .values({ id: makeId('googleLink'), user_id: userId, subject, email })
        .execute()
    }

    const linked = await lockLinkedAccount(trx, subject)
    if (linked != null) {
      await enableSignIn(trx, linked.userId, linked.loginEnabled)
      await trx
        .updateTable('google_links')
        .set({ email, last_used_at: new Date() })
        .where('id', '=', linked.linkId)
        .execute()
      return await signIn(linked.userId)
    }

    let found = await findUserByEmail(trx, email)
    if (found != null && found.id === options.linkTo) {
      await lockUser(trx, found.id)
      // The address may have moved while the lock was waited for.
      found = await findUserByEmail(trx, email)
    }
    if (found != null) {
      const user = await trx
        .selectFrom('users')
        .select(['disabled_at', ...AGE_COLUMNS])
        .where('id', '=', found.id)
        .executeTakeFirstOrThrow()
      if (user.disabled_at != null) throw cannotSignIn()
      if (
        options.deviceUnder13 === true ||
        bandOfRow(user, new Date()) === 'under13'
      )
        throw forbidden(GOOGLE_NOT_AVAILABLE)
      if (found.id !== options.linkTo)
        return {
          status: 'confirm',
          account: {
            userId: found.id,
            displayName: found.displayName,
            email: found.email
          }
        }
      // Verifies the address and enables sign-in, as an emailed code does.
      await settleAccount(trx, email)
      await link(found.id)
      return await signIn(found.id)
    }

    if (options.deviceUnder13 === true) throw forbidden(GOOGLE_NOT_AVAILABLE)
    const made = await settleAccount(trx, email, { displayName: name })
    // Somebody was given the address since it was looked up. They have not
    // been asked, so nothing is linked: asking again finds them.
    if (!made.createdAccount)
      throw unavailable('Something changed on that account. Please try again')
    await link(made.userId)
    return await signIn(made.userId, true)
  })
}

/**
 * The link a Google account signs in by and the open account it leads to,
 * with that account's row locked. The link is read again once the row is
 * held, so one unlinked, deleted or merged meanwhile is not followed: two
 * reads that lead to the same account end it. Undefined when there is no
 * link.
 */
async function lockLinkedAccount(
  trx: Transaction<Database>,
  subject: string
): Promise<
  { linkId: string; userId: string; loginEnabled: boolean } | undefined
> {
  let locked:
    { id: string; disabledAt: Date | null; loginEnabled: boolean } | undefined
  for (let round = 0; round < LINK_ROUNDS; round += 1) {
    const link = await trx
      .selectFrom('google_links')
      .select(['id', 'user_id'])
      .where('subject', '=', subject)
      .executeTakeFirst()
    if (link == null) return undefined
    const userId = await openRowOf(trx, link.user_id)
    if (userId == null) throw cannotSignIn()
    if (locked?.id === userId) {
      // Only now: a deleted account is disabled too, and has no link left.
      if (locked.disabledAt != null) throw cannotSignIn()
      return { linkId: link.id, userId, loginEnabled: locked.loginEnabled }
    }
    locked = { id: userId, ...(await lockUser(trx, userId)) }
  }
  throw cannotSignIn()
}

async function lockUser(
  trx: Transaction<Database>,
  userId: string
): Promise<{ disabledAt: Date | null; loginEnabled: boolean }> {
  return await trx
    .selectFrom('users')
    .select(['disabled_at as disabledAt', 'login_enabled as loginEnabled'])
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirstOrThrow()
}

/** The words every other way of signing in uses. */
function cannotSignIn(): Error {
  return unauthorized('This account cannot sign in')
}
