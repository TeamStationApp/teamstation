import { expect } from 'chai'
import { before, describe, it } from 'mocha'

import { divisionStandings } from '../../common/divisionStandings'
import { shortNames } from '../../common/names'
import { userIdOfGumbo } from '../../common/userId'
import {
  addCrossover,
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { statsDatabase } from '../../test/statsDatabase'
import {
  battingLines,
  battingRates,
  pitchingLines,
  pitchingRates
} from '../stats'
import { divisionParticipants, divisionResults } from './divisionTeams'
import { statRows } from './rows'
import { statSplits } from './splits'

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
            // D lists c1 as a visitor, by the game of theirs entered by hand.
            if (id === world.d) continue
            const table = divisionStandings(
              (await divisionParticipants(db, id)).teams,
              await divisionResults(db, id)
            )
            if (table.some(row => row.teamId === teams.c1 && row.played === 1))
              standings.push(id)
          }
          const splits = await statSplits(
            db,
            {
              isAdmin: true,
              teamIds: new Set(),
              divisionIds: new Set(),
              gameIds: new Set()
            },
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
