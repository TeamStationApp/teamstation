import type { Kysely } from 'kysely'

import { makeId } from '../../../common/ids'
import { atomic } from '../../db/atomic'
import type { Database } from '../../db/database'
import { addManagement } from '../../groups/participation'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The league the settings screens are proved on (`account/settings/*`,
 * `schedule/league/teams-card`): the groups `groupFixture`
 * (`src/test/groupFixtures.ts`) made through the API, renamed and filled as
 * `seedSettingsCleanup3` (`src/test/settingsCleanup3Fixture.ts`) left them,
 * written here as rows under this run's nonce.
 *
 * - Willow Woods, a league its `admin` runs, with the divisions Winter
 *   Weekends (2027) and Spring Playoffs (2028); Winter Wolves plays in both,
 *   is a child of Winter Weekends, and has a scheduled, a live and a final
 *   game against Orchard Owls on 10 April 2027, a practice and a team
 *   meeting that evening, and Ichiro Suzuki (`player`) on its roster.
 * - Demo League B, run by `visitor`, with its division and Orchard Owls.
 * - A standalone division and team, run by `coach`.
 * - Mudcats, the team screen's division either side of the day the world was
 *   seeded (`teamScheduleGames` in `src/test/teamScheduleFixture.ts`, whose
 *   page answers the legacy runs stubbed), with `slugger` and a full roster,
 *   and `admin` on it, so the schedule feed shows its games.
 * - Owls and Eagles, a final game on 10 April 2027 with 28 players on the
 *   home roster (the event screen's attendees), and a practice and a team
 *   meeting of the Owls.
 *
 * `admin` is a node administrator, as the legacy fixture's account 101 was
 * made for the settings runs. `member` (Tim Raines) belongs to no group: the
 * node and team-people screens find him by his address. Every person's
 * address is confirmed.
 */

const WORLD = 'settings-league'

/**
 * Copied from `src/test/groupFixtures.ts` (`demoLocality`), whose module
 * loads `chai`, `creationHarness` and its loopback servers.
 */
export const DEMO_LOCALITY = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}

/**
 * Copied from `src/test/teamScheduleFixture.ts` (`TEAM_NAME` and the
 * opponents of `teamScheduleGames`), which loads `src/test/pageOf.ts`.
 */
export const TEAM_NAME = 'Mudcats'
/** Furthest back first; the last of these is a week before the seed. */
export const BEHIND = [
  'Cranes',
  'Bisons',
  'Otters',
  'Herons',
  'Foxes',
  'Badgers',
  'Hawks',
  'Owls'
]
/** Soonest first; the first of these is a week after the seed. */
export const AHEAD = [
  'Falcons',
  'Pelicans',
  'Ravens',
  'Comets',
  'Lynx',
  'Marlins'
]

/** The team screen's players (`teamScheduleFixture.ts`'s `PLAYERS`), by name. */
const MUDCATS_PLAYERS = [
  ['Freddie', 'Freeman'],
  ['Shohei', 'Ohtani'],
  ['Aaron', 'Judge'],
  ['Juan', 'Soto'],
  ['Bobby', 'Witt'],
  ['Jose', 'Ramirez'],
  ['Corbin', 'Carroll'],
  ['Gunnar', 'Henderson'],
  ['Kyle', 'Tucker'],
  ['Adley', 'Rutschman'],
  ['Tarik', 'Skubal'],
  ['Zack', 'Wheeler'],
  ['Logan', 'Webb']
] as const

const DAY = 24 * 60 * 60 * 1000

/** One game of the Mudcats' division, as `teamScheduleGames` lays them out. */
export interface MudcatsGame {
  opponent: string
  home: boolean
  startAt: Date
  venue: string
  status: 'scheduled' | 'final'
  homeScore: number | null
  awayScore: number | null
}

/**
 * The fourteen games, eight behind `now` and six ahead, a week apart, home
 * and away in turn: `teamScheduleGames(now, 'normal')`'s rows.
 */
export function mudcatsGames(now: number): MudcatsGame[] {
  const all = [
    ...BEHIND.map((name, index) => ({
      name,
      at: now - (BEHIND.length - index) * 7 * DAY,
      played: true
    })),
    ...AHEAD.map((name, index) => ({
      name,
      at: now + (index + 1) * 7 * DAY,
      played: false
    }))
  ]
  return all.map(({ name, at, played }, index) => {
    const home = index % 2 === 0
    return {
      opponent: name,
      home,
      startAt: new Date(at),
      venue: home ? 'Riverside Park' : `${name} Field`,
      status: played ? 'final' : 'scheduled',
      homeScore: played ? 3 + (index % 4) : null,
      awayScore: played ? 2 + (index % 3) : null
    }
  })
}

