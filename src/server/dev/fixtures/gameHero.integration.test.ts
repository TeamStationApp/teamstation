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
import {
  FINAL_SCORE,
  HERO_ROLES,
  runGameHero,
  SCHEDULED_START
} from './gameHero'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_game_hero_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the game-hero world', function () {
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
    await runGameHero({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })

  it('gives each hero role its roles on the home team, beside a scheduled and a final game', async function () {
    const first = await seed()
    const second = await seed()
    for (const manifest of [first, second]) {
      expect(manifest.world).equals('game-hero')
      expect(Object.keys(manifest.accounts).sort()).deep.equals(
        Object.keys(HERO_ROLES).sort()
      )
      const { ids } = manifest
      expect(ids.homeTeamName).equals(`Badgers ${manifest.nonce}`)
      expect(ids.awayTeamName).equals(`Monument Trails ${manifest.nonce}`)
      expect(ids.scheduledStart).equals(SCHEDULED_START)

      const games = await the()
        .selectFrom('games')
        .select([
          'id',
          'status',
          'home_team_id',
          'away_team_id',
          'home_score',
          'away_score',
          'linescore',
          'venue'
        ])
        .where('id', 'in', [ids.scheduledGame, ids.finalGame])
        .execute()
      const scheduled = games.find(game => game.id === ids.scheduledGame)!
      const final = games.find(game => game.id === ids.finalGame)!
      expect(scheduled.status).equals('scheduled')
      expect(scheduled.home_score).equals(null)
      expect(scheduled.linescore).equals(null)
      expect(scheduled.venue).equals(ids.venue)
      expect(final.status).equals('final')
      expect([final.home_score, final.away_score]).deep.equals([
        FINAL_SCORE.home,
        FINAL_SCORE.away
      ])
      for (const game of games) {
        expect(game.home_team_id).equals(ids.homeTeam)
        expect(game.away_team_id).equals(ids.awayTeam)
      }
      const line = final.linescore as {
        home: Record<string, unknown>
        away: Record<string, unknown>
      }
      for (const side of [line.home, line.away])
        for (const stat of ['h', 'bb', 'k', 'hr', 'e'])
          expect(side[stat], stat).a('number')

      for (const [role, { roles }] of Object.entries(HERO_ROLES)) {
        expect(ids[`${role}Roles`]).equals(roles.join(','))
        const userId = manifest.accounts[role].userId
        const given = await the()
          .selectFrom('scope_roles')
          .select('role')
          .where('user_id', '=', userId)
          .where('scope_type', '=', 'team')
          .where('scope_id', '=', ids.homeTeam)
          .execute()
        const member = await the()
          .selectFrom('memberships')
          .select('role')
          .where('user_id', '=', userId)
          .where('team_id', '=', ids.homeTeam)
          .executeTakeFirst()
        if (role === 'admin') {
          // The owner who made both teams, and nothing else.
          expect(given.map(row => row.role)).deep.equals(['admin'])
          expect(member?.role).equals('owner')
        } else {
          expect(given.map(row => row.role).sort()).deep.equals(
            [...roles].sort()
          )
          expect(member?.role).equals('member')
        }
      }
    }
    const people = (manifest: FixtureManifest): string[] =>
      Object.values(manifest.accounts).map(account => account.userId)
    expect(people(first)).not.to.include.any.members(people(second))
    expect([first.ids.homeTeam, first.ids.awayTeam]).not.to.include.any.members(
      [second.ids.homeTeam, second.ids.awayTeam]
    )
    await refuseRealAddresses(the(), MAILBOX)
  })
})
