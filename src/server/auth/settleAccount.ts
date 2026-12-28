import type { Kysely, Transaction } from 'kysely'

import { asAccountEmail, asAccountName } from '../../common/accountSettings'
import { conflict, unauthorized } from '../../common/errors'
import type { Onboarding } from '../../common/onboarding'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { insertUser } from '../users/insertUser'
import { addEmail, findUserByEmail } from './emails'

export interface SettledAccount {
  userId: string
  displayName: string
  createdAccount: boolean
}

/**
 * Turns signing in on for an account that has never had it, which starts at
 * the first step of setting itself up. One that has it is left as it is.
 */
export async function enableSignIn(
  trx: Transaction<Database>,
  userId: string,
  loginEnabled: boolean
): Promise<void> {
  if (loginEnabled) return
  await trx
    .updateTable('users')
    .set({
      login_enabled: true,
      onboarding_step: 'name',
      onboarding_completed_at: null
    })
    .where('id', '=', userId)
    .execute()
}

/**
 * Called only after proof of email ownership, shared by code, link, client,
 * invite and Google claims. Part of the caller's transaction when it has one.
 */
export async function settleAccount(
  db: Kysely<Database>,
  rawEmail: string,
  options: {
    displayName?: string | null
    mint?: () => string
  } = {}
): Promise<SettledAccount> {
  const email = asAccountEmail(rawEmail)
  return await atomic(db, async trx => {
    await lockKeys(trx, [`email:${email}`])
    const existing = await findUserByEmail(trx, email)
    if (existing != null) {
      const user = await trx
        .selectFrom('users')
        .select('disabled_at')
        .where('id', '=', existing.id)
        .executeTakeFirstOrThrow()
      if (user.disabled_at != null)
        throw unauthorized('This account cannot sign in')
      await trx
        .updateTable('user_emails')
        .set({ verified_at: new Date() })
        .where('user_id', '=', existing.id)
        .where(eb => eb.fn('lower', ['email']), '=', email)
        .where('verified_at', 'is', null)
        .execute()
      await enableSignIn(trx, existing.id, existing.loginEnabled)
      return {
        userId: existing.id,
        displayName: existing.displayName,
        createdAccount: false
      }
    }
    const displayName =
      options.displayName == null || options.displayName.trim() === ''
        ? 'New account'
        : asAccountName(options.displayName)
    const userId = await insertUser(
      trx,
      {
        display_name: displayName,
        login_enabled: true,
        is_admin: false,
        onboarding_step: 'name',
        onboarding_completed_at: null
      },
      options.mint
    )
    const attached = await addEmail(trx, userId, email, {
      isPrimary: true,
      source: 'manual',
      verifiedAt: new Date()
    })
    if (attached.heldBy != null)
      throw conflict(
        'This address has an existing identity that must be resolved before signing in'
      )
    return { userId, displayName, createdAccount: true }
  })
}

export async function onboardingFor(
  db: Kysely<Database>,
  userId: string
): Promise<Onboarding> {
  const user = await db
    .selectFrom('users')
    .select(['onboarding_step', 'onboarding_completed_at'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  return {
    step: user.onboarding_step,
    completedAt:
      user.onboarding_completed_at == null
        ? null
        : user.onboarding_completed_at.toISOString()
  }
}
