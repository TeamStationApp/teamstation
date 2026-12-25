import type { Kysely } from 'kysely'

import { badRequest, conflict, forbidden, notFound } from '../../common/errors'
import type { GroupRef } from '../../common/groupCreation'
import { makeId } from '../../common/ids'
import type {
  NodeAccount,
  NodeAccountChange
} from '../../common/nodeAdministration'
import { type Actor, isMachine, signOutEverywhere } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { likeLiteral } from '../db/likeText'
import { requireAdministrator } from '../groups/adminGuard'
import { currentActor } from '../groups/rights'
import { revokeStreams } from '../live/revokeStreams'
import { imageUrl } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { findSlug } from '../slugs/slugs'

export async function requireNodeAdmin(
  db: Kysely<Database>,
  actor: Actor,
  message = 'Only a node administrator can manage accounts'
): Promise<Actor> {
  const fresh = await currentActor(db, actor)
  if (!fresh.isAdmin) throw forbidden(message)
  return fresh
}
/**
 * A node administrator themselves, signed in or by an API key of theirs:
 * never a machine token or Tess acting for one. What User Management reads
 * and changes of other people's accounts is for them.
 */
export async function requireOwnNodeAdmin(
  db: Kysely<Database>,
  actor: Actor,
  message: string
): Promise<Actor> {
  if (isMachine(actor)) throw forbidden(message)
  return await requireNodeAdmin(db, actor, message)
}
/**
 * A node administrator signed in themselves: as `requireOwnNodeAdmin`, and no
 * API key either. Who signed in, where and when is for their own eyes.
 */
export async function requireSignedInNodeAdmin(
  db: Kysely<Database>,
  actor: Actor,
  message: string
): Promise<Actor> {
  if (actor.apiKey != null) throw forbidden(message)
  return await requireOwnNodeAdmin(db, actor, message)
}

/** Node administrators who can still sign in and act. */
export async function activeNodeIds(db: Kysely<Database>): Promise<string[]> {
  return (
    await db
      .selectFrom('users')
      .select('id')
      .where('is_admin', '=', true)
      .where('login_enabled', '=', true)
      .where('disabled_at', 'is', null)
      .where('merged_into', 'is', null)
      .execute()
  ).map(user => user.id)
}
/**
 * The accounts that can sign in, with `nodeAdmin` only the administrators,
 * whose name or an address holds `query`, or the one of them a whole slug
 * names. `db` is the pool: a slug that names nothing is a write (`findSlug`).
 */
export async function nodeAccounts(
  db: Kysely<Database>,
  actor: Actor,
  query = '',
  nodeAdmin = false,
  space?: SpaceSettings
): Promise<NodeAccount[]> {
  const fresh = await requireNodeAdmin(db, actor)
  if (query.length > 120)
    throw badRequest('Search must be at most 120 characters')
  const nodes = await activeNodeIds(db)
  let rows = db
    .selectFrom('users')
    .select([
      'id',
      'display_name',
      'is_admin',
      'disabled_at',
      'login_enabled',
      'avatar_path'
    ])
    .select(eb =>
      eb
        .selectFrom('user_emails')
        .select('email')
        .whereRef('user_emails.user_id', '=', 'users.id')
        .where('verified_at', 'is not', null)
        .orderBy('is_primary', 'desc')
        .orderBy('email')
        .limit(1)
        .as('email')
    )
    .where('merged_into', 'is', null)
    .where('login_enabled', '=', true)
  if (nodeAdmin) rows = rows.where('is_admin', '=', true)
  const slug = await findSlug(db, fresh, query, ['user'])
  const named =
    slug == null ? [] : await rows.where('id', '=', slug.id).execute()
  if (named.length === 0 && query.trim() !== '')
    rows = rows.where(eb =>
      eb.or([
        eb('display_name', 'ilike', '%' + likeLiteral(query) + '%'),
        eb.exists(
          eb
            .selectFrom('user_emails')
            .select('id')
            .whereRef('user_emails.user_id', '=', 'users.id')
            .where('email', 'ilike', '%' + likeLiteral(query) + '%')
        )
      ])
    )
  const people =
    named.length > 0
      ? named
      : await rows.orderBy('display_name').orderBy('id').execute()
  const result: NodeAccount[] = []
  for (const user of people) {
    result.push({
      userId: user.id,
      displayName: user.display_name,
      email: user.email ?? null,
      avatarUrl: space == null ? null : imageUrl(space, user.avatar_path),
      isNodeAdmin: user.is_admin,
      suspended: user.disabled_at != null,
      loginEnabled: user.login_enabled,
      canRemoveNodeRole: !nodes.includes(user.id) || nodes.length > 1
    })
  }
  return result
}

