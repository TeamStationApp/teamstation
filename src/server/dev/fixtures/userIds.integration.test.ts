import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { passwordBytes } from '../../../common/passwordProtocol'
import { gumboOfUserId, userIdOfGumbo } from '../../../common/userId'
import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { passwordMatches } from '../../../test/passwordRecords'
import { nativeArgon, readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { serverConfig } from '../../serverConfig'
import { statRows } from '../../stats/rows'
import { type FixtureManifest, makeNonce } from './accounts'
import { runFixture } from './cli'
import { drawGumboId, runUserIds, WORLD } from './userIds'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_user_ids_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('user-ids world', function () {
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
    world = await runUserIds({ db, mailbox: MAILBOX, nonce: makeNonce() })
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('draws scoring ids as the database does', function () {
    expect(drawGumboId(Buffer.alloc(7))).equals(1)
    expect(drawGumboId(Buffer.alloc(7, 0xff))).equals(2 ** 53 - 1)
    expect(Number.isSafeInteger(drawGumboId())).equals(true)
  })

  it('makes the scorer a migrated account who signs in with a password', async function () {
    expect(world.world).equals(WORLD)
    expect(Object.keys(world.accounts)).deep.equals(['scorer'])
    const scorer = world.accounts.scorer
    expect(scorer.userId).equals(userIdOfGumbo(Number(world.ids.scorerGumbo)))
    const user = await the()
      .selectFrom('users')
      .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
      .select(['users.password_hash', 'user_emails.email'])
      .where('users.id', '=', scorer.userId)
      .executeTakeFirstOrThrow()
    expect(user.email).equals(scorer.email)
    const record = readPasswordRecord(user.password_hash)
    expect(record).not.equals(null)
    const client = await nativeArgon(
      passwordBytes(scorer.password),
      record!.client
    )
    expect(await passwordMatches(client, user.password_hash)).equals(true)
    const role = await the()
      .selectFrom('scope_roles')
      .select('role')
      .where('user_id', '=', scorer.userId)
      .where('scope_id', '=', world.ids.homeTeam)
      .executeTakeFirstOrThrow()
    expect(role.role).equals('scorekeeper')
  })

  it('holds a migrated player with batting stats from a finished game', async function () {
    const player = world.ids.player
    const gumbo = Number(world.ids.playerGumbo)
    expect(gumboOfUserId(player)).equals(gumbo)
    const paired = await the()
      .selectFrom('gumbo_ids')
      .select('user_id')
      .where('gumbo_id', '=', gumbo)
      .executeTakeFirstOrThrow()
    expect(paired.user_id).equals(player)
    const member = await the()
      .selectFrom('memberships')
      .select(['jersey', 'is_player'])
      .where('user_id', '=', player)
      .where('team_id', '=', world.ids.homeTeam)
      .executeTakeFirstOrThrow()
    expect(member).deep.equals({ jersey: '21', is_player: true })
    const rows = await statRows(the(), { userIds: [player] })
    expect(rows.map(row => row.gameId)).includes(world.ids.finalGame)
    // Every player on both sides is a migrated account.
    const unmigrated = await the()
      .selectFrom('memberships')
      .leftJoin('gumbo_ids', 'gumbo_ids.user_id', 'memberships.user_id')
      .select('memberships.user_id')
      .where('memberships.team_id', 'in', [
        world.ids.homeTeam,
        world.ids.awayTeam
      ])
      .where('gumbo_ids.gumbo_id', 'is', null)
      .execute()
    expect(unmigrated).deep.equals([])
  })

  it('seeds again under another nonce without a clash', async function () {
    const again = await runUserIds({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(again.nonce).not.equals(world.nonce)
    expect(again.ids.player).not.equals(world.ids.player)
    expect(again.accounts.scorer.email).not.equals(world.accounts.scorer.email)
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
