import { makeId } from '../../../common/ids'
import { createGuestPlayer } from '../../games/guestPlayers'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

type Hand = 'left' | 'right'
type Row = [string, string, Hand | 'switch', Hand]

/** The world's name, which is its manifest's `world`. */
export const EXISTING_PLAYER_WORLD = 'existing-player'

/** The teams, by key; each one's name is this and the run's nonce. */
export const EXISTING_PLAYER_TEAMS = {
  falcons: 'Ridgeview Falcons',
  herons: 'Lakeside Herons',
  owls: 'Ridgeview Owls',
  bears: 'Valley Bears',
  hawks: 'Hillcrest Hawks',
  gulls: 'Coastal Gulls'
} as const
type TeamKey = keyof typeof EXISTING_PLAYER_TEAMS

/** The people who sign in, with MLB players' names. */
const PEOPLE = {
  coach: { first: 'Bob', last: 'Melvin' },
  guardian: { first: 'Dusty', last: 'Baker' },
  scorer: { first: 'Terry', last: 'Francona' },
  heron: { first: 'Ron', last: 'Washington' }
}

/** The Owls: Betts and Freeman first, then forty more. */
export const OWLS: Row[] = [
  ['Mookie', 'Betts', 'right', 'right'],
  ['Freddie', 'Freeman', 'left', 'right'],
  ...[
    'Aaron Judge',
    'Juan Soto',
    'Shohei Ohtani',
    'Bryce Harper',
    'Trea Turner',
    'Corey Seager',
    'Marcus Semien',
    'Jose Altuve',
    'Alex Bregman',
    'Kyle Tucker',
    'Yordan Alvarez',
    'Rafael Devers',
    'Pete Alonso',
    'Francisco Lindor',
    'Ronald Acuna',
    'Matt Olson',
    'Austin Riley',
    'Ozzie Albies',
    'Manny Machado',
    'Fernando Tatis',
    'Xander Bogaerts',
    'Bo Bichette',
    'Vladimir Guerrero',
    'George Springer',
    'Bobby Witt',
    'Salvador Perez',
    'Julio Rodriguez',
    'Cal Raleigh',
    'Adley Rutschman',
    'Gunnar Henderson',
    'Cedric Mullins',
    'Paul Goldschmidt',
    'Nolan Arenado',
    'Christian Yelich',
    'William Contreras',
    'Ian Happ',
    'Dansby Swanson',
    'Seiya Suzuki',
    'Elly De La Cruz',
    'Spencer Steer'
  ].map((name): Row => {
    const [first, ...last] = name.split(' ')
    return [first, last.join(' '), 'right', 'right']
  })
]

/** A manifest key for a player: `mookieBetts`. */
export function playerKey(first: string, last: string): string {
  const words = `${first} ${last}`.toLowerCase().split(' ')
  return words
    .map((word, i) => (i === 0 ? word : word[0].toUpperCase() + word.slice(1)))
    .join('')
}

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The people, teams and game the existing-player scenarios use: the nonce
 * port of `scripts/e2e/existingPlayer/fixture.ts`, so a stack holds as many
 * copies as scenarios seeded, each disjoint from the others.
 *
 * - A league with a current division. Ridgeview Falcons (home) and Lakeside
 *   Herons (away) play in it today; Valley Bears are in it too.
 * - Hillcrest Hawks are in the same league's other division, and Coastal
 *   Gulls in another league altogether.
 * - The coach administers, coaches and scores the Falcons and is a member
 *   of Ridgeview Owls, who have 42 players. The guardian guards Mookie
 *   Betts, an Owl. The scorer is only a scorekeeper of the Falcons, and the
 *   heron only a member of the Herons, so the coach manages only the home
 *   side and the away side offers the pool.
 *
 * Organization setup is marked done, as it is on a production node: the
 * guardian's Reject is a relationship decision, which waits on it.
 */
