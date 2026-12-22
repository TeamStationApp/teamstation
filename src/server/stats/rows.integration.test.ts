import { expect } from 'chai'
import express from 'express'
import type { KyselyPlugin } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { emptyAdvancedStats } from '../../common/advancedStats'
import { divisionStandings } from '../../common/divisionStandings'
import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { shortNames } from '../../common/names'
import { emptyStatExtras } from '../../common/statExtras'
import { BASEBALL_STAT_FLAGS, statFlagsOf } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  addCrossover,
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { softballGame } from '../../test/softballRules'
import { statsDatabase } from '../../test/statsDatabase'
import type { MediaContext } from '../media/mediaContext'
import { errorHandler } from '../middleware/withErrors'
import { statsRoutes } from '../routes/stats'
import { teamRoutes } from '../routes/teams'
import {
  battingLines,
  battingRates,
  pitchingLines,
  pitchingRates,
  withGameRules
} from '../stats'
import { divisionParticipants, divisionResults } from './divisionTeams'
import { gameStatRules, statRows, teamStatRows } from './rows'
import { statSplits } from './splits'

interface Spied {
  db: ReturnType<typeof statsDatabase>['db']
  sql: string[]
}
/** The database, with every statement it runs written down. */
function spiedOn(fixture: ReturnType<typeof statsDatabase>): Spied {
  const sql: string[] = []
  const executor = fixture.db.getExecutor()
  const plugin: KyselyPlugin = {
    transformQuery: args => {
      sql.push(executor.compileQuery(args.node, args.queryId).sql)
      return args.node
    },
    transformResult: async args => args.result
  }
  return { db: fixture.db.withPlugin(plugin), sql }
}

