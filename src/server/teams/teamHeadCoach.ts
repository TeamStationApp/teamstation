import type { Kysely } from 'kysely'

import { publicStaffName } from '../../common/publicStaffName'
import { onePerson } from '../admin/people'
import { anyOf } from '../db/anyOf'
import type { Database } from '../db/database'
import { survivorsOf } from '../users/survivors'

/** The designated coach's grant and current account, which differ after an account merge. */
export interface HeadCoach {
  grantUserId: string
  userId: string
  name: string
}

/**
 * The head coach of each of these teams that has one with an open account
 * that can sign in, by team: the same reads for one team as for a hundred.
 */
export async function activeHeadCoaches(
  db: Kysely<Database>,
  teamIds: readonly string[]
): Promise<Map<string, HeadCoach>> {
  if (teamIds.length === 0) return new Map()
  const grants = await db
    .selectFrom('scope_roles')
    .select(['scope_id', 'user_id'])
    .where('scope_type', '=', 'team')
    .where('scope_id', '=', anyOf(teamIds))
    .where('is_head_coach', '=', true)
    .execute()
  if (grants.length === 0) return new Map()
  const survivors = await survivorsOf(
    db,
    grants.map(grant => grant.user_id)
  )
  const users = await db
    .selectFrom('users')
    .select([
      'id',
      'display_name as displayName',
      'first_name as firstName',
      'last_name as lastName'
    ])
    .where('id', '=', anyOf([...new Set(survivors.values())]))
    .where('disabled_at', 'is', null)
    .where('login_enabled', '=', true)
    .execute()
  const names = new Map(users.map(user => [user.id, publicStaffName(user)]))
  const coaches = new Map<string, HeadCoach>()
  for (const { scope_id: teamId, user_id: grantUserId } of grants) {
    const userId = survivors.get(grantUserId)!
    const name = names.get(userId)
    if (name != null) coaches.set(teamId, { grantUserId, userId, name })
  }
  return coaches
}

/** One team's head coach, whether or not their account can sign in. */
export async function teamHeadCoach(
  db: Kysely<Database>,
  teamId: string
): Promise<HeadCoach | undefined> {
  const row = await db
    .selectFrom('scope_roles')
    .select('user_id')
    .where('scope_id', '=', teamId)
    .where('is_head_coach', '=', true)
    .executeTakeFirst()
  if (row == null) return undefined
  const { userId } = await onePerson(db, row.user_id)
  const user = await db
    .selectFrom('users')
    .select([
      'display_name as displayName',
      'first_name as firstName',
      'last_name as lastName'
    ])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  return { grantUserId: row.user_id, userId, name: publicStaffName(user) }
}
