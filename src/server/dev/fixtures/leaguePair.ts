/**
 * The creation worlds: two leagues and their people, as `src/test/groupFixtures.ts`
 * built them for the creation, linking and administration checks, plus the extras
 * the linking corners and the creation review read.
 *
 * Every group's name ends in the world's nonce (`Demo Hawks 1a2b3c4d`), and so does
 * every person's last name (`Babe Ruth 1a2b3c4d`), so a scenario finds its own
 * world's and nobody else's on a stack that holds many. A spec reads names from
 * `ids.<key>Name` and `accounts.<role>.displayName`, never from a literal. Every
 * account has finished onboarding and its address is verified (as the legacy
 * fixture's were), so adding it by address adds it at once.
 *
 * ## `league-pair` (`runLeaguePair`, and `seedLeaguePair` for worlds built on it)
 *
 * Accounts (legacy fixture user in brackets):
 * - `leagueAdmin` [101 Babe Ruth]: administers Demo League A, its Demo Regular and
 *   Demo Playoffs divisions, and Demo Hawks (in Demo Regular), each directly.
 * - `hostAdmin` [102 Lou Gehrig]: administers Demo League B, its Demo Tournament
 *   division and Demo Eagles (in Demo Tournament), each directly.
 * - `standaloneAdmin` [103 Mike Trout]: administers the standalone division Demo
 *   Standalone and the standalone team Demo Visitors.
 * - `teamOnly` [104 Ichiro]: administers only the standalone team Demo Only Team.
 * - `siteAdmin` [105 José Alvarez]: the site (node) administrator, and nothing else.
 * - `emptyHome` [106 Tim Raines]: belongs to nothing, so Home offers Create League.
 *
 * Ids (`ids.<key>`, and `ids.<key>Name` for each group's name):
 * - `leagueA`, `divisionA` (Demo Regular), `playoffs` (Demo Playoffs), `teamA`
 *   (Demo Hawks); `leagueB`, `divisionB` (Demo Tournament), `teamB` (Demo Eagles);
 *   `standaloneDivision`, `standaloneTeam` (Demo Visitors); `onlyTeam` (Demo Only Team).
 * - `expiredParticipation`: Demo Tournament's invitation to Demo Visitors, sent by
 *   `hostAdmin` seven days and an hour ago, so `standaloneAdmin` reads it Expired.
 * - `divisionStartsOn`, `divisionEndsOn` (`2027-03-01`, `2027-05-31`): every division's
 *   dates, in UTC.
 *
 * Every group is in Demo City, Demo Region, US (`ids.city`, `ids.region`). A
 * group picker adds that place to a row only where two rows share a name
 * (`GroupLinkScreen`), and the nonce keeps the names apart, so it reads
 * `Choose Demo Hawks 1a2b3c4d`.
 *
 * ## `group-corners` (`runGroupCorners`)
 *
 * `league-pair`, with Demo Hawks also under Demo Playoffs (two parent divisions in
 * Demo League A), and one person per scoped role [legacy 201–207]:
 * `cornerLeagueAdmin` (Demo League A admin), `cornerRegularAdmin` (Demo Regular),
 * `cornerPlayoffAdmin` (Demo Playoffs), `cornerTeamAdmin` (Demo Hawks),
 * `cornerHostAdmin` (Demo Tournament), `cornerEaglesAdmin` (Demo Eagles) and
 * `cornerScorekeeper` (Demo Hawks' scorekeeper). `teamOnly` is also a private
 * member of Demo Tournament (`ids.spectatorMembership`).
 *
 * ## `group-review` and `group-review-catalog` (`runGroupReview`, `runGroupReviewCatalog`)
 *
 * `league-pair`, plus:
 * - 51 more divisions in Demo League A, each administered directly by `leagueAdmin`
 *   (`ids.manyDivisionsCount`, `ids.manyDivisions` comma-separated), so he owns more
 *   than fifty.
 * - 30 pending invitations from Demo Regular to Demo Visitors, sent by
 *   `leagueAdmin`, for `standaloneAdmin`'s inbox (`ids.pendingParticipations`
 *   comma-separated, oldest first; `ids.pendingParticipationCount`).
 * - An imported person who has never signed in: login off, a primary address
 *   imported unverified and stored in capitals (`ids.importedStoredEmail`), typed
 *   in lower case (`ids.importedEmail`), user `ids.importedUserId`, named
 *   `ids.importedName`; and `leagueAdmin`'s waiting invitation of that address as
 *   Demo Hawks' coach (`ids.importedInvitation`, its link code
 *   `ids.importedInviteCode`). The imported person has no password, so is not an
 *   account: they sign in by a mailed code.
 * - `teamPlayer` [legacy 104 on the roster]: a player on Demo Hawks.
 *
 * The two differ only in what the scenario does with the stack's picture store:
 * the stack publishes the sports catalog when it starts, and a world has only
 * the database, so `group-review`'s empty store is the scenario's
 * own (maestro-d `mockNetwork` answering `/pictures` 503) while
 * `group-review-catalog` reads the published one.
 */