describe('stat rows', function () {
  this.timeout(60000)
  const fixture = statsDatabase('rows')
  // A player imported once with no name, and later merged into their own row.
  const placeholder = mintUserId(() => false)

  before(async function () {
    const { db, ids } = fixture
    await db
      .updateTable('users')
      .set({
        first_name: 'Ted',
        last_name: 'Williams',
        display_name: 'Ted Williams'
      })
      .where('id', '=', userIdOfGumbo(ids[0]))
      .execute()
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(placeholder.userId),
      legacyId: placeholder.legacyId,
      display_name: 'Unknown player',
      merged_into: userIdOfGumbo(ids[0])
    })
    await db
      .insertInto('game_player_stats')
      .values([
        // Written first, under the row that has since closed.
        {
          id: 'gps_placeholder',
          game_id: 'gam_demo',
          team_id: 'tem_home',
          gumbo_id: placeholder.userId,
          pa: 2,
          ab: 2,
          h: 1
        },
        {
          id: 'gps_own',
          game_id: 'gam_demo',
          team_id: 'tem_home',
          gumbo_id: ids[0],
          pa: 3,
          ab: 3,
          h: 2
        },
        {
          id: 'gps_other',
          game_id: 'gam_demo',
          team_id: 'tem_home',
          gumbo_id: ids[1],
          pa: 1,
          ab: 1
        }
      ])
      .execute()
  })

  it('groups a merge chain into one game or division line and recomputes rates from counts', async function () {
    const { db, ids } = fixture
    const earlier = mintUserId(() => false)
    await insertFixtureUsers(db, {
      id: userIdOfGumbo(earlier.userId),
      legacyId: earlier.legacyId,
      display_name: 'Ted Williams',
      merged_into: userIdOfGumbo(placeholder.userId)
    })
    await db
      .insertInto('game_player_stats')
      .values({
        id: 'gps_chain',
        game_id: 'gam_demo',
        team_id: 'tem_home',
        gumbo_id: earlier.userId,
        pa: 4,
        ab: 4,
        h: 0,
        pitch_outs: 3,
        pitch_er: 2
      })
      .execute()
    await db
      .updateTable('game_player_stats')
      .set({ pitch_outs: 6, pitch_er: 1 })
      .where('id', '=', 'gps_own')
      .execute()
    const before = await db
      .selectFrom('game_player_stats')
      .selectAll()
      .orderBy('id')
      .execute()
    for (const filter of [
      { gameId: 'gam_demo' },
      { divisionId: 'sea_demo', teamId: 'tem_home' }
    ]) {
      const rows = await statRows(db, filter)
      const batting = battingLines(rows).filter(
        row => row.userId === userIdOfGumbo(ids[0])
      )
      expect(batting).has.length(1)
      expect(batting[0]).includes({ ab: 9, h: 3 })
      expect(battingRates(batting[0]).avg).equals(0.333)
      const pitching = pitchingLines(rows).filter(
        row => row.userId === userIdOfGumbo(ids[0])
      )
      expect(pitching).has.length(1)
      expect(pitching[0]).includes({ outs: 9, er: 3 })
      expect(pitchingRates(pitching[0]).era).equals(6)
    }
    expect(
      await db
        .selectFrom('game_player_stats')
        .selectAll()
        .orderBy('id')
        .execute()
    ).deep.equals(before)
    await db
      .deleteFrom('game_player_stats')
      .where('id', '=', 'gps_chain')
      .execute()
  })

  it('names a row written under a merged-away user as the person it became', async function () {
    const { db, ids } = fixture
    const rows = await statRows(db, { teamId: 'tem_home' })
    const named = rows
      .map(row => [row.userId, row.firstName, row.lastName, row.displayName])
      .sort((a, b) => String(a[3]).localeCompare(String(b[3])))
    expect(named).deep.equals([
      [userIdOfGumbo(ids[1]), null, null, 'Demo Player 1'],
      [userIdOfGumbo(ids[0]), 'Ted', 'Williams', 'Ted Williams'],
      [userIdOfGumbo(ids[0]), 'Ted', 'Williams', 'Ted Williams']
    ])
    // The name a team's table shows, which is the first of a person's rows.
    const names = shortNames(
      rows.map(row => ({
        id: row.userId,
        firstName: row.firstName,
        lastName: row.lastName,
        displayName: row.displayName
      }))
    )
    expect(names.get(userIdOfGumbo(ids[0]))).equals('Ted W')
  })
  describe('a game between teams of two divisions', function () {
    // A C player on c1, a B player on b1 and an external player on x.
    const cPlayer = mintUserId(() => false)
    const bPlayer = mintUserId(() => false)
    const xPlayer = mintUserId(() => false)
    let world: CrossDivisionWorld

    /** Each line of the world's games: its game, its player and its division. */
    const lines = async (
      filter: Parameters<typeof statRows>[1]
    ): Promise<Array<[string, number, string | null]>> =>
      (await statRows(fixture.db, filter))
        .filter(row => Object.values(world.games).includes(row.gameId))
        .map(row => [row.gameId, row.gumboId, row.divisionId])

    before(async function () {
      const { db } = fixture
      world = await crossDivisionWorld(db, 'rows')
      await insertFixtureUsers(
        db,
        [cPlayer, bPlayer, xPlayer].map((user, at) => ({
          id: userIdOfGumbo(user.userId),
          legacyId: user.legacyId,
          display_name: `Cross Player ${at}`
        }))
      )
      // The game's own division's innings: B's apart from C's.
      await db
        .updateTable('divisions')
        .set({ era_innings: 9 })
        .where('id', '=', world.b)
        .execute()
      await db
        .updateTable('divisions')
        .set({ era_innings: 7 })
        .where('id', '=', world.c)
        .execute()
      const { games, teams } = world
      const line = (
        gameId: string,
        team: string,
        user: number
      ): {
        id: string
        game_id: string
        team_id: string
        gumbo_id: number
        pa: number
        ab: number
        h: number
      } => ({
        id: `gps_${gameId}_${user}`,
        game_id: gameId,
        team_id: team,
        gumbo_id: user,
        pa: 3,
        ab: 3,
        h: 1
      })
      await db
        .insertInto('game_player_stats')
        .values([
          line(games.cbInB, teams.c1, cPlayer.userId),
          line(games.bcInC, teams.c1, cPlayer.userId),
          line(games.cxInC, teams.c1, cPlayer.userId),
          line(games.cdInD, teams.c1, cPlayer.userId),
          line(games.cbInB, teams.b1, bPlayer.userId),
          line(games.bcInC, teams.b1, bPlayer.userId),
          line(games.cxInC, teams.x, xPlayer.userId)
        ])
        .execute()
    })

    it('counts each line in its team’s division, an external opponent’s in the game’s', async function () {
      const { games } = world
      expect(await lines({ divisionId: world.c })).to.have.deep.members([
        [games.bcInC, cPlayer.userId, world.c],
        [games.cbInB, cPlayer.userId, world.c],
        [games.cxInC, cPlayer.userId, world.c],
        [games.cxInC, xPlayer.userId, world.c]
      ])
      // The B player's lines count in B, the one filed in C too.
      expect(await lines({ divisionId: world.b })).to.have.deep.members([
        [games.bcInC, bPlayer.userId, world.b],
        [games.cbInB, bPlayer.userId, world.b]
      ])
      expect(await lines({ divisionId: world.d })).deep.equals([
        [games.cdInD, cPlayer.userId, world.d]
      ])
    })

    it('names the division a line counts in, and keeps the game’s own for its ERA', async function () {
      const rows = await statRows(fixture.db, { gameId: world.games.cbInB })
      const of = (user: number): (typeof rows)[number] => {
        const row = rows.find(each => each.gumboId === user)
        if (row == null) throw new Error(`no line for ${user}`)
        return row
      }
      expect(of(cPlayer.userId)).includes({
        divisionId: world.c,
        divisionName: 'Division C',
        divisionYear: 2027,
        gameDivisionId: world.b,
        eraInnings: 9
      })
      expect(of(bPlayer.userId)).includes({
        divisionId: world.b,
        divisionName: 'Division B',
        gameDivisionId: world.b,
        eraInnings: 9
      })
    })

    it('holds a team’s games filed elsewhere in its division’s table', async function () {
      const { games, teams } = world
      expect(
        await lines({ teamId: teams.c1, divisionId: world.c })
      ).to.have.deep.members([
        [games.bcInC, cPlayer.userId, world.c],
        [games.cbInB, cPlayer.userId, world.c],
        [games.cxInC, cPlayer.userId, world.c]
      ])
    })

    it('keeps a team’s lines from games filed in the division a filter names with the team', async function () {
      const { games, teams } = world
      // The Team screen's read when c1's newest game is filed in B.
      expect(
        await lines({ teamId: teams.c1, divisionId: world.b })
      ).deep.equals([[games.cbInB, cPlayer.userId, world.c]])
      expect(
        await lines({ teamId: teams.b1, divisionId: world.c })
      ).deep.equals([[games.bcInC, bPlayer.userId, world.b]])
      // With no team, only what counts in the division.
      expect(
        (await lines({ divisionId: world.b })).map(([, user]) => user)
      ).not.include(cPlayer.userId)
    })

    it('counts a crossover’s lines in each team’s own division, or all where it is filed, and leaves out exhibitions when asked', async function () {
      const { db } = fixture
      const { teams } = world
      for (const [countsInBoth, exhibition] of [
        [true, false],
        [false, false],
        [true, true]
      ] as const) {
        const game = await addCrossover(db, world, {
          home: 'd1',
          away: 'c1',
          countsInBoth,
          exhibition
        })
        const awayDivision = countsInBoth ? world.c : world.d
        await db
          .insertInto('game_player_stats')
          .values(
            [
              { team: teams.c1, user: cPlayer.userId },
              { team: teams.d1, user: xPlayer.userId }
            ].map(({ team, user }) => ({
              id: `gps_${game}_${user}`,
              game_id: game,
              team_id: team,
              gumbo_id: user,
              pa: 3,
              ab: 3,
              h: 1
            }))
          )
          .execute()
        const read = async (
          filter: Parameters<typeof statRows>[1]
        ): Promise<Array<[number, string | null, string | null]>> =>
          (await statRows(db, filter))
            .filter(row => row.gameId === game)
            .map(row => [row.gumboId, row.divisionId, row.divisionName])
        const named = (id: string): string =>
          id === world.c ? 'Division C' : 'Division D'
        const away = [cPlayer.userId, awayDivision, named(awayDivision)]
        const home = [xPlayer.userId, world.d, 'Division D']
        try {
          expect(await read({ gameId: game })).to.have.deep.members([
            away,
            home
          ])
          expect(await read({ divisionId: world.d })).to.have.deep.members(
            countsInBoth ? [home] : [home, away]
          )
          expect(await read({ divisionId: world.c })).deep.equals(
            countsInBoth ? [away] : []
          )
          expect(
            await read({ divisionId: world.d, includeExhibitions: false })
          ).length(exhibition ? 0 : countsInBoth ? 1 : 2)
          expect(
            await read({ gameId: game, includeExhibitions: false })
          ).length(exhibition ? 0 : 2)
        } finally {
          await db
            .deleteFrom('game_player_stats')
            .where('game_id', '=', game)
            .execute()
          await db.deleteFrom('games').where('id', '=', game).execute()
        }
      }
    })

    it('keeps a crossover’s stats, standings and splits in its two divisions once either team has moved to a third', async function () {
      const { db } = fixture
      const { teams } = world
      const move = async (divisionId: string): Promise<void> => {
        await db
          .deleteFrom('division_teams')
          .where('team_id', '=', teams.c1)
          .execute()
        await db
          .insertInto('division_teams')
          .values({ division_id: divisionId, team_id: teams.c1 })
          .execute()
      }
      for (const [home, away] of [
        ['c1', 'd1'],
        ['d1', 'c1']
      ] as const) {
        const game = await addCrossover(db, world, {
          home,
          away,
          countsInBoth: true,
          score: [5, 3]
        })
        await db
          .insertInto('game_player_stats')
          .values({
            id: `gps_${game}`,
            game_id: game,
            team_id: teams.c1,
            gumbo_id: cPlayer.userId,
            pa: 1,
            ab: 1,
            h: 1
          })
          .execute()
        await db
          .insertInto('plate_appearances')
          .values({
            id: `pap_${game}`,
            game_id: game,
            is_pa: true,
            at_bat_index: 0,
            inning: 1,
            half_inning: home === 'c1' ? 'bottom' : 'top',
            batter_gumbo_id: cPlayer.userId,
            pitcher_gumbo_id: null,
            batting_team_id: teams.c1,
            pitching_team_id: teams.d1,
            outs_before: 0,
            ab: 1,
            h: 1,
            singles: 1
          })
          .execute()
        /** The divisions where c1's part of it is, by each way of reading. */
        const where = async (): Promise<Record<string, string[]>> => {
          const stats: string[] = []
          const standings: string[] = []
          for (const id of [world.b, world.c, world.d]) {
            const rows = await statRows(db, { divisionId: id })
            if (rows.some(row => row.gameId === game)) stats.push(id)
            // D lists c1 too, as a visitor in a game entered by hand there.
            const table = divisionStandings(
              (await divisionParticipants(db, id)).teams,
              await divisionResults(db, id)
            )
            if (table.some(row => row.teamId === teams.c1 && row.played === 1))
              standings.push(id)
          }
          const splits = await statSplits(
            db,
            { isAdmin: true, teamIds: new Set(), divisionIds: new Set() },
            {
              perspective: 'batting',
              groupBy: ['division'],
              filter: { teamId: teams.c1 },
              limit: 10
            }
          )
          return {
            stats,
            standings,
            splits: splits.map(row => String(row.divisionId))
          }
        }
        const inC = {
          stats: [world.c],
          standings: [world.c],
          splits: [world.c]
        }
        try {
          expect(await where(), home).deep.equals(inC)
          await move(world.b)
          expect(await where(), home).deep.equals(inC)
        } finally {
          await move(world.c)
          for (const table of [
            'plate_appearances',
            'game_player_stats'
          ] as const)
            await db.deleteFrom(table).where('game_id', '=', game).execute()
          await db.deleteFrom('games').where('id', '=', game).execute()
        }
      }
    })
  })
})

