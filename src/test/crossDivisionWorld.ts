import type { Kysely } from 'kysely'

import type { Database } from '../server/db/database'

/** The divisions, teams and games `crossDivisionWorld` makes, by role. */
export interface CrossDivisionWorld {
  leagueId: string
  /** The league's two seasons: S holds C and B, T holds D. */
  seasons: { s: string; t: string }
  /** C and B of season S, D of season T, and L, a division with no league. */
  c: string
  b: string
  d: string
  l: string
  teams: {
    /** Active in C, and C is their parent. */
    c1: string
    c2: string
    /** Active in B, and B is their parent. */
    b1: string
    b2: string
    /** Active in D. */
    d1: string
    /** Active in L. */
    l1: string
    /** An external opponent, in no division. */
    x: string
  }
  games: {
    /** b1 home, c1 away, filed in B. */
    cbInB: string
    /** c1 home, b1 away, filed in C. */
    bcInC: string
    /** c1 home, x away, filed in C. */
    cxInC: string
    /** d1 home, c1 away, filed in D, of the other season. */
    cdInD: string
    /** b1 home, b2 away, filed in B. */
    bbInB: string
    /** l1 home, x away, filed in L. */
    lInL: string
  }
  /** When each game starts, by the same names. */
  startAt: Record<keyof CrossDivisionWorld['games'], Date>
}

/**
 * A league whose season S has two divisions, C and B, and whose season T has
 * one, D; a division with no league, L; their teams; and the games that cross
 * them. Every id carries `nonce`, so several worlds share one database.
 *
 * Seasons go in first and divisions with their `season_id`, as a league's
 * administrators put them there (`144thinSeasons`). Each
 * division is the parent of its active teams, as a league's own teams are, so
 * a division's scopes reach the same teams before and after the ownership
 * cutover (`creation.hierarchyReady`). The suites add their own users, stat
 * lines, plays and credits.
 */
