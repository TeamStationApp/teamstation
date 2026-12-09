import { makeId } from '../../../common/ids'
import { reconcileScope } from '../../chat/reconciler'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type WorldContext
} from './accounts'
import {
  GROUP_TITLE,
  type IdentityFullWidthManifest,
  identityManifest,
  PEOPLE,
  WORLD
} from './identityFullWidthData'
import { migratedAccount } from './userIds'

/**
 * The full-width identity row's people (`device-identity`'s I2): a fresh
 * viewer, `fullWidth`, whose id `insertUser` mints at or above 2^53, with
 * no `gumbo_ids` row; a legacy peer, `legacyPeer`, migrated from a scoring
 * id (its id is that id's, and `gumbo_ids` pairs them); and the Granite
 * Grebes' Members chat (`group`), the peer's team, which the viewer plays
 * on. Both are adults, so chat asks neither their age. Nothing is
 * encrypted here: the scenario enrolls both and writes the target.
 */
export async function runIdentityFullWidth(
  context: WorldContext
): Promise<IdentityFullWidthManifest> {
  const { db, nonce } = context
  const fullWidth = await createAccount(
    context,
    WORLD,
    'fullWidth',
    PEOPLE.fullWidth
  )
  const { gumboId: _gumboId, ...legacyPeer } = await migratedAccount(
    context,
    'legacyPeer',
    PEOPLE.legacyPeer
  )
  const adults: FixtureAccount[] = [fullWidth, legacyPeer]
  await db
    .updateTable('users')
    .set({ is_adult: true, age_source: 'self', age_set_at: new Date() })
    .where('id', 'in', adults.map(account => account.userId) as never)
    .execute()
  const team = await createTeam(
    db,
    { name: `${GROUP_TITLE} ${nonce}`, externalIds: [] },
    { userId: legacyPeer.userId, isAdmin: false }
  )
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: fullWidth.userId as never,
      team_id: team.id,
      role: 'member',
      // A plain member, not a player: a player's membership draws a scoring
      // id (migration 070's trigger), which the full-width viewer must not hold.
      is_player: false
    })
    .execute()
  await reconcileScope(db, 'teamMembers', team.id)
  const group = await db
    .selectFrom('chat_conversations')
    .select(['id'])
    .where('kind', '=', 'teamMembers')
    .where('scope_type', '=', 'team')
    .where('scope_id', '=', team.id)
    .executeTakeFirstOrThrow()
  return identityManifest({
    nonce,
    accounts: { fullWidth, legacyPeer },
    group: group.id
  })
}
