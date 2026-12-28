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
import { peopleCandidates } from '../../users/peopleCandidates'
import type { FixtureManifest, WorldContext } from './accounts'
import { ADD_PEOPLE_MEMBERS, runAddPeople } from './addPeople'
import { refuseRealAddresses } from './baseline'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_add_people_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

const MEMBERS = Array.from(
  { length: ADD_PEOPLE_MEMBERS },
  (_, n) => `member${n}`
)

describe('add-people world', function () {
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

  /** What the add-people specs read of one seed. */
  async function expectWorld(manifest: FixtureManifest): Promise<void> {
    const { accounts, ids, nonce } = manifest
    expect(manifest.world).equals('add-people')
    expect(ids.memberSearch).equals(`Mookie${nonce}`)
    for (const role of ['leagueAdmin', 'hostAdmin', ...MEMBERS])
      // Addresses are lower case (`testAddress`), roles are not.
      expect(accounts[role].email).includes(
        `+add-people-${role}-${nonce}`.toLowerCase()
      )
    const users = MEMBERS.map(role => accounts[role].userId)
    const people = await the()
      .selectFrom('users')
      .select(['id', 'first_name', 'last_name', 'login_enabled'])
      .where('id', 'in', users)
      .execute()
    expect(people).length(ADD_PEOPLE_MEMBERS)
    MEMBERS.forEach((role, n) => {
      const row = people.find(each => each.id === accounts[role].userId)
      expect(row?.first_name).equals(`Mookie${nonce}${n}`)
      expect(row?.last_name).equals('Betts')
      expect(row?.login_enabled).equals(true)
      expect(ids[`${role}Name`]).equals(
        `Mookie${nonce}${n} ${n === 5 ? 'B' : 'Betts'}`
      )
    })
    const emails = await the()
      .selectFrom('user_emails')
      .select(['user_id', 'email', 'verified_at'])
      .where('user_id', 'in', users)
      .execute()
    expect(emails).length(ADD_PEOPLE_MEMBERS)
    expect(emails.every(row => row.verified_at != null)).equals(true)
    const memberships = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id', 'is_player'])
      .where('user_id', 'in', users)
      .execute()
    const teamsOf = (n: number): string[] =>
      memberships
        .filter(row => row.user_id === users[n])
        .map(row => row.team_id)
        .sort()
    const { teamB, owls, robins } = ids
    expect(MEMBERS.map((_, n) => teamsOf(n))).deep.equals([
      [teamB, owls, robins].sort(),
      [],
      [owls],
      [],
      [robins],
      [teamB]
    ])
    expect(memberships.every(row => row.is_player)).equals(true)
    // Demo Hawks' administrator administers Demo Hawks and nothing of
    // Demo Eagles', so its people are his to add, and Demo Eagles is named
    // in nobody's line.
    const grants = await the()
      .selectFrom('scope_roles')
      .select(['scope_type', 'scope_id'])
      .where('user_id', '=', accounts.leagueAdmin.userId)
      .where('role', '=', 'admin')
      .execute()
    expect(grants).deep.includes({ scope_type: 'team', scope_id: ids.teamA })
    expect(grants.some(row => row.scope_id === ids.teamB)).equals(false)
    expect(grants.some(row => row.scope_id === ids.leagueB)).equals(false)
    // The search answers him the names and lines the manifest promises.
    const { leagueAdmin } = accounts
    const search = async (
      q: string
    ): Promise<Array<{ name: string; line: string }>> =>
      (
        await peopleCandidates(
          the(),
          { userId: leagueAdmin.userId, isAdmin: false, scopes: [] },
          {
            group: { kind: 'team', id: ids.teamA },
            q: q.toLowerCase(),
            exclude: []
          }
        )
      ).map(row => ({ name: row.displayName, line: row.affiliations }))
    const promised = MEMBERS.map(role => ({
      name: ids[`${role}Name`],
      line: ids[`${role}Line`]
    }))
    expect(await search(ids.memberSearch)).deep.equals(promised.slice(0, 5))
    expect(await search(`${ids.memberSearch}5`)).deep.equals([promised[5]])
    expect(promised.map(row => row.line)).deep.equals([
      'Demo Owls, Demo Robins',
      'Guardian of Cal Ripken · Demo Owls',
      'Guardians: Freddie Freeman · Demo Owls',
      'Family of Cal Ripken · Demo Owls',
      'Family: Dusty Baker · Demo Robins',
      ''
    ])
  }

  it('seeds the six members twice without sharing a person or a team', async function () {
    const first = await runAddPeople(context('a1b2c3d4'))
    const second = await runAddPeople(context('e5f6a7b8'))
    await expectWorld(first)
    await expectWorld(second)
    const usersOf = (manifest: FixtureManifest): string[] =>
      Object.values(manifest.accounts).map(account => account.userId)
    expect(
      usersOf(first).filter(id => usersOf(second).includes(id))
    ).deep.equals([])
    for (const key of ['teamA', 'teamB', 'standaloneTeam', 'onlyTeam'])
      expect(first.ids[key]).not.equals(second.ids[key])
    await refuseRealAddresses(the(), MAILBOX)
  })
})