export async function crossDivisionWorld(
  db: Kysely<Database>,
  nonce: string
): Promise<CrossDivisionWorld> {
  const id = (kind: string, name: string): string =>
    `${kind}_xd${name}_${nonce}`
  const world: CrossDivisionWorld = {
    leagueId: id('lea', 'league'),
    seasons: { s: id('szn', 's'), t: id('szn', 't') },
    c: id('sea', 'c'),
    b: id('sea', 'b'),
    d: id('sea', 'd'),
    l: id('sea', 'l'),
    teams: {
      c1: id('tem', 'c1'),
      c2: id('tem', 'c2'),
      b1: id('tem', 'b1'),
      b2: id('tem', 'b2'),
      d1: id('tem', 'd1'),
      l1: id('tem', 'l1'),
      x: id('tem', 'x')
    },
    games: {
      cbInB: id('gam', 'cbinb'),
      bcInC: id('gam', 'bcinc'),
      cxInC: id('gam', 'cxinc'),
      cdInD: id('gam', 'cdind'),
      bbInB: id('gam', 'bbinb'),
      lInL: id('gam', 'linl')
    },
    startAt: {
      bcInC: new Date('2027-04-03T17:00:00Z'),
      cxInC: new Date('2027-04-06T17:00:00Z'),
      cbInB: new Date('2027-04-10T17:00:00Z'),
      bbInB: new Date('2027-04-12T17:00:00Z'),
      lInL: new Date('2027-05-01T17:00:00Z'),
      cdInD: new Date('2027-09-11T17:00:00Z')
    }
  }
  const { teams, games, startAt } = world
  await db
    .insertInto('leagues')
    .values({ id: world.leagueId, name: `Cross League ${nonce}` })
    .execute()
  await db
    .insertInto('seasons')
    .values([
      {
        id: world.seasons.s,
        league_id: world.leagueId,
        name: 'Spring 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-06-30',
        timezone: 'UTC'
      },
      {
        id: world.seasons.t,
        league_id: world.leagueId,
        name: 'Fall 2027',
        starts_on: '2027-08-01',
        ends_on: '2027-11-30',
        timezone: 'UTC'
      }
    ])
    .execute()
  const spring = {
    year: 2027,
    starts_on: '2027-03-01',
    ends_on: '2027-06-30',
    timezone: 'UTC'
  }
  await db
    .insertInto('divisions')
    .values([
      {
        id: world.c,
        league_id: world.leagueId,
        season_id: world.seasons.s,
        name: 'Division C',
        ...spring
      },
      {
        id: world.b,
        league_id: world.leagueId,
        season_id: world.seasons.s,
        name: 'Division B',
        ...spring
      },
      {
        id: world.d,
        league_id: world.leagueId,
        season_id: world.seasons.t,
        name: 'Division D',
        year: 2027,
        starts_on: '2027-08-01',
        ends_on: '2027-11-30',
        timezone: 'UTC'
      },
      { id: world.l, league_id: null, name: 'Division L', ...spring }
    ])
    .execute()
  await db
    .insertInto('teams')
    .values([
      // The league's own teams, as a division's children share its league.
      { id: teams.c1, name: 'C One', league_id: world.leagueId },
      { id: teams.c2, name: 'C Two', league_id: world.leagueId },
      { id: teams.b1, name: 'B One', league_id: world.leagueId },
      { id: teams.b2, name: 'B Two', league_id: world.leagueId },
      { id: teams.d1, name: 'D One', league_id: world.leagueId },
      { id: teams.l1, name: 'L One' },
      { id: teams.x, name: 'Visitors X', kind: 'external' }
    ])
    .execute()
  const members: Array<[string, string]> = [
    [world.c, teams.c1],
    [world.c, teams.c2],
    [world.b, teams.b1],
    [world.b, teams.b2],
    [world.d, teams.d1],
    [world.l, teams.l1]
  ]
  await db
    .insertInto('division_teams')
    .values(
      members.map(([division, team]) => ({
        division_id: division,
        team_id: team
      }))
    )
    .execute()
  await db
    .insertInto('division_team_parents')
    .values(
      members.map(([division, team]) => ({
        division_id: division,
        team_id: team
      }))
    )
    .execute()
  const game = (
    key: keyof CrossDivisionWorld['games'],
    home: string,
    away: string,
    division: string
  ): {
    id: string
    home_team_id: string
    away_team_id: string
    division_id: string
    start_at: Date
  } => ({
    id: games[key],
    home_team_id: home,
    away_team_id: away,
    division_id: division,
    start_at: startAt[key]
  })
  await db
    .insertInto('games')
    .values([
      game('cbInB', teams.b1, teams.c1, world.b),
      game('bcInC', teams.c1, teams.b1, world.c),
      game('cxInC', teams.c1, teams.x, world.c),
      game('cdInD', teams.d1, teams.c1, world.d),
      game('bbInB', teams.b1, teams.b2, world.b),
      game('lInL', teams.l1, teams.x, world.l)
    ])
    .execute()
  return world
}

/**
 * Adds a game the Auto-Scheduler placed between two of the world's teams,
 * filed in the home team's division, and answers its id. It starts after
 * every game of the world's.
 */
export async function addCrossover(
  db: Kysely<Database>,
  world: CrossDivisionWorld,
  {
    home,
    away,
    countsInBoth,
    exhibition = false,
    score
  }: {
    home: 'c1' | 'c2' | 'b1' | 'b2' | 'd1'
    away: 'c1' | 'c2' | 'b1' | 'b2' | 'd1'
    countsInBoth: boolean
    exhibition?: boolean
    /** Its final score, home's first; it is still ahead without one. */
    score?: [number, number]
  }
): Promise<string> {
  const divisionOf = (team: string): string => world[team[0] as 'c' | 'b' | 'd']
  const id = `${world.games.cbInB}_${home}${away}${countsInBoth ? 'both' : 'one'}${exhibition ? 'exh' : ''}`
  await db
    .insertInto('games')
    .values({
      id,
      home_team_id: world.teams[home],
      away_team_id: world.teams[away],
      division_id: divisionOf(home),
      cross_division_id: divisionOf(away),
      counts_in_both: countsInBoth,
      exhibition,
      start_at: new Date('2027-12-04T17:00:00Z'),
      ...(score != null && {
        status: 'final' as const,
        home_score: score[0],
        away_score: score[1]
      })
    })
    .execute()
  return id
}
