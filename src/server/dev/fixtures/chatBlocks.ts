import assert from 'node:assert/strict'

import { makeId } from '../../../common/ids'
import { reconcileScope } from '../../chat/reconciler'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people. */
const PEOPLE = {
  blocker: { first: 'Hollis', last: 'Brennick' },
  peer: { first: 'Sully', last: 'Tarrow' },
  teammate: { first: 'Nadia', last: 'Pemberly' }
}

/** Adults by their own word, so the chat's age gate and the DM rules let them through. */
async function markAdult(
  context: WorldContext,
  account: FixtureAccount
): Promise<void> {
  await context.db
    .updateTable('users')
    .set({ is_adult: true, age_source: 'self', age_set_at: new Date() })
    .where('id', '=', account.userId as never)
    .execute()
}

/**
 * The blocking scenario's team, under this run's nonce: the blocker owns
 * it, and the peer they block and a teammate who stays visible are plain
 * members. Its Members chat is brought to that roster as the reconciler
 * would. Nothing here is encrypted: the posts, the attachment and the
 * direct conversation are made at run time by the peer's and teammate's own
 * chat engines.
 */
export async function runChatBlocks(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'chat-blocks'
  const blocker = await createAccount(context, world, 'blocker', PEOPLE.blocker)
  const peer = await createAccount(context, world, 'peer', PEOPLE.peer)
  const teammate = await createAccount(
    context,
    world,
    'teammate',
    PEOPLE.teammate
  )
  for (const account of [blocker, peer, teammate])
    await markAdult(context, account)
  const team = await createTeam(
    db,
    { name: `Pelicans ${nonce}`, externalIds: [] },
    { userId: blocker.userId, isAdmin: false }
  )
  for (const member of [peer, teammate]) {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: member.userId as never,
        team_id: team.id,
        role: 'member',
        is_player: false
      })
      .execute()
  }
  const members = await reconcileScope(db, 'teamMembers', team.id)
  assert(members.conversationId != null, 'the team must have its Members chat')
  return {
    world,
    nonce,
    accounts: { blocker, peer, teammate },
    ids: { team: team.id, group: members.conversationId }
  }
}
