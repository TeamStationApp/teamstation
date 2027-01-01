import type { Kysely } from 'kysely'

import { liveEventsBody } from '../../../common/api'
import { BASEBALL_GAME_RULES } from '../../../common/gameRules/forGame'
import { asPostEventsBody } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import { newSetup, type RosterPlayer } from '../../../common/scoring/lineup'
import {
  type EventStore,
  ScoringSession
} from '../../../common/scoring/session'
import type { GameTeam } from '../../../common/scoring/state'
import { asGumboId } from '../../../common/userId'
import { atomic } from '../../db/atomic'
import type { Database } from '../../db/database'
import { postGamePlays, readPlays } from '../../events/postPlays'
import { addManagement } from '../../groups/participation'
import { grantStartingCredits } from '../../sponsors/credits'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

/** Who signs in, each a reader of a different kind. Invented, with MLB players' names. */
const PEOPLE = {
  /** Administers Lakeshore, its divisions Spring and Fall, and Demo Hawks. */
  admin: { first: 'Joe', last: 'Maddon' },
  /** Administers the other league, its division Demo Tournament and Demo Eagles. */
  rivalAdmin: { first: 'Bruce', last: 'Bochy' },
  /** Demo Hawks' coach: a member who plays not, and reads every Hawk in full. */
  coach: { first: 'Cal', last: 'Ripken' },
  /** Keeps Demo Hawks' score. */
  scorekeeper: { first: 'Ozzie', last: 'Smith' },
  /** Belongs to nothing. */
  stranger: { first: 'Babe', last: 'Ruth' },
  /** Alex Lee's guardian, and nobody else's. */
  parent: { first: 'Lou', last: 'Gehrig' },
  /** Coaches the division Spring, whose people he manages. */
  divisionCoach: { first: 'Ryne', last: 'Sandberg' },
  /** A Demo Hawk batting second: sees the game, may read no full name. */
  teammate: { first: 'Tony', last: 'Gwynn' }
} satisfies Record<string, Person>

/** The rest of each lineup, before two of them are renamed Alex Lee and Riley Chen. */
const HAWKS = [
  'Wade Boggs',
  'Rod Carew',
  'Paul Molitor',
  'Kirby Puckett',
  'Dave Winfield',
  'Gary Carter',
  'Ozzie Guillen',
  'Willie Stargell'
]
const EAGLES = [
  'Rickey Henderson',
  'Tim Raines',
  'Robin Yount',
  'George Brett',
  'Mike Schmidt',
  'Johnny Bench',
  'Ernie Banks',
  'Hank Aaron',
  'Frank Robinson'
]

/** A player who never signs in: a name and nothing else. */
async function player(db: Kysely<Database>, name: string): Promise<string> {
  const [first, ...rest] = name.split(' ')
  return await insertUser(db, {
    display_name: name,
    first_name: first,
    last_name: rest.join(' ')
  })
}

/** A role on a league, division or team. */
async function grant(
  db: Kysely<Database>,
  userId: string,
  scope: { type: 'league' | 'division' | 'team'; id: string },
  role: 'admin' | 'coach' | 'scorekeeper',
  grantedBy: string | null
): Promise<void> {
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: userId,
      scope_type: scope.type,
      scope_id: scope.id,
      role,
      granted_by: grantedBy,
      granted_at: new Date()
    })
    .execute()
}

/**
 * Player name privacy's world (`people/name-privacy/*`), as the legacy
 * fixture (`src/test/playerNamePrivacyFixture.ts`) built it on the group
 * fixture: the league Lakeshore with its divisions Spring and Fall, which both
 * manage Demo Hawks, and Demo Tournament of another league, which Demo Hawks
 * only competes in. Alex Lee bats first for Demo Hawks, away at Demo Eagles,
 * against Riley Chen, after one pitch (a ball); his box score line is there.
 * Mookie Betts is a Hawk outside the game, and Mike Trout a member of Spring
 * who plays on none of its teams. No level has a privacy of its own: the
 * names start at Default, First name, last initial.
 *
 * Its readers, one of each kind: `admin` (Lakeshore's, Spring's, Fall's and
 * Demo Hawks' administrator), `rivalAdmin` (the other league's, Demo
 * Tournament's and Demo Eagles'), `coach` and `scorekeeper` of Demo Hawks,
 * `parent` (Alex's guardian), `divisionCoach` (Spring's coach), `teammate`
 * (a Hawk in the lineup) and `stranger`.
 */
