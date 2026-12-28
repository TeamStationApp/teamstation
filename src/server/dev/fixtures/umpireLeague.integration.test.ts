import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { passwordBytes } from '../../../common/passwordProtocol'
import { umpirePositions } from '../../../common/umpires'
import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { passwordMatches } from '../../../test/passwordRecords'
import { fixturePositions } from '../../../test/umpireTypes'
import { nativeArgon, readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { serverConfig } from '../../serverConfig'
import type { FixtureManifest } from './accounts'
import { isTestAddress } from './address'
import { runFixture } from './cli'
import {
  runUmpireLeague,
  shifted,
  UMPIRE_BROWSER_NOW,
  YEAR_SHIFT
} from './umpireLeague'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_umpire_league_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the umpire-league world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  let first: FixtureManifest
  let second: FixtureManifest

  before(async function () {
    adminPool = new Pool({ connectionString: testDatabaseUrl })
    // A copy of the migrated template, as the repo's other database tests make
    // theirs: the gate runs many integration files at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    first = await runUmpireLeague({ db, mailbox: MAILBOX, nonce: 'aaaa1111' })
    second = await runUmpireLeague({
      db,
      mailbox: MAILBOX,
      nonce: 'bbbb2222'
    })
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('moves legacy dates to a year with the same calendar', function () {
    expect(shifted('2027-04-04T00:00:00Z')).equals('2038-04-04T00:00:00Z')
    expect(shifted('2027-03-02')).equals('2038-03-02')
    expect(new Date(shifted('2027-04-03')).getUTCDay()).equals(
      new Date('2027-04-03').getUTCDay()
    )
    expect(first.ids.browserNow).equals(shifted(UMPIRE_BROWSER_NOW))
    expect(first.ids.yearShift).equals(String(YEAR_SHIFT))
  })

  it('makes accounts that sign in with their passwords', async function () {
    expect(Object.keys(first.accounts).sort()).deep.equals([
      'ada',
      'billy',
      'bobby',
      'lou',
      'uma'
    ])
    for (const account of Object.values(first.accounts)) {
      expect(isTestAddress(MAILBOX, account.email)).equals(true)
      expect(account.email).contains(first.nonce)
      const row = await the()
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', account.userId)
        .executeTakeFirstOrThrow()
      const record = readPasswordRecord(row.password_hash)
      expect(record).not.equals(null)
      const clientHash = await nativeArgon(
        passwordBytes(account.password),
        record!.client
      )
      expect(await passwordMatches(clientHash, row.password_hash)).equals(true)
    }
    expect(first.accounts.uma.displayName).equals('Uma Lee')
  })

  it('holds the league, its umpires and the game the specs read', async function () {
    const { ids, accounts } = first
    const league = await the()
      .selectFrom('leagues')
      .select(['name', 'umpire_management', 'umpire_credits'])
      .where('id', '=', ids.league)
      .executeTakeFirstOrThrow()
    expect(league).deep.equals({
      name: 'Demo League',
      umpire_management: true,
      umpire_credits: true
    })
    const types = await the()
      .selectFrom('umpire_types')
      .select(['id', 'name', 'position'])
      .where('league_id', '=', ids.league)
      .orderBy('position')
      .execute()
    expect(types).deep.equals([
      { id: ids.plate, name: 'Plate', position: 0 },
      { id: ids.field, name: 'Field', position: 1 }
    ])
    const counts = await the()
      .selectFrom('division_umpire_type_requirements')
      .select(['type_id', 'required_count', 'optional_count'])
      .where('division_id', '=', ids.regular)
      .execute()
    const legacyId = { [ids.plate]: 'uty_plate', [ids.field]: 'uty_field' }
    expect(
      umpirePositions(
        [
          { id: 'uty_plate', name: 'Plate', position: 0, inUse: true },
          { id: 'uty_field', name: 'Field', position: 1, inUse: true }
        ],
        counts.map(c => ({
          typeId: legacyId[c.type_id],
          required: c.required_count,
          optional: c.optional_count
        }))
      )
    ).deep.equals(fixturePositions())
    const required = await the()
      .selectFrom('division_umpire_requirements')
      .select('level_id')
      .where('division_id', '=', ids.regular)
      .execute()
    expect(required).deep.equals([{ level_id: ids.majors }])
    const umpires = await the()
      .selectFrom('league_umpires')
      .select('user_id')
      .where('league_id', '=', ids.league)
      .execute()
    expect(umpires).deep.equals([{ user_id: accounts.uma.userId }])
    const certified = await the()
      .selectFrom('umpire_certifications')
      .selectAll()
      .where('user_id', '=', accounts.uma.userId)
      .execute()
    expect(certified).deep.equals([
      {
        user_id: accounts.uma.userId,
        level_id: ids.majors,
        type_id: ids.plate,
        enabled: true
      }
    ])
    const game = await the()
      .selectFrom('games')
      .select(['division_id', 'home_team_id', 'away_team_id', 'start_at'])
      .where('id', '=', ids.game)
      .executeTakeFirstOrThrow()
    expect(game).deep.equals({
      division_id: ids.regular,
      home_team_id: ids.hawks,
      away_team_id: ids.eagles,
      start_at: new Date('2038-04-04T00:00:00Z')
    })
    const divisions = await the()
      .selectFrom('divisions')
      .select(['id', 'name', 'ends_on'])
      .where('league_id', '=', ids.league)
      .orderBy('name')
      .execute()
    expect(divisions.map(s => s.name)).deep.equals([
      'Demo Playoffs',
      'Demo Regular'
    ])
    // Demo Playoffs has ended at any real date; Demo Regular has not.
    const today = new Date().toISOString().slice(0, 10)
    const ends = (id: string): string => {
      const value = divisions.find(s => s.id === id)?.ends_on as unknown
      return value instanceof Date
        ? value.toISOString().slice(0, 10)
        : String(value)
    }
    expect(ends(ids.playoffs) < today).equals(true)
    expect(ends(ids.regular) > today).equals(true)
    const links = await the()
      .selectFrom('user_links')
      .select('related_user_id')
      .where('user_id', '=', accounts.uma.userId)
      .execute()
    expect(links.map(l => l.related_user_id).sort()).deep.equals(
      [accounts.billy.userId, accounts.bobby.userId].sort()
    )
    const admin = await the()
      .selectFrom('scope_roles')
      .select('role')
      .where('user_id', '=', accounts.ada.userId)
      .where('scope_type', '=', 'league')
      .where('scope_id', '=', ids.league)
      .executeTakeFirstOrThrow()
    expect(admin.role).equals('admin')
  })

  it('seeds twice under two nonces without a clash', function () {
    for (const key of Object.keys(first.ids).filter(
      key => !['browserNow', 'yearShift'].includes(key)
    ))
      expect(second.ids[key], key).not.equals(first.ids[key])
    for (const role of Object.keys(first.accounts)) {
      expect(second.accounts[role].userId).not.equals(
        first.accounts[role].userId
      )
      expect(second.accounts[role].email).not.equals(first.accounts[role].email)
    }
  })

  it('refuses through the script without test settings', async function () {
    const saved = serverConfig.testSettings
    serverConfig.testSettings = false
    try {
      let message = ''
      try {
        await runFixture({ world: 'umpire-league', mailbox: MAILBOX })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).includes('testSettings')
    } finally {
      serverConfig.testSettings = saved
    }
  })
})