export async function runExistingPlayer(
  context: WorldContext,
  world: string = EXISTING_PLAYER_WORLD
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const named = (name: string): string => `${name} ${nonce}`

  await db
    .insertInto('system_settings')
    .values({ key: 'creation.hierarchyReady', value: true })
    .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
    .execute()

  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, world, role, person)

  const ids: Record<string, string> = {
    league: makeId('league'),
    otherLeague: makeId('league'),
    division: makeId('division'),
    pastDivision: makeId('division'),
    otherDivision: makeId('division'),
    game: makeId('game')
  }
  await db
    .insertInto('leagues')
    .values([
      { id: ids.league, name: named('Ridgeview Youth Baseball') },
      { id: ids.otherLeague, name: named('Coastal Little League') }
    ])
    .execute()
  const year = Number(day(0).slice(0, 4))
  await db
    .insertInto('divisions')
    .values([
      {
        id: ids.division,
        league_id: ids.league,
        name: named('Fall Ball'),
        year,
        starts_on: day(-30),
        ends_on: day(120)
      },
      {
        id: ids.pastDivision,
        league_id: ids.league,
        name: named('Winter Clinic'),
        year,
        starts_on: day(-30),
        ends_on: day(90)
      },
      {
        id: ids.otherDivision,
        league_id: ids.otherLeague,
        name: named('Coastal Fall'),
        year,
        starts_on: day(-30),
        ends_on: day(60)
      }
    ])
    .execute()

  const teamKeys = Object.keys(EXISTING_PLAYER_TEAMS) as TeamKey[]
  for (const key of teamKeys) ids[key] = makeId('team')
  await db
    .insertInto('teams')
    .values(
      teamKeys.map(key => ({
        id: ids[key],
        name: named(EXISTING_PLAYER_TEAMS[key]),
        league_id: key === 'gulls' ? ids.otherLeague : ids.league
      }))
    )
    .execute()
  const divisionOf: Record<TeamKey, string> = {
    falcons: ids.division,
    herons: ids.division,
    owls: ids.division,
    bears: ids.division,
    hawks: ids.pastDivision,
    gulls: ids.otherDivision
  }
  await db
    .insertInto('division_teams')
    .values(
      teamKeys.map(key => ({ division_id: divisionOf[key], team_id: ids[key] }))
    )
    .execute()

  const member = async (userId: string, teamId: string): Promise<void> => {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId as never,
        team_id: teamId,
        role: 'member'
      })
      .execute()
  }
  const role = async (
    userId: string,
    teamId: string,
    held: 'admin' | 'coach' | 'scorekeeper'
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId as never,
        scope_type: 'team',
        scope_id: teamId,
        role: held
      })
      .execute()
  }
  const { coach, guardian, scorer, heron } = accounts
  await member(coach.userId, ids.falcons)
  for (const held of ['coach', 'scorekeeper', 'admin'] as const)
    await role(coach.userId, ids.falcons, held)
  await member(coach.userId, ids.owls)
  await member(scorer.userId, ids.falcons)
  await role(scorer.userId, ids.falcons, 'scorekeeper')
  await member(heron.userId, ids.herons)

  const player = async (
    team: TeamKey,
    [first, last, bats, throws]: Row,
    jersey: string,
    positions: string[] = []
  ): Promise<void> => {
    const userId = await insertUser(db, {
      display_name: `${first} ${last}`,
      first_name: first,
      last_name: last,
      bats,
      throws
    })
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: ids[team],
        role: 'member',
        is_player: true,
        jersey,
        positions
      })
      .execute()
    await ensureGumboId(db, userId)
    ids[playerKey(first, last)] = userId
  }
  for (const [index, row] of OWLS.entries())
    await player('owls', row, String(index + 1))
  await player('falcons', ['Clayton', 'Kershaw', 'left', 'left'], '22', ['P'])
  await player('bears', ['Corbin', 'Burnes', 'right', 'right'], '39', ['P'])
  await player('hawks', ['Max', 'Fried', 'left', 'left'], '54', ['P'])
  await player('gulls', ['Jose', 'Ramirez', 'switch', 'right'], '11', ['3B'])
  await player('herons', ['Ryan', 'Helsley', 'right', 'right'], '30')
  await player('herons', ['Jordan', 'Walker', 'right', 'right'], '31')

  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: guardian.userId as never,
      related_user_id: ids.mookieBetts as never,
      kind: 'guardian',
      can_manage: true
    })
    .execute()

  await db
    .insertInto('games')
    .values({
      id: ids.game,
      home_team_id: ids.falcons,
      away_team_id: ids.herons,
      division_id: ids.division,
      start_at: new Date(Date.now() + 2 * 3_600_000),
      venue: 'Ridgeview Park',
      status: 'scheduled'
    })
    .execute()

  return { world, nonce, accounts, ids }
}

/**
 * `existing-player`, with Mike Trout added to the Falcons' side of their
 * game as a game-only player (`guest`), as the roster layout opens it.
 */
export async function runExistingPlayerGuest(
  context: WorldContext
): Promise<FixtureManifest> {
  const made = await runExistingPlayer(context, 'existing-player-guest')
  const guest = await createGuestPlayer(
    context.db,
    {
      userId: made.accounts.coach.userId,
      isAdmin: false,
      scopes: []
    },
    made.ids.game,
    'home',
    {
      firstName: 'Mike',
      lastName: 'Trout',
      jersey: '27',
      positions: [],
      bats: 'right',
      throws: 'right'
    },
    made.ids.falcons
  )
  return { ...made, ids: { ...made.ids, guest: String(guest.userId) } }
}
