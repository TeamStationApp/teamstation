import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { passwordBytes } from '../../../common/passwordProtocol'
import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { LEADERBOARD_RANKED } from '../../../test/leaderboardFixture'
import { passwordMatches } from '../../../test/passwordRecords'
import { nativeArgon, readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { serverConfig } from '../../serverConfig'
import { leaderboard } from '../../umpires/assignments'
import { type FixtureManifest, makeNonce } from './accounts'
import { runFixture } from './cli'
import {
  LEADERBOARD_FINAL,
  LEADERBOARD_GAMES,
  rankedRole,
  runUmpireLeaderboard,
  WORLD
} from './umpireLeaderboard'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_umpire_leaderboard_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('umpire-leaderboard world', function () {
  this.timeout(120_000)
  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let world: FixtureManifest
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    adminPool = new Pool({ connectionString: adminUrl })
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    // A copy of the migrated template, as the repo's other database tests make
    // theirs: the gate runs many integration files at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    world = await runUmpireLeaderboard({
      db,
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('makes the admin and fifteen umpires, each signing in with a password', async function () {
    expect(world.world).equals(WORLD)
    expect(Object.keys(world.accounts).sort()).deep.equals(
      [
        'admin',
        'junior',
        'idle',
        ...LEADERBOARD_RANKED.map((_, i) => rankedRole(i))
      ].sort()
    )
    for (const [index, { name }] of LEADERBOARD_RANKED.entries())
      expect(world.accounts[rankedRole(index)].displayName).equals(name)
    for (const account of Object.values(world.accounts)) {
      const user = await the()
        .selectFrom('users')
        .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
        .select(['users.password_hash', 'user_emails.email'])
        .where('users.id', '=', account.userId)
        .executeTakeFirstOrThrow()
      expect(user.email).equals(account.email)
      const record = readPasswordRecord(user.password_hash)
      expect(record, account.role).not.equals(null)
      const client = await nativeArgon(
        passwordBytes(account.password),
        record!.client
      )
      expect(await passwordMatches(client, user.password_hash)).equals(true)
    }
  })

  it('holds the league the leaderboard pages read', async function () {
    const league = world.ids.league
    expect(world.ids.games.split(',')).lengthOf(LEADERBOARD_GAMES)
    const games = await the()
      .selectFrom('games')
      .select('status')
      .where('division_id', '=', world.ids.division)
      .execute()
    expect(games.filter(game => game.status === 'final')).lengthOf(
      LEADERBOARD_FINAL
    )
    const umpires = await the()
      .selectFrom('league_umpires')
      .select('user_id')
      .where('league_id', '=', league)
      .execute()
    expect(umpires).lengthOf(15)
    const admin = {
      userId: world.accounts.admin.userId,
      isAdmin: false,
      scopes: []
    }
    const top = await leaderboard(the(), admin, league)
    expect(top.scheduled).lengthOf(10)
    expect(top.scheduled.map(p => p.count)).deep.equals([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3
    ])
    expect(top.scheduled[0].name).equals(LEADERBOARD_RANKED[0].name)
    expect(top.completed.map(p => p.count)).deep.equals([
      6, 6, 6, 6, 6, 6, 6, 5, 4, 3
    ])
    expect(top).not.has.property('page')
    const fewest = await leaderboard(the(), admin, league, {
      order: 'asc',
      limit: 5
    })
    expect(fewest.scheduled[0].count).equals(0)
    expect(fewest.page?.total).equals(15)
    const next = await leaderboard(the(), admin, league, {
      offset: 5,
      limit: 5
    })
    expect(next.scheduled.map(p => p.count)).deep.equals([7, 6, 5, 4, 3])
    // An umpire who does not administer it sees the top ten, and no page.
    const umpire = {
      userId: world.accounts.umpire12.userId,
      isAdmin: false,
      scopes: []
    }
    expect((await leaderboard(the(), umpire, league)).scheduled).lengthOf(10)
    let refused: unknown
    try {
      await leaderboard(the(), umpire, league, { limit: 5 })
    } catch (error) {
      refused = error
    }
    expect(String(refused)).includes('Only a league administrator')
  })

  it('seeds again under another nonce without a clash', async function () {
    const again = await runUmpireLeaderboard({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(again.nonce).not.equals(world.nonce)
    expect(again.ids.league).not.equals(world.ids.league)
    expect(again.accounts.admin.email).not.equals(world.accounts.admin.email)
    // Each league counts only its own umpires.
    const board = await leaderboard(
      the(),
      { userId: again.accounts.admin.userId, isAdmin: false, scopes: [] },
      again.ids.league,
      { limit: 50 }
    )
    expect(board.page?.total).equals(15)
  })

  it('refuses through the script guard unless testSettings is true', async function () {
    const saved = serverConfig.testSettings
    serverConfig.testSettings = false
    try {
      let message = ''
      try {
        await runFixture({ world: WORLD, mailbox: MAILBOX })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).includes('testSettings')
    } finally {
      serverConfig.testSettings = saved
    }
  })
})
