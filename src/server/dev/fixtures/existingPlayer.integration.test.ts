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
import { readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { makeNonce, type WorldContext } from './accounts'
import { refuseRealAddresses } from './baseline'
import {
  EXISTING_PLAYER_TEAMS,
  OWLS,
  playerKey,
  runExistingPlayer
} from './existingPlayer'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_existing_player_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the existing-player world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const context = (): WorldContext => ({
    db: the(),
    mailbox: MAILBOX,
    nonce: makeNonce()
  })
  /** As `runFixture` runs a world: refused first on any other address. */
  const guarded = async (
    mailbox: string
  ): ReturnType<typeof runExistingPlayer> => {
    await refuseRealAddresses(the(), mailbox)
    return await runExistingPlayer({ ...context(), mailbox })
  }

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

  it('makes the accounts, the 42 Owls, the guardian link and a pool-capable away side', async function () {
    const world = await guarded(MAILBOX)
    expect(world.world).equals('existing-player')
    expect(Object.keys(world.accounts).sort()).deep.equals([
      'coach',
      'guardian',
      'heron',
      'scorer'
    ])
    for (const account of Object.values(world.accounts)) {
      expect(account.email).matches(/^testmailbox\+existing-player-/)
      const row = await the()
        .selectFrom('users')
        .select(['password_hash', 'onboarding_step'])
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(row.onboarding_step).equals('complete')
      expect(row.password_hash).not.includes(account.password)
      expect(readPasswordRecord(row.password_hash)).not.equals(null)
    }

    const teams = await the()
      .selectFrom('teams')
      .select(['id', 'name', 'league_id'])
      .where(
        'id',
        'in',
        Object.keys(EXISTING_PLAYER_TEAMS).map(k => world.ids[k])
      )
      .execute()
    expect(teams.map(team => team.name).sort()).deep.equals(
      Object.values(EXISTING_PLAYER_TEAMS)
        .map(name => `${name} ${world.nonce}`)
        .sort()
    )
    const gulls = teams.find(team => team.id === world.ids.gulls)
    expect(gulls?.league_id).equals(world.ids.otherLeague)
    const divisions = await the()
      .selectFrom('division_teams')
      .select(['division_id', 'team_id'])
      .where(
        'team_id',
        'in',
        teams.map(team => team.id)
      )
      .execute()
    const divisionOf = (team: string): string | undefined =>
      divisions.find(row => row.team_id === world.ids[team])?.division_id
    expect(divisionOf('falcons')).equals(world.ids.division)
    expect(divisionOf('herons')).equals(world.ids.division)
    expect(divisionOf('hawks')).equals(world.ids.pastDivision)
    expect(divisionOf('gulls')).equals(world.ids.otherDivision)

    // The Owls: 42 players, Betts and Freeman first.
    const owls = await the()
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select(['users.first_name', 'users.last_name', 'memberships.jersey'])
      .where('memberships.team_id', '=', world.ids.owls)
      .where('memberships.is_player', '=', true)
      .execute()
    expect(owls).to.have.length(42)
    expect(owls).to.have.length(OWLS.length)
    expect(
      owls.find(row => row.jersey === '1')?.last_name,
      'Betts wears 1'
    ).equals('Betts')
    expect(owls.find(row => row.jersey === '2')?.last_name).equals('Freeman')
    for (const key of [
      'mookieBetts',
      'freddieFreeman',
      'claytonKershaw',
      'corbinBurnes',
      'maxFried',
      'joseRamirez',
      'ryanHelsley',
      'jordanWalker',
      'ellyDeLaCruz'
    ])
      expect(world.ids[key], key).to.be.a('string')
    const gumbo = await the()
      .selectFrom('gumbo_ids')
      .select('gumbo_id')
      .where('user_id', '=', world.ids.mookieBetts as never)
      .executeTakeFirst()
    expect(gumbo?.gumbo_id, 'Betts has a scoring id').to.be.a('number')

    // The guardian guards Betts.
    const link = await the()
      .selectFrom('user_links')
      .select(['related_user_id', 'kind', 'can_manage'])
      .where('user_id', '=', world.accounts.guardian.userId as never)
      .executeTakeFirstOrThrow()
    expect(link).deep.equals({
      related_user_id: world.ids.mookieBetts,
      kind: 'guardian',
      can_manage: true
    })

    // The coach holds the Falcons (home) and nothing of the Herons (away),
    // so the away side offers only the pool; the coach is an Owl.
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'role'])
      .where('user_id', '=', world.accounts.coach.userId as never)
      .execute()
    expect(roles.map(row => row.role).sort()).deep.equals([
      'admin',
      'coach',
      'scorekeeper'
    ])
    expect(new Set(roles.map(row => row.scope_id))).deep.equals(
      new Set([world.ids.falcons])
    )
    const coachTeams = await the()
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', '=', world.accounts.coach.userId as never)
      .execute()
    expect(coachTeams.map(row => row.team_id).sort()).deep.equals(
      [world.ids.falcons, world.ids.owls].sort()
    )
    const heronRoles = await the()
      .selectFrom('scope_roles')
      .select('id')
      .where('scope_id', '=', world.ids.herons)
      .execute()
    expect(heronRoles).deep.equals([])
    const scorer = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'role'])
      .where('user_id', '=', world.accounts.scorer.userId as never)
      .execute()
    expect(scorer).deep.equals([
      { scope_id: world.ids.falcons, role: 'scorekeeper' }
    ])

    const game = await the()
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'division_id', 'status'])
      .where('id', '=', world.ids.game)
      .executeTakeFirstOrThrow()
    expect(game).deep.equals({
      home_team_id: world.ids.falcons,
      away_team_id: world.ids.herons,
      division_id: world.ids.division,
      status: 'scheduled'
    })
    const ready = await the()
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', 'creation.hierarchyReady')
      .executeTakeFirstOrThrow()
    expect(ready.value).equals(true)
  })

  it('adds a disjoint copy on a second run, with a new nonce', async function () {
    const first = await guarded(MAILBOX)
    const second = await guarded(MAILBOX)
    expect(second.nonce).not.equals(first.nonce)
    const firstIds = new Set(Object.values(first.ids))
    for (const id of Object.values(second.ids))
      expect(firstIds.has(id)).equals(false)
    const emails = (world: typeof first): string[] =>
      Object.values(world.accounts).map(account => account.email)
    for (const email of emails(second))
      expect(emails(first)).not.includes(email)
    const owls = await the()
      .selectFrom('memberships')
      .select('id')
      .where('team_id', '=', second.ids.owls)
      .where('is_player', '=', true)
      .execute()
    expect(owls).to.have.length(42)
  })

  it('is refused on a database holding an address that is not the mailbox’s', async function () {
    let refused = ''
    try {
      await guarded('otherbox@example.test')
    } catch (error) {
      refused = (error as Error).message
    }
    expect(refused).includes('not test addresses')
  })

  it('names its players by key', function () {
    expect(playerKey('Mookie', 'Betts')).equals('mookieBetts')
    expect(playerKey('Elly', 'De La Cruz')).equals('ellyDeLaCruz')
  })
})
