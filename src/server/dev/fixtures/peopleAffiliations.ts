import { makeId } from '../../../common/ids'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'
import { seedGroupHierarchy } from './groupHierarchy'

const WORLD = 'people-affiliations'

/** Invented people with MLB players' names, by the part each plays here. */
const PEOPLE = {
  player: { first: 'Mookie', last: 'Betts' },
  guardian: { first: 'Freddie', last: 'Freeman' },
  member: { first: 'Aaron', last: 'Judge' },
  follower: { first: 'Shohei', last: 'Ohtani' },
  newcomer: { first: 'Mike', last: 'Piazza' }
}

/**
 * The people of a league, a division and a team, and the places a person's
 * Affiliations list, on the `group-hierarchy` tree (`seedGroupHierarchy`),
 * under this run's nonce.
 *
 * Accounts, beside the tree's (`leagueAdmin` Babe Ruth administers Demo
 * League A, its divisions and Demo Hawks; `outsider` Tim Raines; `bystander`
 * Ichiro Suzuki):
 * - `player`, Mookie Betts: only plays on Demo Hawks.
 * - `guardian`, Freddie Freeman: Mookie's guardian, who may manage him.
 * - `member`, Aaron Judge: a spectator of Demo League A.
 * - `follower`, Shohei Ohtani: only follows Demo League A.
 * - `newcomer`, Mike Piazza: on nothing, so an admin adds him by address;
 *   he has verified it, so Add People adds him at once rather than inviting.
 * - `outsider`, Tim Raines: a coach and a scorekeeper of Demo Regular, who
 *   only follows Demo Eagles.
 * - `bystander`, Ichiro Suzuki: an admin of Demo League A and of nothing
 *   under it.
 *
 * Ids: the tree's (`leagueA`, `divisionA`, `playoffs`, `teamA`, `teamB`, …).
 */
export async function runPeopleAffiliations(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const tree = await seedGroupHierarchy(context, WORLD)
  const accounts: Record<string, FixtureAccount> = { ...tree.accounts }
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const { ids } = tree
  const id = (account: FixtureAccount): never => account.userId as never
  const now = new Date()
  // Add People adds an account only by an address it has proved
  // (`accountForAddress`); any other address gets an invitation.
  await db
    .updateTable('user_emails')
    .set({ verified_at: now })
    .where('user_id', '=', id(accounts.newcomer))
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      team_id: ids.teamA,
      user_id: id(accounts.player),
      role: 'member',
      is_player: true
    })
    .execute()
  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: id(accounts.guardian),
      related_user_id: id(accounts.player),
      kind: 'guardian',
      can_manage: true,
      created_at: now
    })
    .execute()
  await db
    .insertInto('league_members')
    .values({
      id: makeId('leagueMember'),
      league_id: ids.leagueA,
      user_id: id(accounts.member),
      role: 'member',
      source: 'manual',
      joined_at: now
    })
    .execute()
  await db
    .insertInto('follows')
    .values([
      {
        user_id: id(accounts.follower),
        group_type: 'league',
        group_id: ids.leagueA
      },
      {
        user_id: id(accounts.outsider),
        group_type: 'team',
        group_id: ids.teamB
      }
    ])
    .execute()
  const granter = id(accounts.leagueAdmin)
  await db
    .insertInto('scope_roles')
    .values([
      {
        id: makeId('scopeRole'),
        user_id: id(accounts.outsider),
        scope_type: 'division',
        scope_id: ids.divisionA,
        role: 'coach',
        granted_by: granter,
        granted_at: now
      },
      {
        id: makeId('scopeRole'),
        user_id: id(accounts.outsider),
        scope_type: 'division',
        scope_id: ids.divisionA,
        role: 'scorekeeper',
        granted_by: granter,
        granted_at: now
      },
      {
        id: makeId('scopeRole'),
        user_id: id(accounts.bystander),
        scope_type: 'league',
        scope_id: ids.leagueA,
        role: 'admin',
        granted_by: granter,
        granted_at: now
      }
    ])
    .execute()
  return { world: WORLD, nonce, accounts, ids: { ...ids } }
}