import { asParentActions } from '../../../common/groupLinks'
import { makeId } from '../../../common/ids'
import type { Locality } from '../../../common/locality'
import { addEmail } from '../../auth/emails'
import type { Actor } from '../../auth/sessions'
import { createGroup } from '../../groups/createGroup'
import { applyParents, previewParents } from '../../groups/relationships'
import {
  type Clock,
  createRelationshipRequest,
  realClock
} from '../../groups/requests'
import { addPersonByAddress } from '../../invites/personRequests'
import type { MediaContext } from '../../media/mediaContext'
import { insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import { testAddress } from './address'

const LOCALITY: Locality = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}
const STARTS_ON = '2027-03-01'
const ENDS_ON = '2027-05-31'
const DAY = 24 * 3600 * 1000

/** No group here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

const PEOPLE: Record<string, Person> = {
  leagueAdmin: { first: 'Babe', last: 'Ruth' },
  hostAdmin: { first: 'Lou', last: 'Gehrig' },
  standaloneAdmin: { first: 'Mike', last: 'Trout' },
  teamOnly: { first: 'Ichiro', last: 'Suzuki' },
  siteAdmin: { first: 'José', last: 'Alvarez' },
  emptyHome: { first: 'Tim', last: 'Raines' }
}

const CORNERS: Array<{
  role: string
  person: Person
  scope: 'league' | 'division' | 'team'
  of: string
  grant: 'admin' | 'scorekeeper'
}> = [
  {
    role: 'cornerLeagueAdmin',
    person: { first: 'Frank', last: 'Robinson' },
    scope: 'league',
    of: 'leagueA',
    grant: 'admin'
  },
  {
    role: 'cornerRegularAdmin',
    person: { first: 'Eddie', last: 'Murray' },
    scope: 'division',
    of: 'divisionA',
    grant: 'admin'
  },
  {
    role: 'cornerPlayoffAdmin',
    person: { first: 'Hank', last: 'Aaron' },
    scope: 'division',
    of: 'playoffs',
    grant: 'admin'
  },
  {
    role: 'cornerTeamAdmin',
    person: { first: 'Willie', last: 'Mays' },
    scope: 'team',
    of: 'teamA',
    grant: 'admin'
  },
  {
    role: 'cornerHostAdmin',
    person: { first: 'Jackie', last: 'Robinson' },
    scope: 'division',
    of: 'divisionB',
    grant: 'admin'
  },
  {
    role: 'cornerEaglesAdmin',
    person: { first: 'Roberto', last: 'Clemente' },
    scope: 'team',
    of: 'teamB',
    grant: 'admin'
  },
  {
    role: 'cornerScorekeeper',
    person: { first: 'Ted', last: 'Williams' },
    scope: 'team',
    of: 'teamA',
    grant: 'scorekeeper'
  }
]

/** What `seedLeaguePair` made, for a world that builds on it. */
export interface LeaguePair {
  accounts: Record<string, FixtureAccount>
  ids: Record<string, string>
}

const actorOf = (account: FixtureAccount): Actor => ({
  userId: account.userId,
  isAdmin: false,
  scopes: []
})

/** An account under this world, its name ending in the nonce, its address verified. */
async function person(
  context: WorldContext,
  world: string,
  role: string,
  who: Person,
  options: { isAdmin?: boolean } = {}
): Promise<FixtureAccount> {
  const account = await createAccount(
    context,
    world,
    role,
    { first: who.first, last: `${who.last} ${context.nonce}` },
    options
  )
  await context.db
    .updateTable('user_emails')
    .set({ verified_at: new Date() })
    .where('user_id', '=', account.userId)
    .execute()
  return account
}

/** The participation invitation the sender's division sends a team. */
async function inviteToDivision(
  context: WorldContext,
  sender: FixtureAccount,
  divisionId: string,
  teamId: string,
  key: string,
  clock: Clock = realClock
): Promise<string> {
  const request = await createRelationshipRequest(
    context.db,
    actorOf(sender),
    {
      sender: { kind: 'division', id: divisionId },
      terms: {
        kind: 'participation',
        divisionId,
        teamId,
        range: { startsOn: STARTS_ON, endsOn: ENDS_ON, timezone: 'UTC' }
      },
      idempotencyKey: key
    },
    clock
  )
  return request.id
}