export async function runNamePrivacy(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'name-privacy'
  const { db, nonce } = context
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, world, role, person)
  const { admin, rivalAdmin } = accounts
  const now = new Date()

  // The groups, as their administrators would make them.
  const league = makeId('league')
  const otherLeague = makeId('league')
  for (const [id, name] of [
    [league, 'Lakeshore'],
    [otherLeague, `Demo League B ${nonce}`]
  ]) {
    await db.insertInto('leagues').values({ id, name }).execute()
    await grantStartingCredits(db, id)
  }
  const spring = makeId('division')
  const fall = makeId('division')
  const tournament = makeId('division')
  for (const [id, name, leagueId] of [
    [spring, 'Spring', league],
    [fall, 'Fall', league],
    [tournament, 'Demo Tournament', otherLeague]
  ])
    await db
      .insertInto('divisions')
      .values({
        id,
        name,
        league_id: leagueId,
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
  const hawks = makeId('team')
  const eagles = makeId('team')
  for (const [id, name, leagueId] of [
    [hawks, `Demo Hawks ${nonce}`, league],
    [eagles, `Demo Eagles ${nonce}`, otherLeague]
  ])
    await db
      .insertInto('teams')
      .values({
        id,
        name,
        league_id: leagueId,
        created_from: 'manual',
        kind: 'full'
      })
      .execute()
  // Spring and Fall manage Demo Hawks; Demo Tournament manages Demo Eagles,
  // and Demo Hawks only competes in it, which must contribute nothing.
  await atomic(db, async trx => {
    await addManagement(trx, [
      { teamId: hawks, divisionId: spring },
      { teamId: hawks, divisionId: fall },
      { teamId: eagles, divisionId: tournament }
    ])
  })
  await db
    .insertInto('division_teams')
    .values({ division_id: tournament, team_id: hawks })
    .execute()
  for (const [id, type] of [
    [league, 'league'],
    [spring, 'division'],
    [fall, 'division'],
    [hawks, 'team']
  ] as const)
    await grant(db, admin.userId, { type, id }, 'admin', admin.userId)
  for (const [id, type] of [
    [otherLeague, 'league'],
    [tournament, 'division'],
    [eagles, 'team']
  ] as const)
    await grant(db, rivalAdmin.userId, { type, id }, 'admin', rivalAdmin.userId)

  // The players: the teammate bats second for Demo Hawks.
  const hawkIds = [await player(db, HAWKS[0]), accounts.teammate.userId]
  for (const name of HAWKS.slice(1)) hawkIds.push(await player(db, name))
  const eagleIds: string[] = []
  for (const name of EAGLES) eagleIds.push(await player(db, name))
  const mookie = await player(db, 'Mookie Betts')
  const trout = await player(db, 'Mike Trout')
  for (const [ids, teamId] of [
    [[...hawkIds, mookie], hawks],
    [eagleIds, eagles]
  ] as const)
    await db
      .insertInto('memberships')
      .values(
        ids.map(userId => ({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member' as const,
          is_player: true
        }))
      )
      .execute()

  // The readers' links to them.
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: accounts.coach.userId,
      team_id: hawks,
      role: 'member',
      is_player: false
    })
    .execute()
  await grant(
    db,
    accounts.coach.userId,
    { type: 'team', id: hawks },
    'coach',
    admin.userId
  )
  await grant(
    db,
    accounts.scorekeeper.userId,
    { type: 'team', id: hawks },
    'scorekeeper',
    admin.userId
  )
  // Spring's coach manages its people, Mike Trout among them: he reads
  // Mike's full name, and may still not change it.
  await grant(
    db,
    accounts.divisionCoach.userId,
    { type: 'division', id: spring },
    'coach',
    admin.userId
  )
  await db
    .insertInto('division_members')
    .values({
      id: makeId('divisionMember'),
      user_id: trout,
      division_id: spring,
      joined_at: now
    })
    .execute()

  // The game: Demo Hawks away, Alex leading off against Riley on the mound.
  const gumbo = new Map<string, number>()
  for (const userId of [...hawkIds, ...eagleIds])
    gumbo.set(userId, await ensureGumboId(db, userId))
  const teams: Record<'away' | 'home', GameTeam> = {
    away: { id: hawks, name: `Demo Hawks ${nonce}`, logoUrl: null },
    home: { id: eagles, name: `Demo Eagles ${nonce}`, logoUrl: null }
  }
  const rows = (ids: string[]): RosterPlayer[] =>
    ids.map(userId => ({
      gumboId: asGumboId(gumbo.get(userId)!),
      shortName: ''
    }))
  const setup = newSetup(teams, { away: rows(hawkIds), home: rows(eagleIds) })
  const alex = setup.sides.away.battingOrder[0]
  const riley = setup.sides.home.defense.P!
  const userOf = (gumboId: number): string =>
    [...gumbo].find(([, id]) => id === gumboId)![0]
  for (const [id, first, last] of [
    [alex, 'Alex', 'Lee'],
    [riley, 'Riley', 'Chen']
  ] as const)
    await db
      .updateTable('users')
      .set({
        display_name: `${first} ${last}`,
        first_name: first,
        last_name: last
      })
      .where('id', '=', userOf(id))
      .execute()
  await db
    .insertInto('user_links')
    .values({
      id: makeId('userLink'),
      user_id: accounts.parent.userId,
      related_user_id: userOf(alex),
      kind: 'guardian',
      can_manage: true,
      created_at: now
    })
    .execute()
  const game = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: game,
      home_team_id: eagles,
      away_team_id: hawks,
      start_at: now,
      status: 'inProgress'
    })
    .execute()
  // The pitch, scored as the scorekeeper's scoring screen saves it.
  const load: EventStore['load'] = async id => {
    const row = await db
      .selectFrom('games')
      .select('currentPlay')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    return {
      plays: (await readPlays(db, id)).map(play => play.gumbo as never),
      currentPlay: row.currentPlay as never
    }
  }
  const session = await ScoringSession.open(
    {
      load,
      save: async (id, change) => {
        await postGamePlays(
          db,
          id,
          asPostEventsBody(liveEventsBody(change)),
          undefined,
          undefined,
          {
            scoringAuthor: true,
            scoringUserId: accounts.scorekeeper.userId,
            answer: 'all'
          }
        )
        return await load(id)
      }
    },
    game,
    { gamePk: game, teams, setup, rules: BASEBALL_GAME_RULES },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  try {
    const problems = session.apply({ type: 'pitch', call: 'B' }).problems
    if (problems.length > 0) throw new Error(problems[0].message)
    await session.flush()
    if (session.problem != null) throw new Error(session.problem)
  } finally {
    session.close()
  }
  // A box score reads what only the stats builder writes.
  await db
    .insertInto('game_player_stats')
    .values(
      [
        [alex, hawks],
        [riley, eagles]
      ].map(([id, teamId]) => ({
        id: makeId('gamePlayerStats'),
        game_id: game,
        gumbo_id: id as number,
        team_id: teamId as string,
        pa: 1,
        ab: 1,
        h: 1,
        singles: 1
      }))
    )
    .execute()

  return {
    world,
    nonce,
    accounts,
    ids: {
      league,
      otherLeague,
      spring,
      fall,
      tournament,
      hawks,
      eagles,
      game,
      alex: userOf(alex),
      alexGumbo: String(alex),
      riley: userOf(riley),
      mookie,
      trout
    }
  }
}
