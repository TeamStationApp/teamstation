import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { localClock, localDate } from '../../../common/umpireTime'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { addEmail } from '../../auth/emails'
import { readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import type { NewPushRequest } from '../../push/requests'
import { onPeopleList } from '../../teams/teamRoster'
import { saveNoticeSettings } from '../../umpires/notices'
import { insertUser } from '../../users/insertUser'
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import {
  pacific,
  plusDays,
  runUmpireDigest,
  runUmpireNotices,
  UMPIRE_LEAGUE_ZONE
} from './umpireNotices'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_umpire_league_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)
/** A morning in Pacific, before the day's digest is due. */
const NOW = new Date('2027-04-14T15:00:00Z')

describe('the umpire-notices worlds', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const context = (): {
    db: Kysely<Database>
    mailbox: string
    nonce: string
  } => ({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })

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

  it('counts Pacific days and clocks, and refuses a time Pacific skips', function () {
    const at = pacific('2027-04-15', '18:00')
    expect(localDate(at, UMPIRE_LEAGUE_ZONE)).equals('2027-04-15')
    expect(localClock(at, UMPIRE_LEAGUE_ZONE)).equals('18:00')
    expect(pacific('2027-01-15', '18:00').toISOString()).equals(
      '2027-01-16T02:00:00.000Z'
    )
    expect(plusDays('2027-04-30', 1)).equals('2027-05-01')
    expect(() => pacific('2027-03-14', '02:30')).to.throw('no 2027-03-14 02:30')
  })

  it('makes the admin, umpire and guardian, each signing in by password', async function () {
    const world = await runUmpireNotices(context(), NOW)
    expect(world.world).equals('umpire-notices')
    expect(Object.keys(world.accounts)).deep.equals([
      'admin',
      'umpire',
      'guardian'
    ])
    for (const account of Object.values(world.accounts)) {
      expect(account.email).equals(
        `testmailbox+umpire-notices-${account.role}-${world.nonce}@example.test`
      )
      const row = await the()
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(readPasswordRecord(row.password_hash ?? '')).not.equals(null)
    }
  })

  it('makes the league, its admin, the certified umpire and the Pacific games', async function () {
    const world = await runUmpireNotices(context(), NOW)
    const { ids, accounts } = world
    expect(ids.today).equals('2027-04-14')
    const league = await the()
      .selectFrom('leagues')
      .select(['name', 'locality', 'umpire_management'])
      .where('id', '=', ids.league)
      .executeTakeFirstOrThrow()
    expect(league).deep.include({
      name: `QPLL ${world.nonce}`,
      locality: null,
      umpire_management: true
    })
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'role'])
      .where('scope_type', '=', 'league')
      .where('scope_id', '=', ids.league)
      .execute()
    expect(roles).deep.equals([
      { user_id: accounts.admin.userId, role: 'admin' }
    ])
    const division = await the()
      .selectFrom('divisions')
      .select(['timezone', 'league_id'])
      .where('id', '=', ids.division)
      .executeTakeFirstOrThrow()
    expect(division).deep.equals({
      timezone: UMPIRE_LEAGUE_ZONE,
      league_id: ids.league
    })
    expect(
      await the()
        .selectFrom('league_umpires')
        .select('user_id')
        .where('league_id', '=', ids.league)
        .execute()
    ).deep.equals([{ user_id: accounts.umpire.userId }])
    const certified = await the()
      .selectFrom('umpire_certifications')
      .select(['level_id', 'type_id', 'enabled'])
      .where('user_id', '=', accounts.umpire.userId)
      .execute()
    expect(certified).deep.equals([
      { level_id: ids.majors, type_id: ids.plate, enabled: true }
    ])
    const needs = await the()
      .selectFrom('division_umpire_type_requirements')
      .select(['type_id', 'required_count'])
      .where('division_id', '=', ids.division)
      .execute()
    expect(needs).deep.equals([{ type_id: ids.plate, required_count: 1 }])
    expect(ids.slot).equals(`${ids.plate}:1`)
    const games = await the()
      .selectFrom('games')
      .select(['id', 'start_at', 'timezone'])
      .where('division_id', '=', ids.division)
      .orderBy('start_at')
      .execute()
    expect(games).length(19)
    const at = (id: string): string => {
      const found = games.find(row => row.id === id)
      if (found == null) throw new Error(`no game ${id}`)
      const start = new Date(found.start_at)
      return `${localDate(start, UMPIRE_LEAGUE_ZONE)} ${localClock(start, UMPIRE_LEAGUE_ZONE)}`
    }
    expect(at(ids.noon)).equals('2027-04-15 12:00')
    expect(at(ids.near1)).equals('2027-04-15 18:00')
    expect(at(ids.near2)).equals('2027-04-15 19:00')
    expect(at(ids.far)).equals('2027-04-18 18:00')
    expect(games.every(row => row.timezone === UMPIRE_LEAGUE_ZONE)).equals(true)
    const assigned = await the()
      .selectFrom('umpire_assignments')
      .select(['game_id', 'slot', 'user_id'])
      .where(
        'game_id',
        'in',
        games.map(row => row.id)
      )
      .execute()
    expect(assigned).deep.equals([
      { game_id: ids.noon, slot: ids.slot, user_id: accounts.umpire.userId }
    ])
    const onRoster = await the()
      .selectFrom('memberships')
      .select('user_id')
      .where('team_id', '=', ids.home)
      .execute()
    for (const role of ['umpire', 'guardian'])
      expect(
        onRoster.map(row => row.user_id),
        role
      ).includes(accounts[role].userId)
    // L may make G1 an admin: the league's people list holds them.
    expect(
      await onPeopleList(
        the(),
        { kind: 'league', id: ids.league },
        accounts.guardian.userId
      )
    ).equals(true)
    expect(
      await the()
        .selectFrom('league_umpire_notifications')
        .select('user_id')
        .where('league_id', '=', ids.league)
        .execute()
    ).deep.equals([])
  })

  it('a second seed under another nonce shares no account, league or game', async function () {
    const first = await runUmpireNotices(context(), NOW)
    const second = await runUmpireNotices(context(), NOW)
    for (const role of ['admin', 'umpire', 'guardian'])
      expect(second.accounts[role].userId).not.equals(
        first.accounts[role].userId
      )
    for (const id of ['league', 'division', 'home', 'near1', 'noon', 'plate'])
      expect(second.ids[id], id).not.equals(first.ids[id])
  })

  it('umpire-digest records D’s digest, nothing on the rerun, then D+1’s, queueing one push each', async function () {
    const queued: NewPushRequest[] = []
    let refusals = 1
    let closed = false
    const world: FixtureManifest = await runUmpireDigest(context(), NOW, {
      add: async request => {
        // The first try finds the queue still connecting.
        if (refusals-- > 0) return false
        queued.push(request)
        return true
      },
      close: async () => {
        closed = true
      }
    })
    expect(world.world).equals('umpire-digest')
    expect(closed).equals(true)
    const { ids, accounts } = world
    expect(ids.sweeps).equals('1,0,1')
    const digests = ids.digests.split(',')
    expect(digests).length(2)
    const rows = await the()
      .selectFrom('notification_events')
      .select(['id', 'revision', 'metadata'])
      .where('id', 'in', digests)
      .orderBy('revision')
      .execute()
    expect(rows.map(row => row.revision)).deep.equals([20270414, 20270415])
    for (const row of rows) {
      const metadata = row.metadata as Record<string, string>
      expect(metadata.title).equals('2 games still need umpires')
      expect(metadata.gameId).equals(ids.near1)
    }
    expect(queued).length(2)
    expect(
      queued.map(request => (request as { tag?: string }).tag)
    ).deep.equals(digests.map(id => `event:league:${id}`))
    const settled = await the()
      .selectFrom('notification_receipts')
      .select('dismissed_at')
      .where('event_id', '=', digests[0])
      .where('user_id', '=', accounts.admin.userId)
      .executeTakeFirst()
    expect(settled?.dismissed_at).not.equals(null)
    const registration = await the()
      .selectFrom('push_registrations')
      .select(['user_id', 'platform', 'league_management', 'messages'])
      .where('id', '=', ids.registration)
      .executeTakeFirstOrThrow()
    expect(registration).deep.equals({
      user_id: accounts.admin.userId,
      platform: 'web',
      league_management: true,
      messages: false
    })
    const settings = await the()
      .selectFrom('league_umpire_notifications')
      .select(['missing_slots', 'days_before', 'sign_ups', 'withdrawals'])
      .where('league_id', '=', ids.league)
      .where('user_id', '=', accounts.admin.userId)
      .executeTakeFirstOrThrow()
    expect(settings).deep.equals({
      missing_slots: true,
      days_before: 1,
      sign_ups: false,
      withdrawals: false
    })
  })

  it('umpire-digest counts and pushes its own league’s digests alone', async function () {
    // Another world's league with missing slots on, as umpire-opt-in-ask
    // leaves one: the sweeps record its digests and hold back their pushes.
    const other = await runUmpireNotices(context(), NOW)
    await saveNoticeSettings(
      the(),
      { userId: other.accounts.admin.userId, isAdmin: false, scopes: [] },
      other.ids.league,
      { missingSlots: true, daysBefore: 1 }
    )
    const queued: NewPushRequest[] = []
    const world = await runUmpireDigest(context(), NOW, {
      add: async request => {
        queued.push(request)
        return true
      },
      close: async () => undefined
    })
    expect(world.ids.sweeps).equals('1,0,1')
    expect(world.ids.heldBack).equals('1,0,1')
    expect(
      queued.map(request => (request as { tag?: string }).tag)
    ).deep.equals(world.ids.digests.split(',').map(id => `event:league:${id}`))
  })

  it('refuses a database holding an address that is not the mailbox’s', async function () {
    expect(await refuseRealAddresses(the(), MAILBOX)).not.equals(undefined)
    const stranger = await insertUser(the(), {
      display_name: 'Not Ours',
      first_name: 'Not',
      last_name: 'Ours',
      login_enabled: true
    })
    await addEmail(the(), stranger, 'someone@elsewhere.test', {
      isPrimary: true,
      source: 'manual'
    })
    let refused = ''
    try {
      await refuseRealAddresses(the(), MAILBOX)
    } catch (error) {
      refused = (error as Error).message
    }
    expect(refused).includes('fixtures refuse')
    await the()
      .deleteFrom('user_emails')
      .where('user_id', '=', stranger as never)
      .execute()
  })
})
