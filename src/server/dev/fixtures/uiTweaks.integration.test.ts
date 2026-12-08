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
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import { READER_ROLES, runUiTweaks } from './uiTweaks'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_ui_tweaks_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the ui-tweaks world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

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

  const seed = async (): Promise<FixtureManifest> =>
    await runUiTweaks({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })

  it('seeds the league, its teams, events, games and video the public, settings and playback specs read', async function () {
    const first = await seed()
    const second = await seed()
    for (const manifest of [first, second]) {
      const { ids, accounts, nonce } = manifest
      expect(manifest.world).equals('ui-tweaks')
      expect(Object.keys(accounts).sort()).deep.equals([
        'admin',
        'nonmember',
        'player',
        'rival'
      ])
      const admin = await the()
        .selectFrom('users')
        .select(['is_admin', 'display_name'])
        .where('id', '=', accounts.admin.userId)
        .executeTakeFirstOrThrow()
      expect(admin).deep.equals({ is_admin: true, display_name: 'Babe Ruth' })

      const names = new Map(
        (
          await the()
            .selectFrom('teams')
            .select(['id', 'name'])
            .where('id', 'in', [ids.wolves, ids.owls, ids.standalone])
            .execute()
        ).map(row => [row.id, row.name])
      )
      expect(names.get(ids.wolves)).equals(`Winter Wolves ${nonce}`)
      expect(names.get(ids.owls)).equals(`Orchard Owls ${nonce}`)
      expect(names.get(ids.standalone)).equals(`Demo Visitors ${nonce}`)
      const divisions = await the()
        .selectFrom('divisions')
        .select(['id', 'name', 'year', 'league_id'])
        .where('id', 'in', [ids.division, ids.playoffs])
        .orderBy('year')
        .execute()
      expect(
        divisions.map(row => [row.name, row.year, row.league_id])
      ).deep.equals([
        ['Winter Weekends', 2027, ids.league],
        ['Spring Playoffs', 2028, ids.league]
      ])
      const held = await the()
        .selectFrom('division_teams')
        .select('division_id')
        .where('team_id', '=', ids.wolves)
        .where('active', '=', true)
        .execute()
      expect(held.map(row => row.division_id)).to.include.members([
        ids.division,
        ids.playoffs
      ])

      const roles = await the()
        .selectFrom('scope_roles')
        .select(['scope_type', 'scope_id', 'role'])
        .where('user_id', '=', accounts.admin.userId)
        .execute()
      for (const [type, scope] of [
        ['league', ids.league],
        ['division', ids.division],
        ['team', ids.wolves]
      ])
        expect(
          roles.some(
            row =>
              row.scope_type === type &&
              row.scope_id === scope &&
              row.role === 'admin'
          ),
          `admin of the ${type}`
        ).equals(true)
      for (const role of READER_ROLES)
        expect(
          roles.some(row => row.scope_id === ids.wolves && row.role === role),
          role
        ).equals(true)
      expect(
        await the()
          .selectFrom('memberships')
          .select('is_player')
          .where('user_id', '=', accounts.player.userId)
          .where('team_id', '=', ids.wolves)
          .executeTakeFirstOrThrow()
      ).deep.equals({ is_player: true })
      expect(
        await the()
          .selectFrom('memberships')
          .select('id')
          .where('user_id', '=', accounts.nonmember.userId)
          .where('team_id', 'in', [ids.wolves, ids.owls])
          .execute()
      ).deep.equals([])

      const events = await the()
        .selectFrom('team_events')
        .select(['event_type', 'title'])
        .where('team_id', '=', ids.wolves)
        .orderBy('event_type')
        .execute()
      expect(events).deep.equals([
        { event_type: 'other', title: 'Team meeting' },
        { event_type: 'practice', title: 'Practice' }
      ])

      const games = await the()
        .selectFrom('games')
        .select(['id', 'status', 'notes', 'linescore', 'home_score'])
        .where('id', 'in', [ids.scheduledGame, ids.liveGame, ids.finalGame])
        .execute()
      const status = new Map(games.map(game => [game.id, game]))
      expect(status.get(ids.scheduledGame)?.status).equals('scheduled')
      expect(status.get(ids.liveGame)?.status).equals('inProgress')
      expect(status.get(ids.liveGame)?.linescore).equals(null)
      const final = status.get(ids.finalGame)!
      expect(final.status).equals('final')
      expect(final.notes).equals('Private team notes')
      expect(final.home_score).equals(4)
      expect(final.linescore).not.equals(null)
      expect(
        await the()
          .selectFrom('videos')
          .select(['game_id', 'status'])
          .where('id', '=', ids.finalVideo)
          .executeTakeFirstOrThrow()
      ).deep.equals({ game_id: ids.finalGame, status: 'ready' })
      expect(
        await the()
          .selectFrom('videos')
          .select('id')
          .where('game_id', '=', ids.liveGame)
          .execute()
      ).deep.equals([])
    }
    const people = (manifest: FixtureManifest): string[] =>
      Object.values(manifest.accounts).map(account => account.userId)
    const teams = (manifest: FixtureManifest): string[] => [
      manifest.ids.wolves,
      manifest.ids.owls,
      manifest.ids.standalone
    ]
    expect(people(first)).not.to.include.any.members(people(second))
    expect(teams(first)).not.to.include.any.members(teams(second))
    await refuseRealAddresses(the(), MAILBOX)
  })
})
