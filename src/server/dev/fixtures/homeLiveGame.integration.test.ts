import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../../migrate/testDatabase'
import { type Database, makeDatabase } from '../../db/database'
import type { FixtureManifest } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runHomeLiveGame } from './homeLiveGame'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_home_live_game_${Date.now()}`

describe('the home-live-game world', function () {
  this.timeout(120000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const seeds: FixtureManifest[] = []
  let seededAt = 0
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, scratchName, migrations)
    db = makeDatabase(testDatabaseUrlOf(scratchName))
    seededAt = Date.now()
    for (const nonce of ['aa11bb22', 'cc33dd44'])
      seeds.push(await runHomeLiveGame({ db, mailbox: MAILBOX, nonce }))
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, scratchName)
      await admin.end()
    }
  })

  it('makes an administrator, a scorer and a reader who can sign in', function () {
    for (const seed of seeds) {
      expect(seed.world).equals('home-live-game')
      expect(Object.keys(seed.accounts).sort()).deep.equals([
        'admin',
        'reader',
        'scorer'
      ])
      for (const account of Object.values(seed.accounts))
        expect(account.email).matches(/^testmailbox\+home-live-game-/)
    }
  })

  it('schedules a game with no plays between two teams, starting at the seed time', async function () {
    for (const { ids } of seeds) {
      const game = await the()
        .selectFrom('games')
        .select([
          'home_team_id',
          'away_team_id',
          'division_id',
          'status',
          'start_at',
          'end_at'
        ])
        .where('id', '=', ids.game)
        .executeTakeFirstOrThrow()
      expect(game).to.deep.include({
        home_team_id: ids.homeTeam,
        away_team_id: ids.awayTeam,
        division_id: ids.division,
        status: 'scheduled'
      })
      const start = new Date(game.start_at).getTime()
      expect(start).within(seededAt - 1000, Date.now() + 1000)
      expect(new Date(game.end_at ?? 0).getTime() - start).equals(7_200_000)
      const plays = await the()
        .selectFrom('events')
        .select('id')
        .where('gameId', '=', ids.game)
        .execute()
      expect(plays).has.length(0)
      const inDivision = await the()
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', ids.division)
        .execute()
      expect(inDivision.map(row => row.team_id).sort()).deep.equals(
        [ids.homeTeam, ids.awayTeam].sort()
      )
    }
  })

  it('makes the scorer a scorekeeper and the reader a member of the home team', async function () {
    for (const { accounts, ids } of seeds) {
      const roles = await the()
        .selectFrom('scope_roles')
        .select(['scope_id', 'role'])
        .where('user_id', '=', accounts.scorer.userId)
        .execute()
      expect(roles).deep.equals([
        { scope_id: ids.homeTeam, role: 'scorekeeper' }
      ])
      const memberships = await the()
        .selectFrom('memberships')
        .select('team_id')
        .where('user_id', '=', accounts.reader.userId)
        .execute()
      expect(memberships.map(row => row.team_id)).deep.equals([ids.homeTeam])
    }
  })

  it('shares no person or group between two seeds, and holds only test addresses', async function () {
    const [first, second] = seeds
    const users = (seed: FixtureManifest): string[] =>
      Object.values(seed.accounts).map(account => account.userId)
    const groups = (seed: FixtureManifest): string[] =>
      ['homeTeam', 'awayTeam', 'league', 'division', 'game'].map(
        key => seed.ids[key]
      )
    expect(users(first)).to.not.include.any.members(users(second))
    expect(groups(first)).to.not.include.any.members(groups(second))
    await refuseRealAddresses(the(), MAILBOX)
  })
})
