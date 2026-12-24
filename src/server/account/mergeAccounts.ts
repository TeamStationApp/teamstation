import { asObject, asString } from 'cleaners'
import { type Kysely, sql, type Transaction } from 'kysely'

import { ageBandOf } from '../../common/age'
import {
  type ApiKeyPermission,
  holdsEveryPermission
} from '../../common/apiKeys'
import {
  conflict,
  forbidden,
  type HttpError,
  unauthorized
} from '../../common/errors'
import { makeId } from '../../common/ids'
import { guardedPlayers, guardsPlayer } from '../access'
import { closeInto } from '../admin/people'
import {
  checkEmailCode,
  createEmailCode,
  spendEmailCode
} from '../auth/emailCodes'
import { findUserByEmail } from '../auth/emails'
import { USER_API_KEY_PREFIX } from '../auth/sessions'
import { hashToken } from '../auth/tokens'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { groupScopeIds, noteScopeChange } from '../socket/syncRevision'

/** How long a merge code lasts: the other mailbox may be on another device. */
export const MERGE_CODE_MINUTES = 15

/** What shows that the other account is the caller's too: exactly one. */
export type MergeProof = { apiKey: string } | { email: string; code: string }

const asKeyProof = asObject({ apiKey: asString }).withRest
const asCodeProof = asObject({ email: asString, code: asString }).withRest

/** The body of `POST /me/merges`: `{ apiKey }`, or `{ email, code }`. */
export function asMergeProof(raw: unknown): MergeProof {
  const body = asObject({}).withRest(raw) as Record<string, unknown>
  const byKey = body.apiKey !== undefined
  if (byKey === (body.email !== undefined || body.code !== undefined))
    throw new TypeError(
      'Give either apiKey, or email and the code sent to it, and not both'
    )
  if (byKey) return { apiKey: asKeyProof(raw).apiKey.trim() }
  const { email, code } = asCodeProof(raw)
  return { email: email.trim().toLowerCase(), code: code.trim() }
}

/** The account a proof opened, and how to use the proof up. */
export interface ProvenAccount {
  userId: string
  /**
   * Whether the proof still stands, in the merge's own transaction. A code is
   * spent by this, so it is spent only if the merge commits.
   */
  use: (trx: Transaction<Database>) => Promise<boolean>
}

/**
 * The account `proof` opens, or undefined for one that opens none: a key that
 * is unknown, revoked or short of any permission, and a code that is wrong,
 * expired, spent or out of guesses. A wrong guess at a code is counted here,
 * outside the merge's transaction, so no refusal takes the count back.
 */
export async function provenAccount(
  db: Kysely<Database>,
  proof: MergeProof
): Promise<ProvenAccount | undefined> {
  if ('apiKey' in proof) {
    const keyed = async (on: Kysely<Database>): Promise<string | undefined> => {
      if (!proof.apiKey.startsWith(USER_API_KEY_PREFIX)) return undefined
      const key = await on
        .selectFrom('user_api_keys')
        .select(['user_id', 'permissions'])
        .where('token_hash', '=', hashToken(proof.apiKey))
        .where('revoked_at', 'is', null)
        .executeTakeFirst()
      return key != null &&
        holdsEveryPermission(key.permissions as ApiKeyPermission[])
        ? key.user_id
        : undefined
    }
    const userId = await keyed(db)
    if (userId == null) return undefined
    return { userId, use: async trx => (await keyed(trx)) === userId }
  }

  const { email, code } = proof
  const right = await checkEmailCode(db, email, 'merge', code)
  if (right == null) return undefined
  const user = await findUserByEmail(db, email)
  if (user == null) return undefined
  return {
    userId: user.id,
    use: async trx =>
      (await findUserByEmail(trx, email))?.id === user.id &&
      (await spendEmailCode(trx, right.codeId))
  }
}

/** What a merge reads of the account it would close. */
export interface MergedAwayAccount {
  isAdmin: boolean
  loginEnabled: boolean
  disabledAt: unknown
  mergedInto: string | null
  birthYear: number | null
  birthMonth: number | null
  isAdult: boolean
}

/**
 * Why a proven account may not be merged into the caller's, or undefined when
 * it may. Asked only once the proof has passed, so no answer here tells a
 * stranger anything. An account whose age is unknown may be merged.
 */
export function refusalToMerge(
  account: MergedAwayAccount,
  now: Date
): HttpError | undefined {
  if (account.mergedInto != null)
    return conflict('That account was already merged into another')
  if (!account.loginEnabled || account.disabledAt != null)
    return conflict('That account cannot sign in, so it cannot be merged')
  if (account.isAdmin)
    return forbidden('A site administrator’s account cannot be merged')
  if (ageBandOf(account, now) === 'under13')
    return forbidden('The account of somebody under 13 cannot be merged')
}

/**
 * Refuses a merge that `refusalToMerge` refuses, and one into an account that
 * may not have what it would bring: nobody known to be under 13 takes over
 * another account, and nobody known to be 13 to 17 one that is a guardian,
 * since a guardian must be an adult (`assertGuardianAge`). An account whose
 * age is unknown may stay, as it may close. Last, whatever their ages, a
 * guardian and their player are refused (`refuseGuardianAndPlayer`).
 */
