import { makeId } from '../../../common/ids'
import { insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * A season's players, for `e2e/tests/schedule/seasons/season-players`. The
 * league, its divisions and its teams end in a space and the world's nonce
 * (`Harbor LL <nonce>`); the seasons are named plainly.
 *
 * - Harbor LL, run by `leagueAdmin`: Spring 2027 holds Majors (Hawks, Owls)
 *   and Minors (Bears, Foxes), fourteen players a team; Fall 2026 held Fall
 *   Ball (Otters), whose six players are in no team of Spring 2027.
 * - Three people were added straight to Spring 2027, on no team
 *   (`ADDED_NAMES`): 59 in it, one more page than a page holds.
 * - `Ken Griffey` and `Randy Johnson` have each had two accounts, one merged
 *   into the other: he plays under the closed one and was added under the
 *   open one, and the other way round. Each is one person.
 * - `coach` coaches Hawks; `parent` is Mookie Betts's guardian.
 */

const WORLD = 'season-players'

const PEOPLE = {
  leagueAdmin: { first: 'Ozzie', last: 'Smith' },
  coach: { first: 'Ernie', last: 'Banks' },
  parent: { first: 'Willie', last: 'Mays' }
} as const

/** Each Spring 2027 team's players. */
export const SPRING_TEAMS = {
  Hawks: {
    division: 'majors',
    players: [
      'Mookie Betts',
      'Aaron Judge',
      'Juan Soto',
      'Bobby Witt',
      'Mike Trout',
      'Freddie Freeman',
      'Corey Seager',
      'Trea Turner',
      'Kyle Tucker',
      'Pete Alonso',
      'Matt Olson',
      'Austin Riley',
      'Ozzie Albies',
      'Ken Griffey'
    ]
  },
  Owls: {
    division: 'majors',
    players: [
      'Bryce Harper',
      'Nolan Arenado',
      'Manny Machado',
      'Xander Bogaerts',
      'Marcus Semien',
      'Adley Rutschman',
      'Will Smith',
      'Salvador Perez',
      'Sean Murphy',
      'Gerrit Cole',
      'Corbin Burnes',
      'Zack Wheeler',
      'Blake Snell',
      'Randy Johnson'
    ]
  },
  Bears: {
    division: 'minors',
    players: [
      'Derek Jeter',
      'Tony Gwynn',
      'Wade Boggs',
      'George Brett',
      'Robin Yount',
      'Paul Molitor',
      'Dave Winfield',
      'Eddie Murray',
      'Ryne Sandberg',
      'Barry Larkin',
      'Craig Biggio',
      'Jeff Bagwell',
      'Frank Thomas',
      'Jim Thome'
    ]
  },
  Foxes: {
    division: 'minors',
    players: [
      'Chipper Jones',
      'Greg Maddux',
      'Tom Glavine',
      'John Smoltz',
      'Mike Piazza',
      'Ivan Rodriguez',
      'Johnny Bench',
      'Gary Carter',
      'Carlton Fisk',
      'Nolan Ryan',
      'Tom Seaver',
      'Bob Gibson',
      'Steve Carlton',
      'Jim Palmer'
    ]
  }
} as const

/** Fall 2026's players, whom Spring 2027 may add. */
export const PAST_PLAYERS = [
  'Lou Gehrig',
  'Joe DiMaggio',
  'Ted Williams',
  'Stan Musial',
  'Yogi Berra',
  'Mel Ott'
] as const

/** Added straight to Spring 2027, on no team. */
export const ADDED_NAMES = [
  'Hank Aaron',
  'Rogers Hornsby',
  'Honus Wagner'
] as const

/** Those with an account merged into another. */
export const MERGED_NAMES = ['Ken Griffey', 'Randy Johnson'] as const

/** The id key of a person: `Mookie Betts` is `mookieBetts`. */
export function personKey(name: string): string {
  const [first, ...rest] = name.split(' ')
  return `${first.toLowerCase()}${rest.join('')}`
}

export async function runSeasonPlayers(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const named = (name: string): string => `${name} ${nonce}`
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, WORLD, role, person)
  const { leagueAdmin, coach, parent } = accounts
  const ids: Record<string, string> = {}

  const person = async (
    name: string,
    mergedInto: string | null = null
  ): Promise<string> => {
    const [first, ...rest] = name.split(' ')
    return await insertUser(db, {
      display_name: name,
      first_name: first,
      last_name: rest.join(' '),
      login_enabled: false,
      merged_into: mergedInto
    })
  }

  ids.harbor = makeId('league')
  await db
    .insertInto('leagues')
    .values({ id: ids.harbor, name: named('Harbor LL') })
    .execute()
  const role = async (
    userId: string,
    scopeType: 'league' | 'team',
    scopeId: string,
    held: 'admin' | 'coach'
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: scopeType,
        scope_id: scopeId,
        role: held,
        granted_by: leagueAdmin.userId
      })
      .execute()
  }
  await role(leagueAdmin.userId, 'league', ids.harbor, 'admin')

  const seasons = [
    {
      key: 'spring2027',
      name: 'Spring 2027',
      starts_on: '2027-03-08',
      ends_on: '2027-06-30',
      divisions: { majors: 'Majors', minors: 'Minors' }
    },
    {
      key: 'fall2026',
      name: 'Fall 2026',
      starts_on: '2026-09-07',
      ends_on: '2026-11-22',
      divisions: { fallBall: 'Fall Ball' }
    }
  ]
  for (const { key, divisions, ...season } of seasons) {
    ids[key] = makeId('season')
    await db
      .insertInto('seasons')
      .values({
        ...season,
        id: ids[key],
        league_id: ids.harbor,
        timezone: 'UTC'
      })
      .execute()
    for (const [divisionKey, name] of Object.entries(divisions)) {
      ids[divisionKey] = makeId('division')
      await db
        .insertInto('divisions')
        .values({
          id: ids[divisionKey],
          name: named(name),
          league_id: ids.harbor,
          season_id: ids[key],
          year: Number(season.starts_on.slice(0, 4)),
          starts_on: season.starts_on,
          ends_on: season.ends_on,
          timezone: 'UTC'
        })
        .execute()
    }
  }

  const team = async (
    name: string,
    divisionId: string,
    playerIds: string[]
  ): Promise<string> => {
    const id = makeId('team')
    await db
      .insertInto('teams')
      .values({
        id,
        name: named(name),
        league_id: ids.harbor,
        kind: 'full',
        created_from: 'manual'
      })
      .execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: divisionId, team_id: id, active: true })
      .execute()
    await db
      .insertInto('memberships')
      .values(
        playerIds.map(userId => ({
          id: makeId('membership'),
          user_id: userId,
          team_id: id,
          is_player: true
        }))
      )
      .execute()
    return id
  }
  const added: string[] = []
  for (const [name, made] of Object.entries(SPRING_TEAMS)) {
    const playerIds: string[] = []
    for (const player of made.players) {
      const id = await person(player)
      ids[personKey(player)] = id
      if (player === 'Ken Griffey') {
        // He plays under the closed account and was added under the open one.
        playerIds.push(await person(player, id))
        added.push(id)
      } else if (player === 'Randy Johnson') {
        playerIds.push(id)
        added.push(await person(player, id))
      } else playerIds.push(id)
    }
    ids[name.toLowerCase()] = await team(name, ids[made.division], playerIds)
  }
  await role(coach.userId, 'team', ids.hawks, 'coach')
  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: parent.userId,
      related_user_id: ids.mookieBetts,
      kind: 'guardian'
    })
    .execute()
  const past: string[] = []
  for (const name of PAST_PLAYERS)
    past.push((ids[personKey(name)] = await person(name)))
  ids.otters = await team('Otters', ids.fallBall, past)
  for (const name of ADDED_NAMES)
    added.push((ids[personKey(name)] = await person(name)))
  await db
    .insertInto('season_players')
    .values(
      added.map(userId => ({ season_id: ids.spring2027, user_id: userId }))
    )
    .execute()
  return { world: WORLD, nonce, accounts, ids }
}
