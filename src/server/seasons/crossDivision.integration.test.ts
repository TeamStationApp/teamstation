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
  addCrossover,
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { type Database, makeDatabase } from '../db/database'
import {
  countedDivision,
  countedIn,
  type CountingDivision,
  elsewhereDivisions,
  elsewhereQuery,
  type ElsewhereScope,
  gameTeamDivisions,
  type GameTeamsRow,
  listedIn,
  listedInDivision,
  statDivision,
  statDivisionJoin,
  statDivisionOn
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

  const rowOf = async (gameId: string): Promise<GameTeamsRow> =>
    await the()
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'division_id',
        'cross_division_id',
        'counts_in_both'
      ])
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
          division_id: null,
          cross_division_id: null,
          counts_in_both: false
        })
      ).deep.equals([])
    })
  })

  describe('a crossover', function () {
    /** Its division for each team, by every reader of one. */
    const counted = async (
      gameId: string,
      team: string
    ): Promise<Array<string | null>> => {
      const row = await rowOf(gameId)
      const divisions = await gameTeamDivisions(the(), row)
      const joined = await the()
        .selectFrom('games')
        .leftJoin(statDivisionJoin(elsewhereQuery(), 'own'), join =>
          join.on(statDivisionOn('own', sql.val(team)))
        )
        .select(countedDivision('own', sql.val(team)).as('division'))
        .where('games.id', '=', gameId)
        .executeTakeFirstOrThrow()
      return [
        await lineDivision(gameId, team),
        team === row.home_team_id ? divisions.home : divisions.away,
        await teamDivisionForGame(the(), row.division_id, team, row),
        joined.division
      ]
    }
    const four = (division: string): string[] => Array(4).fill(division)
    /** The divisions that list a game, by both forms of the rule. */
    const listing = async (gameId: string): Promise<string[]> => {
      const found: string[] = []
      for (const division of [world.c, world.b, world.d, world.l]) {
        const lists = async (
          where: ReturnType<typeof listedIn>
        ): Promise<boolean> =>
          (await the()
            .selectFrom('games')
            .select('id')
            .where('id', '=', gameId)
            .where(where)
            .executeTakeFirst()) != null
        const one = await lists(listedIn([division]))
        expect(
          await lists(await listedInDivision(the(), division)),
          division
        ).equals(one)
        if (one) found.push(division)
      }
      return found.sort()
    }

    it('counts in each team’s own division and is on both schedules, whatever their seasons', async function () {
      const { teams } = world
      const game = await addCrossover(the(), world, {
        home: 'c1',
        away: 'd1',
        countsInBoth: true
      })
      expect(await counted(game, teams.c1)).deep.equals(four(world.c))
      expect(await counted(game, teams.d1)).deep.equals(four(world.d))
      expect(await listing(game)).deep.equals([world.c, world.d].sort())
      expect((await countedIn(the(), await rowOf(game))).sort()).deep.equals(
        [world.c, world.d].sort()
      )
      await the().deleteFrom('games').where('id', '=', game).execute()
    })

    it('counts only where it is filed with the switch off, for both teams', async function () {
      const { teams } = world
      // Another season's, and one of the season the two divisions share, where
      // the same teams' own game counts in both.
      for (const away of ['d1', 'b1'] as const) {
        const game = await addCrossover(the(), world, {
          home: 'c1',
          away,
          countsInBoth: false
        })
        expect(await counted(game, teams.c1), away).deep.equals(four(world.c))
        expect(await counted(game, teams[away]), away).deep.equals(
          four(world.c)
        )
        expect(await listing(game), away).deep.equals([world.c])
        expect(await countedIn(the(), await rowOf(game)), away).deep.equals([
          world.c
        ])
      }
      expect(await counted(world.games.bcInC, teams.b1)).deep.equals(
        four(world.b)
      )
      expect(await listing(world.games.bcInC)).deep.equals(
        [world.b, world.c].sort()
      )
    })

    it('stays where it counted once either team has moved within its season, as another game does not', async function () {
      const { games, teams } = world
      const crossovers = [
        await addCrossover(the(), world, {
          home: 'c1',
          away: 'd1',
          countsInBoth: true
        }),
        await addCrossover(the(), world, {
          home: 'd1',
          away: 'c1',
          countsInBoth: true
        })
      ]
      const members = async (divisionId: string): Promise<void> => {
        await the()
          .deleteFrom('division_teams')
          .where('team_id', '=', teams.c1)
          .execute()
        await the()
          .insertInto('division_teams')
          .values({ division_id: divisionId, team_id: teams.c1 })
          .execute()
      }
      try {
        // Out of C and into B, the other division of the season.
        await members(world.b)
        const both = [world.c, world.d].sort()
        for (const game of crossovers) {
          expect(await counted(game, teams.c1)).deep.equals(four(world.c))
          expect(await counted(game, teams.d1)).deep.equals(four(world.d))
          expect(await listing(game)).deep.equals(both)
          const divisions = await countedIn(the(), await rowOf(game))
          expect(divisions.sort()).deep.equals(both)
        }
        expect(await counted(games.bcInC, teams.c1)).deep.equals(four(world.b))
      } finally {
        await members(world.c)
        await the().deleteFrom('games').where('id', 'in', crossovers).execute()
      }
    })
  })

  describe('elsewhereDivisions and listedInDivision', function () {
    /** `elsewhereDivisions(scope)` of the world's teams, as sorted keys. */
    const elsewhere = async (scope?: ElsewhereScope): Promise<string[]> =>
      (await elsewhereDivisions(the(), scope))
        .filter(row => Object.values(world.teams).includes(row.team_id))
        .map(row => `${row.team_id} ${row.game_division_id} ${row.id}`)
        .sort()

    it('names each team and game division whose lines count in another division, as statDivision does', async function () {
      const expected: string[] = []
      for (const team of Object.values(world.teams))
        for (const gameDivision of [world.c, world.b, world.d, world.l]) {
          const { counted } = await the()
            .selectNoFrom(
              // Of no game's row, so of no crossover.
              statDivision(
                sql.val(team),
                sql.val(gameDivision),
                sql<string | null>`null::text`
              ).as('counted')
            )
            .executeTakeFirstOrThrow()
          if (counted !== gameDivision)
            expected.push(`${team} ${gameDivision} ${counted}`)
        }
      expect(expected).length.greaterThan(0)
      expect(await elsewhere()).deep.equals(expected.sort())
    })

    it('reads the same rows as a subquery joined in the statement', async function () {
      const key = (row: CountingDivision): string =>
        `${row.team_id} ${row.game_division_id} ${row.id} ${row.name} ${row.year}`
      const fetched = (await elsewhereDivisions(the())).map(key).sort()
      expect(fetched).length.greaterThan(0)
      const joined = await the()
        .selectFrom(statDivisionJoin(elsewhereQuery(), 'joined'))
        .selectAll()
        .execute()
      expect(joined.map(key).sort()).deep.equals(fetched)
    })

    it('names each division by its name and year', async function () {
      const rows = await elsewhereDivisions(the(), { divisionId: world.c })
      expect(rows).length.greaterThan(0)
      for (const row of rows) {
        const division = await the()
          .selectFrom('divisions')
          .select(['name', 'year'])
          .where('id', '=', row.id)
          .executeTakeFirstOrThrow()
        expect({ name: row.name, year: row.year }).deep.equals(division)
      }
    })

    it('narrows to a division’s season of two divisions, a game’s season or some teams', async function () {
      const { games, teams } = world
      const all = await elsewhere()
      expect(await elsewhere({ divisionId: world.c })).deep.equals(all)
      expect(await elsewhere({ divisionId: world.b })).deep.equals(all)
      expect(await elsewhere({ divisionId: world.d })).deep.equals([])
      expect(await elsewhere({ divisionId: world.l })).deep.equals([])
      expect(await elsewhere({ gameId: games.cbInB })).deep.equals(all)
      expect(await elsewhere({ gameId: games.cdInD })).deep.equals([])
      expect(await elsewhere({ gameId: games.lInL })).deep.equals([])
      expect(await elsewhere({ teamId: teams.c1 })).deep.equals(
        all.filter(key => key.startsWith(`${teams.c1} `))
      )
      expect(await elsewhere({ teamId: teams.x })).deep.equals([])
      expect(await elsewhere({ teamIds: [teams.c1, teams.x] })).deep.equals(
        all.filter(key => key.startsWith(`${teams.c1} `))
      )
      expect(
        await elsewhere({
          teamsOf: sql`select id from teams where id = ${teams.b1}`
        })
      ).deep.equals(all.filter(key => key.startsWith(`${teams.b1} `)))
    })

    it('keeps, for a division and no team, the rows of its teams and of games filed in it', async function () {
      // A third division A of season S, added and rolled back here, so a
      // division scope has rows to drop: a1 in B's game counts in A, and c1
      // in A's game counts in C.
      const { teams } = world
      const a = `${world.c}a`
      const a1 = `${teams.c1}a`
      const abInB = `${world.games.cbInB}a`
      const acInA = `${world.games.bcInC}a`
      const rollback = new Error('rollback')
      await the()
        .transaction()
        .execute(async trx => {
          const division = await trx
            .selectFrom('divisions')
            .selectAll()
            .where('id', '=', world.c)
            .executeTakeFirstOrThrow()
          await trx
            .insertInto('divisions')
            .values({
              id: a,
              league_id: division.league_id,
              season_id: division.season_id,
              name: 'Division A',
              year: division.year,
              starts_on: division.starts_on,
              ends_on: division.ends_on,
              timezone: division.timezone
            })
            .execute()
          await trx
            .insertInto('teams')
            .values({ id: a1, name: 'A One', league_id: world.leagueId })
            .execute()
          await trx
            .insertInto('division_teams')
            .values({ division_id: a, team_id: a1 })
            .execute()
          await trx
            .insertInto('division_team_parents')
            .values({ division_id: a, team_id: a1 })
            .execute()
          await trx
            .insertInto('games')
            .values([
              {
                id: abInB,
                home_team_id: teams.b1,
                away_team_id: a1,
                division_id: world.b,
                start_at: new Date('2027-04-20T17:00:00Z')
              },
              {
                id: acInA,
                home_team_id: a1,
                away_team_id: teams.c1,
                division_id: a,
                start_at: new Date('2027-04-22T17:00:00Z')
              }
            ])
            .execute()
          const ours = [...Object.values(teams), a1]
          const rows = async (scope?: ElsewhereScope): Promise<string[]> =>
            (await elsewhereDivisions(trx, scope))
              .filter(row => ours.includes(row.team_id))
              .map(row => `${row.team_id} ${row.game_division_id} ${row.id}`)
              .sort()
          const all = await rows()
          expect(all).to.include.members([
            `${a1} ${world.b} ${a}`,
            `${teams.c1} ${a} ${world.c}`
          ])
          for (const [divisionId, kept, dropped] of [
            [world.c, `${teams.c1} ${a} ${world.c}`, `${a1} ${world.b} ${a}`],
            [world.b, `${a1} ${world.b} ${a}`, `${teams.c1} ${a} ${world.c}`]
          ]) {
            const scoped = await rows({ divisionId })
            expect(scoped, divisionId).to.include(kept)
            expect(scoped, divisionId).not.to.include(dropped)
            // Every row a read filtered to the division counts is kept.
            expect(
              scoped.filter(key => key.endsWith(` ${divisionId}`)),
              divisionId
            ).deep.equals(all.filter(key => key.endsWith(` ${divisionId}`)))
          }
          expect(await rows({ divisionId: a })).to.include.members([
            `${a1} ${world.b} ${a}`,
            `${teams.c1} ${a} ${world.c}`
          ])
          throw rollback
        })
        .catch((error: unknown) => {
          if (error !== rollback) throw error
        })
      expect(await elsewhere({ divisionId: world.c })).deep.equals(
        await elsewhere()
      )
    })

    it('lists the games listedIn lists, for each division', async function () {
      for (const division of [world.c, world.b, world.d, world.l]) {
        const filter = await listedInDivision(the(), division)
        const rows = await the()
          .selectFrom('games')
          .select('id')
          .where('id', 'in', Object.values(world.games))
          .where(filter)
          .orderBy('start_at')
          .execute()
        expect(
          rows.map(row => row.id),
          division
        ).deep.equals(await listed([division]))
      }
    })
  })

  describe('a game between two divisions of a league, in no season and then in one', function () {
    const league = 'lea_xd_open'
    const under10 = 'sea_xd_open_10u'
    const under12 = 'sea_xd_open_12u'
    const tigers = 'tem_xd_open_tigers'
    const owls = 'tem_xd_open_owls'
    const game = 'gam_xd_open'
    const season = 'szn_xd_open'
    const filed = async (): Promise<GameTeamsRow> => await rowOf(game)
    /** Whether `divisionId`'s schedule lists the game. */
    const onSchedule = async (divisionId: string): Promise<boolean> =>
      (
        await the()
          .selectFrom('games')
          .select('id')
          .where('id', '=', game)
          .where(listedIn([divisionId]))
          .execute()
      ).length === 1

    before(async function () {
      await the()
        .insertInto('leagues')
        .values({ id: league, name: 'Demo Open League' })
        .execute()
      // Made in no season, as every league division is.
      await the()
        .insertInto('divisions')
        .values(
          [
            [under10, '10U'],
            [under12, '12U']
          ].map(([id, divisionName]) => ({
            id,
            league_id: league,
            name: divisionName,
            year: 2027,
            starts_on: '2027-03-01',
            ends_on: '2027-06-30',
            timezone: 'UTC'
          }))
        )
        .execute()
      await the()
        .insertInto('teams')
        .values([
          { id: tigers, name: 'Demo Tigers' },
          { id: owls, name: 'Demo Owls' }
        ])
        .execute()
      await the()
        .insertInto('division_teams')
        .values([
          { division_id: under10, team_id: tigers, active: true },
          { division_id: under12, team_id: owls, active: true }
        ])
        .execute()
      // Tigers (10U) host Owls (12U), filed in 10U.
      await the()
        .insertInto('games')
        .values({
          id: game,
          home_team_id: tigers,
          away_team_id: owls,
          division_id: under10,
          start_at: new Date('2027-04-17T17:00:00Z'),
          timezone: 'UTC',
          status: 'scheduled'
        } as any)
        .execute()
    })

    it('files it in one division and shows it only there, counts it in each team’s once both join a season, and in one again once they leave', async function () {
      // Seasonless: 10U's alone, for both teams' lines.
      expect(await onSchedule(under10)).equals(true)
      expect(await onSchedule(under12)).equals(false)
      expect(await gameTeamDivisions(the(), await filed())).deep.equals({
        home: under10,
        away: under10
      })
      expect(await countedIn(the(), await filed())).deep.equals([under10])
      expect(await lineDivision(game, owls)).equals(under10)

      // The league's administrators put both in one season.
      await the()
        .insertInto('seasons')
        .values({
          id: season,
          league_id: league,
          name: 'Spring 2027',
          starts_on: '2027-03-01',
          ends_on: '2027-06-30',
          timezone: 'UTC'
        })
        .execute()
      await the()
        .updateTable('divisions')
        .set({ season_id: season })
        .where('id', 'in', [under10, under12])
        .execute()
      expect(await onSchedule(under10)).equals(true)
      expect(await onSchedule(under12)).equals(true)
      expect(await gameTeamDivisions(the(), await filed())).deep.equals({
        home: under10,
        away: under12
      })
      expect((await countedIn(the(), await filed())).sort()).deep.equals(
        [under10, under12].sort()
      )
      expect(await lineDivision(game, owls)).equals(under12)
      expect(await lineDivision(game, tigers)).equals(under10)

      // Out of the season again: 10U's alone, as before.
      await the()
        .updateTable('divisions')
        .set({ season_id: null })
        .where('id', 'in', [under10, under12])
        .execute()
      expect(await onSchedule(under10)).equals(true)
      expect(await onSchedule(under12)).equals(false)
      expect(await countedIn(the(), await filed())).deep.equals([under10])
      expect(await lineDivision(game, owls)).equals(under10)
      // Only one of them in the season: 10U's alone too.
      await the()
        .updateTable('divisions')
        .set({ season_id: season })
        .where('id', '=', under12)
        .execute()
      expect(await onSchedule(under12)).equals(false)
      expect(await countedIn(the(), await filed())).deep.equals([under10])
    })
  })
})
