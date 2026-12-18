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
import { runTeamRestoration } from './teamRestoration'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_team_restoration_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)
const DAY_MS = 24 * 60 * 60 * 1000

describe('team-restoration world', function () {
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

  it('seeds the division’s six teams, results, scheduled games and a pending proposal, twice over, on test addresses only', async function () {
    const worlds: FixtureManifest[] = [
      await runTeamRestoration({
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      }),
      // A seed in another week moves the legacy dates by whole weeks too.
      await runTeamRestoration(
        { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
        () => Date.now() + 10 * DAY_MS
      )
    ]
    for (const [index, world] of worlds.entries()) {
      const { ids, accounts } = world
      const seededAt = Date.now() + (index === 0 ? 0 : 10 * DAY_MS)
      expect(world.world).equals('team-restoration')
      expect(Object.keys(accounts).sort()).deep.equals([
        'admin',
        'childPlayer',
        'opponentAdmin',
        'visitorsAdmin'
      ])
      expect(accounts.visitorsAdmin.email).matches(
        /^testmailbox\+team-restoration-visitorsadmin-/
      )
      expect(ids.teamAName).equals(`Demo Hawks ${world.nonce}`)
      expect(ids.divisionAName).equals(`Demo Regular ${world.nonce}`)

      const participants = await the()
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', ids.divisionA)
        .execute()
      expect(participants.map(row => row.team_id).sort()).deep.equals(
        [
          ids.teamA,
          ids.teamB,
          ids.comets,
          ids.owls,
          ids.foxes,
          ids.unscheduled
        ].sort()
      )
      const foxes = await the()
        .selectFrom('teams')
        .select(['kind', 'custodian_type', 'custodian_id'])
        .where('id', '=', ids.foxes)
        .executeTakeFirstOrThrow()
      expect(foxes).deep.equals({
        kind: 'external',
        custodian_type: 'division',
        custodian_id: ids.divisionA
      })

      // Six finals in the past, the two scheduled games ahead.
      const games = await the()
        .selectFrom('games')
        .select(['id', 'status', 'start_at', 'exhibition'])
        .where('division_id', '=', ids.divisionA)
        .execute()
      const finals = games.filter(row => row.status === 'final')
      expect(finals).lengthOf(6)
      expect(finals.filter(row => row.exhibition)).lengthOf(1)
      for (const row of finals)
        expect(new Date(row.start_at).getTime()).lessThan(seededAt)
      for (const id of [ids.settingsGame, ids.managedGame]) {
        const row = games.find(game => game.id === id)
        expect(row?.status, id).equals('scheduled')
        expect(new Date(row!.start_at).getTime()).greaterThan(seededAt)
      }
      // Whole weeks: the weekday of the legacy dates is kept.
      const first = games.find(row => row.id === ids.firstResult)!
      expect(new Date(first.start_at).getUTCDay()).equals(
        new Date('2026-09-01T18:00:00Z').getUTCDay()
      )

      // Demo Hawks read 2–1–1 from these finals; no game for Unscheduled.
      const hawks = await the()
        .selectFrom('games')
        .select(['home_team_id', 'home_score', 'away_score'])
        .where('status', '=', 'final')
        .where(eb =>
          eb.or([
            eb('home_team_id', '=', ids.teamA),
            eb('away_team_id', '=', ids.teamA)
          ])
        )
        .execute()
      const record = { won: 0, lost: 0, tied: 0 }
      for (const row of hawks) {
        const own = row.home_team_id === ids.teamA
        const ours = own ? row.home_score! : row.away_score!
        const theirs = own ? row.away_score! : row.home_score!
        if (ours > theirs) record.won++
        else if (ours < theirs) record.lost++
        else record.tied++
      }
      expect(record).deep.equals({ won: 2, lost: 1, tied: 1 })
      const unscheduled = await the()
        .selectFrom('games')
        .select('id')
        .where(eb =>
          eb.or([
            eb('home_team_id', '=', ids.unscheduled),
            eb('away_team_id', '=', ids.unscheduled)
          ])
        )
        .execute()
      expect(unscheduled).deep.equals([])

      const line = await the()
        .selectFrom('game_player_stats')
        .select(['team_id', 'h'])
        .where('game_id', '=', ids.firstResult)
        .executeTakeFirstOrThrow()
      expect(line).deep.equals({ team_id: ids.teamA, h: 2 })
      const child = await the()
        .selectFrom('memberships')
        .select(['team_id', 'is_player'])
        .where('user_id', '=', accounts.childPlayer.userId)
        .execute()
      expect(child).deep.equals([{ team_id: ids.comets, is_player: true }])

      // The proposal to Demo Visitors waits on their admin.
      const pending = await the()
        .selectFrom('group_requests')
        .select(['status', 'kind'])
        .where('id', '=', ids.pendingId)
        .executeTakeFirstOrThrow()
      expect(pending).deep.equals({ status: 'pending', kind: 'game' })
    }

    const [first, second] = worlds
    for (const role of Object.keys(first.accounts))
      expect(second.accounts[role].userId, role).not.equals(
        first.accounts[role].userId
      )
    for (const id of [
      'leagueA',
      'divisionA',
      'teamA',
      'teamB',
      'visitors',
      'foxes',
      'settingsGame',
      'pendingId'
    ])
      expect(second.ids[id], id).not.equals(first.ids[id])

    expect(await refuseRealAddresses(the(), MAILBOX)).to.be.an('array')
  })
})
