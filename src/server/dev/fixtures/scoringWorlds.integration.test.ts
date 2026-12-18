import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import { makeNonce, type WorldContext } from './accounts'
import { BEFORE_OVERLAY, runPlayerLayouts } from './playerLayouts'
import { runProductionShape } from './productionShape'
import { runReplayGames } from './replayGames'
import { runReplayLeague } from './replayLeague'
import { runScoringGame } from './scoringGame'

/**
 * The scoring and playback specs seed these worlds. Each puts its two teams
 * and its games in a division of its own, and gives the people who keep score
 * or watch theirs: seeding each into one database shows the rows it writes.
 */

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_scoring_worlds_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the scoring and playback worlds', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const context = (): WorldContext => ({
    db: the(),
    mailbox: MAILBOX,
    nonce: makeNonce()
  })

  before(async function () {
    adminPool = new Pool({ connectionString: testDatabaseUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  /** What a division holds: its league, its teams both ways, games and roles. */
  async function division(id: string): Promise<{
    league: string | null
    listed: string[]
    parented: string[]
    games: string[]
    roles: Array<{ user: string; role: string }>
  }> {
    const row = await the()
      .selectFrom('divisions')
      .select('league_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    const teams = async (
      table: 'division_teams' | 'division_team_parents'
    ): Promise<string[]> =>
      (
        await the()
          .selectFrom(table)
          .select('team_id')
          .where('division_id', '=', id)
          .execute()
      )
        .map(each => each.team_id)
        .sort()
    return {
      league: row.league_id,
      listed: await teams('division_teams'),
      parented: await teams('division_team_parents'),
      games: (
        await the()
          .selectFrom('games')
          .select('id')
          .where('division_id', '=', id)
          .execute()
      )
        .map(game => game.id)
        .sort(),
      roles: (
        await the()
          .selectFrom('scope_roles')
          .select(['user_id', 'role'])
          .where('scope_type', '=', 'division')
          .where('scope_id', '=', id)
          .execute()
      ).map(role => ({ user: role.user_id, role: role.role }))
    }
  }

  const leagueOf = async (team: string): Promise<string | null> =>
    (
      await the()
        .selectFrom('teams')
        .select('league_id')
        .where('id', '=', team)
        .executeTakeFirstOrThrow()
    ).league_id

  it('scoring-game parents its teams by its division, in the league, and makes the scorer its scorekeeper', async function () {
    const world = await runScoringGame(context())
    const { ids } = world
    const teams = [ids.homeTeam, ids.awayTeam].sort()
    expect(await division(ids.division)).deep.equals({
      league: ids.league,
      listed: teams,
      parented: teams,
      games: ids.games.split(',').sort(),
      roles: [{ user: world.accounts.scorer.userId, role: 'scorekeeper' }]
    })
    for (const team of teams) expect(await leagueOf(team)).equals(ids.league)
  })

  it('player-layouts does the same for its six games, two of them before the overlay', async function () {
    const world = await runPlayerLayouts(context())
    const { ids } = world
    const teams = [ids.homeTeam, ids.awayTeam].sort()
    expect(await division(ids.division)).deep.equals({
      league: ids.league,
      listed: teams,
      parented: teams,
      games: [ids.S, ids.L, ids.N, ids.N0, ids.U, ids.V].sort(),
      roles: [{ user: world.accounts.admin.userId, role: 'scorekeeper' }]
    })
    for (const team of teams) expect(await leagueOf(team)).equals(ids.league)
    const early = await the()
      .selectFrom('games')
      .select('start_at')
      .where('id', 'in', [ids.N, ids.N0])
      .execute()
    expect(early.map(game => game.start_at.toISOString())).deep.equals([
      new Date(BEFORE_OVERLAY).toISOString(),
      new Date(BEFORE_OVERLAY).toISOString()
    ])
  })

  it('replay-games lists its teams in a division of their own and plays both games there', async function () {
    const { ids } = await runReplayGames(context())
    expect(await division(ids.division)).deep.equals({
      league: ids.league,
      listed: [ids.homeTeam, ids.awayTeam].sort(),
      parented: [],
      games: [ids.finalGame, ids.inProgressGame].sort(),
      roles: []
    })
  })

  it('production-shape adds a game starting now to the replay division', async function () {
    const { ids } = await runProductionShape(context())
    expect((await division(ids.division)).games).deep.equals(
      [ids.finalGame, ids.inProgressGame, ids.liveGame].sort()
    )
    const live = await the()
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'status'])
      .where('id', '=', ids.liveGame)
      .executeTakeFirstOrThrow()
    expect(live).deep.equals({
      home_team_id: ids.homeTeam,
      away_team_id: ids.awayTeam,
      status: 'scheduled'
    })
  })

  it('replay-league makes a member of its division, and plays its six games there', async function () {
    const world = await runReplayLeague(context())
    const { ids } = world
    expect(await division(ids.division)).deep.equals({
      league: ids.league,
      listed: [ids.homeTeam, ids.awayTeam].sort(),
      parented: [],
      games: [
        ids.finalGame,
        ids.inProgressGame,
        ids.importedThenScoredGame,
        ids.importedGame,
        ids.rallyGame,
        ids.notStartedGame
      ].sort(),
      roles: []
    })
    expect(
      await the()
        .selectFrom('division_members')
        .select('user_id')
        .where('division_id', '=', ids.division)
        .execute()
    ).deep.equals([{ user_id: world.accounts.division.userId }])
  })
})
