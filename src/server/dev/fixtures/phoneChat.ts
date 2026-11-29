import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { createDm } from '../../chat/dms'
import { reconcileScope } from '../../chat/reconciler'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

interface PhoneChatPerson extends Person {
  role: string
  membership: 'owner' | 'member'
  teamRole?: Role
}

/**
 * Hawks' people the phone chat scenarios name, by role: invented people,
 * each an adult by their own word, so chat's age gate lets them through.
 * The legacy chat seed's key for each is beside it.
 */
const PEOPLE: PhoneChatPerson[] = [
  // Ha: Hawks' administrator, by an owner membership.
  { role: 'admin', first: 'Harper', last: 'Hawkins', membership: 'owner' },
  // Hc: Hawks' coach, a moderator of its Members chat.
  {
    role: 'coach',
    first: 'Hank',
    last: 'Coach',
    membership: 'member',
    teamRole: 'coach'
  },
  // N: a parent new to chat, whose phone is their first chat device.
  { role: 'first', first: 'Nora', last: 'Nash', membership: 'member' },
  // B: a second parent.
  { role: 'second', first: 'Blair', last: 'Brooks', membership: 'member' }
]

/**
 * A team named plainly Hawks (its people and ids are this run's, under its
 * nonce), with an administrator, a coach and two
 * parents, its Members chat brought to them as the reconciler would, and a
 * direct conversation between the two parents (who share that chat, as the
 * DM rules ask). Nothing is encrypted: each person's chat keys are made by
 * the first device a scenario starts for them, a phone, a browser or a
 * provider engine.
 */
export async function runPhoneChat(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'phone-chat'
  const now = new Date()
  const team = makeId('team')
  await db.insertInto('teams').values({ id: team, name: 'Hawks' }).execute()
  const accounts: Record<string, FixtureAccount> = {}
  for (const person of PEOPLE) {
    const account = await createAccount(context, world, person.role, person)
    await db
      .updateTable('users')
      .set({ is_adult: true, age_source: 'self', age_set_at: now })
      .where('id', '=', account.userId as never)
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: account.userId as never,
        team_id: team,
        role: person.membership,
        is_player: false
      })
      .execute()
    if (person.teamRole != null) {
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: account.userId,
          scope_type: 'team',
          scope_id: team,
          role: person.teamRole
        })
        .execute()
    }
    accounts[person.role] = account
  }
  const { conversationId: members } = await reconcileScope(
    db,
    'teamMembers',
    team
  )
  if (members == null) throw new Error('Hawks has no Members chat')
  const { conversationId: dm } = await createDm(db, accounts.first.userId, [
    accounts.second.userId
  ])
  return {
    world,
    nonce,
    accounts,
    ids: { team, teamName: 'Hawks', members, dm }
  }
}