describe('stat rows by the game’s locked rules', function () {
  this.timeout(60000)
  const fixture = statsDatabase('rowsrules')
  const IPRIDE = softballGame({ homeRunLimit: 1 })
  /** Two games against C, one against A, one locked Baseball, and `gam_demo` unlocked. */
  const CC = 'gam_rules_cc'
  const CA = 'gam_rules_ca'
  const BASE = 'gam_rules_baseball'

  const spied = (): Spied => spiedOn(fixture)

  before(async function () {
    const { db, ids } = fixture
    await db
      .insertInto('leagues')
      .values({ id: 'lea_rules', name: 'Demo Rules League', era_innings: 9 })
      .execute()
    await db
      .insertInto('divisions')
      .values([
        {
          id: 'div_rules_c',
          name: 'Demo C',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-05-31',
          league_id: 'lea_rules',
          era_innings: 5
        },
        {
          id: 'div_rules_a',
          name: 'Demo A',
          year: 2026,
          starts_on: '2026-03-01',
          ends_on: '2026-05-31',
          league_id: 'lea_rules'
        }
      ])
      .execute()
    const game = (
      id: string,
      rules: unknown,
      away: string | null
    ): Record<string, unknown> => ({
      id,
      start_at: new Date('2026-04-01T18:00:00Z'),
      home_team_id: 'tem_home',
      away_team_id: 'tem_away',
      division_id: 'div_rules_c',
      locked_rules: JSON.stringify(rules),
      locked_at: new Date('2026-04-01T18:00:00Z'),
      home_division_id: away == null ? null : 'div_rules_c',
      away_division_id: away
    })
    await db
      .insertInto('games')
      .values([
        game(CC, IPRIDE, 'div_rules_c'),
        game(CA, IPRIDE, 'div_rules_a'),
        game(BASE, BASEBALL_GAME_RULES, null)
      ] as never)
      .execute()
    await db
      .insertInto('game_player_stats')
      .values(
        [CC, CA, BASE].map(gameId => ({
          id: `gps_${gameId}`,
          game_id: gameId,
          team_id: 'tem_home',
          gumbo_id: ids[2],
          pa: 3,
          ab: 3,
          h: 1,
          pitch_outs: 3,
          pitch_er: 1
        }))
      )
      .execute()
    await db
      .insertInto('game_team_stats')
      .values({
        game_id: CC,
        team_id: 'tem_away',
        pitch_r: 2,
        pitch_er: 1,
        extra: JSON.stringify({ autoOuts: 1 }),
        computed_at: new Date()
      })
      .execute()
  })

  it('narrows to the games against a division, each row naming the other side’s', async function () {
    const user = userIdOfGumbo(fixture.ids[2])
    const all = await statRows(fixture.db, { userId: user })
    const byGame = new Map(all.map(row => [row.gameId, row]))
    expect(byGame.get(CA)).deep.include({
      opponentDivisionId: 'div_rules_a',
      opponentDivisionName: 'Demo A'
    })
    expect(byGame.get(CC)).deep.include({
      opponentDivisionId: 'div_rules_c',
      opponentDivisionName: 'Demo C'
    })
    expect(byGame.get(BASE)).deep.include({
      opponentDivisionId: null,
      opponentDivisionName: null
    })
    const byId = await statRows(fixture.db, {
      userId: user,
      opponentDivisionId: 'div_rules_c'
    })
    expect(byId.map(row => row.gameId)).deep.equals([CC])
  })

  it('reads no rules in the rows query', async function () {
    const { db, sql } = spied()
    await statRows(db, { userId: userIdOfGumbo(fixture.ids[2]) })
    expect(sql.length).greaterThan(0)
    for (const statement of sql) expect(statement).not.includes('locked_rules')
  })

  it('answers whether each game is softball, and the flags, in one query', async function () {
    const { db, sql } = spied()
    const rules = await gameStatRules(db, [CC, CA, BASE, 'gam_demo'])
    expect(sql).has.length(1)
    expect(Object.fromEntries(rules.byGame)).deep.equals({
      [CC]: { softball: true },
      [CA]: { softball: true },
      [BASE]: { softball: false },
      gam_demo: { softball: false }
    })
    const ipride = statFlagsOf(IPRIDE.rules, IPRIDE.homeRunLimit)
    expect(rules.statFlags).deep.include({ stealing: true, mba: true })
    expect(rules.flagsOf([BASE])).deep.equals(BASEBALL_STAT_FLAGS)
    expect(rules.flagsOf([CC])).deep.equals(ipride)
    expect(rules.flagsOf([])).deep.equals(BASEBALL_STAT_FLAGS)
    expect(sql).has.length(1)

    // On real rows: softball's 7 beats the division's 5 and the league's 9;
    // a Baseball game keeps the division's.
    const rows = withGameRules(
      await statRows(fixture.db, { userId: userIdOfGumbo(fixture.ids[2]) }),
      rules.byGame
    )
    const era = new Map(rows.map(row => [row.gameId, row.eraInnings]))
    expect([era.get(CC), era.get(BASE)]).deep.equals([7, 5])
    expect(rows.find(row => row.gameId === BASE)?.softballGame).not.equals(true)
    expect(rows.find(row => row.gameId === CC)?.softballGame).equals(true)
  })

  it('asks nothing for no games', async function () {
    const { db, sql } = spied()
    const rules = await gameStatRules(db, [])
    expect(sql).deep.equals([])
    expect(rules.byGame.size).equals(0)
    expect(rules.statFlags).deep.equals(BASEBALL_STAT_FLAGS)
    expect(rules.flagsOf([CC])).deep.equals(BASEBALL_STAT_FLAGS)
  })

  it('reads a game’s stored Team lines', async function () {
    expect(await teamStatRows(fixture.db, CC)).deep.equals([
      { teamId: 'tem_away', r: 2, er: 1, autoOuts: 1 }
    ])
    expect(await teamStatRows(fixture.db, BASE)).deep.equals([])
  })
})

