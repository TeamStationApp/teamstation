import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { kindsOf } from '../../chat/audiences'
import { reconcileScope } from '../../chat/reconciler'
import { setFollow } from '../../groups/follows'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

interface AgeGatePerson extends Person {
  role: string
  /** On Hawks' roster, or following it. */
  membership?: 'owner' | 'member'
  teamRole?: Role
  follows?: true
  /** An adult by their own word; everybody else has no age on file. */
  adult?: true
}

/**
 * The age modal scenarios' people, by role: invented people. The legacy
 * chat seed's key for each is beside it; the seed left those it named in
 * `TS_CHAT_SEED_NO_AGE` with no age, as this world leaves everybody but the
 * administrator and the fan.
 */
const PEOPLE: AgeGatePerson[] = [
  // Ha: Hawks' administrator, who has an age.
  {
    role: 'admin',
    first: 'Harper',
    last: 'Hawkins',
    membership: 'owner',
    adult: true
  },
  // Hc: Hawks' coach, with no age.
  {
    role: 'coach',
    first: 'Hank',
    last: 'Coach',
    membership: 'member',
    teamRole: 'coach'
  },
  // C: the parent each mode gives an age to.
  { role: 'parent', first: 'Casey', last: 'Cole', membership: 'member' },
  // A: the parent whose page the coach opens, and Apple's adult.
  {
    role: 'secondParent',
    first: 'Alex',
    last: 'Ashby',
    membership: 'member'
  },
  // B: Apple's 13 to 15.
  {
    role: 'thirdParent',
    first: 'Blair',
    last: 'Brooks',
    membership: 'member'
  },
  // F: a fan who follows Hawks, an adult on file, and Apple's under 13.
  { role: 'fan', first: 'Frankie', last: 'Fan', follows: true, adult: true }
]

/**
 * A team named plainly Hawks (its people and ids are this run's, under its
 * nonce), its administrator, coach, three parents
 * and a fan, with every team chat brought to its audience as the
 * reconciler would. Only the administrator and the fan have an age; the
 * coach and the parents meet the age modal before their first chat.
 */
export async function runAgeGate(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'age-gate'
  const now = new Date()
  const team = makeId('team')
  await db.insertInto('teams').values({ id: team, name: 'Hawks' }).execute()
  const accounts: Record<string, FixtureAccount> = {}
  for (const person of PEOPLE) {
    const account = await createAccount(context, world, person.role, person)
    if (person.adult === true) {
      await db
        .updateTable('users')
        .set({ is_adult: true, age_source: 'self', age_set_at: now })
        .where('id', '=', account.userId as never)
        .execute()
    }
    if (person.membership != null) {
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
    }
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
    if (person.follows === true) {
      await setFollow(db, account.userId, { kind: 'team', id: team }, true)
    }
    accounts[person.role] = account
  }
  for (const kind of kindsOf('team')) await reconcileScope(db, kind, team)
  return { world, nonce, accounts, ids: { team, teamName: 'Hawks' } }
}
