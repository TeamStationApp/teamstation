import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import { asUserId } from '../../../common/userId'
import { kindsOf, type ScopeKind } from '../../chat/audiences'
import { reconcileScope } from '../../chat/reconciler'
import { setFollow } from '../../groups/follows'
import { insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

const DAY_MS = 24 * 60 * 60 * 1000

type TeamKey = 'hawks' | 'eagles' | 'owls'

interface LeaguePerson extends Person {
  role: string
  /** A place on a team's roster. */
  team?: { key: TeamKey; role: 'owner' | 'member'; isPlayer: boolean }
  /** A role on the team above, or on the league. */
  roles?: Array<{ on: 'team' | 'league'; role: Role }>
  follows?: TeamKey[]
  /** Born this many years and one month before the month the world runs. */
  bornYearsAgo?: number
}

/**
 * Everybody the chat league holds, by the role a scenario names them by.
 * Invented people; the legacy chat seed's key for each is beside it.
 */
const PEOPLE: LeaguePerson[] = [
  // L: the league's administrator, an adult who also plays on Hawks.
  {
    role: 'leagueAdmin',
    first: 'Lena',
    last: 'League',
    team: { key: 'hawks', role: 'member', isPlayer: true },
    roles: [{ on: 'league', role: 'admin' }]
  },
  // Ha: Hawks' administrator, by an owner membership.
  {
    role: 'hawksAdmin',
    first: 'Harper',
    last: 'Hawkins',
    team: { key: 'hawks', role: 'owner', isPlayer: false }
  },
  // Hc: Hawks' coach.
  {
    role: 'hawksCoach',
    first: 'Hank',
    last: 'Coach',
    team: { key: 'hawks', role: 'member', isPlayer: false },
    roles: [{ on: 'team', role: 'coach' }]
  },
  // P: a player of fifteen.
  {
    role: 'player',
    first: 'Pat',
    last: 'Player',
    team: { key: 'hawks', role: 'member', isPlayer: true },
    bornYearsAgo: 15
  },
  // R: a player of twelve, who cannot use chat.
  {
    role: 'rookie',
    first: 'Riley',
    last: 'Rookie',
    team: { key: 'hawks', role: 'member', isPlayer: true },
    bornYearsAgo: 12
  },
  // A, B and N: Hawks' parents.
  {
    role: 'parentAlex',
    first: 'Alex',
    last: 'Ashby',
    team: { key: 'hawks', role: 'member', isPlayer: false }
  },
  {
    role: 'parentBlair',
    first: 'Blair',
    last: 'Brooks',
    team: { key: 'hawks', role: 'member', isPlayer: false }
  },
  {
    role: 'parentNora',
    first: 'Nora',
    last: 'Nash',
    team: { key: 'hawks', role: 'member', isPlayer: false }
  },
  // F: a fan who follows Hawks and is on no roster.
  { role: 'fan', first: 'Frankie', last: 'Fan', follows: ['hawks'] },
  // Ec: Eagles' coach.
  {
    role: 'eaglesCoach',
    first: 'Eddie',
    last: 'Coach',
    team: { key: 'eagles', role: 'member', isPlayer: false },
    roles: [{ on: 'team', role: 'coach' }]
  }
]

/** Q: the Hawks player with no way to sign in. */
const NO_ACCOUNT: Person = { first: 'Quinn', last: 'Vardell' }

/** The year and month of birth `years` and one month before `now`'s month. */
function bornBefore(
  now: Date,
  years: number
): { birth_year: number; birth_month: number } {
  const months = now.getUTCFullYear() * 12 + now.getUTCMonth() - years * 12 - 1
  return {
    birth_year: Math.floor(months / 12),
    birth_month: (months % 12) + 1
  }
}

interface ChatLeague {
  accounts: Record<string, FixtureAccount>
  ids: Record<string, string>
}

/**
 * A league, its division and Hawks, Eagles and Owls in it, with one person in
 * every role the entity-chat, Message pill and umpire chat scenarios name,
 * under this run's nonce (the league's name carries it; the teams are named
 * plainly); the legacy chat seed (`src/server/dev/chatSeed.ts`)
 * made the same shape once per database. Every scope chat with an audience
 * is brought to it, as the reconciler's sweep would. Nothing is encrypted:
 * each person's chat keys are made by the first device a scenario signs in.
 */
async function buildChatLeague(
  context: WorldContext,
  world: string
): Promise<ChatLeague> {
  const { db, nonce } = context
  const now = new Date()
  const league = makeId('league')
  await db
    .insertInto('leagues')
    .values({ id: league, name: `QPLL ${nonce}` })
    .execute()
  const division = makeId('division')
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: 'Spring 2027',
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-05-31',
      term: 'Spring'
    })
    .execute()
  const divisionTeam = async (name: string): Promise<string> => {
    const id = makeId('team')
    await db.insertInto('teams').values({ id, name }).execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: id })
      .execute()
    return id
  }
  const teams: Record<TeamKey, string> = {
    hawks: await divisionTeam('Hawks'),
    eagles: await divisionTeam('Eagles'),
    owls: await divisionTeam('Owls')
  }
  const day = (days: number): Date => {
    const date = new Date(now.getTime() + days * DAY_MS)
    date.setUTCHours(17, 0, 0, 0)
    return date
  }
  // Owls v Hawks, a week from now: the game an umpire is put on.
  const hawksNext = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: hawksNext,
      division_id: division,
      home_team_id: teams.owls,
      away_team_id: teams.hawks,
      start_at: day(7),
      venue: 'Northpoint Field 2',
      status: 'scheduled',
      home_score: null,
      away_score: null
    })
    .execute()

  const accounts: Record<string, FixtureAccount> = {}
  const place = async (
    userId: string,
    person: Pick<LeaguePerson, 'team' | 'roles' | 'follows'>
  ): Promise<void> => {
    const team = person.team
    if (team != null) {
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId as never,
          team_id: teams[team.key],
          role: team.role,
          is_player: team.isPlayer
        })
        .execute()
    }
    for (const role of person.roles ?? []) {
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userId,
          scope_type: role.on,
          scope_id: role.on === 'league' ? league : teams[team?.key ?? 'hawks'],
          role: role.role
        })
        .execute()
    }
    for (const followed of person.follows ?? []) {
      await setFollow(db, userId, { kind: 'team', id: teams[followed] }, true)
    }
  }
  for (const person of PEOPLE) {
    const account = await createAccount(context, world, person.role, person)
    const age =
      person.bornYearsAgo == null
        ? { is_adult: true }
        : { is_adult: false, ...bornBefore(now, person.bornYearsAgo) }
    await db
      .updateTable('users')
      .set({ ...age, age_source: 'self', age_set_at: now })
      .where('id', '=', account.userId as never)
      .execute()
    await place(account.userId, person)
    accounts[person.role] = account
  }
  const noAccount = await insertUser(db, {
    display_name: `${NO_ACCOUNT.first} ${NO_ACCOUNT.last}`,
    first_name: NO_ACCOUNT.first,
    last_name: NO_ACCOUNT.last,
    password_hash: null,
    login_enabled: false,
    is_admin: false,
    is_adult: true,
    age_source: 'self',
    age_set_at: now
  })
  await place(String(asUserId(noAccount)), {
    team: { key: 'hawks', role: 'member', isPlayer: true }
  })

  const scopes: Array<[ScopeKind, string]> = [
    ...kindsOf('team').flatMap(kind =>
      [teams.hawks, teams.eagles].map(id => [kind, id] as [ScopeKind, string])
    ),
    ...kindsOf('division').map(kind => [kind, division] as [ScopeKind, string]),
    ...kindsOf('league').map(kind => [kind, league] as [ScopeKind, string])
  ]
  let hawksMembers = ''
  for (const [kind, scopeId] of scopes) {
    const { conversationId } = await reconcileScope(db, kind, scopeId)
    if (kind === 'teamMembers' && scopeId === teams.hawks)
      hawksMembers = conversationId ?? ''
  }
  if (hawksMembers === '') throw new Error('Hawks has no Members chat')

  return {
    accounts,
    ids: {
      league,
      leagueName: `QPLL ${nonce}`,
      division,
      hawks: teams.hawks,
      eagles: teams.eagles,
      owls: teams.owls,
      hawksNext,
      hawksMembers,
      noAccount: String(noAccount),
      noAccountName: `${NO_ACCOUNT.first} ${NO_ACCOUNT.last}`
    }
  }
}

/** The chat league as it is made: see `buildChatLeague`. */
export async function runChatLeague(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'chat-league'
  const built = await buildChatLeague(context, world)
  return { world, nonce: context.nonce, ...built }
}

/**
 * The chat league managing its umpires, with parents Blair and Alex holding
 * the umpire role its administrator granted them, and its umpire chat
 * brought to them: what the legacy umpire chat run set up before its first
 * mode.
 */
export async function runUmpireChat(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'umpire-chat'
  const { db } = context
  const built = await buildChatLeague(context, world)
  const league = built.ids.league
  await db
    .updateTable('leagues')
    .set({ umpire_management: true })
    .where('id', '=', league)
    .execute()
  for (const role of ['parentBlair', 'parentAlex']) {
    await db
      .insertInto('league_umpires')
      .values({
        league_id: league,
        user_id: built.accounts[role].userId,
        granted_by: built.accounts.leagueAdmin.userId
      })
      .execute()
  }
  const { conversationId } = await reconcileScope(db, 'leagueUmpires', league)
  if (conversationId == null) throw new Error('The league has no umpire chat')
  return {
    world,
    nonce: context.nonce,
    accounts: built.accounts,
    ids: { ...built.ids, umpireChat: conversationId }
  }
}
