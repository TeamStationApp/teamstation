import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import {
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { type Database, makeDatabase } from '../db/database'
import {
  countedIn,
  gameTeamDivisions,
  listedIn,
  statDivision
} from './crossDivision'
import { teamDivisionForGame } from './teamDivision'

/**
 * Season S of the world's league holds divisions C and B, season T holds D,
 * and L has no league (`crossDivisionWorld`).
 */
describe('where a game counts across the divisions of a season', function () {
  this.timeout(120000)
  const name = `teamstation_cross_division_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  let world: CrossDivisionWorld
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  /** The division `team`'s line in `gameId` counts in. */
  const lineDivision = async (
    gameId: string,
    team: string | null
  ): Promise<string | null> =>
    (
      await the()
        .selectFrom('games')
        .select(statDivision(sql.val(team)).as('division'))
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
    ).division

  /** The games `listedIn(divisionIds)` lists, of the world's. */
  const listed = async (divisionIds: string[]): Promise<string[]> =>
    (
      await the()
        .selectFrom('games')
        .select('id')
        .where('id', 'in', Object.values(world.games))
        .where(listedIn(divisionIds))
        .orderBy('start_at')
        .execute()
    ).map(row => row.id)

  const rowOf = async (
    gameId: string
  ): Promise<{
    home_team_id: string
    away_team_id: string
    division_id: string | null
  }> =>
    await the()
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'division_id'])
      .where('id', '=', gameId)
      .executeTakeFirstOrThrow()

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    db = makeDatabase(testDatabaseUrlOf(name))
    world = await crossDivisionWorld(the(), 'cd')
  })
  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  describe('statDivision', function () {
    it('counts a line in its team’s division of the game’s season, else in the game’s division', async function () {
      const { games, teams } = world
      expect(await lineDivision(games.cbInB, teams.c1)).equals(world.c)
      expect(await lineDivision(games.cbInB, teams.b1)).equals(world.b)
      expect(await lineDivision(games.bcInC, teams.b1)).equals(world.b)
      expect(await lineDivision(games.bcInC, teams.c1)).equals(world.c)
      // An external opponent has no division: the game's.
      expect(await lineDivision(games.cxInC, teams.x)).equals(world.c)
      // c1 has no division in T: the game's.
      expect(await lineDivision(games.cdInD, teams.c1)).equals(world.d)
      // A division with no league has no season: its own.
      expect(await lineDivision(games.lInL, teams.l1)).equals(world.l)
      expect(await lineDivision(games.lInL, teams.x)).equals(world.l)
      // A credit that names no team: the game's.
      expect(await lineDivision(games.cbInB, null)).equals(world.b)
    })

    it('counts a team that left its division in the game’s division', async function () {
      const { games, teams } = world
      await the()
        .updateTable('division_teams')
        .set({ active: false })
        .where('division_id', '=', world.c)
        .where('team_id', '=', teams.c1)
        .execute()
      try {
        expect(await lineDivision(games.cbInB, teams.c1)).equals(world.b)
        expect(await listed([world.c])).not.include(games.cbInB)
      } finally {
        await the()
          .updateTable('division_teams')
          .set({ active: true })
          .where('division_id', '=', world.c)
          .where('team_id', '=', teams.c1)
          .execute()
      }
      expect(await lineDivision(games.cbInB, teams.c1)).equals(world.c)
    })

    it('answers the division teamDivisionForGame does, and the game’s where that answers none', async function () {
      for (const gameId of Object.values(world.games)) {
        const game = await rowOf(gameId)
        for (const team of Object.values(world.teams)) {
          const known = await teamDivisionForGame(the(), game.division_id, team)
          expect(await lineDivision(gameId, team), `${gameId} ${team}`).equals(
            known ?? game.division_id
          )
        }
      }
    })
  })

  describe('listedIn', function () {
    it('lists a division’s games and its teams’ games filed elsewhere in its season', async function () {
      const { games } = world
      expect(await listed([world.c])).deep.equals([
        games.bcInC,
        games.cxInC,
        games.cbInB
      ])
      expect(await listed([world.b])).deep.equals([
        games.bcInC,
        games.cbInB,
        games.bbInB
      ])
      expect(await listed([world.d])).deep.equals([games.cdInD])
    })

    it('lists only its own games for a division with no league, and none for no division', async function () {
      expect(await listed([world.l])).deep.equals([world.games.lInL])
      expect(await listed([])).deep.equals([])
    })
  })

  describe('gameTeamDivisions and countedIn', function () {
    it('answers the division each team counts a game in', async function () {
      const { games } = world
      expect(
        await gameTeamDivisions(the(), await rowOf(games.cbInB))
      ).deep.equals({ home: world.b, away: world.c })
      expect(
        await gameTeamDivisions(the(), await rowOf(games.cxInC))
      ).deep.equals({ home: world.c, away: world.c })
    })

    it('lists every division a game counts in, once each', async function () {
      const { games } = world
      const counted = async (gameId: string): Promise<string[]> =>
        (await countedIn(the(), await rowOf(gameId))).sort()
      expect(await counted(games.cbInB)).deep.equals([world.b, world.c].sort())
      expect(await counted(games.bcInC)).deep.equals([world.b, world.c].sort())
      expect(await counted(games.cxInC)).deep.equals([world.c])
      expect(await counted(games.cdInD)).deep.equals([world.d])
      expect(
        await countedIn(the(), {
          home_team_id: world.teams.c1,
          away_team_id: world.teams.b1,
          division_id: null
        })
      ).deep.equals([])
    })
  })
})
