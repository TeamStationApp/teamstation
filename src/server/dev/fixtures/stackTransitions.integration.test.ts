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
import { type Database, makeDatabase } from '../../db/database'
import type { FixtureManifest, WorldContext } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runStackTransitions } from './stackTransitions'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_stack_transitions_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('stack-transitions world', function () {
  this.timeout(240000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const context = (nonce: string): WorldContext => ({
    db: the(),
    mailbox: MAILBOX,
    nonce
  })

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

  /** Every row the navigation specs read, in `manifest`. */
  async function expectWorld(manifest: FixtureManifest): Promise<void> {
    const { accounts, ids, nonce } = manifest
    const reader = accounts[ids.readerRole]
    expect(ids.readerRole).equals('leagueAdmin')
    expect(reader.email).includes('+stack-transitions-leagueadmin-')

    const visitors = await the()
      .selectFrom('teams')
      .select('name')
      .where('id', '=', ids.visitors)
      .executeTakeFirstOrThrow()
    expect(visitors.name).equals(ids.visitorsName)
    expect(ids.visitorsName).equals(`Demo Owls ${nonce}`)
    expect(
      await the()
        .selectFrom('division_team_parents')
        .select('team_id')
        .where('division_id', '=', ids.divisionA)
        .where('team_id', 'in', [ids.teamA, ids.visitors])
        .execute()
    ).length(2)

    const extra = ids.extraTeams.split(',')
    expect(extra).length(12)
    expect(ids.extraTeamCount).equals('12')
    const named = await the()
      .selectFrom('teams')
      .select('name')
      .where('id', 'in', extra)
      .orderBy('name')
      .execute()
    expect(named.map(row => row.name)).deep.equals(
      Array.from(
        { length: 12 },
        (_, index) => `Navigation team ${index} ${nonce}`
      ).sort()
    )
    const administered = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'role'])
      .where('user_id', '=', reader.userId)
      .where('scope_type', '=', 'team')
      .execute()
    const teamsHeld = (role: string): string[] =>
      administered.filter(row => row.role === role).map(row => row.scope_id)
    // Demo Owls he administers through Demo Regular, as its creator.
    expect(teamsHeld('admin')).to.include.members([ids.teamA, ...extra])
    expect(teamsHeld('scorekeeper')).deep.equals([ids.teamA])

    const adult = await the()
      .selectFrom('users')
      .select(['is_adult', 'age_source'])
      .where('id', '=', reader.userId)
      .executeTakeFirstOrThrow()
    expect(adult).deep.equals({ is_adult: true, age_source: 'self' })

    const player = await the()
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select([
        'users.display_name',
        'users.login_enabled',
        'memberships.team_id',
        'memberships.is_player'
      ])
      .where('users.id', '=', ids.player)
      .executeTakeFirstOrThrow()
    expect(player).deep.equals({
      display_name: ids.playerName,
      login_enabled: false,
      team_id: ids.teamA,
      is_player: true
    })
    expect(ids.playerName.startsWith(ids.playerShort)).equals(true)

    const game = await the()
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'division_id',
        'status',
        'start_at'
      ])
      .where('id', '=', ids.game)
      .executeTakeFirstOrThrow()
    expect(game).deep.include({
      home_team_id: ids.teamA,
      away_team_id: ids.visitors,
      division_id: ids.divisionA,
      status: 'scheduled'
    })
    expect(game.start_at.toISOString()).equals(
      new Date(ids.gameStart).toISOString()
    )
    expect(
      await the()
        .selectFrom('videos')
        .select(['game_id', 'kind', 'status'])
        .where('id', '=', ids.video)
        .executeTakeFirstOrThrow()
    ).deep.equals({ game_id: ids.game, kind: 'program', status: 'ready' })
  }

  it('seeds the navigation world twice without a collision', async function () {
    const first = await runStackTransitions(context('a7a7a7a7'))
    const second = await runStackTransitions(context('b8b8b8b8'))
    expect(first.world).equals('stack-transitions')
    expect(first.nonce).equals('a7a7a7a7')
    for (const manifest of [first, second]) await expectWorld(manifest)

    const made = (
      manifest: FixtureManifest
    ): { users: string[]; teams: string[] } => ({
      users: [
        ...Object.values(manifest.accounts).map(account => account.userId),
        manifest.ids.player
      ],
      teams: [
        manifest.ids.teamA,
        manifest.ids.visitors,
        ...manifest.ids.extraTeams.split(',')
      ]
    })
    const a = made(first)
    const b = made(second)
    expect(a.users.filter(id => b.users.includes(id))).deep.equals([])
    expect(a.teams.filter(id => b.teams.includes(id))).deep.equals([])
    expect(first.ids.game).not.equals(second.ids.game)
    await refuseRealAddresses(the(), MAILBOX)
  })
})