async function requireMergeable(
  db: Kysely<Database>,
  other: string,
  caller: string
): Promise<void> {
  if (other === caller) throw conflict('That is already this account')
  const rows = await db
    .selectFrom('users')
    .select([
      'id',
      'is_admin as isAdmin',
      'login_enabled as loginEnabled',
      'disabled_at as disabledAt',
      'merged_into as mergedInto',
      'birth_year as birthYear',
      'birth_month as birthMonth',
      'is_adult as isAdult'
    ])
    .where('id', 'in', [other, caller])
    .execute()
  const survivor = rows.find(row => row.id === caller)
  if (
    survivor?.loginEnabled !== true ||
    survivor.disabledAt != null ||
    survivor.mergedInto != null
  )
    throw unauthorized()
  const now = new Date()
  const refused = refusalToMerge(
    rows.find(row => row.id === other)!,
    now
  )
  if (refused != null) throw refused
  const band = ageBandOf(survivor, now)
  if (band === 'under13')
    throw forbidden(
      'The account of somebody under 13 cannot take over another account'
    )
  if (band === 'minor' && (await guardedPlayers(db, other)).length > 0)
    throw forbidden(
      'The account of somebody under 18 cannot take over a guardian’s'
    )
  await refuseGuardianAndPlayer(db, other, caller)
}

/**
 * Refuses to make one person of two when either is the other's guardian or
 * adult family member: their link says that they are two people.
 */
export async function refuseGuardianAndPlayer(
  db: Kysely<Database>,
  one: string,
  other: string
): Promise<void> {
  if (
    (await guardsPlayer(db, one, other)) ||
    (await guardsPlayer(db, other, one))
  )
    throw conflict(
      'A guardian and their player are two people, so they cannot be merged'
    )
}

/**
 * Every role the closing account holds goes to the one that stays. A grant
 * both hold becomes the survivor's one row, and a head coach stays head
 * coach. Where the closing account owned or managed a team the survivor is
 * already on with a lesser role, the survivor becomes its administrator: the
 * two memberships become one, which keeps the survivor's own role.
 */
async function carryRoles(
  trx: Transaction<Database>,
  closing: string,
  keeping: string
): Promise<void> {
  const held = await trx
    .selectFrom('scope_roles')
    .select(['id', 'scope_type', 'scope_id', 'role', 'is_head_coach'])
    .where('user_id', '=', closing)
    .execute()
  const headCoached = held.flatMap(row =>
    row.is_head_coach ? [row.scope_id] : []
  )
  // A team has one head coach, so the old one steps down first.
  if (headCoached.length > 0)
    await trx
      .updateTable('scope_roles')
      .set({ is_head_coach: false })
      .where('user_id', '=', closing)
      .where('is_head_coach', '=', true)
      .execute()
  if (held.length > 0) {
    await sql`update scope_roles closed set user_id = ${keeping}
      where closed.user_id = ${closing} and not exists (
        select 1 from scope_roles kept
        where kept.user_id = ${keeping}
          and kept.scope_type = closed.scope_type
          and kept.scope_id = closed.scope_id
          and kept.role = closed.role)`.execute(trx)
    await trx.deleteFrom('scope_roles').where('user_id', '=', closing).execute()
  }
  if (headCoached.length > 0)
    await trx
      .updateTable('scope_roles')
      .set({ is_head_coach: true })
      .where('user_id', '=', keeping)
      .where('scope_type', '=', 'team')
      .where('role', '=', 'coach')
      .where('scope_id', 'in', headCoached)
      .execute()

  const managed = await trx
    .selectFrom('memberships as closed')
    .innerJoin('memberships as kept', 'kept.team_id', 'closed.team_id')
    .select('closed.team_id as teamId')
    .where('closed.user_id', '=', closing)
    .where('closed.role', 'in', ['owner', 'manager'])
    .where('kept.user_id', '=', keeping)
    .where('kept.role', 'not in', ['owner', 'manager'])
    .execute()
  if (managed.length > 0)
    await trx
      .insertInto('scope_roles')
      .values(
        managed.map(({ teamId }) => ({
          id: makeId('scopeRole'),
          user_id: keeping,
          scope_type: 'team' as const,
          scope_id: teamId,
          role: 'admin' as const,
          granted_by: closing
        }))
      )
      .onConflict(oc =>
        oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
      )
      .execute()

  for (const { scope_type: kind, scope_id: id } of held)
    noteScopeChange(trx, { userId: keeping, ...groupScopeIds(kind, id) })
  for (const { teamId } of managed)
    noteScopeChange(trx, { userId: keeping, teamId })
}

/**
 * Merges the account `proven` opened into `caller`, which survives: the
 * merge, the proof's use, the roles carried over and `record` in one
 * transaction, so a refused merge leaves a code unspent.
 */
export async function mergeAccount(
  db: Kysely<Database>,
  proven: ProvenAccount,
  caller: string,
  record: (trx: Transaction<Database>) => Promise<void>
): Promise<void> {
  const other = proven.userId
  await requireMergeable(db, other, caller)
  await atomic(db, async trx => {
    const merge = await closeInto(trx, other, caller, {
      bounded: true,
      afterLocks: async () => {
        // Whatever changed since it was asked, before the locks.
        await requireMergeable(trx, other, caller)
        if (!(await proven.use(trx))) throw unproven()
        await carryRoles(trx, other, caller)
      }
    })
    if (!merge.closed) throw conflict('These are already one account')
    await record(trx)
  })
}

/** One answer for every proof that opens nothing, so it tells nothing. */
export const unproven = (): HttpError =>
  forbidden(
    'That does not open another account. Use a live API key of it with every permission, or the newest code sent to its email'
  )

/**
 * A code for merging the account that signs in with `email`, or undefined
 * when none does, which is for the caller to keep to itself.
 */
export async function mergeCodeFor(
  db: Kysely<Database>,
  email: string
): Promise<string | undefined> {
  const user = await findUserByEmail(db, email)
  if (user?.loginEnabled !== true) return undefined
  return (
    await createEmailCode(db, email, 'merge', { minutes: MERGE_CODE_MINUTES })
  ).code
}