/** Suspension is reversible; identities and authored game history remain intact. */
export async function changeNodeAccount(
  db: Kysely<Database>,
  actor: Actor,
  userId: string,
  body: NodeAccountChange
): Promise<void> {
  await atomic(db, async trx => {
    await lockKeys(trx, ['creation:parent-graph', 'node:administration'])
    const fresh = await requireNodeAdmin(trx, actor)
    const target = await trx
      .selectFrom('users')
      .selectAll()
      .where('id', '=', userId)
      .forUpdate()
      .executeTakeFirst()
    if (target == null || target.merged_into != null) throw notFound()
    if (target.deleted_at != null)
      throw conflict('This account was deleted and cannot be changed')
    const disabledAt =
      body.suspended === undefined
        ? target.disabled_at
        : body.suspended
          ? (target.disabled_at ?? new Date())
          : null
    const isNodeAdmin = body.isNodeAdmin ?? target.is_admin
    if (
      isNodeAdmin &&
      (!target.login_enabled || disabledAt != null) &&
      body.isNodeAdmin === true
    )
      throw conflict(
        'Verify this account and reactivate it before granting a node role'
      )
    if (
      body.isNodeAdmin === true &&
      (await trx
        .selectFrom('user_emails')
        .select('id')
        .where('user_id', '=', userId)
        .where('verified_at', 'is not', null)
        .executeTakeFirst()) == null
    )
      throw conflict('Verify an email before granting a node role')
    const groups = await trx
      .selectFrom('scope_roles')
      .select(['scope_type', 'scope_id'])
      .where('user_id', '=', userId)
      .where('role', '=', 'admin')
      .execute()
    const owners = await trx
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', '=', userId)
      .where('role', 'in', ['owner', 'manager'])
      .execute()
    const refs: GroupRef[] = [
      ...groups.map(row => ({ kind: row.scope_type, id: row.scope_id })),
      ...owners.map(row => ({ kind: 'team' as const, id: row.team_id }))
    ]
    await trx
      .updateTable('users')
      .set({
        is_admin: isNodeAdmin,
        disabled_at: disabledAt,
        updated_at: new Date()
      })
      .where('id', '=', userId)
      .execute()
    if ((await activeNodeIds(trx)).length === 0)
      throw conflict(
        'Add another active node administrator before removing the last one'
      )
    if (disabledAt != null) {
      for (const ref of refs) await requireAdministrator(trx, ref)
      await signOutEverywhere(trx, [userId])
      await revokeStreams(
        trx,
        [userId],
        'The publishing account was suspended. Ask for a new stream URL.'
      )
    }
    await trx
      .insertInto('audit_log')
      .values({
        id: makeId('audit'),
        actor_user_id: fresh.userId,
        api_token_id: null,
        user_api_key_id: fresh.apiKey?.id ?? null,
        method: 'PATCH',
        path: '/users/:userId/administration',
        entity_type: 'user',
        entity_id: String(userId),
        before: {
          isNodeAdmin: target.is_admin,
          suspended: target.disabled_at != null
        },
        after: { isNodeAdmin, suspended: disabledAt != null }
      })
      .execute()
  })
}
