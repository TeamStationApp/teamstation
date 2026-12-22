import { expect } from 'chai'
import express from 'express'
import { Kysely, type KyselyPlugin, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { emptyStatExtras } from '../../common/statExtras'
import { BASEBALL_STAT_FLAGS, statFlagsOf } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { advancedWorld } from '../../test/advancedWorld'
import {
  addCrossover,
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { asUserId, mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { softballGame } from '../../test/softballRules'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import {
  battingLines,
  battingRates,
  pitchingLines,
  pitchingRates
} from '../stats'
import { statRows } from '../stats/rows'
import { statsRoutes } from './stats'

// One player's figures, asked for the way the page asks for them.
//
// The filter is the thing a reader touches, so it is the thing under test: a
// division, a team, a year, a career, and the answer a filter that matches
// nothing gives. The rows are written straight into `game_player_stats`
// because what is being tested is the reading of them: the counting belongs
// to the stats engine that writes them.

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_statsroute_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const spring = makeId('division')
const fall = makeId('division')
const hawks = makeId('team')
const ravens = makeId('team')
const legacyOf = new Map<number, string>()
function mintUser(): number {
  const made = mintUserId(id => legacyOf.has(id))
  legacyOf.set(made.userId, made.legacyId)
  return made.userId
}
function legacyId(userId: number): string {
  const id = legacyOf.get(userId)
  if (id == null) throw new Error(`no legacy id for ${userId}`)
  return id
}

const jordan = mintUser()
const jordanClosed = mintUser()
const stranger = mintUser()
const teammate = mintUser()
const divisionFan = mintUser()
const hawksFan = mintUser()
// The cross-division world's players and readers.
const cPlayer = mintUser()
const bPlayer = mintUser()
const bMember = mintUser()
const cMember = mintUser()

describe('one player’s figures', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined
  let base = ''
  let server: ReturnType<express.Express['listen']> | undefined

  const ask = async (
    path: string,
    actor = jordan
  ): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, {
      headers: { 'x-test-actor': String(actor) }
    })
    // A refusal from the bare router is Express's own page rather than our
    // error body: this mounts the routes and not the whole server.
    const text = await res.text()
    try {
      return { status: res.status, body: JSON.parse(text) }
    } catch {
      return { status: res.status, body: text }
    }
  }

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${scratchName}`)
    pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })

    await db
      .insertInto('divisions')
      .values([
        {
          starts_on: `2026-03-01`,
          ends_on: `2026-05-31`,
          id: spring,
          name: 'Spring 2026',
          year: 2026,
          era_innings: 6
        },
        {
          starts_on: `2025-03-01`,
          ends_on: `2025-05-31`,
          id: fall,
          name: 'Fall 2025',
          year: 2025,
          era_innings: 6
        }
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: hawks, name: 'Alta Hawks' },
        { id: ravens, name: 'Ravens' }
      ])
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(jordan),
        legacyId: legacyId(jordan),
        display_name: 'Jordan Pacheco'
      },
      // The same child, on another team, closed into the row above.
      {
        id: userIdOfGumbo(jordanClosed),
        legacyId: legacyId(jordanClosed),
        display_name: 'Jordan Pacheco',
        merged_into: userIdOfGumbo(jordan)
      },
      {
        id: userIdOfGumbo(stranger),
        legacyId: legacyId(stranger),
        display_name: 'Somebody Else'
      }
    ])

    // One game in each division, for a different one of his two rows.
    const games = [
      { id: makeId('game'), division: spring, team: hawks, user: jordan },
      { id: makeId('game'), division: fall, team: ravens, user: jordanClosed }
    ]
    for (const game of games) {
      await db
        .insertInto('games')
        .values({
          id: game.id,
          home_team_id: game.team,
          away_team_id: game.team === hawks ? ravens : hawks,
          division_id: game.division,
          start_at: new Date(
            game.division === spring
              ? '2026-05-16T18:00:00Z'
              : '2025-10-04T18:00:00Z'
          ),
          status: 'final'
        })
        .execute()
      await db
        .insertInto('game_player_stats')
        .values({
          id: makeId('gamePlayerStats'),
          game_id: game.id,
          gumbo_id: game.user,
          team_id: game.team,
          pa: 4,
          ab: 3,
          h: 2,
          singles: 2,
          r: 1,
          rbi: 1,
          bb: 1,
          pitch_bf: 6,
          pitch_outs: 6,
          pitch_er: 1
        })
        .execute()
    }

    const app = express()
    // The routes want an actor; a header stands in for the session so the
    // reading itself is what is under test.
    app.use((req, _res, next) => {
      const id = req.header('x-test-actor')
      if (id != null) {
        req.actor = {
          userId: userIdOfGumbo(asUserId(id)),
          isAdmin: false,
          scopes: []
        }
      }
      next()
    })
    app.use('/api/v1', statsRoutes(db))
    server = app.listen(0)
    const address = server.address()
    base =
      typeof address === 'object' && address != null
        ? `http://127.0.0.1:${address.port}/api/v1`
        : ''
  })

  after(async function () {
    server?.close()
    if (db != null) await db.destroy()
    else if (pool != null) await pool.end()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  it('adds up every row of one person, across the teams they played for', async function () {
    if (db == null) this.skip()
    const { body } = await ask(`/players/${userIdOfGumbo(jordan)}/stats`)
    expect(body.games).equals(2)
    expect(body.batting.ab).equals(6)
    expect(body.batting.h).equals(4)
    expect(body.pitching.er).equals(2)
  })

  it('answers a closed row as the person it became', async function () {
    if (db == null) this.skip()
    // A link sent before the merge still has to land on the whole child.
    const { body } = await ask(`/players/${userIdOfGumbo(jordanClosed)}/stats`)
    expect(body.userId).equals(userIdOfGumbo(jordan))
    expect(body.games).equals(2)
  })

  it('offers every division, team and year they have, newest first', async function () {
    if (db == null) this.skip()
    const { body } = await ask(`/players/${userIdOfGumbo(jordan)}/stats`)
    expect(body.options.divisions.map((s: any) => s.name)).deep.equals([
      'Spring 2026',
      'Fall 2025'
    ])
    expect(body.options.teams.map((t: any) => t.name)).deep.equals([
      'Alta Hawks',
      'Ravens'
    ])
    expect(body.options.years).deep.equals([2026, 2025])
  })

  it('narrows to a division, and keeps offering the others', async function () {
    if (db == null) this.skip()
    const { body } = await ask(
      `/players/${userIdOfGumbo(jordan)}/stats?divisionId=${spring}`
    )
    expect(body.games).equals(1)
    expect(body.batting.ab).equals(3)
    // The choice on offer must not collapse to the one already made, or there
    // is no way back to the other division.
    expect(body.options.divisions.length).equals(2)
  })

  it('narrows to a team and to a year', async function () {
    if (db == null) this.skip()
    const byTeam = await ask(
      `/players/${userIdOfGumbo(jordan)}/stats?teamId=${ravens}`
    )
    expect(byTeam.body.games).equals(1)
    const byYear = await ask(
      `/players/${userIdOfGumbo(jordan)}/stats?year=2025`
    )
    expect(byYear.body.games).equals(1)
    expect(byYear.body.filter.year).equals(2025)
  })

  it('says nothing rather than something wrong when a filter matches nothing', async function () {
    if (db == null) this.skip()
    const { body } = await ask(
      `/players/${userIdOfGumbo(jordan)}/stats?year=2019`
    )
    expect(body.games).equals(0)
    expect(body.batting).equals(null)
    expect(body.pitching).equals(null)
    // And still offers the years they do have, so the reader can get back.
    expect(body.options.years).deep.equals([2026, 2025])
  })

  it('ignores a year that is not a year', async function () {
    if (db == null) this.skip()
    const { body } = await ask(
      `/players/${userIdOfGumbo(jordan)}/stats?year=nonsense`
    )
    expect(body.games).equals(2)
    expect(body.filter.year).equals(null)
  })

  it('keeps one player’s figures from another reader who cannot see them', async function () {
    if (db == null) this.skip()
    const { status } = await ask(
      `/players/${userIdOfGumbo(jordan)}/stats`,
      stranger
    )
    expect(status).equals(404)
  })

  it('divides an ERA by the division’s innings, else its league’s, else six', async function () {
    if (db == null) return this.skip()
    const divisor = async (): Promise<number[]> =>
      (await statRows(db!, { divisionId: spring })).map(row => row.eraInnings)
    const league = makeId('league')
    await db
      .insertInto('leagues')
      .values({ id: league, name: 'QPLL' })
      .execute()
    try {
      await db
        .updateTable('divisions')
        .set({ era_innings: null, league_id: league })
        .where('id', '=', spring)
        .execute()
      expect(await divisor()).deep.equals([6])

      await db
        .updateTable('leagues')
        .set({ era_innings: 7 })
        .where('id', '=', league)
        .execute()
      expect(await divisor()).deep.equals([7])

      await db
        .updateTable('divisions')
        .set({ era_innings: 5 })
        .where('id', '=', spring)
        .execute()
      expect(await divisor()).deep.equals([5])
    } finally {
      await db
        .updateTable('divisions')
        .set({ era_innings: 6, league_id: null })
        .where('id', '=', spring)
        .execute()
      await db.deleteFrom('leagues').where('id', '=', league).execute()
    }
  })

  describe('the plays behind them', function () {
    const springGame = makeId('game')
    const fallGame = makeId('game')
    const single = makeId('event')
    const hiddenOut = makeId('event')
    const double = makeId('event')

    before(async function () {
      if (db == null) return this.skip()
      const now = new Date()
      await insertFixtureUsers(db, [
        {
          id: userIdOfGumbo(teammate),
          legacyId: legacyId(teammate),
          display_name: 'Hawks Parent'
        },
        {
          id: userIdOfGumbo(divisionFan),
          legacyId: legacyId(divisionFan),
          display_name: 'Fall Watcher'
        }
      ])
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(teammate),
          team_id: hawks,
          role: 'member'
        })
        .execute()
      await db
        .insertInto('division_members')
        .values({
          id: makeId('divisionMember'),
          user_id: userIdOfGumbo(divisionFan),
          division_id: fall,
          joined_at: now
        })
        .execute()
      await db
        .insertInto('games')
        .values([
          {
            id: springGame,
            home_team_id: hawks,
            away_team_id: ravens,
            division_id: spring,
            start_at: new Date('2026-05-20T18:00:00Z'),
            status: 'final'
          },
          {
            id: fallGame,
            home_team_id: ravens,
            away_team_id: hawks,
            division_id: fall,
            start_at: new Date('2025-10-10T18:00:00Z'),
            status: 'final'
          }
        ])
        .execute()
      // Each play names its batter, so the events trigger writes the
      // event_players row the route reads.
      const play = (
        id: string,
        gameId: string,
        battingTeamId: string,
        atBatIndex: number,
        eventType: string,
        batter: number,
        hidden = false
      ): Record<string, unknown> => ({
        id,
        gameId,
        battingTeamId,
        hidden,
        startTime: new Date('2026-05-20T18:30:00Z'),
        createdAt: now,
        updatedAt: now,
        gumbo: JSON.stringify({
          about: { atBatIndex, inning: 1, halfInning: 'bottom' },
          result: { eventType, rbi: 1 },
          matchup: { batter: { id: batter } }
        })
      })
      await db
        .insertInto('events')
        .values([
          play(single, springGame, hawks, 0, 'single', jordan),
          play(hiddenOut, springGame, hawks, 1, 'strikeout', jordan, true),
          // Written under the row that was later closed into Jordan's.
          play(double, fallGame, ravens, 0, 'double', jordanClosed)
        ] as never)
        .execute()
    })

    const plays = async (
      query = '',
      actor = jordan
    ): Promise<{ status: number; ids: string[]; body: any }> => {
      const answer = await ask(
        `/players/${userIdOfGumbo(jordan)}/plays${query}`,
        actor
      )
      return {
        status: answer.status,
        ids: Array.isArray(answer.body)
          ? answer.body.map((row: { eventId: string }) => row.eventId)
          : [],
        body: answer.body
      }
    }

    it('lists a person’s plays across a closed row, newest game first', async function () {
      const answer = await plays()
      expect(answer.status).equals(200)
      expect(answer.ids).deep.equals([single, double])
      expect(answer.body[0]).deep.equals({
        eventId: single,
        gameId: springGame,
        atBatIndex: 0,
        inning: 1,
        halfInning: 'bottom',
        eventType: 'single',
        rbi: 1,
        role: 'batter',
        divisionId: spring,
        startTime: '2026-05-20T18:30:00.000Z'
      })
      for (const row of answer.body) {
        expect(row).not.have.property('description')
      }
    })

    it('leaves a hidden play out', async function () {
      expect((await plays()).ids).not.include(hiddenOut)
    })

    it('orders plays within a game by at-bat sequence regardless of insertion order', async function () {
      if (db == null) throw new Error('Fixture database is required')
      const later = makeId('event')
      const earlier = makeId('event')
      try {
        await db
          .insertInto('events')
          .values(
            [
              [later, 3],
              [earlier, 2]
            ].map(([id, atBatIndex]) => ({
              id,
              gameId: springGame,
              battingTeamId: hawks,
              hidden: false,
              gumbo: JSON.stringify({
                about: { atBatIndex, inning: 1, halfInning: 'bottom' },
                result: { eventType: 'single', rbi: 0 },
                matchup: { batter: { id: jordan }, pitcher: { id: jordan } }
              })
            })) as never
          )
          .execute()
        const answer = await plays()
        expect(answer.status).equals(200)
        expect(
          answer.body.map((row: { eventId: string; role: string }) => [
            row.eventId,
            row.role
          ])
        ).deep.equals([
          [single, 'batter'],
          [earlier, 'batter'],
          [earlier, 'pitcher'],
          [later, 'batter'],
          [later, 'pitcher'],
          [double, 'batter']
        ])
        expect((await plays('?role=batter')).ids).deep.equals([
          single,
          earlier,
          later,
          double
        ])
      } finally {
        await db
          .deleteFrom('events')
          .where('id', 'in', [later, earlier])
          .execute()
      }
    })

    it('narrows to a division and to an event type', async function () {
      expect((await plays(`?divisionId=${fall}`)).ids).deep.equals([double])
      expect((await plays('?eventType=single')).ids).deep.equals([single])
      expect((await plays('?role=pitcher')).ids).deep.equals([])
    })

    it('keeps games with equal start times grouped in case-sensitive id order', async function () {
      if (db == null) throw new Error('Fixture database is required')
      try {
        await db
          .updateTable('games')
          .set({
            start_at: new Date('2026-05-20T18:00:00Z')
          })
          .where('id', '=', fallGame)
          .execute()
        const answer = await plays()
        expect(
          answer.body.map((row: { gameId: string }) => row.gameId)
        ).deep.equals([springGame, fallGame].sort())
      } finally {
        await db
          .updateTable('games')
          .set({
            start_at: new Date('2025-10-10T18:00:00Z')
          })
          .where('id', '=', fallGame)
          .execute()
      }
    })

    it('shows another reader only the plays of teams and divisions they see', async function () {
      expect((await plays('', teammate)).ids).deep.equals([single])
      expect((await plays('', divisionFan)).ids).deep.equals([double])
      const hidden = await plays('', stranger)
      expect(hidden.status).equals(200)
      expect(hidden.ids).deep.equals([])
    })

    it('answers 400 for a malformed user id', async function () {
      if (db == null) return this.skip()
      expect((await ask('/players/usr_notanumber/plays')).status).equals(400)
    })
  })

  describe('a player’s stats split into rows', function () {
    // A third game, for the Hawks at the Ravens, in which he only pitched:
    // the Hawks have a pitching row from both their games and a batting row
    // from one, and their latest game is this one.
    const relief = makeId('game')

    before(async function () {
      if (db == null) return this.skip()
      await db
        .insertInto('games')
        .values({
          id: relief,
          home_team_id: ravens,
          away_team_id: hawks,
          division_id: spring,
          start_at: new Date('2026-05-30T18:00:00Z'),
          status: 'final'
        })
        .execute()
      await db
        .insertInto('game_player_stats')
        .values({
          id: makeId('gamePlayerStats'),
          game_id: relief,
          gumbo_id: jordan,
          team_id: hawks,
          pitch_bf: 4,
          pitch_outs: 4,
          pitch_h: 1,
          pitch_er: 0
        })
        .execute()
      await insertFixtureUsers(db, [
        {
          id: userIdOfGumbo(hawksFan),
          legacyId: legacyId(hawksFan),
          display_name: 'Hawks Fan'
        }
      ])
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(hawksFan),
          team_id: hawks,
          role: 'member'
        })
        .execute()
    })

    /** The sum of the rows' counting stats, and of the totals'. */
    const sums = (
      rows: Array<{ line: Record<string, unknown> }>,
      fields: string[]
    ): Record<string, number> =>
      Object.fromEntries(
        fields.map(field => [
          field,
          rows.reduce((sum, row) => sum + Number(row.line[field]), 0)
        ])
      )
    const battingCounts = ['pa', 'ab', 'h', 'singles', 'r', 'rbi', 'bb']
    const pitchingCounts = ['outs', 'bf', 'h', 'er', 'g']

    it('splits a career into a row per team, latest game first, the rows adding up to the totals', async function () {
      if (db == null) return this.skip()
      const { body } = await ask(`/players/${userIdOfGumbo(jordan)}/stats`)
      expect(body.splits.by).equals('team')
      expect(
        body.splits.batting.map((row: any) => row.split.teamName)
      ).deep.equals(['Alta Hawks', 'Ravens'])
      expect(
        body.splits.pitching.map((row: any) => row.split.teamName)
      ).deep.equals(['Alta Hawks', 'Ravens'])
      const [hawksRow] = body.splits.pitching
      expect(hawksRow.split).deep.include({
        teamId: hawks,
        divisionName: 'Spring 2026',
        gameId: null,
        startAt: '2026-05-30T18:00:00.000Z',
        opponentName: null,
        home: null
      })
      expect(hawksRow.line).deep.include({ outs: 10, g: 2, ip: '3.1' })
      expect(sums(body.splits.batting, battingCounts)).deep.equals(
        Object.fromEntries(battingCounts.map(f => [f, body.batting[f]]))
      )
      expect(sums(body.splits.pitching, pitchingCounts)).deep.equals(
        Object.fromEntries(pitchingCounts.map(f => [f, body.pitching[f]]))
      )
    })

    it('works each row’s rates and the total’s out of the combined lines', async function () {
      if (db == null) return this.skip()
      const { body } = await ask(`/players/${userIdOfGumbo(jordan)}/stats`)
      const rows = await statRows(db, {
        userIds: [userIdOfGumbo(jordan), userIdOfGumbo(jordanClosed)]
      })
      const mine = rows.map(row => ({ ...row, userId: 'one' }))
      const hawksRows = mine.filter(row => row.teamId === hawks)
      expect(body.splits.batting[0].line.rates).deep.equals(
        battingRates(battingLines(hawksRows)[0])
      )
      expect(body.splits.pitching[0].line.rates).deep.equals(
        pitchingRates(pitchingLines(hawksRows)[0])
      )
      expect(body.batting.rates).deep.equals(
        battingRates(battingLines(mine)[0])
      )
      expect(body.pitching.rates).deep.equals(
        pitchingRates(pitchingLines(mine)[0])
      )
    })

    it('splits a division, a team and a year into a row per game, newest first, with the opponent and side', async function () {
      if (db == null) return this.skip()
      const player = userIdOfGumbo(jordan)
      for (const filter of [
        `divisionId=${spring}`,
        `teamId=${hawks}`,
        'year=2026'
      ]) {
        const { body } = await ask(`/players/${player}/stats?${filter}`)
        expect(body.splits.by, filter).equals('game')
        expect(
          body.splits.pitching.map((row: any) => row.split),
          filter
        ).deep.equals([
          {
            teamId: hawks,
            teamName: 'Alta Hawks',
            divisionName: 'Spring 2026',
            gameId: relief,
            startAt: '2026-05-30T18:00:00.000Z',
            opponentName: 'Ravens',
            home: false
          },
          {
            teamId: hawks,
            teamName: 'Alta Hawks',
            divisionName: 'Spring 2026',
            gameId: body.splits.batting[0].split.gameId,
            startAt: '2026-05-16T18:00:00.000Z',
            opponentName: 'Ravens',
            home: true
          }
        ])
        // He did not bat in the relief game, so it has no batting row.
        expect(body.splits.batting.length, filter).equals(1)
        expect(body.splits.batting[0].split.home, filter).equals(true)
        expect(sums(body.splits.pitching, pitchingCounts), filter).deep.equals(
          Object.fromEntries(pitchingCounts.map(f => [f, body.pitching[f]]))
        )
        expect(sums(body.splits.batting, battingCounts), filter).deep.equals(
          Object.fromEntries(battingCounts.map(f => [f, body.batting[f]]))
        )
      }
    })

    it('keeps the split last, after the totals and the filter', async function () {
      if (db == null) return this.skip()
      const { body } = await ask(`/players/${userIdOfGumbo(jordan)}/stats`)
      expect(Object.keys(body).at(-1)).equals('splits')
    })

    it('splits only the rows a reader may see, and none for a reader who sees none', async function () {
      if (db == null) return this.skip()
      const { body } = await ask(
        `/players/${userIdOfGumbo(jordan)}/stats`,
        hawksFan
      )
      expect(
        body.splits.batting.map((row: any) => row.split.teamId)
      ).deep.equals([hawks])
      expect(
        body.splits.pitching.map((row: any) => row.split.teamId)
      ).deep.equals([hawks])
      expect(body.batting.ab).equals(body.splits.batting[0].line.ab)
      const { status } = await ask(
        `/players/${userIdOfGumbo(jordan)}/stats`,
        stranger
      )
      expect(status).equals(404)
    })

    it('splits nothing when the filter matches nothing', async function () {
      if (db == null) return this.skip()
      const { body } = await ask(
        `/players/${userIdOfGumbo(jordan)}/stats?year=2019`
      )
      expect(body.splits).deep.equals({ by: 'game', batting: [], pitching: [] })
    })
  })

  describe('a game between teams of two divisions', function () {
    let world: CrossDivisionWorld
    // C's batter's plays in the C-vs-B game filed in B.
    const cbSingle = makeId('event')
    const cbDouble = makeId('event')

    before(async function () {
      if (db == null) return this.skip()
      const the = db
      world = await crossDivisionWorld(the, 'stats')
      const { games, teams } = world
      await insertFixtureUsers(
        the,
        [cPlayer, bPlayer, bMember, cMember].map(user => ({
          id: userIdOfGumbo(user),
          legacyId: legacyId(user),
          display_name: `Cross ${user}`
        }))
      )
      const now = new Date()
      await the
        .insertInto('division_members')
        .values([
          {
            id: makeId('divisionMember'),
            user_id: userIdOfGumbo(bMember),
            division_id: world.b,
            joined_at: now
          },
          {
            id: makeId('divisionMember'),
            user_id: userIdOfGumbo(cMember),
            division_id: world.c,
            joined_at: now
          }
        ])
        .execute()
      // Each of the C player's lines its own size, so a total says which
      // games it holds: 3 at-bats in bcInC, 4 in cbInB, 5 in cdInD.
      const line = (
        gameId: string,
        team: string,
        user: number,
        ab: number
      ): Record<string, unknown> => ({
        id: makeId('gamePlayerStats'),
        game_id: gameId,
        gumbo_id: user,
        team_id: team,
        pa: ab,
        ab,
        h: 1
      })
      await the
        .insertInto('game_player_stats')
        .values([
          line(games.bcInC, teams.c1, cPlayer, 3),
          line(games.cbInB, teams.c1, cPlayer, 4),
          line(games.cdInD, teams.c1, cPlayer, 5),
          line(games.cbInB, teams.b1, bPlayer, 2),
          line(games.bcInC, teams.b1, bPlayer, 2)
        ] as never)
        .execute()
      await the
        .insertInto('events')
        .values(
          [cbSingle, cbDouble].map((id, atBatIndex) => ({
            id,
            gameId: games.cbInB,
            battingTeamId: teams.c1,
            hidden: false,
            startTime: new Date('2027-04-10T17:30:00Z'),
            createdAt: now,
            updatedAt: now,
            gumbo: JSON.stringify({
              about: { atBatIndex, inning: 1, halfInning: 'top' },
              result: { eventType: atBatIndex === 0 ? 'single' : 'double' },
              matchup: { batter: { id: cPlayer } }
            })
          }))
        )
        .execute()
    })

    /** The ownership cutover's flag, set for `run` and put back after. */
    const afterCutover = async (run: () => Promise<void>): Promise<void> => {
      const the = db!
      const held = await the
        .selectFrom('system_settings')
        .select('value')
        .where('key', '=', 'creation.hierarchyReady')
        .executeTakeFirst()
      await the
        .insertInto('system_settings')
        .values({ key: 'creation.hierarchyReady', value: true })
        .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
        .execute()
      try {
        await run()
      } finally {
        if (held == null)
          await the
            .deleteFrom('system_settings')
            .where('key', '=', 'creation.hierarchyReady')
            .execute()
        else
          await the
            .updateTable('system_settings')
            .set({ value: held.value })
            .where('key', '=', 'creation.hierarchyReady')
            .execute()
      }
    }

    const statsOf = async (query: string, actor = cPlayer): Promise<any> =>
      (await ask(`/players/${userIdOfGumbo(cPlayer)}/stats${query}`, actor))
        .body

    it('counts a player’s game filed in another division of his team’s in his own, and offers only the divisions he counts in', async function () {
      const inC = await statsOf(`?divisionId=${world.c}`)
      expect(inC.games).equals(2)
      expect(inC.batting.ab).equals(7)
      const offered = inC.options.divisions.map(
        (division: any) => division.divisionId
      )
      expect(offered).to.have.members([world.c, world.d])
      const inB = await statsOf(`?divisionId=${world.b}`)
      expect(inB.games).equals(0)
      expect(inB.batting).equals(null)
    })

    it('opens the box score’s player on its game, with the game’s division and the side’s team', async function () {
      const body = await statsOf(
        `?divisionId=${world.b}&teamId=${world.teams.c1}`
      )
      expect(body.games).equals(1)
      expect(body.batting.ab).equals(4)
      expect(
        body.options.divisions.map((division: any) => division.divisionId)
      ).to.have.members([world.c, world.d])
    })

    it('shows his line to a member of the division the game is filed in', async function () {
      // A member of B alone reaches no team of his: only the game's own
      // division admits the line, which counts in C.
      const all = await statsOf('', bMember)
      expect(all.games).equals(1)
      expect(all.batting.ab).equals(4)
      const inC = await statsOf(`?divisionId=${world.c}`, bMember)
      expect(inC.games).equals(1)
      expect(inC.batting.ab).equals(4)
    })

    it('lists his game filed in B in C’s table, and not the B player’s lines', async function () {
      const { status, body } = await ask(`/divisions/${world.c}/stats`, cMember)
      expect(status).equals(200)
      const batters = new Map(
        body.batting.map((line: any) => [line.userId, line.ab])
      )
      expect(batters.get(userIdOfGumbo(cPlayer))).equals(7)
      expect(batters.has(userIdOfGumbo(bPlayer))).equals(false)
    })

    it('leaves the game filed in B out of C’s table for a member whose team only competes in C, after the cutover', async function () {
      const the = db!
      const table = async (): Promise<number | undefined> =>
        (
          (await ask(`/divisions/${world.c}/stats`, cMember)).body
            .batting as any[]
        ).find(line => line.userId === userIdOfGumbo(cPlayer))?.ab
      await afterCutover(async () => {
        // While C is c1's parent, its member reaches c1.
        expect(await table()).equals(7)
        await the
          .deleteFrom('division_team_parents')
          .where('division_id', '=', world.c)
          .where('team_id', '=', world.teams.c1)
          .execute()
        try {
          // Only the game filed in C admits his line now.
          expect(await table()).equals(3)
        } finally {
          await the
            .insertInto('division_team_parents')
            .values({ division_id: world.c, team_id: world.teams.c1 })
            .execute()
        }
      })
    })

    it('lists his plays in the game filed in B under C, each answering C', async function () {
      const plays = async (query: string, actor = cPlayer): Promise<any[]> =>
        (await ask(`/players/${userIdOfGumbo(cPlayer)}/plays${query}`, actor))
          .body
      const inC = await plays(`?divisionId=${world.c}`)
      expect(inC.map(play => play.eventId)).to.have.members([
        cbSingle,
        cbDouble
      ])
      expect(inC.map(play => play.divisionId)).deep.equals([world.c, world.c])
      expect(await plays(`?divisionId=${world.b}`)).deep.equals([])
      // A member of B alone sees them through the game's own division, and
      // each still answers the division it counts in.
      for (const query of ['', `?divisionId=${world.c}`]) {
        const seen = await plays(query, bMember)
        expect(seen.map(play => play.eventId)).to.have.members([
          cbSingle,
          cbDouble
        ])
        expect(seen.map(play => play.divisionId)).deep.equals([
          world.c,
          world.c
        ])
      }
    })

    it('shows the home side’s lines and plays to a member of the visitors’ division, when the game counts in both', async function () {
      const the = db!
      const { teams } = world
      const now = new Date()
      for (const countsInBoth of [true, false]) {
        const game = await addCrossover(the, world, {
          home: 'c1',
          away: 'b1',
          countsInBoth
        })
        const play = `${game}_single`
        try {
          await the
            .insertInto('game_player_stats')
            .values({
              id: makeId('gamePlayerStats'),
              game_id: game,
              gumbo_id: cPlayer,
              team_id: teams.c1,
              pa: 10,
              ab: 10,
              h: 1
            })
            .execute()
          await the
            .insertInto('events')
            .values({
              id: play,
              gameId: game,
              battingTeamId: teams.c1,
              hidden: false,
              startTime: new Date('2027-12-04T17:30:00Z'),
              createdAt: now,
              updatedAt: now,
              gumbo: JSON.stringify({
                about: { atBatIndex: 0, inning: 1, halfInning: 'bottom' },
                result: { eventType: 'single' },
                matchup: { batter: { id: cPlayer } }
              })
            })
            .execute()
          // A member of B alone: 4 at-bats are the game filed in B.
          const all = await statsOf('', bMember)
          expect(all.games).equals(countsInBoth ? 2 : 1)
          expect(all.batting.ab).equals(countsInBoth ? 14 : 4)
          const plays = (
            await ask(`/players/${userIdOfGumbo(cPlayer)}/plays`, bMember)
          ).body.map((each: any) => each.eventId)
          expect(plays).to.have.members([
            cbSingle,
            cbDouble,
            ...(countsInBoth ? [play] : [])
          ])
        } finally {
          await the.deleteFrom('events').where('id', '=', play).execute()
          await the
            .deleteFrom('game_player_stats')
            .where('game_id', '=', game)
            .execute()
          await the.deleteFrom('games').where('id', '=', game).execute()
        }
      }
    })

    it('counts a crossover in each team’s own division’s table and standings, exhibitions only when asked for', async function () {
      const the = db!
      const { teams } = world
      const game = await addCrossover(the, world, {
        home: 'd1',
        away: 'c1',
        countsInBoth: true,
        exhibition: true,
        score: [2, 6]
      })
      await the
        .insertInto('game_player_stats')
        .values({
          id: makeId('gamePlayerStats'),
          game_id: game,
          gumbo_id: cPlayer,
          team_id: teams.c1,
          pa: 10,
          ab: 10,
          h: 1
        })
        .execute()
      const table = async (query: string): Promise<number | undefined> =>
        (
          (await ask(`/divisions/${world.c}/stats${query}`, cMember)).body
            .batting as any[]
        ).find(line => line.userId === userIdOfGumbo(cPlayer))?.ab
      const played = async (query: string): Promise<number | undefined> =>
        (
          (await ask(`/divisions/${world.c}/standings${query}`, cMember))
            .body as any[]
        ).find(row => row.teamId === teams.c1)?.played
      try {
        expect(await table('')).equals(17)
        expect(await table('?includeExhibitions=true')).equals(17)
        expect(await table('?includeExhibitions=false')).equals(7)
        expect(await played('')).equals(1)
        expect(await played('?includeExhibitions=false')).equals(0)
        expect((await statsOf(`?divisionId=${world.c}`)).batting.ab).equals(17)
        expect(
          (await statsOf(`?divisionId=${world.c}&includeExhibitions=false`))
            .batting.ab
        ).equals(7)
        for (const path of [
          `/divisions/${world.c}/stats?includeExhibitions=yes`,
          `/players/${userIdOfGumbo(cPlayer)}/stats?includeExhibitions=yes`
        ])
          expect((await ask(path, cMember)).status, path).equals(400)
      } finally {
        await the
          .deleteFrom('game_player_stats')
          .where('game_id', '=', game)
          .execute()
        await the.deleteFrom('games').where('id', '=', game).execute()
      }
    })
  })
})

