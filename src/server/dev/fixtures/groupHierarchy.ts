import { makeId } from '../../../common/ids'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people with MLB players' names, by the role each has in the tree. */
const PEOPLE = {
  leagueAdmin: { first: 'Babe', last: 'Ruth' },
  leagueBAdmin: { first: 'Lou', last: 'Gehrig' },
  standaloneAdmin: { first: 'Mike', last: 'Trout' },
  bystander: { first: 'Ichiro', last: 'Suzuki' },
  nodeAdmin: { first: 'José', last: 'Alvarez' },
  outsider: { first: 'Tim', last: 'Raines' }
}

/** Where every group of the tree is. */
export const GROUP_HIERARCHY_LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/** No group here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

/** What `seedGroupHierarchy` made: the accounts and ids a world builds on. */
export interface GroupHierarchy {
  accounts: Record<string, FixtureAccount>
  ids: Record<string, string>
}

/**
 * The league → division → team tree of the server tests' group fixture, under
 * this run's nonce: every group's name ends in a space and the nonce
 * (`Demo Hawks <nonce>`), so a scenario names its own world's groups, and a
 * second seed makes a disjoint copy. Every group is made by the server's own
 * `createGroup` as its creator, in Demo City, divisions from 1 March to 31 May
 * 2027 in UTC.
 *
 * Accounts (role → person):
 * - `leagueAdmin`, Babe Ruth: made Demo League A, and is a direct admin of
 *   it, of its divisions Demo Regular and Demo Playoffs, and of Demo Hawks.
 * - `leagueBAdmin`, Lou Gehrig: made Demo League B, and is a direct admin of
 *   it, of its division Demo Tournament, and of Demo Eagles.
 * - `standaloneAdmin`, Mike Trout: made, and administers, Demo Standalone (a
 *   division of no league) and Demo Visitors (a team of no division).
 * - `bystander`, Ichiro Suzuki, and `outsider`, Tim Raines: on no level.
 * - `nodeAdmin`, José Alvarez: the node's administrator, on no level.
 *
 * Ids (name → group):
 * - `leagueA` Demo League A; `divisionA` Demo Regular and `playoffs` Demo
 *   Playoffs, its divisions; `teamA` Demo Hawks, in Demo Regular.
 * - `leagueB` Demo League B; `divisionB` Demo Tournament, its division;
 *   `teamB` Demo Eagles, in Demo Tournament.
 * - `standaloneDivision` Demo Standalone; `standaloneTeam` Demo Visitors.
 *
 * `world` names the accounts' addresses, so a world built on this one gives
 * its accounts its own. The signature is stable: other worlds import it.
 */
export async function seedGroupHierarchy(
  context: WorldContext,
  world: string
): Promise<GroupHierarchy> {
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, world, role, person, {
      isAdmin: role === 'nodeAdmin'
    })
  let key = 0
  const group = async (
    by: FixtureAccount,
    kind: 'league' | 'division' | 'team',
    name: string,
    parent?: { kind: 'league' | 'division'; id: string }
  ): Promise<string> => {
    const { id } = await createGroup(
      db,
      { userId: by.userId, isAdmin: false, scopes: [] },
      {
        kind,
        name: `${name} ${nonce}`,
        idempotencyKey: `${world}-${nonce}-${++key}`,
        locality: GROUP_HIERARCHY_LOCALITY,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        timezone: 'UTC',
        ...(parent == null ? {} : { parent })
      },
      NO_MEDIA
    )
    // As in the server tests' fixture, each creator is a direct admin of
    // every group under a parent too, not only by inheritance.
    if (parent != null)
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: by.userId as never,
          scope_type: kind,
          scope_id: id,
          role: 'admin',
          granted_by: by.userId as never
        })
        .onConflict(oc =>
          oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
        )
        .execute()
    return id
  }
  const a = accounts.leagueAdmin
  const b = accounts.leagueBAdmin
  const leagueA = await group(a, 'league', 'Demo League A')
  const leagueB = await group(b, 'league', 'Demo League B')
  const divisionA = await group(a, 'division', 'Demo Regular', {
    kind: 'league',
    id: leagueA
  })
  const playoffs = await group(a, 'division', 'Demo Playoffs', {
    kind: 'league',
    id: leagueA
  })
  const divisionB = await group(b, 'division', 'Demo Tournament', {
    kind: 'league',
    id: leagueB
  })
  const teamA = await group(a, 'team', 'Demo Hawks', {
    kind: 'division',
    id: divisionA
  })
  const teamB = await group(b, 'team', 'Demo Eagles', {
    kind: 'division',
    id: divisionB
  })
  const standaloneDivision = await group(
    accounts.standaloneAdmin,
    'division',
    'Demo Standalone'
  )
  const standaloneTeam = await group(
    accounts.standaloneAdmin,
    'team',
    'Demo Visitors'
  )
  return {
    accounts,
    ids: {
      leagueA,
      leagueB,
      divisionA,
      playoffs,
      divisionB,
      teamA,
      teamB,
      standaloneDivision,
      standaloneTeam
    }
  }
}

/** The group tree alone, as the world `group-hierarchy`. */
export async function runGroupHierarchy(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'group-hierarchy'
  const { accounts, ids } = await seedGroupHierarchy(context, world)
  return { world, nonce: context.nonce, accounts, ids }
}