/** 10 April 2027, 19:00 to 21:00 UTC: the settings runs' game evening. */
const EVENING = {
  start: new Date('2027-04-10T19:00:00Z'),
  end: new Date('2027-04-10T21:00:00Z')
}

async function insertLeague(
  db: Kysely<Database>,
  name: string
): Promise<string> {
  const id = makeId('league')
  const now = new Date()
  await db
    .insertInto('leagues')
    .values({
      id,
      name,
      locality: JSON.stringify(DEMO_LOCALITY),
      created_at: now,
      updated_at: now
    })
    .execute()
  return id
}

async function insertDivision(
  db: Kysely<Database>,
  values: {
    name: string
    league: string | null
    year: number
    startsOn: string
    endsOn: string
  }
): Promise<string> {
  const id = makeId('division')
  const now = new Date()
  await db
    .insertInto('divisions')
    .values({
      id,
      name: values.name,
      league_id: values.league,
      year: values.year,
      starts_on: values.startsOn,
      ends_on: values.endsOn,
      timezone: 'UTC',
      created_at: now,
      updated_at: now
    })
    .execute()
  return id
}

async function insertTeam(
  db: Kysely<Database>,
  values: { name: string; league: string | null; parentDivision?: string }
): Promise<string> {
  const id = makeId('team')
  const now = new Date()
  await db
    .insertInto('teams')
    .values({
      id,
      name: values.name,
      league_id: values.league,
      locality: JSON.stringify(DEMO_LOCALITY),
      created_from: 'manual',
      kind: 'full',
      created_at: now,
      updated_at: now
    })
    .execute()
  if (values.parentDivision != null)
    await atomic(db, async trx => {
      await addManagement(trx, [
        { teamId: id, divisionId: values.parentDivision! }
      ])
    })
  return id
}

async function grantAdmin(
  db: Kysely<Database>,
  userId: string,
  scopeType: 'league' | 'division' | 'team',
  scopeId: string
): Promise<void> {
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: userId,
      scope_type: scopeType,
      scope_id: scopeId,
      role: 'admin',
      granted_by: userId,
      granted_at: new Date()
    })
    .execute()
}