describe('one player’s figures by the games’ rules', function () {
  this.timeout(60000)
  const name = `teamstation_statsrules_${Date.now()}`
  const url = adminUrl.replace(/\/[^/]*$/, `/${name}`)
  const IPRIDE = softballGame({ homeRunLimit: 1 })
  const IPRIDE_FLAGS = statFlagsOf(IPRIDE.rules, IPRIDE.homeRunLimit)
  const divC = makeId('division')
  const divA = makeId('division')
  const majors = makeId('division')
  const minors = makeId('division')
  const hosts = makeId('team')
  const visitorsC = makeId('team')
  const visitorsA = makeId('team')
  const kim = mintUser()
  const lee = mintUser()
  /** The admin the division pages are read as: `visibleScopes` reads the row. */
  const boss = mintUser()
  /** iPride against C, iPride against A, then two Baseball games. */
  const vsC = makeId('game')
  const vsA = makeId('game')
  const majorsGame = makeId('game')
  const minorsGame = makeId('game')

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined
  let base = ''
  let server: ReturnType<express.Express['listen']> | undefined
  const statements: string[] = []

  const ask = async (path: string, actor: number | 'admin'): Promise<any> => {
    const res = await fetch(`${base}${path}`, {
      headers:
        actor === 'admin'
          ? { 'x-test-actor': String(boss), 'x-test-admin': 'true' }
          : { 'x-test-actor': String(actor) }
    })
    expect(res.status, path).equals(200)
    return await res.json()
  }
  /** The statements `gameStatRules` ran: the only reads of the locked rules. */
  const rulesReads = (): string[] =>
    statements.filter(statement => statement.includes('locked_rules'))

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await admin.query(`create database ${name}`)
    pool = new Pool({ connectionString: url })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
    const division = (
      id: string,
      divisionName: string
    ): {
      id: string
      name: string
      year: number
      starts_on: string
      ends_on: string
    } => ({
      id,
      name: divisionName,
      year: 2026,
      starts_on: '2026-03-01',
      ends_on: '2026-05-31'
    })
    await db
      .insertInto('divisions')
      .values([
        division(divC, 'Demo C'),
        division(divA, 'Demo A'),
        division(majors, 'Majors'),
        division(minors, 'Minors')
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: hosts, name: 'Demo Hosts' },
        { id: visitorsC, name: 'Demo Visitors C' },
        { id: visitorsA, name: 'Demo Visitors A' }
      ])
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(kim),
        legacyId: legacyId(kim),
        display_name: 'Kim Demo'
      },
      {
        id: userIdOfGumbo(lee),
        legacyId: legacyId(lee),
        display_name: 'Lee Demo'
      },
      {
        id: userIdOfGumbo(boss),
        legacyId: legacyId(boss),
        display_name: 'Demo Admin',
        is_admin: true
      }
    ])
    const game = (
      id: string,
      divisionId: string,
      away: string,
      rules: unknown,
      divisions: [string, string],
      startAt: string
    ): Record<string, unknown> => ({
      id,
      home_team_id: hosts,
      away_team_id: away,
      division_id: divisionId,
      start_at: new Date(startAt),
      status: 'final',
      locked_rules: JSON.stringify(rules),
      locked_at: new Date(startAt),
      home_division_id: divisions[0],
      away_division_id: divisions[1]
    })
    await db
      .insertInto('games')
      .values([
        game(
          vsC,
          divC,
          visitorsC,
          IPRIDE,
          [divC, divC],
          '2026-04-04T18:00:00Z'
        ),
        game(
          vsA,
          divC,
          visitorsA,
          IPRIDE,
          [divC, divA],
          '2026-04-11T18:00:00Z'
        ),
        game(
          majorsGame,
          majors,
          visitorsC,
          BASEBALL_GAME_RULES,
          [majors, minors],
          '2026-04-18T18:00:00Z'
        ),
        game(
          minorsGame,
          majors,
          visitorsA,
          BASEBALL_GAME_RULES,
          [majors, majors],
          '2026-04-25T18:00:00Z'
        )
      ] as never)
      .execute()
    const line = (
      gameId: string,
      user: number,
      ab: number,
      h: number,
      roe: number
    ): {
      id: string
      game_id: string
      gumbo_id: number
      team_id: string
      pa: number
      ab: number
      h: number
      singles: number
      extra: string
    } => ({
      id: makeId('gamePlayerStats'),
      game_id: gameId,
      gumbo_id: user,
      team_id: hosts,
      pa: ab,
      ab,
      h,
      singles: h,
      extra: JSON.stringify({ ...emptyStatExtras(), roe })
    })
    await db
      .insertInto('game_player_stats')
      .values([
        line(vsC, kim, 4, 2, 1),
        line(vsA, kim, 3, 1, 0),
        line(majorsGame, kim, 3, 1, 1),
        line(majorsGame, lee, 4, 1, 1),
        line(minorsGame, lee, 4, 2, 0)
      ])
      .execute()

    const spy: KyselyPlugin = {
      transformQuery: args => {
        statements.push(
          db!.getExecutor().compileQuery(args.node, args.queryId).sql
        )
        return args.node
      },
      transformResult: async args => args.result
    }
    const app = express()
    app.use((req, _res, next) => {
      const id = req.header('x-test-actor')
      if (id != null)
        req.actor = {
          userId: userIdOfGumbo(asUserId(id)),
          isAdmin: req.header('x-test-admin') === 'true',
          scopes: []
        }
      next()
    })
    app.use('/api/v1', statsRoutes(db.withPlugin(spy)))
    server = app.listen(0)
    const address = server.address()
    base =
      typeof address === 'object' && address != null
        ? `http://127.0.0.1:${address.port}/api/v1`
        : ''
  })

  after(async function () {
    server?.close()
    if (db != null) await db.destroy()
    else if (pool != null) await pool.end()
    if (admin != null) {
      await admin.query(`drop database if exists ${name}`)
      await admin.end()
    }
  })

  it('answers the union of the flags, MBA over the softball games, and a split by the opponent’s division', async function () {
    const body = await ask(`/players/${userIdOfGumbo(kim)}/stats`, kim)
    // Baseball's stealing and iPride's MBA, from games under both.
    expect(body.statFlags).deep.include({ stealing: true, mba: true })
    expect(body.statFlags.illegalPitch).equals(true)
    // (2 + 1 + 1 + 0) / 7, over the two iPride games only.
    expect(body.batting.rates.mba).equals(0.571)
    expect(body.byOpponentDivision).deep.equals([
      {
        divisionId: divA,
        divisionName: 'Demo A',
        startAt: '2026-04-11T18:00:00.000Z',
        ab: 3,
        h: 1,
        roe: 0,
        mba: 0.333
      },
      {
        divisionId: divC,
        divisionName: 'Demo C',
        startAt: '2026-04-04T18:00:00.000Z',
        ab: 4,
        h: 2,
        roe: 1,
        mba: 0.75
      }
    ])
    for (const key of ['mbaAb', 'mbaH', 'mbaRoe'])
      expect(body.batting).not.has.property(key)
    const keys = Object.keys(body)
    expect(keys.indexOf('statFlags')).lessThan(keys.indexOf('splits'))
    expect(keys.indexOf('byOpponentDivision')).lessThan(keys.indexOf('splits'))
    expect(keys.at(-1)).equals('splits')
  })

  it('answers iPride’s flags for the iPride games alone, and narrows by the opponent’s division', async function () {
    const body = await ask(
      `/players/${userIdOfGumbo(kim)}/stats?divisionId=${divC}`,
      kim
    )
    expect(body.statFlags).deep.equals(IPRIDE_FLAGS)
    const narrowed = await ask(
      `/players/${userIdOfGumbo(kim)}/stats?opponentDivisionId=${divA}`,
      kim
    )
    expect(narrowed.batting).deep.include({ ab: 3, h: 1 })
    expect(narrowed.byOpponentDivision).equals(undefined)
    const byId = await ask(
      `/players/${userIdOfGumbo(kim)}/stats?opponentDivisionId=${divC}`,
      kim
    )
    expect(byId.batting).deep.include({ ab: 4, h: 2 })
  })

  it('answers Baseball’s flags for the narrowed Baseball games, reading the rules in one query', async function () {
    statements.length = 0
    const body = await ask(
      `/players/${userIdOfGumbo(kim)}/stats?divisionId=${majors}`,
      kim
    )
    expect(body.statFlags).deep.equals(BASEBALL_STAT_FLAGS)
    expect(body.batting.rates).not.has.property('mba')
    expect(rulesReads()).has.length(1)
  })

  it('splits no Baseball games, whatever their divisions are called', async function () {
    const player = await ask(`/players/${userIdOfGumbo(lee)}/stats`, lee)
    expect(player.statFlags).deep.equals(BASEBALL_STAT_FLAGS)
    expect(player).not.has.property('byOpponentDivision')
    expect(player.batting.rates).not.has.property('mba')
    const division = await ask(`/divisions/${majors}/stats`, 'admin')
    expect(division.statFlags).deep.equals(BASEBALL_STAT_FLAGS)
    for (const line of division.batting) {
      expect(line).not.has.property('byOpponentDivision')
      expect(line.rates).not.has.property('mba')
    }
  })

  it('answers a division’s flags after its id, and a split batting line’s divisions', async function () {
    const body = await ask(`/divisions/${divC}/stats`, 'admin')
    expect(Object.keys(body).slice(0, 2)).deep.equals([
      'divisionId',
      'statFlags'
    ])
    expect(body.statFlags).deep.equals(IPRIDE_FLAGS)
    const line = body.batting.find(
      (each: { userId: string }) => each.userId === userIdOfGumbo(kim)
    )
    expect(line.rates.mba).equals(0.571)
    expect(
      line.byOpponentDivision.map(
        (entry: { divisionId: string }) => entry.divisionId
      )
    ).deep.equals([divA, divC])
    for (const key of ['mbaAb', 'mbaH', 'mbaRoe'])
      expect(line).not.has.property(key)
  })
})

