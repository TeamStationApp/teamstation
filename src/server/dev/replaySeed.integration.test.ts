import { spawnSync } from 'node:child_process'

import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { withNames } from '../../common/scoring/storedNames'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import {
  AWAY_PLAYERS,
  HOME_PLAYERS,
  REPLAY_TEAMS
} from '../../test/replayGameFixture'
import { canScore, canSeeGame, roleScopes, visibleScopes } from '../access'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { hasRecordedPlays } from '../replay/replayable'
import { pitchingLines } from '../stats'
import { pitchingOrder } from '../stats/boxScoreOrder'
import { statRows } from '../stats/rows'
import {
  REPLAY_SEED,
  type ReplaySeed,
  seedJersey,
  seedReplay
} from './replaySeed'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_replayseed_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('replay seed', function () {
  this.timeout(120000)

  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined
  let seeded: ReplaySeed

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
    seeded = await seedReplay(db, {
      password: 'replay-test-password',
      clock: () => new Date('2026-09-26T17:00:00Z')
    })
  })

  after(async function () {
    if (db != null) await db.destroy()
    else if (pool != null) await pool.end()
    if (admin != null) {
      await admin.query(`drop database if exists ${scratchName}`)
      await admin.end()
    }
  })

  async function game(id: string): Promise<{
    status: string
    scoringOwner: string | null
    seasonId: string | null
    homeTeamId: string
    awayTeamId: string
  }> {
    const row = await db!
      .selectFrom('games')
      .select([
        'status',
        'scoringOwner',
        'season_id',
        'home_team_id',
        'away_team_id'
      ])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    return {
      status: row.status,
      scoringOwner: row.scoringOwner ?? null,
      seasonId: row.season_id,
      homeTeamId: row.home_team_id,
      awayTeamId: row.away_team_id
    }
  }

  it('stores the game four ways, owned and finished as production would leave them', async function () {
    expect(await game(REPLAY_SEED.games.final)).includes({
      status: 'final',
      scoringOwner: 'teamstation'
    })
    expect(await game(REPLAY_SEED.games.inProgress)).includes({
      status: 'inProgress',
      scoringOwner: 'teamstation'
    })
    expect(
      (await game(REPLAY_SEED.games.importedThenScored)).scoringOwner
    ).equals('teamstation')
    expect((await game(REPLAY_SEED.games.imported)).scoringOwner).not.equals(
      'teamstation'
    )
    const recorded = (
      await db!
        .selectFrom('events')
        .select(['gameId', 'gumbo'])
        .where('gameId', 'in', Object.values(REPLAY_SEED.games))
        .execute()
    ).filter(row => 'teamStation' in (row.gumbo as object))
    const gamesWithRecords = new Set(recorded.map(row => row.gameId))
    // The imported game's plays are given records as they are posted.
    expect(gamesWithRecords.has(REPLAY_SEED.games.imported)).equals(true)
    expect(gamesWithRecords.has(REPLAY_SEED.games.final)).equals(true)
  })

  it('stores the rally game finished, its grand slam scoring three runners', async function () {
    expect(await game(REPLAY_SEED.games.rally)).includes({
      status: 'final',
      scoringOwner: 'teamstation'
    })
    expect(
      await db!
        .selectFrom('games')
        .select(['away_score', 'home_score'])
        .where('id', '=', REPLAY_SEED.games.rally)
        .executeTakeFirstOrThrow()
    ).deep.equals({ away_score: 4, home_score: 0 })
    const plays = await db!
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', REPLAY_SEED.games.rally)
      .execute()
    const slam = plays
      .map(
        row =>
          row.gumbo as { result: { eventType: string }; runners?: unknown[] }
      )
      .find(gumbo => gumbo.result.eventType === 'home_run')
    expect(slam?.runners).length(4)
  })

  it('lets each member see the games, the outsider none, and only the scorer score', async function () {
    const final = await game(REPLAY_SEED.games.final)
    const scope = {
      homeTeamId: final.homeTeamId,
      awayTeamId: final.awayTeamId,
      seasonId: final.seasonId
    }
    for (const key of ['team', 'season', 'league', 'scorer'] as const)
      expect(
        canSeeGame(
          await visibleScopes(db!, seeded.accounts[key], false),
          scope
        ),
        key
      ).equals(true)
    expect(
      canSeeGame(
        await visibleScopes(db!, seeded.accounts.outsider, false),
        scope
      )
    ).equals(false)
    expect(
      canScore(
        await roleScopes(db!, seeded.accounts.scorer, false),
        final.homeTeamId
      )
    ).equals(true)
    for (const key of ['team', 'season', 'league'] as const)
      expect(
        canScore(
          await roleScopes(db!, seeded.accounts[key], false),
          final.homeTeamId
        ),
        key
      ).equals(false)
  })

  it('stores a game that has not started, which every member sees and nothing scored', async function () {
    const scheduled = await game(REPLAY_SEED.games.scheduled)
    expect(scheduled.status).equals('scheduled')
    const events = await db!
      .selectFrom('events')
      .select('id')
      .where('gameId', '=', REPLAY_SEED.games.scheduled)
      .execute()
    expect(events).length(0)
    expect(
      await hasRecordedPlays(db!, REPLAY_SEED.games.scheduled, null)
    ).equals(false)
    const scope = {
      homeTeamId: scheduled.homeTeamId,
      awayTeamId: scheduled.awayTeamId,
      seasonId: scheduled.seasonId
    }
    for (const key of ['team', 'season', 'league', 'scorer'] as const)
      expect(
        canSeeGame(
          await visibleScopes(db!, seeded.accounts[key], false),
          scope
        ),
        key
      ).equals(true)
    expect(
      canSeeGame(
        await visibleScopes(db!, seeded.accounts.outsider, false),
        scope
      )
    ).equals(false)
  })

  it('starts the game being played last of the played games, so it is the newest', async function () {
    const rows = await db!
      .selectFrom('games')
      .select(['id', 'start_at'])
      .where('id', 'in', Object.values(REPLAY_SEED.games))
      .execute()
    const startOf = (id: string): number =>
      new Date(rows.find(row => row.id === id)!.start_at).getTime()
    const live = startOf(REPLAY_SEED.games.inProgress)
    for (const row of rows)
      if (
        row.id !== REPLAY_SEED.games.inProgress &&
        row.id !== REPLAY_SEED.games.scheduled
      )
        expect(new Date(row.start_at).getTime(), row.id).lessThan(live)
    // The game that has not started starts a day after the seeding's clock,
    // so a database seeded once keeps one that has not started.
    expect(startOf(REPLAY_SEED.games.scheduled)).equals(live + 24 * 60 * 60_000)
    // The order the home screen's recent game reads.
    const newest = await db!
      .selectFrom('games')
      .select('id')
      .where('season_id', '=', REPLAY_SEED.seasonId)
      .where('home_score', 'is not', null)
      .orderBy('start_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirstOrThrow()
    expect(newest.id).equals(REPLAY_SEED.games.inProgress)
  })

  it('builds the box score, its pitchers in the order they pitched', async function () {
    const rows = await statRows(db!, { gameId: REPLAY_SEED.games.final })
    expect(rows.length).greaterThan(15)
    const ordered = await pitchingOrder(
      db!,
      REPLAY_SEED.games.final,
      pitchingLines(rows)
    )
    const names = new Map(
      rows.map(row => [row.userId, `${row.firstName} ${row.lastName}`])
    )
    expect(ordered.map(line => names.get(line.userId))).deep.equals([
      'Tyler Glasnow',
      'Gerrit Cole',
      'Luis Gil'
    ])
  })

  it('dresses every player in a jersey, on the roster and in the scored games', async function () {
    const rostered = await db!
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select([
        'memberships.team_id as teamId',
        'users.first_name as first',
        'users.last_name as last',
        'memberships.jersey'
      ])
      .where('memberships.is_player', '=', true)
      .where('memberships.team_id', 'in', [
        REPLAY_TEAMS.away.id,
        REPLAY_TEAMS.home.id
      ])
      .execute()
    const expected = [
      ...AWAY_PLAYERS.map((player, index) => ({
        teamId: REPLAY_TEAMS.away.id,
        first: player.first,
        last: player.last,
        jersey: seedJersey('away', index)
      })),
      ...HOME_PLAYERS.map((player, index) => ({
        teamId: REPLAY_TEAMS.home.id,
        first: player.first,
        last: player.last,
        jersey: seedJersey('home', index)
      }))
    ]
    expect(rostered).to.have.deep.members(expected)

    const opening = await db!
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', REPLAY_SEED.games.final)
      .where('atBatIndex', '=', 0)
      .executeTakeFirstOrThrow()
    // Stored naming nobody; named here from each player's account.
    const accounts = await db!
      .selectFrom('gumbo_ids')
      .innerJoin('users', 'users.id', 'gumbo_ids.user_id')
      .select(['gumbo_ids.gumbo_id as gumboId', 'users.display_name as name'])
      .execute()
    const players = (
      withNames(
        opening.gumbo,
        new Map(accounts.map(row => [Number(row.gumboId), row.name]))
      ) as {
        teamStation: {
          setupBefore: {
            players: Record<string, { fullName: string; jersey: string }>
          }
        }
      }
    ).teamStation.setupBefore.players
    expect(
      Object.values(players).map(player => [player.fullName, player.jersey])
    ).to.have.deep.members(
      expected.map(player => [`${player.first} ${player.last}`, player.jersey])
    )
  })

  it('leaves the same rows when it runs again', async function () {
    const count = async (
      table: 'users' | 'memberships' | 'events' | 'games'
    ): Promise<number> =>
      Number(
        (
          await db!
            .selectFrom(table)
            .select(eb => eb.fn.countAll().as('n'))
            .executeTakeFirstOrThrow()
        ).n
      )
    const before = await Promise.all(
      (['users', 'memberships', 'events', 'games'] as const).map(count)
    )
    // A database seeded before players wore numbers gets them on the rerun.
    await db!
      .updateTable('memberships')
      .set({ jersey: null })
      .where('team_id', 'in', [REPLAY_TEAMS.away.id, REPLAY_TEAMS.home.id])
      .execute()
    const again = await seedReplay(db!, { password: 'replay-test-password' })
    expect(again.accounts).deep.equals(seeded.accounts)
    expect(
      await Promise.all(
        (['users', 'memberships', 'events', 'games'] as const).map(count)
      )
    ).deep.equals(before)
    const jerseys = await db!
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select(['users.first_name as first', 'memberships.jersey'])
      .where('memberships.is_player', '=', true)
      .where('memberships.team_id', '=', REPLAY_TEAMS.away.id)
      .execute()
    expect(jerseys).to.have.deep.members(
      AWAY_PLAYERS.map((player, index) => ({
        first: player.first,
        jersey: seedJersey('away', index)
      }))
    )
  })

  it('refuses to run in production', function () {
    const run = spawnSync(
      process.execPath,
      ['-r', 'sucrase/register', 'src/server/dev/replaySeed.ts'],
      { env: { ...process.env, NODE_ENV: 'production' }, encoding: 'utf8' }
    )
    expect(run.status).equals(1)
    expect(run.stderr).includes('does not run in production')
  })
})