async function addMember(
  db: Kysely<Database>,
  teamId: string,
  userId: string,
  isPlayer: boolean
): Promise<void> {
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

/** A player who never signs in, as `packedLeague`'s coaches are. */
async function rosterPlayer(
  db: Kysely<Database>,
  teamId: string,
  first: string,
  last: string
): Promise<string> {
  const userId = await insertUser(db, {
    display_name: `${first} ${last}`.trim(),
    first_name: first,
    last_name: last,
    login_enabled: false,
    onboarding_step: 'complete',
    onboarding_completed_at: new Date()
  })
  await addMember(db, teamId, userId, true)
  return userId
}

async function insertGame(
  db: Kysely<Database>,
  values: {
    home: string
    away: string
    division: string | null
    startAt: Date
    endAt?: Date
    venue: string
    status: 'scheduled' | 'inProgress' | 'final'
    homeScore: number | null
    awayScore: number | null
  }
): Promise<string> {
  const id = makeId('game')
  await db
    .insertInto('games')
    .values({
      id,
      home_team_id: values.home,
      away_team_id: values.away,
      division_id: values.division,
      start_at: values.startAt,
      end_at: values.endAt ?? null,
      timezone: 'UTC',
      venue: values.venue,
      status: values.status,
      home_score: values.homeScore,
      away_score: values.awayScore
    })
    .execute()
  return id
}

async function insertEvents(
  db: Kysely<Database>,
  teamId: string
): Promise<{ practice: string; meeting: string }> {
  const ids = { practice: makeId('teamEvent'), meeting: makeId('teamEvent') }
  for (const [id, type, title] of [
    [ids.practice, 'practice', 'Practice'],
    [ids.meeting, 'other', 'Team meeting']
  ] as const)
    await db
      .insertInto('team_events')
      .values({
        id,
        team_id: teamId,
        event_type: type,
        title,
        start_at: EVENING.start,
        end_at: EVENING.end,
        timezone: 'UTC',
        venue: 'Demo Field'
      })
      .execute()
  return ids
}

/** The groups `groupFixture` and `seedSettingsCleanup3` made, as rows. */
async function seedGroups(
  db: Kysely<Database>,
  nonce: string,
  people: Record<'admin' | 'visitor' | 'coach' | 'player', FixtureAccount>
): Promise<Record<string, string>> {
  const leagueA = await insertLeague(db, `Willow Woods ${nonce}`)
  const leagueB = await insertLeague(db, `Demo League B ${nonce}`)
  const divisionA = await insertDivision(db, {
    name: `Winter Weekends ${nonce}`,
    league: leagueA,
    year: 2027,
    startsOn: '2027-03-01',
    endsOn: '2027-05-31'
  })
  const playoffs = await insertDivision(db, {
    name: `Spring Playoffs ${nonce}`,
    league: leagueA,
    year: 2028,
    startsOn: '2028-03-01',
    endsOn: '2028-05-31'
  })
  const divisionB = await insertDivision(db, {
    name: `Demo Tournament ${nonce}`,
    league: leagueB,
    year: 2027,
    startsOn: '2027-03-01',
    endsOn: '2027-05-31'
  })
  const standaloneDivision = await insertDivision(db, {
    name: `Demo Standalone ${nonce}`,
    league: null,
    year: 2027,
    startsOn: '2027-03-01',
    endsOn: '2027-05-31'
  })
  const teamA = await insertTeam(db, {
    name: `Winter Wolves ${nonce}`,
    league: leagueA,
    parentDivision: divisionA
  })
  const teamB = await insertTeam(db, {
    name: `Orchard Owls ${nonce}`,
    league: leagueB,
    parentDivision: divisionB
  })
  const standaloneTeam = await insertTeam(db, {
    name: `Demo Visitors ${nonce}`,
    league: null
  })
  for (const [scope, id] of [
    ['league', leagueA],
    ['division', divisionA],
    ['division', playoffs],
    ['team', teamA]
  ] as const)
    await grantAdmin(db, people.admin.userId, scope, id)
  for (const [scope, id] of [
    ['league', leagueB],
    ['division', divisionB],
    ['team', teamB]
  ] as const)
    await grantAdmin(db, people.visitor.userId, scope, id)
  await grantAdmin(db, people.coach.userId, 'division', standaloneDivision)
  await grantAdmin(db, people.coach.userId, 'team', standaloneTeam)
  for (const division of [divisionA, playoffs])
    await db
      .insertInto('division_teams')
      .values({
        division_id: division,
        team_id: teamA,
        joined_at: new Date('2027-01-01T00:00:00Z'),
        active: true
      })
      // The division that manages the team has it playing already.
      .onConflict(oc =>
        oc
          .columns(['division_id', 'team_id'])
          .doUpdateSet(eb => ({ joined_at: eb.ref('excluded.joined_at') }))
      )
      .execute()
  await addMember(db, teamA, people.player.userId, true)
  const events = await insertEvents(db, teamA)
  const games: Record<string, string> = {}
  for (const [name, status] of [
    ['gameScheduled', 'scheduled'],
    ['gameLive', 'inProgress'],
    ['gameFinal', 'final']
  ] as const)
    games[name] = await insertGame(db, {
      home: teamA,
      away: teamB,
      division: divisionA,
      startAt: EVENING.start,
      endAt: EVENING.end,
      venue: 'Demo Field',
      status,
      homeScore: status === 'final' ? 4 : null,
      awayScore: status === 'final' ? 2 : null
    })
  return {
    leagueA,
    leagueB,
    divisionA,
    playoffs,
    divisionB,
    standaloneDivision,
    teamA,
    teamB,
    standaloneTeam,
    practice: events.practice,
    meeting: events.meeting,
    ...games
  }
}

/**
 * The team screen's division, as rows the page reads through the API: what
 * `teamScheduleAnswer` answered the legacy runs.
 */
async function seedMudcats(
  db: Kysely<Database>,
  nonce: string,
  now: number,
  people: Record<'admin' | 'slugger', FixtureAccount>
): Promise<Record<string, string>> {
  const games = mudcatsGames(now)
  const day = (at: Date): string => at.toISOString().slice(0, 10)
  const mudcats = await insertTeam(db, {
    name: `${TEAM_NAME} ${nonce}`,
    league: null
  })
  const division = await insertDivision(db, {
    name: `Spring ${nonce}`,
    league: null,
    year: 2026,
    startsOn: day(games[0].startAt),
    endsOn: day(games[games.length - 1].startAt)
  })
  await db
    .insertInto('division_teams')
    .values({ division_id: division, team_id: mudcats, active: true })
    .execute()
  await addMember(db, mudcats, people.admin.userId, false)
  await addMember(db, mudcats, people.slugger.userId, true)
  for (const [first, last] of MUDCATS_PLAYERS)
    await rosterPlayer(db, mudcats, first, last)
  const ids: Record<string, string> = { mudcats, mudcatsDivision: division }
  let lastFinal: string | undefined
  for (const game of games) {
    const opponent = await insertTeam(db, {
      name: `${game.opponent} ${nonce}`,
      league: null
    })
    const id = await insertGame(db, {
      home: game.home ? mudcats : opponent,
      away: game.home ? opponent : mudcats,
      division,
      startAt: game.startAt,
      venue: game.venue,
      status: game.status,
      homeScore: game.homeScore,
      awayScore: game.awayScore
    })
    if (game.status === 'final') lastFinal = id
  }
  // The slugger's line in the last game played, so his Stats tab has a
  // division to filter by.
  const gumbo = await ensureGumboId(db, people.slugger.userId)
  await db
    .insertInto('game_player_stats')
    .values({
      id: makeId('gamePlayerStats'),
      game_id: lastFinal!,
      gumbo_id: gumbo,
      team_id: mudcats,
      pa: 4,
      ab: 3,
      h: 2,
      singles: 1,
      doubles: 1,
      bb: 1,
      r: 1,
      rbi: 2,
      computed_at: new Date()
    })
    .execute()
  ids.mudcatsFinal = lastFinal!
  return ids
}

/** The event screen's game: a final with 28 players on the home roster. */
async function seedWatchGame(
  db: Kysely<Database>,
  nonce: string,
  admin: FixtureAccount
): Promise<Record<string, string>> {
  const owls = await insertTeam(db, { name: `Owls ${nonce}`, league: null })
  const eagles = await insertTeam(db, {
    name: `Eagles ${nonce}`,
    league: null
  })
  await grantAdmin(db, admin.userId, 'team', owls)
  for (let index = 1; index <= 28; index++)
    await rosterPlayer(db, owls, 'Player', String(index))
  const watchGame = await insertGame(db, {
    home: owls,
    away: eagles,
    division: null,
    startAt: EVENING.start,
    endAt: EVENING.end,
    venue: 'Demo Field',
    status: 'final',
    homeScore: 4,
    awayScore: 2
  })
  const events = await insertEvents(db, owls)
  return {
    owls,
    eagles,
    watchGame,
    owlsPractice: events.practice,
    owlsMeeting: events.meeting
  }
}

export async function runSettingsLeague(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const admin = await createAccount(
    context,
    WORLD,
    'admin',
    { first: 'Babe', last: 'Ruth' },
    { isAdmin: true }
  )
  const visitor = await createAccount(context, WORLD, 'visitor', {
    first: 'Lou',
    last: 'Gehrig'
  })
  const coach = await createAccount(context, WORLD, 'coach', {
    first: 'Mike',
    last: 'Trout'
  })
  const player = await createAccount(context, WORLD, 'player', {
    first: 'Ichiro',
    last: 'Suzuki'
  })
  const member = await createAccount(context, WORLD, 'member', {
    first: 'Tim',
    last: 'Raines'
  })
  const slugger = await createAccount(context, WORLD, 'slugger', {
    first: 'Mookie',
    last: 'Betts'
  })
  // Every address is confirmed, as the legacy settings runs' accounts were
  // (`src/test/accountHarness.ts`): node administration grants a role only
  // to an account with a confirmed address.
  await db
    .updateTable('user_emails')
    .set({ verified_at: new Date() })
    .where('user_id', 'in', [
      admin.userId,
      visitor.userId,
      coach.userId,
      player.userId,
      member.userId,
      slugger.userId
    ])
    .execute()
  const groups = await seedGroups(db, nonce, { admin, visitor, coach, player })
  const mudcats = await seedMudcats(db, nonce, Date.now(), { admin, slugger })
  const watch = await seedWatchGame(db, nonce, admin)
  return {
    world: WORLD,
    nonce,
    accounts: { admin, visitor, coach, player, member, slugger },
    ids: { ...groups, ...mudcats, ...watch }
  }
}
