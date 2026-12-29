import { makeId } from '../../../common/ids'
import { drainDirty } from '../../chat/reconciler'
import { atomic } from '../../db/atomic'
import { createGroup } from '../../groups/createGroup'
import { applyPlayerAdd, recordPlayerAdd } from '../../groups/noticePolicy'
import { realClock } from '../../groups/requests'
import type { MediaContext } from '../../media/mediaContext'
import { insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'
import { GROUP_HIERARCHY_LOCALITY, seedGroupHierarchy } from './groupHierarchy'

/** No group made here has an uploaded picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

/** The accounts the display names pass signs in as, or names in full. */
const ACCOUNTS = {
  secondAdmin: { first: 'Cal', last: 'Ripken' },
  member: { first: 'Barry', last: 'Larkin' },
  heldGuardian: { first: 'Dave', last: 'Winfield' },
  divisionCoach: { first: 'Kirby', last: 'Puckett' }
}

/** Bats and throws right, which an event's attendance draws under a player. */
const RIGHT_HANDED = { bats: 'right', throws: 'right' } as const

/** People who never sign in: players, their guardians and a team's coach. */
const PEOPLE: Record<
  string,
  { first: string; last: string; hands?: typeof RIGHT_HANDED }
> = {
  joshSmith: { first: 'Josh', last: 'Smith', hands: RIGHT_HANDED },
  joshStaumont: { first: 'Josh', last: 'Staumont' },
  kenGriffey: { first: 'Ken', last: 'Griffey' },
  tonyGwynn: { first: 'Tony', last: 'Gwynn' },
  louPiniella: { first: 'Lou', last: 'Piniella' },
  rickeyHenderson: { first: 'Rickey', last: 'Henderson' }
}

/**
 * The world the display names pass reads, on `group-hierarchy`'s tree under
 * this run's nonce (every group's name ends in it).
 *
 * - Demo League A is `Demo Majors <nonce>`, a name whose page title takes
 *   two lines on a phone whatever the nonce, with no picture yet: a picture
 *   is an object in the stack's media store, which the seed cannot write,
 *   so a scenario that needs one uploads it through the API. Its division Demo
 *   Regular has none of its own either. Its administrators
 *   are `leagueAdmin` (Babe Ruth, the tree's) and `secondAdmin` (Cal
 *   Ripken); `member` (Barry Larkin) is a member of it with no role.
 * - Demo Hawks (`teamA`) and Demo Owls (`owls`) are in Demo Regular. Josh
 *   Smith (`ids.joshSmith`) plays for Demo Hawks, guarded by Ken Griffey
 *   (`ids.kenGriffey`); Josh Staumont (`ids.joshStaumont`) for Demo Owls,
 *   guarded by Tony Gwynn (`ids.tonyGwynn`). The guardians are on no level.
 * - Lou Piniella (`ids.louPiniella`) coaches Demo Hawks; he and Josh Smith
 *   are going to its practice (`ids.practice`, 10 April 2027, 17:00 UTC).
 * - Rickey Henderson (`ids.rickeyHenderson`) is on Demo Owls only by an
 *   open roster add, which his guardian `heldGuardian` (Dave Winfield, on no
 *   level) may reject for a week.
 * - `divisionCoach` (Kirby Puckett) coaches Demo Regular and no team of it.
 * - Babe Ruth and Lou Piniella are also plain members of Demo Hawks, and Cal
 *   Ripken and Barry Larkin of Demo Owls, none a player: a list names the
 *   teams somebody is a member of under their name, never those they only
 *   hold a role on. Josh Smith bats and throws right.
 *
 * The league's, division's and teams' chats are made, as the server's
 * reconciler makes them. The tree's other accounts and ids are kept.
 */
export async function runDisplayNames(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'display-names'
  const tree = await seedGroupHierarchy(context, world)
  const { ids } = tree
  const accounts: Record<string, FixtureAccount> = { ...tree.accounts }
  for (const [role, person] of Object.entries(ACCOUNTS))
    accounts[role] = await createAccount(context, world, role, person)
  for (const [key, person] of Object.entries(PEOPLE))
    ids[key] = await insertUser(db, {
      display_name: `${person.first} ${person.last}`,
      first_name: person.first,
      last_name: person.last,
      ...person.hands
    })
  const admin = accounts.leagueAdmin
  const by = admin.userId as never

  await db
    .updateTable('leagues')
    .set({ name: `Demo Majors ${nonce}` })
    .where('id', '=', ids.leagueA)
    .execute()
  await db
    .insertInto('scope_roles')
    .values(
      (
        [
          [accounts.secondAdmin.userId, 'league', ids.leagueA, 'admin'],
          [ids.louPiniella, 'team', ids.teamA, 'coach'],
          [accounts.divisionCoach.userId, 'division', ids.divisionA, 'coach']
        ] as const
      ).map(([userId, scopeType, scopeId, role]) => ({
        id: makeId('scopeRole'),
        user_id: userId as never,
        scope_type: scopeType,
        scope_id: scopeId,
        role,
        granted_by: by,
        granted_at: new Date()
      }))
    )
    .execute()
  await db
    .insertInto('league_members')
    .values({
      id: makeId('leagueMember'),
      user_id: accounts.member.userId as never,
      league_id: ids.leagueA,
      joined_at: new Date()
    })
    .execute()

  ids.owls = (
    await createGroup(
      db,
      { userId: admin.userId, isAdmin: false, scopes: [] },
      {
        kind: 'team',
        name: `Demo Owls ${nonce}`,
        idempotencyKey: `${world}-${nonce}-owls`,
        locality: GROUP_HIERARCHY_LOCALITY,
        parent: { kind: 'division', id: ids.divisionA }
      },
      NO_MEDIA
    )
  ).id
  await db
    .insertInto('memberships')
    .values(
      (
        [
          [ids.joshSmith, ids.teamA, true],
          [ids.joshStaumont, ids.owls, true],
          [admin.userId, ids.teamA, false],
          [ids.louPiniella, ids.teamA, false],
          [accounts.secondAdmin.userId, ids.owls, false],
          [accounts.member.userId, ids.owls, false]
        ] as const
      ).map(([userId, teamId, isPlayer]) => ({
        id: makeId('membership'),
        user_id: userId as never,
        team_id: teamId,
        role: 'member' as const,
        is_player: isPlayer
      }))
    )
    .execute()
  await db
    .insertInto('user_links')
    .values(
      [
        [ids.kenGriffey, ids.joshSmith],
        [ids.tonyGwynn, ids.joshStaumont],
        [accounts.heldGuardian.userId, ids.rickeyHenderson]
      ].map(([guardian, player]) => ({
        id: makeId('userLink'),
        user_id: guardian as never,
        related_user_id: player as never,
        kind: 'guardian' as const,
        can_manage: true,
        created_at: new Date()
      }))
    )
    .execute()
  // Demo Owls adds Rickey Henderson to its roster as a coach would, which
  // tells his guardian, who may reject it for a week.
  await atomic(db, async trx => {
    const applied = await applyPlayerAdd(trx, {
      kind: 'playerAdd',
      mode: 'roster',
      userId: ids.rickeyHenderson,
      teamId: ids.owls,
      jersey: null,
      positions: [],
      teamName: `Demo Owls ${nonce}`
    })
    const notice = await recordPlayerAdd(
      trx,
      { userId: admin.userId, isAdmin: false, scopes: [] },
      applied,
      'applied',
      realClock
    )
    if (notice == null) throw new Error('the roster add made no notice')
  })

  // Demo Hawks' practice: its coach and a player are going.
  ids.practice = makeId('teamEvent')
  await db
    .insertInto('team_events')
    .values({
      id: ids.practice,
      team_id: ids.teamA,
      title: 'Practice',
      event_type: 'practice',
      start_at: new Date('2027-04-10T17:00:00Z'),
      timezone: 'UTC'
    })
    .execute()
  await db
    .insertInto('team_event_rsvps')
    .values(
      [ids.louPiniella, ids.joshSmith].map(userId => ({
        event_id: ids.practice,
        user_id: userId as never,
        response: 'yes' as const,
        updated_by: userId as never
      }))
    )
    .execute()

  // The chats the groups and people call for, as the reconciler makes them.
  await drainDirty(db, new Date())
  return { world, nonce, accounts, ids }
}