describe('the advanced counts of stat rows', function () {
  this.timeout(60000)
  const fixture = statsDatabase('rowsadvanced')
  const counted = emptyAdvancedStats()
  counted.batting.qab = 2
  counted.pitching.fps = 3
  const extra = { ...emptyStatExtras(), lbfp: 17 }
  const media = {} as unknown as MediaContext

  before(async function () {
    await fixture.db
      .insertInto('game_player_stats')
      .values({
        id: 'gps_advanced',
        game_id: 'gam_demo',
        team_id: 'tem_home',
        gumbo_id: fixture.ids[0],
        pa: 3,
        ab: 3,
        pitch_bf: 4,
        extra: JSON.stringify(extra),
        advanced: JSON.stringify(counted)
      })
      .execute()
    // The routes' reader, who may see every team.
    await fixture.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', userIdOfGumbo(fixture.ids[0]))
      .execute()
  })

  it('are read only when asked for, a side at a time or both, and LBFP always', async function () {
    const { db } = fixture
    const { batting, pitching } = counted
    for (const [advanced, asked] of [
      [undefined, {}],
      ['batting', { advancedBatting: batting }],
      ['pitching', { advancedPitching: pitching }],
      ['both', { advancedBatting: batting, advancedPitching: pitching }]
    ] as const) {
      const [row] = await statRows(db, { gameId: 'gam_demo', advanced })
      expect(row.extra).deep.equals(extra)
      const { advancedBatting, advancedPitching } = row
      expect(
        {
          ...('advancedBatting' in row ? { advancedBatting } : {}),
          ...('advancedPitching' in row ? { advancedPitching } : {})
        },
        advanced
      ).deep.equals(asked)
    }
  })

  it('are null on a row built before them', async function () {
    const { db } = fixture
    await db
      .updateTable('game_player_stats')
      .set({ advanced: null })
      .where('id', '=', 'gps_advanced')
      .execute()
    try {
      const [row] = await statRows(db, { gameId: 'gam_demo', advanced: 'both' })
      expect([row.advancedBatting, row.advancedPitching]).deep.equals([
        null,
        null
      ])
    } finally {
      await db
        .updateTable('game_player_stats')
        .set({ advanced: JSON.stringify(counted) })
        .where('id', '=', 'gps_advanced')
        .execute()
    }
  })

  describe('and the routes', function () {
    let sql: string[] = []
    let base = ''
    let server: ReturnType<express.Express['listen']> | undefined

    before(function () {
      const spied = spiedOn(fixture)
      sql = spied.sql
      const app = express()
      app.use((req, _res, next) => {
        req.actor = {
          userId: userIdOfGumbo(fixture.ids[0]),
          isAdmin: true,
          scopes: []
        }
        next()
      })
      app.use('/api/v1', teamRoutes(spied.db, media))
      app.use('/api/v1', statsRoutes(spied.db))
      app.use(errorHandler)
      server = app.listen(0)
      const address = server.address()
      if (typeof address === 'object' && address != null)
        base = `http://127.0.0.1:${address.port}/api/v1`
    })
    after(function () {
      server?.close()
    })

    for (const [name, path] of [
      ['the box score, with its averages to date', '/games/gam_demo/box-score'],
      ['a division’s stats', '/divisions/sea_demo/stats'],
      ['a team’s batting', '/teams/tem_home/stats'],
      ['a team’s pitching', '/teams/tem_home/stats?kind=pitching'],
      ['a player’s stats', '/players/USER/stats']
    ])
      it(`leave them in the database: ${name}`, async function () {
        sql.length = 0
        const res = await fetch(
          base + path.replace('USER', userIdOfGumbo(fixture.ids[0]))
        )
        expect(res.status).equals(200)
        const reads = sql.filter(text =>
          text.includes('"game_player_stats"."pa"')
        )
        expect(reads.length).greaterThan(name.startsWith('the box') ? 1 : 0)
        for (const text of reads) {
          expect(text).includes('"game_player_stats"."extra"')
          expect(text).not.match(/game_player_stats"?\."?advanced/)
        }
      })

    for (const [name, path, sides] of [
      ['a team’s batting', '/teams/tem_home/stats?advanced=true', ['batting']],
      [
        'a team’s pitching',
        '/teams/tem_home/stats?kind=pitching&advanced=true',
        ['pitching']
      ],
      [
        'a player’s stats',
        '/players/USER/stats?advanced=true',
        ['batting', 'pitching']
      ]
    ] as const)
      it(`read the side they draw when asked: ${name}`, async function () {
        sql.length = 0
        const res = await fetch(
          base + path.replace('USER', userIdOfGumbo(fixture.ids[0]))
        )
        expect(res.status).equals(200)
        const reads = sql.filter(text =>
          text.includes('"game_player_stats"."pa"')
        )
        expect(reads).to.have.length(1)
        for (const text of reads)
          expect(
            [...text.matchAll(/game_player_stats\.advanced -> '(\w+)'/g)].map(
              match => match[1]
            )
          ).deep.equals([...sides])
      })
  })
})
