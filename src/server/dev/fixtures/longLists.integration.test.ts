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
import type { FixtureManifest } from './accounts'
import { isTestAddress } from './address'
import { refuseRealAddresses } from './baseline'
import { LONG_LISTS_SHAPE, longListsGameId, runLongLists } from './longLists'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_long_lists_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the long-lists world', function () {
  this.timeout(300000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const seeded: FixtureManifest[] = []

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
    for (const nonce of ['a1b2c3d4', 'e5f6a7b8'])
      seeded.push(await runLongLists({ db, mailbox: MAILBOX, nonce }))
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('makes its people on the mailbox only, under its nonce', function () {
    for (const manifest of seeded) {
      expect(manifest.world).equals('long-lists')
      expect(Object.keys(manifest.accounts)).deep.equals([
        'person',
        'opponent',
        'umpire',
        'viewer'
      ])
      for (const account of Object.values(manifest.accounts)) {
        expect(isTestAddress(MAILBOX, account.email)).equals(true)
        expect(account.email).includes(manifest.nonce)
      }
      expect(manifest.accounts.person.displayName).equals('Babe Ruth')
    }
  })

  it('seeds the Hawks’ schedule around the seed time, with the next game in the middle', async function () {
    for (const { ids, nonce } of seeded) {
      const games = await the()
        .selectFrom('games')
        .select(['id', 'start_at', 'status', 'division_id'])
        .where('id', 'like', `${ids.gamePrefix}%`)
        .execute()
      // 276 of the Hawks', eight at one start, and the highlights game.
      expect(games).length(276 + 8 + 1)
      const next = games.find(game => game.id === ids.nextGame)
      expect(next?.status).equals('scheduled')
      expect(new Date(next!.start_at).getTime()).greaterThan(Date.now())
      expect(ids.nextGame).equals(
        longListsGameId(nonce, Number(ids.nextGamePlace))
      )
      const before = games.find(
        game =>
          game.id === longListsGameId(nonce, Number(ids.nextGamePlace) - 1)
      )
      expect(new Date(before!.start_at).getTime()).lessThan(Date.now())
      expect(
        games.filter(game => game.division_id === ids.playoffs).length
      ).greaterThan(0)
      expect(ids.tiedGames.split(',')).length(8)
      // The tied games stand between the seeded games either side of tiedPlace.
      const startOf = (id: string): number =>
        new Date(games.find(game => game.id === id)!.start_at).getTime()
      const tiedAt = startOf(ids.tiedGames.split(',')[0])
      const tiedPlace = Number(ids.tiedPlace)
      expect(startOf(longListsGameId(nonce, tiedPlace))).greaterThan(tiedAt)
      expect(startOf(longListsGameId(nonce, tiedPlace - 1))).lessThan(tiedAt)
      const signup = games.find(game => game.id === ids.umpireSignupGame)
      expect(signup?.status).equals('scheduled')
      const practices = await the()
        .selectFrom('team_events')
        .select('id')
        .where('team_id', '=', ids.team)
        .execute()
      expect(practices).length(80)
    }
  })

  it('seeds the highlights game’s 300 plays and the player’s plays, some hidden', async function () {
    for (const { ids, nonce } of seeded) {
      const video = await the()
        .selectFrom('videos')
        .select(['game_id', 'status'])
        .where('id', '=', ids.highlightsVideo)
        .executeTakeFirstOrThrow()
      expect(video).deep.equals({
        game_id: ids.highlightsGame,
        status: 'ready'
      })
      const plays = await the()
        .selectFrom('events')
        .select(['gameId', 'hidden'])
        .where('gameId', '=', ids.highlightsGame)
        .execute()
      expect(plays).length(LONG_LISTS_SHAPE.highlights)
      expect(ids.highlights).equals('300')
      const player = await the()
        .selectFrom('memberships')
        .select(['team_id', 'is_player'])
        .where('user_id', '=', ids.player as never)
        .executeTakeFirstOrThrow()
      expect(player).deep.equals({ team_id: ids.team, is_player: true })
      const hidden = await the()
        .selectFrom('events')
        .select('id')
        .where('id', 'like', `evt_long_${nonce}_p_%`)
        .where('hidden', '=', true)
        .execute()
      expect(hidden.length).greaterThan(0)
    }
  })

  it('seeds invitations both ways and the notices Pending, Sent and History read', async function () {
    for (const { ids, accounts, nonce } of seeded) {
      const requests = await the()
        .selectFrom('group_requests')
        .select(['sender_scope_id', 'status'])
        .where('sender_scope_id', 'in', [ids.team, ids.opponentTeam])
        .execute()
      expect(
        requests.filter(row => row.sender_scope_id === ids.opponentTeam)
      ).length(LONG_LISTS_SHAPE.pendingNotices)
      expect(requests.filter(row => row.sender_scope_id === ids.team)).length(
        LONG_LISTS_SHAPE.sentNotices
      )
      expect(requests.every(row => row.status === 'pending')).equals(true)
      const notices = await the()
        .selectFrom('notification_events')
        .select(['id', 'source_type', 'recorded_recipients'])
        .where('id', 'like', `nev_long_${nonce}_%`)
        .execute()
      expect(notices).length(
        LONG_LISTS_SHAPE.historyNotices + LONG_LISTS_SHAPE.reminders
      )
      expect(notices.map(row => row.id)).includes(ids.firstReminder)
      for (const row of notices)
        expect(row.recorded_recipients).deep.equals([accounts.person.userId])
    }
  })

  it('seeds Demo League A’s umpires: types, requirements, notes and assignments', async function () {
    for (const { ids, accounts } of seeded) {
      const league = await the()
        .selectFrom('leagues')
        .select(['umpire_management'])
        .where('id', '=', ids.league)
        .executeTakeFirstOrThrow()
      expect(league.umpire_management).equals(true)
      const divisions = await the()
        .selectFrom('divisions')
        .select('name')
        .where('league_id', '=', ids.league)
        .orderBy('name')
        .execute()
      expect(divisions.map(row => row.name)).deep.equals([
        'Demo Playoffs',
        'Demo Regular'
      ])
      const umpires = await the()
        .selectFrom('league_umpires')
        .select('user_id')
        .where('league_id', '=', ids.league)
        .execute()
      expect(umpires.map(row => row.user_id).sort()).deep.equals(
        [accounts.person.userId, accounts.umpire.userId].sort()
      )
      const notes = await the()
        .selectFrom('game_umpire_notes')
        .select('game_id')
        .where('note_type_id', '=', ids.uniformNoteType)
        .execute()
      expect(notes.length).greaterThan(0)
      const assignments = await the()
        .selectFrom('umpire_assignments')
        .select('slot')
        .where('user_id', '=', accounts.umpire.userId as never)
        .execute()
      expect(assignments.length).greaterThan(0)
      for (const { slot } of assignments) expect(slot).match(/^uty_plate_/)
      const roles = await the()
        .selectFrom('scope_roles')
        .select('scope_id')
        .where('user_id', '=', accounts.person.userId as never)
        .where('role', '=', 'admin')
        .execute()
      expect(roles.map(row => row.scope_id)).includes(ids.league)
      expect(roles.map(row => row.scope_id)).includes(ids.team)
    }
  })

  it('shares no person or team between two seeds', async function () {
    const [one, two] = seeded
    const people = (manifest: FixtureManifest): string[] =>
      Object.values(manifest.accounts).map(account => account.userId)
    expect(people(one).filter(id => people(two).includes(id))).deep.equals([])
    for (const key of ['team', 'opponentTeam', 'league', 'division', 'player'])
      expect(one.ids[key]).not.equals(two.ids[key])
    const teams = async (manifest: FixtureManifest): Promise<string[]> =>
      (
        await the()
          .selectFrom('memberships')
          .select('team_id')
          .where('user_id', '=', manifest.accounts.person.userId as never)
          .execute()
      ).map(row => row.team_id)
    const mine = await teams(one)
    expect((await teams(two)).filter(id => mine.includes(id))).deep.equals([])
  })

  it('leaves no address that would make the next world refuse', async function () {
    expect(await refuseRealAddresses(the(), MAILBOX)).not.equals(undefined)
  })
})