/**
 * Seeds `league-pair`'s people and groups under `world` (so another world's
 * addresses carry its own name), and returns them. The top of this file lists
 * each role and id.
 */
export async function seedLeaguePair(
  context: WorldContext,
  world: string
): Promise<LeaguePair> {
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, who] of Object.entries(PEOPLE))
    accounts[role] = await person(context, world, role, who, {
      isAdmin: role === 'siteAdmin'
    })
  const ids: Record<string, string> = {
    city: LOCALITY.city,
    region: LOCALITY.region,
    divisionStartsOn: STARTS_ON,
    divisionEndsOn: ENDS_ON
  }
  let key = 0
  const group = async (
    id: string,
    by: FixtureAccount,
    kind: 'league' | 'division' | 'team',
    name: string,
    parent?: { kind: 'league' | 'division'; id: string }
  ): Promise<string> => {
    ids[`${id}Name`] = `${name} ${nonce}`
    ids[id] = (
      await createGroup(
        db,
        actorOf(by),
        {
          kind,
          name: ids[`${id}Name`],
          idempotencyKey: `${world}-${nonce}-${++key}`,
          locality: LOCALITY,
          startsOn: STARTS_ON,
          endsOn: ENDS_ON,
          timezone: 'UTC',
          ...(parent == null ? {} : { parent })
        },
        NO_MEDIA
      )
    ).id
    // These represent existing direct affiliations, as the legacy fixture's
    // did: the creator administers the child directly, not only through its
    // parent.
    if (parent != null)
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: by.userId,
          scope_type: kind,
          scope_id: ids[id],
          role: 'admin',
          granted_by: by.userId
        })
        .onConflict(oc =>
          oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
        )
        .execute()
    return ids[id]
  }
  const { leagueAdmin, hostAdmin, standaloneAdmin, teamOnly } = accounts
  const leagueA = await group('leagueA', leagueAdmin, 'league', 'Demo League A')
  const leagueB = await group('leagueB', hostAdmin, 'league', 'Demo League B')
  const divisionA = await group(
    'divisionA',
    leagueAdmin,
    'division',
    'Demo Regular',
    {
      kind: 'league',
      id: leagueA
    }
  )
  await group('playoffs', leagueAdmin, 'division', 'Demo Playoffs', {
    kind: 'league',
    id: leagueA
  })
  const divisionB = await group(
    'divisionB',
    hostAdmin,
    'division',
    'Demo Tournament',
    { kind: 'league', id: leagueB }
  )
  await group('teamA', leagueAdmin, 'team', 'Demo Hawks', {
    kind: 'division',
    id: divisionA
  })
  await group('teamB', hostAdmin, 'team', 'Demo Eagles', {
    kind: 'division',
    id: divisionB
  })
  await group(
    'standaloneDivision',
    standaloneAdmin,
    'division',
    'Demo Standalone'
  )
  const standaloneTeam = await group(
    'standaloneTeam',
    standaloneAdmin,
    'team',
    'Demo Visitors'
  )
  await group('onlyTeam', teamOnly, 'team', 'Demo Only Team')
  // Sent a week and an hour ago, so it has expired by the time anybody reads it.
  const sentAt = Date.now() - 7 * DAY - 3600 * 1000
  ids.expiredParticipation = await inviteToDivision(
    context,
    hostAdmin,
    divisionB,
    standaloneTeam,
    `${world}-${nonce}-expired`,
    { now: () => new Date(sentAt) }
  )
  return { accounts, ids }
}

/** Adds a team to a division of `seedLeaguePair`'s, made by `by`, and returns its id. */
export async function addDivisionTeam(
  { db, nonce }: WorldContext,
  world: string,
  by: FixtureAccount,
  divisionId: string,
  name: string
): Promise<string> {
  const team = await createGroup(
    db,
    actorOf(by),
    {
      kind: 'team',
      name,
      idempotencyKey: `${world}-${nonce}-${name}`,
      locality: LOCALITY,
      startsOn: STARTS_ON,
      endsOn: ENDS_ON,
      timezone: 'UTC',
      parent: { kind: 'division', id: divisionId }
    },
    NO_MEDIA
  )
  return team.id
}

/** `league-pair`: the creation checks' two leagues and six people. */
export async function runLeaguePair(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'league-pair'
  const { accounts, ids } = await seedLeaguePair(context, world)
  return { world, nonce: context.nonce, accounts, ids }
}

