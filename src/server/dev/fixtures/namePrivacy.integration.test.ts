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
import { readPlays } from '../../events/postPlays'
import type { FixtureManifest, WorldContext } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runNamePrivacy } from './namePrivacy'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_name_privacy_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const ROLES = [
  'admin',
  'rivalAdmin',
  'coach',
  'scorekeeper',
  'stranger',
  'parent',
  'divisionCoach',
  'teammate'
]

describe('name-privacy world', function () {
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

  /** The rows the name-privacy specs read, in `manifest`. */
  async function expectWorld(manifest: FixtureManifest): Promise<void> {
    const { accounts, ids, nonce } = manifest
    expect(manifest.world).equals('name-privacy')
    for (const role of ROLES) {
      expect(accounts, role).to.have.property(role)
      // Addresses are stored in lower case.
      expect(accounts[role].email).includes(
        `+name-privacy-${role}-${nonce}`.toLowerCase()
      )
    }
    const names = async (
      table: 'leagues' | 'divisions' | 'teams',
      id: string
    ): Promise<string> =>
      (
        await the()
          .selectFrom(table)
          .select('name')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).name
    expect(await names('leagues', ids.league)).equals('Lakeshore')
    expect(await names('divisions', ids.spring)).equals('Spring')
    expect(await names('divisions', ids.fall)).equals('Fall')
    expect(await names('divisions', ids.tournament)).equals('Demo Tournament')
    expect(await names('teams', ids.hawks)).equals(`Demo Hawks ${nonce}`)
    expect(await names('teams', ids.eagles)).equals(`Demo Eagles ${nonce}`)
    expect(await names('leagues', ids.otherLeague)).equals(
      `Demo League B ${nonce}`
    )

    // Spring and Fall manage Demo Hawks, which plays in both; Demo Tournament
    // only has it compete.
    const parents = await the()
      .selectFrom('division_team_parents')
      .select('division_id')
      .where('team_id', '=', ids.hawks)
      .execute()
    expect(parents.map(row => row.division_id).sort()).deep.equals(
      [ids.spring, ids.fall].sort()
    )
    const competes = await the()
      .selectFrom('division_teams')
      .select('division_id')
      .where('team_id', '=', ids.hawks)
      .execute()
    expect(competes.map(row => row.division_id)).to.have.members([
      ids.spring,
      ids.fall,
      ids.tournament
    ])

    // Nothing is set: every level starts at Default.
    for (const [table, id] of [
      ['leagues', ids.league],
      ['divisions', ids.spring],
      ['divisions', ids.fall],
      ['divisions', ids.tournament],
      ['teams', ids.hawks],
      ['teams', ids.eagles]
    ] as const) {
      const row = await the()
        .selectFrom(table)
        .select('player_name_privacy')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      expect(row.player_name_privacy, `${table} ${id}`).equals(null)
    }

    const grants = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where(
        'user_id',
        'in',
        ROLES.map(role => accounts[role].userId)
      )
      .execute()
    const held = (role: string): string[] =>
      grants
        .filter(row => row.user_id === accounts[role].userId)
        .map(row => `${row.role}:${row.scope_type}:${row.scope_id}`)
        .sort()
    expect(held('admin')).deep.equals(
      [
        `admin:league:${ids.league}`,
        `admin:division:${ids.spring}`,
        `admin:division:${ids.fall}`,
        `admin:team:${ids.hawks}`
      ].sort()
    )
    expect(held('rivalAdmin')).deep.equals(
      [
        `admin:league:${ids.otherLeague}`,
        `admin:division:${ids.tournament}`,
        `admin:team:${ids.eagles}`
      ].sort()
    )
    expect(held('coach')).deep.equals([`coach:team:${ids.hawks}`])
    expect(held('scorekeeper')).deep.equals([`scorekeeper:team:${ids.hawks}`])
    expect(held('divisionCoach')).deep.equals([`coach:division:${ids.spring}`])
    for (const role of ['stranger', 'parent', 'teammate'])
      expect(held(role), role).deep.equals([])

    // Alex Lee, Riley Chen, Mookie Betts and Mike Trout.
    const person = async (
      id: string
    ): Promise<{ first: string | null; last: string | null }> => {
      const row = await the()
        .selectFrom('users')
        .select(['first_name', 'last_name'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      return { first: row.first_name, last: row.last_name }
    }
    expect(await person(ids.alex)).deep.equals({ first: 'Alex', last: 'Lee' })
    expect(await person(ids.riley)).deep.equals({
      first: 'Riley',
      last: 'Chen'
    })
    expect(await person(ids.mookie)).deep.equals({
      first: 'Mookie',
      last: 'Betts'
    })
    expect(await person(ids.trout)).deep.equals({
      first: 'Mike',
      last: 'Trout'
    })
    const members = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id', 'is_player'])
      .where('team_id', 'in', [ids.hawks, ids.eagles])
      .execute()
    const playsFor = (teamId: string): string[] =>
      members
        .filter(row => row.team_id === teamId && row.is_player)
        .map(row => row.user_id)
    expect(playsFor(ids.hawks)).length(10)
    expect(playsFor(ids.hawks))
      .includes(ids.alex)
      .and.includes(ids.mookie)
      .and.includes(accounts.teammate.userId)
    expect(playsFor(ids.eagles)).length(9)
    expect(playsFor(ids.eagles)).includes(ids.riley)
    expect(
      members.find(row => row.user_id === accounts.coach.userId)
    ).deep.include({ team_id: ids.hawks, is_player: false })
    const spring = await the()
      .selectFrom('division_members')
      .select('user_id')
      .where('division_id', '=', ids.spring)
      .execute()
    expect(spring.map(row => row.user_id)).deep.equals([ids.trout])
    const links = await the()
      .selectFrom('user_links')
      .select(['related_user_id', 'kind'])
      .where('user_id', '=', accounts.parent.userId)
      .execute()
    expect(links).deep.equals([{ related_user_id: ids.alex, kind: 'guardian' }])

    // The game after its one pitch, with the box score's two lines.
    const game = await the()
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'status', 'currentPlay'])
      .where('id', '=', ids.game)
      .executeTakeFirstOrThrow()
    expect(game).deep.include({
      home_team_id: ids.eagles,
      away_team_id: ids.hawks,
      status: 'inProgress'
    })
    const current = game.currentPlay as {
      count?: { balls?: number }
      matchup?: { batter?: { id?: number } }
    } | null
    expect(current?.count?.balls).equals(1)
    expect(current?.matchup?.batter?.id).equals(Number(ids.alexGumbo))
    expect(await readPlays(the(), ids.game)).deep.equals([])
    const stats = await the()
      .selectFrom('game_player_stats')
      .select(['gumbo_id', 'team_id', 'pa'])
      .where('game_id', '=', ids.game)
      .execute()
    expect(stats).length(2)
    expect(stats.map(row => row.team_id)).to.have.members([
      ids.hawks,
      ids.eagles
    ])
    expect(stats.map(row => row.gumbo_id)).includes(Number(ids.alexGumbo))
  }

  it('seeds the league, the game after one pitch and a reader of each kind, twice without sharing anyone', async function () {
    const one = await runNamePrivacy(context('np0001'))
    const two = await runNamePrivacy(context('np0002'))
    await expectWorld(one)
    await expectWorld(two)
    const users = (manifest: FixtureManifest): string[] => [
      ...Object.values(manifest.accounts).map(account => account.userId),
      manifest.ids.alex,
      manifest.ids.riley,
      manifest.ids.mookie,
      manifest.ids.trout
    ]
    expect(users(one).filter(id => users(two).includes(id))).deep.equals([])
    for (const key of [
      'league',
      'otherLeague',
      'spring',
      'fall',
      'tournament',
      'hawks',
      'eagles',
      'game'
    ])
      expect(one.ids[key], key).not.equals(two.ids[key])
    await refuseRealAddresses(the(), MAILBOX)
  })
})
