import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { type Insertable, Kysely, PostgresDialect, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'

import { divisionStandings } from '../../common/divisionStandings'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { addCrossover, crossDivisionWorld } from '../../test/crossDivisionWorld'
import {
  ANSWER_GAMES,
  answersDivision,
  divisionAnswers,
  divisionAnswersFixture
} from '../../test/divisionAnswers'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import type { Database, GamesTable } from '../db/database'
import { divisionRoutes } from '../routes/divisions'
import { statsRoutes } from '../routes/stats'
import {
  divisionGameCounts,
  divisionParticipantCounts,
  divisionParticipants,
  divisionResults,
  schedulingTeamsOf
} from './divisionTeams'
import { teamRecords } from './records'

/** Every statement the counted routes ran, with the rows it returned. */
const counted: Array<{ text: string; rows: number }> = []

/**
 * Kysely's driver checks a client out and runs each statement as its
 * `query`, so the count is taken there and not on the pool.
 */
class CountingClient extends Client {
  override query(...args: any[]): any {
    const result = (super.query as (...given: any[]) => any)(...args)
    if (typeof args[0] === 'string' && result instanceof Promise)
      return result.then((answer: any) => {
        counted.push({
          text: args[0],
          rows: answer.rowCount ?? answer.rows?.length ?? 0
        })
        return answer
      })
    return result
  }
}

describe('division teams and standings without the division game rows', function () {
  this.timeout(120000)
  let f: GroupFixture
  let countingDb: Kysely<Database> | undefined
  let countedMedia: unknown
  let countedRoutes:
    ((req: any, res: any, next: (error?: unknown) => void) => void) | undefined
  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { media }) => {
      // The division and standings routes again, on a pool that counts rows.
      app.use('/api/v1/counted', (req, res, next) => {
        if (countedRoutes == null) next()
        else countedRoutes(req, res, next)
      })
      countedMedia = media
    })
    await divisionAnswersFixture(f)
    const name = (
      await sql<{
        name: string
      }>`select current_database() as name`.execute(f.h.db)
    ).rows[0].name
    countingDb = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: new Pool({
          connectionString: testDatabaseUrl.replace(/\/[^/]*$/, `/${name}`),
          Client: CountingClient,
          max: 2
        })
      })
    })
    const divisions = divisionRoutes(countingDb, countedMedia as never)
    const stats = statsRoutes(countingDb, countedMedia as never)
    countedRoutes = (req, res, next) => {
      divisions(req, res, (error?: unknown) => {
        if (error != null) next(error)
        else stats(req, res, next)
      })
    }
  })
  after(async () => {
    await countingDb?.destroy()
    await f?.h.close()
  })

  it('answers byte for byte as the division game rows did', async () => {
    const saved = JSON.parse(
      readFileSync(join(__dirname, 'fixtures', 'divisionAnswers.json'), 'utf8')
    ) as Record<string, unknown>
    const answers = await divisionAnswers(f)
    expect(Object.keys(answers)).deep.equals(Object.keys(saved))
    for (const [key, body] of Object.entries(answers))
      expect(body, key).equals(JSON.stringify(saved[key]))
  })

  it('counts each team once by its games, with the flags the standings filter reads', async () => {
    const { teams } = await divisionParticipants(f.h.db, answersDivision)
    const of = (n: number): (typeof teams)[number] | undefined =>
      teams.find(
        row => row.id === `tem_divisionAnswers${String(n).padStart(2, '0')}`
      )
    expect(teams.length).equals(new Set(teams.map(row => row.id)).size)
    // Merged away: its games stay, its row does not.
    expect(of(22)).equals(undefined)
    expect(of(1)).deep.include({
      activeMember: true,
      divisionCategory: 'inSeason',
      playsInDivision: true
    })
    expect(of(13)).deep.include({
      exhibition: true,
      divisionCategory: 'exhibition',
      playsInDivision: true
    })
    expect(of(14)).deep.include({
      exhibition: false,
      divisionCategory: 'unscheduled',
      playsInDivision: false
    })
    expect(of(15)).deep.include({
      activeMember: false,
      parentMember: false,
      divisionCategory: 'inSeason'
    })
    expect(of(16)).deep.include({
      parentMember: true,
      divisionCategory: 'unscheduled',
      playsInDivision: false
    })
    expect(of(17)).deep.include({
      parentMember: true,
      divisionCategory: 'exhibition',
      playsInDivision: false
    })
    // Its only non-exhibition game is cancelled: an exhibition team that
    // still plays in the division.
    expect(of(19)).deep.include({
      divisionCategory: 'exhibition',
      playsInDivision: true
    })
    expect(of(20)).deep.include({
      divisionCategory: 'unscheduled',
      playsInDivision: true
    })
    expect(of(21)).deep.include({
      kind: 'external',
      divisionCategory: 'exhibition',
      playsInDivision: false
    })
    expect(of(23)).deep.include({
      divisionCategory: 'inSeason',
      playsInDivision: true
    })
  })

  it('reads only final games with both scores, oldest first', async () => {
    const results = await divisionResults(f.h.db, answersDivision)
    const expected = await f.h.db
      .selectFrom('games')
      .select(['id', 'start_at'])
      .where('division_id', '=', answersDivision)
      .where('status', '=', 'final')
      .where('home_score', 'is not', null)
      .where('away_score', 'is not', null)
      .execute()
    expect(results.length).equals(expected.length)
    expect(results.length).greaterThan(0).lessThan(ANSWER_GAMES)
    expect(
      results.every(
        game =>
          game.status === 'final' &&
          game.homeScore != null &&
          game.awayScore != null
      )
    ).equals(true)
    expect(results.some(game => game.exhibition)).equals(true)
    expect(results.some(game => game.homeScore === game.awayScore)).equals(true)
    expect(results.map(game => game.id)).deep.equals(
      [...expected]
        .sort(
          (a, b) =>
            Math.sign(a.start_at.getTime() - b.start_at.getTime()) * 2 +
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        )
        .map(game => game.id)
    )
    expect(typeof results[0].startAt).equals('string')
    expect(await divisionResults(f.h.db, 'sea_none')).deep.equals([])
    expect(await divisionParticipants(f.h.db, 'sea_none')).deep.equals({
      teams: []
    })
  })

  it('returns no statement with more rows than the division has teams, or standings than its final games', async () => {
    const { teams } = await divisionParticipants(f.h.db, answersDivision)
    const finals = (await divisionResults(f.h.db, answersDivision)).length
    const read = async (path: string): Promise<typeof counted> => {
      counted.length = 0
      const response = await f.h.request('GET', `/counted${path}`)
      expect(response.status, path).equals(200)
      return [...counted]
    }

    const teamsRead = await read(`/divisions/${answersDivision}/teams`)
    // The counter sees the route's own reads.
    expect(teamsRead.length).greaterThan(3)
    expect(teamsRead.some(row => row.text.includes('group by team_id'))).equals(
      true
    )
    const listed = (
      (await (
        await f.h.request('GET', `/counted/divisions/${answersDivision}/teams`)
      ).json()) as unknown[]
    ).length
    expect(listed).equals(teams.length)
    for (const row of teamsRead)
      if (!row.text.includes('"memberships"'))
        expect(row.rows, row.text).at.most(teams.length)

    for (const query of ['', '?includeExhibitions=false']) {
      const standingsRead = await read(
        `/divisions/${answersDivision}/standings${query}`
      )
      expect(standingsRead.length).greaterThan(3)
      expect(
        standingsRead.some(
          row => row.text.includes('"games"') && row.rows === finals
        )
      ).equals(true)
      for (const row of standingsRead)
        expect(row.rows, row.text).at.most(finals)
    }
  })

  it('counts a game between teams of two divisions only in the standings of the division it is filed in', async () => {
    const world = await crossDivisionWorld(f.h.db, 'standings')
    const { games, teams } = world
    await f.h.db
      .updateTable('games')
      .set({ status: 'final', home_score: 5, away_score: 3 })
      .where('id', '=', games.cbInB)
      .execute()
    const results = async (divisionId: string): Promise<string[]> =>
      (await divisionResults(f.h.db, divisionId)).map(game => game.id)
    expect(await results(world.c)).not.include(games.cbInB)
    expect(await results(world.b)).deep.equals([games.cbInB])
    const played = async (
      divisionId: string,
      teamId: string
    ): Promise<number | undefined> =>
      divisionStandings(
        (await divisionParticipants(f.h.db, divisionId)).teams,
        await divisionResults(f.h.db, divisionId)
      ).find(row => row.teamId === teamId)?.played
    // b1 won it at home, in B's table; C's table has no game of c1's.
    expect(await played(world.b, teams.b1)).equals(1)
    expect(await played(world.c, teams.c1)).equals(0)
  })

  it('counts a crossover in both teams’ standings, or its home team’s alone, and lists the away team in neither’s teams but its own', async () => {
    const db = f.h.db
    const world = await crossDivisionWorld(db, 'crossover')
    const { teams } = world
    const own = [teams.c1, teams.c2].sort()
    const earlier = await divisionGameCounts(db, [world.c, world.d])
    for (const countsInBoth of [true, false]) {
      const game = await addCrossover(db, world, {
        home: 'c1',
        away: 'd1',
        countsInBoth,
        score: [5, 3]
      })
      const table = async (
        divisionId: string,
        exhibitions = true
      ): Promise<Record<string, number>> =>
        Object.fromEntries(
          divisionStandings(
            (await divisionParticipants(db, divisionId)).teams,
            await divisionResults(db, divisionId),
            exhibitions
          ).map(row => [row.teamId, row.played])
        )
      const listedIn = async (divisionId: string): Promise<string[]> =>
        (await divisionParticipants(db, divisionId)).teams
          .map(team => team.id)
          .sort()
      // The games entered by hand in C still list their visitors, b1 and x.
      expect(await listedIn(world.c)).deep.equals(
        [...own, teams.b1, teams.x].sort()
      )
      expect(await listedIn(world.d)).deep.equals([teams.c1, teams.d1].sort())
      expect(
        (await divisionParticipantCounts(db, [world.c])).get(world.c)
      ).equals(4)
      expect(
        (await schedulingTeamsOf(db, [world.c]))
          .get(world.c)!
          .map(({ id }) => id)
      ).not.include(teams.d1)
      const home = await table(world.c)
      expect(home[teams.c1]).equals(1)
      expect(home).not.have.property(teams.d1)
      const away = await table(world.d)
      expect(away[teams.d1]).equals(countsInBoth ? 1 : 0)
      // D lists c1, a visitor in a game entered by hand there, whose crossover
      // counts in C alone.
      expect(away[teams.c1]).equals(0)
      const sideIn = async (divisionId: string): Promise<unknown[]> =>
        (await divisionResults(db, divisionId))
          .filter(({ id }) => id === game)
          .map(({ side }) => side)
      expect(await sideIn(world.c)).deep.equals([countsInBoth ? 'home' : null])
      expect(await sideIn(world.d)).deep.equals(countsInBoth ? ['away'] : [])
      // Its cards count the game where its schedule lists it.
      const cards = await divisionGameCounts(db, [world.c, world.d])
      expect(cards.get(world.c)!.games).equals(earlier.get(world.c)!.games + 1)
      expect(cards.get(world.d)!.games).equals(
        earlier.get(world.d)!.games + (countsInBoth ? 1 : 0)
      )
      // As an exhibition it counts in either only with every game shown.
      await db
        .updateTable('games')
        .set({ exhibition: true })
        .where('id', '=', game)
        .execute()
      expect((await table(world.c, false))[teams.c1]).equals(0)
      expect((await table(world.d, false))[teams.d1]).equals(0)
      expect((await table(world.c))[teams.c1]).equals(1)
      await db.deleteFrom('games').where('id', '=', game).execute()
    }
  })

  it('returns a forfeit with no plays by its official scores, a double forfeit and a played game by its own, but not a forfeit later withdrawn, and an exhibition the locked rules say', async () => {
    const division = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: division,
        league_id: f.leagueA,
        name: 'Demo Forfeits',
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31'
      })
      .execute()
    const [home, away] = [makeId('team'), makeId('team')]
    await f.h.db
      .insertInto('teams')
      .values([
        { id: home, name: 'Demo Forfeit Home' },
        { id: away, name: 'Demo Forfeit Away' }
      ])
      .execute()
    let day = 0
    const game = async (
      values: Partial<Insertable<GamesTable>>
    ): Promise<string> => {
      const id = makeId('game')
      day += 1
      await f.h.db
        .insertInto('games')
        .values({
          id,
          home_team_id: home,
          away_team_id: away,
          division_id: division,
          start_at: new Date(Date.UTC(2026, 3, day, 18)),
          ...values
        })
        .execute()
      return id
    }
    const forfeit = await game({
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: away,
      official_home_score: 7,
      official_away_score: 0,
      locked_rules: JSON.stringify(BASEBALL_GAME_RULES)
    })
    const double = await game({
      status: 'final',
      official_result: 'doubleForfeit',
      official_home_score: 0,
      official_away_score: 0,
      locked_rules: JSON.stringify(BASEBALL_GAME_RULES)
    })
    const played = await game({
      status: 'final',
      home_score: 5,
      away_score: 3
    })
    const withdrawn = await game({
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: home,
      official_home_score: 0,
      official_away_score: 7
    })
    // A withdrawal cancels it, and the migration's trigger drops the result.
    await f.h.db
      .updateTable('games')
      .set({
        status: 'cancelled',
        cancellation_reason: 'withdrawal',
        withdrawn_by_team_id: home,
        withdrawn_at: new Date()
      })
      .where('id', '=', withdrawn)
      .execute()
    const paired = await game({
      status: 'final',
      home_score: 2,
      away_score: 1,
      locked_rules: JSON.stringify({ ...BASEBALL_GAME_RULES, exhibition: true })
    })

    const results = await divisionResults(f.h.db, division)
    expect(results.map(result => result.id)).deep.equals([
      forfeit,
      double,
      played,
      paired
    ])
    const of = (id: string): (typeof results)[number] =>
      results.find(result => result.id === id)!
    expect(of(forfeit)).deep.include({
      homeScore: 7,
      awayScore: 0,
      exhibition: false
    })
    expect(of(forfeit).officialResult).deep.equals({
      kind: 'forfeit',
      forfeitingTeamId: away,
      homeScore: 7,
      awayScore: 0,
      doubleForfeit: null
    })
    expect(of(double)).deep.include({ homeScore: 0, awayScore: 0 })
    expect(of(double).officialResult).deep.equals({
      kind: 'doubleForfeit',
      forfeitingTeamId: null,
      homeScore: 0,
      awayScore: 0,
      doubleForfeit: 'lossForBoth'
    })
    expect(of(played)).deep.include({
      homeScore: 5,
      awayScore: 3,
      exhibition: false,
      officialResult: null
    })
    expect(of(paired)).deep.include({ exhibition: true, officialResult: null })
  })

  it('reads how a double forfeit counts from a lock that no longer checks strictly, as the records do', async () => {
    const division = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: division,
        league_id: f.leagueA,
        name: 'Demo Old Locks',
        year: 2026,
        starts_on: '2026-03-01',
        ends_on: '2026-05-31'
      })
      .execute()
    const [home, away] = [makeId('team'), makeId('team')]
    await f.h.db
      .insertInto('teams')
      .values([
        { id: home, name: 'Demo Old Lock Home' },
        { id: away, name: 'Demo Old Lock Away' }
      ])
      .execute()
    // Written before a later rule key: the strict reader refuses it, the
    // lenient one keeps its switch.
    const { tiesAllowed: _later, ...older } = {
      ...BASEBALL_GAME_RULES.rules,
      doubleForfeit: 'noResult' as const
    }
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: new Date(Date.UTC(2026, 3, 1, 18)),
        status: 'final',
        official_result: 'doubleForfeit',
        official_home_score: 0,
        official_away_score: 0,
        locked_rules: JSON.stringify({ ...BASEBALL_GAME_RULES, rules: older })
      })
      .execute()
    const [result] = await divisionResults(f.h.db, division)
    expect(result.officialResult).deep.include({
      kind: 'doubleForfeit',
      doubleForfeit: 'noResult'
    })
    expect(await teamRecords(f.h.db, { teamIds: [home, away] })).deep.equals([])
  })
})
