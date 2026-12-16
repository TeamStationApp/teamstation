import { expect } from 'chai'
import express from 'express'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { asUserId, mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { jsonBody } from '../jsonBody'
import type { MediaContext } from '../media/mediaContext'
import { errorHandler } from '../middleware/withErrors'
import { divisionRoutes } from '../routes/divisions'
import { eventRoutes } from '../routes/events'
import { statsRoutes } from '../routes/stats'
import { teamRoutes } from '../routes/teams'
import { teamRecords } from './records'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_records_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const spring = makeId('division')
const fall = makeId('division')
const eagles = makeId('team')
const hawks = makeId('team')
const owls = makeId('team')
const idle = makeId('team')
const made = mintUserId(() => false)
const viewer = made.userId

const media: MediaContext = {
  ffmpegPath: 'ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'secret',
  publicUrl: 'http://127.0.0.1',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}

type Status = 'scheduled' | 'inProgress' | 'final'

describe('team records, read from the games', function () {
  this.timeout(60000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined
  let base = ''
  let server: ReturnType<express.Express['listen']> | undefined
  let day = 0

  async function game(
    home: string,
    away: string,
    divisionId: string | null,
    status: Status,
    homeScore: number | null,
    awayScore: number | null
  ): Promise<string> {
    const id = makeId('game')
    day += 1
    await db!
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: divisionId,
        start_at: new Date(Date.UTC(2026, 3, day)),
        status,
        home_score: homeScore,
        away_score: awayScore
      })
      .execute()
    return id
  }

  const ask = async (path: string): Promise<any> => {
    const res = await fetch(`${base}${path}`, {
      headers: { 'x-test-actor': String(viewer) }
    })
    expect(res.status, path).equals(200)
    return await res.json()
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

    const now = new Date()
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(viewer),
      legacyId: made.legacyId,
      display_name: 'Viewer View',
      first_name: 'Viewer',
      last_name: 'View',
      is_admin: true,
      created_at: now,
      updated_at: now
    })
    await db
      .insertInto('divisions')
      .values([
        {
          starts_on: `2026-03-01`,
          ends_on: `2026-05-31`,
          id: spring,
          name: 'Spring',
          year: 2026
        },
        {
          starts_on: `2025-03-01`,
          ends_on: `2025-05-31`,
          id: fall,
          name: 'Fall',
          year: 2025
        }
      ])
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: eagles, name: 'Eagles' },
        { id: hawks, name: 'Hawks' },
        { id: owls, name: 'Owls' },
        { id: idle, name: 'Idle' }
      ])
      .execute()
    await db
      .insertInto('division_teams')
      .values(
        [eagles, hawks, owls, idle].map(teamId => ({
          division_id: spring,
          team_id: teamId
        }))
      )
      .execute()

    // Spring: Eagles beat Hawks at home, Hawks beat Eagles away, Eagles and
    // Owls tie. Fall: Eagles lose to Owls. One division-less final. Then games
    // that must not count.
    await game(eagles, hawks, spring, 'final', 5, 2)
    await game(eagles, hawks, spring, 'final', 1, 3)
    await game(owls, eagles, spring, 'final', 4, 4)
    await game(owls, eagles, fall, 'final', 6, 0)
    await game(hawks, owls, null, 'final', 2, 1)
    await game(eagles, owls, spring, 'scheduled', null, null)
    await game(eagles, owls, spring, 'inProgress', 3, 1)
    await game(eagles, owls, spring, 'final', null, 2)

    const app = express()
    app.use(jsonBody)
    app.use((req, _res, next) => {
      const id = req.header('x-test-actor')
      if (id != null) {
        req.actor = {
          userId: userIdOfGumbo(asUserId(id)),
          isAdmin: true,
          scopes: []
        }
      }
      next()
    })
    app.use('/api/v1', teamRoutes(db, media))
    app.use('/api/v1', divisionRoutes(db, media))
    app.use('/api/v1', statsRoutes(db))
    app.use('/api/v1', eventRoutes(db))
    app.use(errorHandler)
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

  describe('teamRecords', function () {
    it('counts wins, losses, ties and runs from both sides of a game', async function () {
      const rows = await teamRecords(db!, { divisionId: spring })
      const of = (teamId: string): unknown =>
        rows.find(row => row.teamId === teamId)
      expect(of(eagles)).deep.equals({
        teamId: eagles,
        divisionId: spring,
        w: 1,
        l: 1,
        t: 1,
        runsFor: 10,
        runsAgainst: 9
      })
      expect(of(hawks)).deep.equals({
        teamId: hawks,
        divisionId: spring,
        w: 1,
        l: 1,
        t: 0,
        runsFor: 5,
        runsAgainst: 6
      })
      expect(of(owls)).deep.equals({
        teamId: owls,
        divisionId: spring,
        w: 0,
        l: 0,
        t: 1,
        runsFor: 4,
        runsAgainst: 4
      })
    })

    it('leaves out games that are not final, or final without both scores', async function () {
      const rows = await teamRecords(db!, {
        teamIds: [owls],
        divisionId: spring
      })
      expect(rows.map(row => [row.w, row.l, row.t])).deep.equals([[0, 0, 1]])
    })

    it('keeps one row per division, and a division-less row apart', async function () {
      const rows = await teamRecords(db!, { teamIds: [eagles] })
      const text = (a: string | null, b: string | null): number =>
        (a ?? '').localeCompare(b ?? '')
      expect(rows.map(row => row.divisionId).sort(text)).deep.equals(
        [spring, fall].sort(text)
      )
      const none = await teamRecords(db!, { divisionId: null })
      expect(
        none
          .map(row => `${row.teamId} ${row.w}-${row.l}`)
          .sort((a, b) => a.localeCompare(b))
      ).deep.equals(
        [`${hawks} 1-0`, `${owls} 0-1`].sort((a, b) => a.localeCompare(b))
      )
      expect(none.every(row => row.divisionId == null)).equals(true)
    })

    it('gives each side of a crossover its own division’s record, or both the one it is filed in', async function () {
      const home = makeId('team')
      const away = makeId('team')
      await db!
        .insertInto('teams')
        .values([
          { id: home, name: 'Crossing Home' },
          { id: away, name: 'Crossing Away' }
        ])
        .execute()
      const id = await game(home, away, spring, 'final', 5, 2)
      const played = async (
        divisionId?: string
      ): Promise<Record<string, string>> =>
        Object.fromEntries(
          (await teamRecords(db!, { teamIds: [home, away], divisionId })).map(
            row => [
              row.teamId === home ? 'home' : 'away',
              `${row.divisionId === spring ? 'spring' : 'fall'} ${row.w}-${row.l}`
            ]
          )
        )
      try {
        await db!
          .updateTable('games')
          .set({ cross_division_id: fall, counts_in_both: true })
          .where('id', '=', id)
          .execute()
        const own = { home: 'spring 1-0', away: 'fall 0-1' }
        expect(await played()).deep.equals(own)
        expect(await played(spring)).deep.equals({ home: own.home })
        expect(await played(fall)).deep.equals({ away: own.away })
        await db!
          .updateTable('games')
          .set({ counts_in_both: false })
          .where('id', '=', id)
          .execute()
        const filed = { home: 'spring 1-0', away: 'spring 0-1' }
        expect(await played()).deep.equals(filed)
        expect(await played(spring)).deep.equals(filed)
        expect(await played(fall)).deep.equals({})
      } finally {
        await db!.deleteFrom('games').where('id', '=', id).execute()
        await db!.deleteFrom('teams').where('id', 'in', [home, away]).execute()
      }
    })

    it('filters by team, answers nobody for an empty list, and has no row for a team that never finished a game', async function () {
      expect(await teamRecords(db!, { teamIds: [] })).deep.equals([])
      expect(await teamRecords(db!, { teamIds: [idle] })).deep.equals([])
      const two = await teamRecords(db!, {
        teamIds: [hawks, owls],
        divisionId: spring
      })
      expect(
        two.map(row => row.teamId).sort((a, b) => a.localeCompare(b))
      ).deep.equals([hawks, owls].sort((a, b) => a.localeCompare(b)))
    })
  })

  describe('official results', function () {
    const summer = makeId('division')
    const noResult: GameRulesForGame = {
      ...BASEBALL_GAME_RULES,
      rules: { ...BASEBALL_GAME_RULES.rules, doubleForfeit: 'noResult' }
    }
    const exhibitionRules: GameRulesForGame = {
      ...BASEBALL_GAME_RULES,
      exhibition: true
    }
    /** Two new teams of the summer division, which play only each other. */
    const pair = async (name: string): Promise<[string, string]> => {
      const teams: [string, string] = [makeId('team'), makeId('team')]
      await db!
        .insertInto('teams')
        .values([
          { id: teams[0], name: `${name} Home` },
          { id: teams[1], name: `${name} Away` }
        ])
        .execute()
      return teams
    }
    /** A final game of the summer division with these columns. */
    const final = async (
      home: string,
      away: string,
      values: {
        homeScore?: number | null
        awayScore?: number | null
        forfeiter?: string
        official?: [number, number]
        double?: boolean
        rules?: GameRulesForGame | null
        exhibition?: boolean
      }
    ): Promise<string> => {
      const id = await game(
        home,
        away,
        summer,
        'final',
        values.homeScore ?? null,
        values.awayScore ?? null
      )
      await db!
        .updateTable('games')
        .set({
          locked_rules:
            values.rules == null ? null : JSON.stringify(values.rules),
          exhibition: values.exhibition ?? false,
          ...(values.forfeiter != null
            ? {
                official_result: 'forfeit',
                forfeiting_team_id: values.forfeiter,
                official_home_score: values.official![0],
                official_away_score: values.official![1]
              }
            : values.double === true
              ? {
                  official_result: 'doubleForfeit',
                  official_home_score: 0,
                  official_away_score: 0
                }
              : {})
        })
        .where('id', '=', id)
        .execute()
      return id
    }
    const recordOf = async (
      teamId: string,
      options: { includeExhibitions?: boolean } = {}
    ): Promise<unknown> => {
      const rows = await teamRecords(db!, {
        teamIds: [teamId],
        divisionId: summer,
        ...options
      })
      return rows.map(({ w, l, t, runsFor, runsAgainst }) => ({
        w,
        l,
        t,
        runsFor,
        runsAgainst
      }))[0]
    }
    const record = (
      w: number,
      l: number,
      t: number,
      runsFor: number,
      runsAgainst: number
    ): unknown => ({ w, l, t, runsFor, runsAgainst })

    before(async function () {
      await db!
        .insertInto('divisions')
        .values({
          starts_on: '2026-06-01',
          ends_on: '2026-08-31',
          id: summer,
          name: 'Summer',
          year: 2026
        })
        .execute()
    })

    it('counts a 7–0 forfeit with no plays as a win 7–0 for the other team and a loss 0–7 for the forfeiter', async function () {
      const [home, away] = await pair('Unplayed')
      await final(home, away, {
        forfeiter: away,
        official: [7, 0],
        rules: BASEBALL_GAME_RULES
      })
      expect(await recordOf(home)).deep.equals(record(1, 0, 0, 7, 0))
      expect(await recordOf(away)).deep.equals(record(0, 1, 0, 0, 7))
    })

    it('counts the official 7–0 of a forfeit of a game the forfeiter played 9–4, not the played score', async function () {
      const [home, away] = await pair('Played')
      await final(home, away, {
        homeScore: 9,
        awayScore: 4,
        forfeiter: home,
        official: [0, 7],
        rules: BASEBALL_GAME_RULES
      })
      expect(await recordOf(home)).deep.equals(record(0, 1, 0, 0, 7))
      expect(await recordOf(away)).deep.equals(record(1, 0, 0, 7, 0))
    })

    it('counts a lossForBoth double forfeit as one loss each with no runs, a noResult one for nobody, and a tie still as a tie', async function () {
      const [home, away] = await pair('Double')
      await final(home, away, { double: true, rules: BASEBALL_GAME_RULES })
      expect(await recordOf(home)).deep.equals(record(0, 1, 0, 0, 0))
      expect(await recordOf(away)).deep.equals(record(0, 1, 0, 0, 0))

      const [first, second] = await pair('Nobody')
      await final(first, second, { double: true, rules: noResult })
      expect(await recordOf(first)).equals(undefined)
      expect(await recordOf(second)).equals(undefined)
      await final(first, second, { homeScore: 3, awayScore: 3 })
      expect(await recordOf(first)).deep.equals(record(0, 0, 1, 3, 3))
      expect(await recordOf(second)).deep.equals(record(0, 0, 1, 3, 3))
    })

    it('leaves out a game whose locked rules say exhibition, like a flagged one, without exhibitions, and still counts a played game with no lock', async function () {
      const [home, away] = await pair('Exhibition')
      await final(home, away, {
        homeScore: 4,
        awayScore: 1,
        rules: exhibitionRules
      })
      await final(home, away, {
        homeScore: 6,
        awayScore: 2,
        exhibition: true
      })
      await final(home, away, { homeScore: 1, awayScore: 2, rules: null })
      expect(await recordOf(home)).deep.equals(record(2, 1, 0, 11, 5))
      expect(await recordOf(home, { includeExhibitions: false })).deep.equals(
        record(0, 1, 0, 1, 2)
      )
      expect(await recordOf(away, { includeExhibitions: false })).deep.equals(
        record(1, 0, 0, 2, 1)
      )
    })

    it('counts the played result of a final game with no official result locked under noResult rules, in every call', async function () {
      const [home, away] = await pair('Locked')
      await final(home, away, { homeScore: 5, awayScore: 2, rules: noResult })
      for (const includeExhibitions of [undefined, true, false]) {
        const options = includeExhibitions == null ? {} : { includeExhibitions }
        expect(await recordOf(home, options)).deep.equals(record(1, 0, 0, 5, 2))
        expect(await recordOf(away, options)).deep.equals(record(0, 1, 0, 2, 5))
      }
      const all = await teamRecords(db!, { divisionId: summer })
      expect(all.find(row => row.teamId === home)).deep.include({ w: 1 })
    })
  })

  describe('the routes that show a record', function () {
    it('gives each team on /teams its newest division’s record', async function () {
      const teams: Array<{ id: string; record: any }> = await ask('/teams')
      const eaglesRow = teams.find(team => team.id === eagles)
      expect(eaglesRow?.record).deep.equals({
        w: 1,
        l: 1,
        t: 1,
        divisionName: 'Spring'
      })
      expect(teams.find(team => team.id === idle)?.record).equals(null)
    })

    it('gives each side of a game its record in that game’s division', async function () {
      const gameId = await game(hawks, eagles, spring, 'scheduled', null, null)
      const body = await ask(`/games/${gameId}`)
      expect(body.homeRecord).equals('1–1')
      expect(body.awayRecord).equals('1–1–1')
    })

    it('shows a record on the division’s team list, and none for a team with no finished game', async function () {
      const teams: Array<{ id: string; record: any }> = await ask(
        `/divisions/${spring}/teams`
      )
      expect(teams.find(team => team.id === hawks)?.record).deep.equals({
        w: 1,
        l: 1,
        t: 0,
        divisionName: null
      })
      expect(teams.find(team => team.id === idle)?.record).equals(null)
    })

    it('sorts the standings by winning percentage, then run differential', async function () {
      const table: Array<{ teamId: string; teamName: string }> = await ask(
        `/divisions/${spring}/standings`
      )
      // Ties count half: all three have .500; differential then name orders them.
      expect(table.map(row => row.teamName)).deep.equals([
        'Eagles',
        'Owls',
        'Hawks',
        'Idle'
      ])
    })

    it('breaks a tie in winning percentage on run differential', async function () {
      const summer = makeId('division')
      const [p, q, r, s] = ['P', 'Q', 'R', 'S'].map(() => makeId('team'))
      await db!
        .insertInto('divisions')
        .values({
          starts_on: `2024-03-01`,
          ends_on: `2024-05-31`,
          id: summer,
          name: 'Summer',
          year: 2024
        })
        .execute()
      await db!
        .insertInto('teams')
        .values([
          { id: p, name: 'P' },
          { id: q, name: 'Q' },
          { id: r, name: 'R' },
          { id: s, name: 'S' }
        ])
        .execute()
      await db!
        .insertInto('division_teams')
        .values(
          [p, q, r, s].map(teamId => ({ division_id: summer, team_id: teamId }))
        )
        .execute()
      // P and R both 1–0, P by ten and R by one; S and Q both 0–1.
      await game(p, q, summer, 'final', 10, 0)
      await game(r, s, summer, 'final', 2, 1)
      const table: Array<{ teamName: string }> = await ask(
        `/divisions/${summer}/standings`
      )
      expect(table.map(row => row.teamName)).deep.equals(['P', 'R', 'S', 'Q'])
    })

    /** Posts one play that ends the game with this score, as a scorer does. */
    async function postFinal(
      gameId: string,
      homeScore: number,
      awayScore: number
    ): Promise<void> {
      const res = await fetch(`${base}/games/${gameId}/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-test-actor': String(viewer)
        },
        body: JSON.stringify({
          plays: [
            {
              about: { atBatIndex: 0 },
              result: { eventType: 'final_score', awayScore, homeScore }
            }
          ],
          source: { system: 'teamstation' }
        })
      })
      expect(res.status).equals(200)
    }

    it('moves every record the moment a posted game becomes final', async function () {
      const gameId = await game(hawks, owls, spring, 'scheduled', null, null)
      await postFinal(gameId, 9, 1)

      const page = await ask(`/games/${gameId}`)
      expect(page.homeRecord).equals('2–1')
      expect(page.awayRecord).equals('0–1–1')

      const table: Array<{ teamName: string; w: number; l: number }> =
        await ask(`/divisions/${spring}/standings`)
      expect(table[0]).deep.include({ teamName: 'Hawks', w: 2, l: 1 })
      const teams: Array<{ id: string; record: any }> = await ask(
        `/divisions/${spring}/teams`
      )
      expect(teams.find(team => team.id === owls)?.record).deep.include({
        w: 0,
        l: 1,
        t: 1
      })
      const listed: Array<{ id: string; record: any }> = await ask('/teams')
      expect(listed.find(team => team.id === hawks)?.record).deep.include({
        w: 2,
        l: 1
      })
    })

    it('reorders the standings when a later game is posted', async function () {
      const before: Array<{ teamName: string }> = await ask(
        `/divisions/${spring}/standings`
      )
      // Hawks .667, Eagles .500, Owls .250.
      expect(before.map(row => row.teamName)).deep.equals([
        'Hawks',
        'Eagles',
        'Owls',
        'Idle'
      ])
      const gameId = await game(owls, eagles, spring, 'scheduled', null, null)
      await postFinal(gameId, 6, 0)
      // Owls 1–1–1 is .500 and Eagles 1–2–1 is .375.
      const after: Array<{ teamName: string }> = await ask(
        `/divisions/${spring}/standings`
      )
      expect(after.map(row => row.teamName)).deep.equals([
        'Hawks',
        'Owls',
        'Eagles',
        'Idle'
      ])
    })
  })
})
