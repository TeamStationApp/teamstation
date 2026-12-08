import { makeId } from '../../../common/ids'
import { createTeam } from '../../teams/createTeam'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people with MLB players' names, as `AGENTS.md` asks of test data. */
const PEOPLE = {
  reader: { first: 'Lou', last: 'Gehrig' },
  coach: { first: 'Casey', last: 'Stengel' },
  member: { first: 'Tony', last: 'Lazzeri' }
}

/** The player the reader guards: Home's one player card. */
const CHILD = { first: 'Babe', last: 'Ruth' }

/**
 * The teams the reader is a member of beside the Comets, which they made:
 * six in all, one more than Home shows before More.
 */
const MEMBER_TEAMS = [
  'Harbor Owls',
  'Copper Foxes',
  'Meadow Stars',
  'Clouds',
  'Kites'
]

/** Comets' five final games: three won and two lost, newest first. */
const RESULTS: Array<{ daysAgo: number; comets: number; rivals: number }> = [
  { daysAgo: 1, comets: 5, rivals: 2 },
  { daysAgo: 10, comets: 1, rivals: 4 },
  { daysAgo: 11, comets: 6, rivals: 3 },
  { daysAgo: 12, comets: 2, rivals: 7 },
  { daysAgo: 13, comets: 4, rivals: 0 }
]

const DAY_MS = 86_400_000

function day(offset: number): string {
  return new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10)
}

/**
 * The real Home of one reader, for its card spacing
 * (`app-shell/home/card-spacing`).
 *
 * - The reader guards Babe Ruth, who plays for the Comets: Your Players
 *   holds one card.
 * - The reader made the Comets, so administers them; the Comets play in a
 *   division and have won three and lost two against the Rivals, the last of
 *   them yesterday (Home's Recent game card), so their row reads
 *   `<division> · 3–2`.
 * - The reader is a member of five more teams, six in all, and follows a
 *   seventh: the teams list runs past five, and mixes member rows with a
 *   followed one.
 * - A member of the Comets who can sign in, whose Admin switch the reader
 *   turns on.
 *
 * Every group's name ends in the nonce. The coach made every team but the
 * Comets.
 */
export async function runHomeCards(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'home-cards'
  const named = (name: string): string => `${name} ${nonce}`
  const reader = await createAccount(context, world, 'reader', PEOPLE.reader)
  const coach = await createAccount(context, world, 'coach', PEOPLE.coach)
  const member = await createAccount(context, world, 'member', PEOPLE.member)
  const ids: Record<string, string> = {
    league: makeId('league'),
    division: makeId('division'),
    divisionName: named('Summer'),
    playerName: `${CHILD.first} ${CHILD.last}`
  }
  await db
    .insertInto('leagues')
    .values({ id: ids.league, name: named('Example League') })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: ids.division,
      league_id: ids.league,
      name: ids.divisionName,
      year: Number(day(0).slice(0, 4)),
      starts_on: day(-30),
      ends_on: day(90)
    })
    .execute()

  const comets = await createTeam(
    db,
    { name: named('Comets'), externalIds: [] },
    { userId: reader.userId, isAdmin: false }
  )
  ids.comets = comets.id
  ids.cometsName = comets.name
  const byCoach = async (name: string): Promise<string> =>
    (
      await createTeam(
        db,
        { name: named(name), externalIds: [] },
        { userId: coach.userId, isAdmin: false }
      )
    ).id
  ids.rivals = await byCoach('Rivals')
  await db
    .insertInto('division_teams')
    .values([
      { division_id: ids.division, team_id: ids.comets },
      { division_id: ids.division, team_id: ids.rivals }
    ])
    .execute()

  const memberOf = async (
    userId: string,
    teamId: string,
    isPlayer = false
  ): Promise<void> => {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: teamId,
        role: 'member',
        is_player: isPlayer
      })
      .execute()
  }
  const memberTeams: string[] = []
  for (const name of MEMBER_TEAMS) {
    const teamId = await byCoach(name)
    memberTeams.push(teamId)
    await memberOf(reader.userId, teamId)
  }
  ids.memberTeams = memberTeams.join(',')
  ids.teamNames = [comets.name, ...MEMBER_TEAMS.map(named)].join(',')
  // Last by name among the teams with no games, so past Home's first five.
  ids.hiddenName = named('Meadow Stars')

  ids.followed = await byCoach('Lantern Bats')
  ids.followedName = named('Lantern Bats')
  await db
    .insertInto('follows')
    .values({
      user_id: reader.userId,
      group_type: 'team',
      group_id: ids.followed
    })
    .execute()

  await memberOf(member.userId, ids.comets)
  const child = await insertUser(db, {
    display_name: ids.playerName,
    first_name: CHILD.first,
    last_name: CHILD.last
  })
  await ensureGumboId(db, child)
  ids.child = child
  await memberOf(child, ids.comets, true)
  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: reader.userId,
      related_user_id: child,
      kind: 'guardian',
      can_manage: true
    })
    .execute()

  const games: string[] = []
  for (const [index, result] of RESULTS.entries()) {
    const id = makeId('game')
    const home = index % 2 === 0
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: home ? ids.comets : ids.rivals,
        away_team_id: home ? ids.rivals : ids.comets,
        division_id: ids.division,
        start_at: new Date(Date.now() - result.daysAgo * DAY_MS),
        venue: 'Example Park',
        status: 'final',
        home_score: home ? result.comets : result.rivals,
        away_score: home ? result.rivals : result.comets
      })
      .execute()
    games.push(id)
  }
  ids.recentGame = games[0]
  ids.games = games.join(',')

  return {
    world,
    nonce,
    accounts: { reader, coach, member },
    ids
  }
}
