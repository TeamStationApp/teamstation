import { makeId } from '../../../common/ids'
import { createTeam } from '../../teams/createTeam'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

type Hand = 'left' | 'right'

/** Invented people with MLB players' names, as `AGENTS.md` asks of test data. */
const PEOPLE = {
  coach: { first: 'Dave', last: 'Roberts' },
  scorer: { first: 'Rick', last: 'Honeycutt' },
  guardian: { first: 'Orel', last: 'Hershiser' }
}

/** A player who does not sign in: their name, hands, jersey and positions. */
interface Player {
  key: string
  first: string
  last: string
  bats: Hand | 'switch'
  throws: Hand
  jersey: string
  positions: string[]
}

const FALCONS: Player[] = [
  {
    key: 'kershaw',
    first: 'Clayton',
    last: 'Kershaw',
    bats: 'left',
    throws: 'left',
    jersey: '22',
    positions: ['P']
  }
]

/** In the Falcons' division, so inside the coach's reach. */
const BEARS: Player[] = [
  {
    key: 'burnes',
    first: 'Corbin',
    last: 'Burnes',
    bats: 'right',
    throws: 'right',
    jersey: '39',
    positions: ['P']
  }
]

/** The coach is only a member of the Owls; the guardian guards Betts. */
const OWLS: Player[] = [
  {
    key: 'betts',
    first: 'Mookie',
    last: 'Betts',
    bats: 'right',
    throws: 'right',
    jersey: '1',
    positions: []
  },
  {
    key: 'freeman',
    first: 'Freddie',
    last: 'Freeman',
    bats: 'left',
    throws: 'right',
    jersey: '2',
    positions: []
  }
]

/** In another league altogether, outside the coach's reach. */
const GULLS: Player[] = [
  {
    key: 'ramirez',
    first: 'Jose',
    last: 'Ramirez',
    bats: 'switch',
    throws: 'right',
    jersey: '11',
    positions: ['3B']
  }
]

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
}

/**
 * A team's players, for Player Settings, Team management and Create Player
 * (`people/players/team-players`).
 *
 * - A league with a division this year, holding the Falcons and the Bears,
 *   and the Owls; another league's division holds the Gulls. Every group's
 *   name ends in the nonce.
 * - The coach made the Falcons (so administers them, and is their owner),
 *   and coaches and scores them too; they are a member of the Owls.
 * - The scorer is a member and only a scorekeeper of the Falcons.
 * - The guardian guards Mookie Betts, an Owl.
 * - Clayton Kershaw pitches for the Falcons, #22, throwing and batting
 *   left: the player whose throws the form edits.
 * - Corbin Burnes (Bears, same division) is inside the coach's reach, and
 *   Jose Ramirez (Gulls, other league) is outside it.
 */
export async function runTeamPlayers(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'team-players'
  const named = (name: string): string => `${name} ${nonce}`
  const coach = await createAccount(context, world, 'coach', PEOPLE.coach)
  const scorer = await createAccount(context, world, 'scorer', PEOPLE.scorer)
  const guardian = await createAccount(
    context,
    world,
    'guardian',
    PEOPLE.guardian
  )
  const ids: Record<string, string> = {
    league: makeId('league'),
    otherLeague: makeId('league'),
    division: makeId('division'),
    otherDivision: makeId('division')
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
        id: ids.otherDivision,
        league_id: ids.otherLeague,
        name: named('Coastal Fall'),
        year,
        starts_on: day(-30),
        ends_on: day(60)
      }
    ])
    .execute()

  const falcons = await createTeam(
    db,
    { name: named('Ridgeview Falcons'), externalIds: [] },
    { userId: coach.userId, isAdmin: false }
  )
  ids.team = falcons.id
  ids.teamName = falcons.name
  for (const [key, name] of [
    ['bears', 'Valley Bears'],
    ['owls', 'Ridgeview Owls'],
    ['gulls', 'Coastal Gulls']
  ] as const) {
    ids[key] = makeId('team')
    await db
      .insertInto('teams')
      .values({
        id: ids[key],
        name: named(name),
        league_id: key === 'gulls' ? ids.otherLeague : ids.league
      })
      .execute()
  }
  await db
    .updateTable('teams')
    .set({ league_id: ids.league })
    .where('id', '=', ids.team)
    .execute()
  await db
    .insertInto('division_teams')
    .values(
      [ids.team, ids.bears, ids.owls].map(teamId => ({
        division_id: ids.division,
        team_id: teamId
      }))
    )
    .execute()
  await db
    .insertInto('division_teams')
    .values({ division_id: ids.otherDivision, team_id: ids.gulls })
    .execute()

  const member = async (userId: string, teamId: string): Promise<void> => {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: teamId,
        role: 'member'
      })
      .execute()
  }
  const role = async (
    userId: string,
    held: 'coach' | 'scorekeeper'
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: 'team',
        scope_id: ids.team,
        role: held,
        granted_by: coach.userId
      })
      .execute()
  }
  await role(coach.userId, 'coach')
  await role(coach.userId, 'scorekeeper')
  await member(coach.userId, ids.owls)
  await member(scorer.userId, ids.team)
  await role(scorer.userId, 'scorekeeper')

  const players = async (teamId: string, rows: Player[]): Promise<void> => {
    for (const row of rows) {
      const userId = await insertUser(db, {
        display_name: `${row.first} ${row.last}`,
        first_name: row.first,
        last_name: row.last,
        bats: row.bats,
        throws: row.throws
      })
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member',
          is_player: true,
          jersey: row.jersey,
          positions: row.positions
        })
        .execute()
      await ensureGumboId(db, userId)
      ids[row.key] = userId
    }
  }
  await players(ids.team, FALCONS)
  await players(ids.bears, BEARS)
  await players(ids.owls, OWLS)
  await players(ids.gulls, GULLS)
  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: guardian.userId,
      related_user_id: ids.betts,
      kind: 'guardian',
      can_manage: true
    })
    .execute()

  return {
    world,
    nonce,
    accounts: { coach, scorer, guardian },
    ids
  }
}