describe('one player’s advanced figures', function () {
  this.timeout(120000)
  const world = advancedWorld('player_advanced')
  const read = async (player: number, query = ''): Promise<any> => {
    const { status, body } = await world.ask(
      `/players/${world.userId(player)}/stats${query}`
    )
    expect(status, query).equals(200)
    return body
  }
  /** Batter 1 in the game with pitches: a strikeout, a single after two
   * strikes, a double and a ground out. */
  const FULL = {
    qab: 2,
    pitchedPa: 4,
    ps: 10,
    twoStrikeThree: 1,
    ld: 1,
    gb: 2,
    hhb: 1,
    xbh: 1,
    tb: 3
  }
  const FULL_RATES = {
    qabPct: 0.5,
    bbPerK: 0,
    contactPct: 0.75,
    ldPct: 0.333,
    fbPct: 0,
    gbPct: 0.667,
    babip: 0.667,
    psPerPa: 2.5,
    twoStrikeThreePct: 0.25,
    sixPitchPct: 0
  }

  it('sums a career, its rates over the plays that have what each needs', async function () {
    const { batting, splits } = await read(1, '?advanced=true')
    expect(batting.pa).equals(5)
    // The walk whose pitches nobody recorded is a quality at-bat too.
    expect(batting.advanced).deep.include({ ...FULL, qab: 3 })
    expect(batting.advanced.rates).deep.equals({
      ...FULL_RATES,
      paPerBb: 5,
      bbPerK: 1
    })
    expect(splits.by).equals('team')
    expect(splits.batting[0].line.advanced).deep.equals(batting.advanced)

    const { pitching } = await read(11, '?advanced=true')
    expect(pitching.outs).equals(17)
    expect(pitching.advanced).deep.include({
      ipPitches: 56,
      ipOuts: 14,
      pitchedBf: 27,
      cleanInnings: 1,
      shortInnings: 2,
      noWalkInnings: 1,
      // One of them in the game without pitches.
      leadoffWalks: 3,
      leadoffWalksScored: 2,
      walksScored: 2
    })
    expect(pitching.advanced.rates).deep.include({ pPerIp: 12, pPerBf: 2.074 })
  })

  it('narrows to a division, a team and a year, in the total and its games', async function () {
    const full = `divisionId=${world.divisions.full}`
    for (const filter of [full, 'year=2026']) {
      const { batting, splits } = await read(1, `?${filter}&advanced=true`)
      expect(batting.advanced, filter).deep.include(FULL)
      expect(batting.advanced.rates, filter).deep.equals(FULL_RATES)
      expect(splits.by).equals('game')
      expect(splits.batting).to.have.length(1)
      expect(splits.batting[0].line.advanced).deep.equals(batting.advanced)
    }
    const { batting, splits } = await read(
      1,
      `?teamId=${world.away}&advanced=true`
    )
    expect(batting.advanced.qab).equals(3)
    expect(splits.batting.map((row: any) => row.line.advanced.qab)).deep.equals(
      [2, 1]
    )
  })

  it('answers none of it unless asked', async function () {
    for (const query of ['', '?year=2026', '?advanced=false']) {
      const { batting, pitching, splits } = await read(1, query)
      for (const line of [
        batting,
        pitching,
        ...[...splits.batting, ...splits.pitching].map((row: any) => row.line)
      ])
        expect(line, query).not.has.property('advanced')
    }
  })

  it('has LBFP on a pitcher’s game rows, and on nothing else', async function () {
    const games = await read(11, `?teamId=${world.home}`)
    expect(
      games.splits.pitching.map(({ line }: any) => [line.pitches, line.lbfp])
    ).deep.equals([
      [56, 55],
      [null, null]
    ])
    expect(games.pitching).not.has.property('lbfp')
    const career = await read(11)
    expect(career.splits.pitching[0].line).not.has.property('lbfp')
    expect(career.pitching).not.has.property('lbfp')
    for (const row of games.splits.batting)
      expect(row.line).not.has.property('lbfp')
  })

  it('reads a softball game’s ERA over its seven innings, and its advanced figures as any game’s', async function () {
    const full = `?divisionId=${world.divisions.full}&advanced=true`
    const { pitching: before } = await read(11, full)
    const rulesOf = async (rules: string | null): Promise<void> => {
      await world.db
        .updateTable('games')
        .set({
          locked_rules: rules,
          locked_at: rules == null ? null : new Date()
        })
        .where('id', '=', world.games.full)
        .execute()
    }
    await rulesOf(JSON.stringify(softballGame()))
    try {
      const { pitching } = await read(11, full)
      const innings = pitching.outs / 3
      expect(pitching.er).is.greaterThan(0)
      expect(pitching.rates.era).closeTo((7 * pitching.er) / innings, 0.005)
      expect(pitching.rates.era).not.equals(before.rates.era)
      expect(pitching.advanced).deep.equals(before.advanced)
    } finally {
      await rulesOf(null)
    }
  })
})
