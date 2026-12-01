import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { findInviteByCode } from '../../invites/invites'
import { type FixtureManifest, makeNonce } from './accounts'
import { isTestAddress } from './address'
import { refuseRealAddresses } from './baseline'
import {
  OBSERVABILITY_FUNNEL,
  runObservabilityFunnel
} from './observabilityFunnel'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_observability_funnel_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the observability-funnel world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  /** The world as `runFixture` runs it: the address guard first. */
  const seed = async (mailbox = MAILBOX): Promise<FixtureManifest> => {
    await refuseRealAddresses(the(), mailbox)
    return await runObservabilityFunnel({
      db: the(),
      mailbox,
      nonce: makeNonce()
    })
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
    await adminPool.query(`create database ${scratchName}`)
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    db = makeDatabase(scratchUrl)
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('seeds the accounts, teams, invite and game it names', async function () {
    const world = await seed()
    expect(world.world).equals(OBSERVABILITY_FUNNEL)
    expect(Object.keys(world.accounts).sort()).deep.equals(['admin', 'second'])
    for (const account of Object.values(world.accounts)) {
      expect(isTestAddress(MAILBOX, account.email), account.role).equals(true)
      const row = await the()
        .selectFrom('users')
        .select(['password_hash', 'is_admin', 'onboarding_step'])
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(row.password_hash).not.includes(account.password)
      expect(readPasswordRecord(row.password_hash), account.role).not.equals(
        null
      )
      expect(row.is_admin, account.role).equals(account.role === 'admin')
      expect(row.onboarding_step).equals('complete')
    }

    const teams = await the()
      .selectFrom('teams')
      .select(['id', 'name'])
      .where('id', 'in', [world.ids.creatorTeam, world.ids.joinTeam])
      .execute()
    expect(teams.find(team => team.id === world.ids.joinTeam)?.name).equals(
      world.ids.joinTeamName
    )
    for (const team of teams) expect(team.name).includes(world.nonce)

    const members = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id', 'role', 'is_player'])
      .where('team_id', 'in', [world.ids.creatorTeam, world.ids.joinTeam])
      .execute()
    const second = members.find(
      row => row.user_id === world.accounts.second.userId
    )
    expect(second?.team_id).equals(world.ids.creatorTeam)
    expect(second?.is_player).equals(true)
    // The node administrator made both teams, and runs them as one: no
    // membership of theirs is written.
    expect(
      members.filter(row => row.user_id === world.accounts.admin.userId)
    ).deep.equals([])

    const invite = await findInviteByCode(the(), world.ids.joinCode)
    expect(invite?.scopeType).equals('team')
    expect(invite?.scopeId).equals(world.ids.joinTeam)

    const game = await the()
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'status', 'start_at'])
      .where('id', '=', world.ids.game)
      .executeTakeFirstOrThrow()
    expect(game.home_team_id).equals(world.ids.creatorTeam)
    expect(game.away_team_id).equals(world.ids.joinTeam)
    expect(game.status).equals('final')
    expect(new Date(game.start_at).getTime()).lessThan(Date.now())
  })

  it('adds a disjoint copy under a second nonce', async function () {
    const [a, b] = [await seed(), await seed()]
    expect(a.nonce).not.equals(b.nonce)
    for (const name of Object.keys(a.ids)) {
      expect(a.ids[name], name).not.equals(b.ids[name])
    }
    const users = (world: FixtureManifest): string[] =>
      Object.values(world.accounts).map(account => account.userId)
    expect(users(a).filter(id => users(b).includes(id))).deep.equals([])
    const emails = (world: FixtureManifest): string[] =>
      Object.values(world.accounts).map(account => account.email)
    expect(emails(a).filter(email => emails(b).includes(email))).deep.equals([])
  })

  it('is refused on a database holding an address off the mailbox', async function () {
    let message = ''
    try {
      await seed('otherbox@example.test')
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).includes('fixtures refuse')
  })
})