/** `group-corners`: `league-pair` with Demo Hawks in both divisions and a person per scoped role. */
export async function runGroupCorners(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'group-corners'
  const { accounts, ids } = await seedLeaguePair(context, world)
  await applyParents(
    db,
    [actorOf(accounts.leagueAdmin)],
    await previewParents(
      db,
      asParentActions([
        {
          operation: 'attach',
          child: { kind: 'team', id: ids.teamA },
          parent: { kind: 'division', id: ids.playoffs }
        }
      ])
    )
  )
  for (const corner of CORNERS) {
    const account = await person(context, world, corner.role, corner.person)
    accounts[corner.role] = account
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: account.userId,
        scope_type: corner.scope,
        scope_id: ids[corner.of],
        role: corner.grant
      })
      .execute()
  }
  ids.spectatorMembership = makeId('divisionMember')
  await db
    .insertInto('division_members')
    .values({
      id: ids.spectatorMembership,
      division_id: ids.divisionB,
      user_id: accounts.teamOnly.userId,
      joined_at: new Date()
    })
    .execute()
  return { world, nonce, accounts, ids }
}

async function seedGroupReview(
  context: WorldContext,
  world: string
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const { accounts, ids } = await seedLeaguePair(context, world)
  const { leagueAdmin } = accounts

  const divisions = Array.from({ length: 51 }, (_, index) => ({
    id: makeId('division'),
    name: `Demo Future ${index} ${nonce}`,
    year: 2040,
    league_id: ids.leagueA,
    starts_on: '2040-03-01',
    ends_on: '2040-05-31',
    timezone: 'UTC'
  }))
  await db.insertInto('divisions').values(divisions).execute()
  await db
    .insertInto('scope_roles')
    .values(
      divisions.map(division => ({
        id: makeId('scopeRole'),
        scope_type: 'division' as const,
        scope_id: division.id,
        user_id: leagueAdmin.userId,
        role: 'admin' as const,
        granted_by: leagueAdmin.userId
      }))
    )
    .execute()
  ids.manyDivisions = divisions.map(division => division.id).join(',')
  ids.manyDivisionsCount = String(divisions.length)

  const pending: string[] = []
  for (let index = 0; index < 30; index++)
    pending.push(
      await inviteToDivision(
        context,
        leagueAdmin,
        ids.divisionA,
        ids.standaloneTeam,
        `${world}-${nonce}-page-${index}`
      )
    )
  ids.pendingParticipations = pending.join(',')
  ids.pendingParticipationCount = String(pending.length)

  // Imported from another system and never signed in to: the address is
  // nobody's proof yet, so adding it by address waits for that proof.
  const email = testAddress(context.mailbox, `${world}-imported-${nonce}`)
  const stored = email.toUpperCase()
  ids.importedName = `Rickey Henderson ${nonce}`
  ids.importedUserId = await insertUser(db, {
    display_name: ids.importedName,
    first_name: 'Rickey',
    last_name: `Henderson ${nonce}`,
    login_enabled: false,
    is_admin: false
  })
  await addEmail(db, ids.importedUserId, stored, {
    isPrimary: true,
    source: 'import',
    verifiedAt: null
  })
  ids.importedEmail = email
  ids.importedStoredEmail = stored
  const invited = await addPersonByAddress(
    db,
    actorOf(leagueAdmin),
    { kind: 'team', id: ids.teamA },
    {
      email,
      admin: false,
      flags: ['coach'],
      idempotencyKey: `${world}-${nonce}-imported`
    }
  )
  if (!('invited' in invited))
    throw new Error('The imported address was added at once, not invited')
  ids.importedInvitation = invited.invited.request.id
  ids.importedInviteCode = invited.invited.invite.code

  accounts.teamPlayer = await person(context, world, 'teamPlayer', {
    first: 'Tony',
    last: 'Gwynn'
  })
  ids.teamPlayerMembership = makeId('membership')
  await db
    .insertInto('memberships')
    .values({
      id: ids.teamPlayerMembership,
      user_id: accounts.teamPlayer.userId,
      team_id: ids.teamA,
      role: 'member',
      is_player: true
    })
    .execute()
  return { world, nonce, accounts, ids }
}

/** `group-review`: `league-pair` with the review's volume and imported address; the store left to the scenario. */
export async function runGroupReview(
  context: WorldContext
): Promise<FixtureManifest> {
  return await seedGroupReview(context, 'group-review')
}

/** `group-review-catalog`: `group-review`'s data, read against the stack's published catalog. */
export async function runGroupReviewCatalog(
  context: WorldContext
): Promise<FixtureManifest> {
  return await seedGroupReview(context, 'group-review-catalog')
}
