import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { passwordBytes } from '../../../common/passwordProtocol'
import { migrations } from '../../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { passwordMatches } from '../../../test/passwordRecords'
import { nativeArgon, readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { serverConfig } from '../../serverConfig'
import type { FixtureManifest } from './accounts'
import { runFixture } from './cli'
import {
  REFERENCE_DAY,
  RESULTS,
  runDivisionRefinements,
  shiftedDate,
  TEAM_NAMES,
  UNPLAYED
} from './divisionRefinements'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_division_refinements_${Date.now()}`
const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/** The message `run` rejects with, or fails when it resolves. */
async function rejection(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('expected a rejection')
}

describe('the division-refinements world', function () {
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
    try {
      await adminPool.query('select 1')
    } catch {
      await adminPool.end()
      adminPool = undefined
      this.skip()
      return
    }
    // A copy of the migrated template, as the repo's other database tests make
    // theirs: the gate runs many integration files at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    const context = (
      nonce: string
    ): Parameters<typeof runDivisionRefinements>[0] => ({
      db: the(),
      mailbox: MAILBOX,
      nonce
    })
    first = await runDivisionRefinements(context('aaaa1111'))
    second = await runDivisionRefinements(context('bbbb2222'))
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('moves the legacy dates by whole days, so the reference day is today', function () {
    const now = new Date('2026-12-01T15:30:00Z')
    expect(shiftedDate(`${REFERENCE_DAY}T00:00:00Z`, now).toISOString()).equals(
      '2026-12-01T00:00:00.000Z'
    )
    expect(shiftedDate('2026-10-15T18:30:00Z', now).toISOString()).equals(
      '2026-12-10T18:30:00.000Z'
    )
    expect(first.ids.referenceDay).equals(new Date().toISOString().slice(0, 10))
  })

  it('makes four people who sign in with their passwords', async function () {
    expect(first.world).equals('division-refinements')
    expect(Object.keys(first.accounts).sort()).deep.equals([
      'admin',
      'child',
      'opponent',
      'visitors'
    ])
    for (const account of Object.values(first.accounts)) {
      const user = await the()
        .selectFrom('users')
        .select(['password_hash', 'display_name', 'onboarding_step'])
        .where('id', '=', account.userId)
        .executeTakeFirstOrThrow()
      expect(user.onboarding_step).equals('complete')
      expect(user.display_name).equals(account.displayName)
      // Confirmed, so Add people and an administrator invitation find it.
      const address = await the()
        .selectFrom('user_emails')
        .select(['email', 'verified_at'])
        .where('user_id', '=', account.userId)
        .executeTakeFirstOrThrow()
      expect(address.email).equals(account.email)
      expect(address.verified_at, `${account.role} confirmed`).not.equals(null)
      const record = readPasswordRecord(user.password_hash)
      expect(record).not.equals(null)
      const clientHash = await nativeArgon(
        passwordBytes(account.password),
        record!.client
      )
      expect(await passwordMatches(clientHash, user.password_hash)).equals(true)
      expect(
        await passwordMatches(
          await nativeArgon(passwordBytes('not it'), record!.client),
          user.password_hash
        )
      ).equals(false)
    }
    expect(first.accounts.admin.displayName).equals('Demo League Admin')
    expect(first.accounts.child.displayName).equals('Demo Child Player')
  })

  it('holds the leagues, divisions and teams with their authority', async function () {
    const { ids, nonce } = first
    const teams = await the()
      .selectFrom('teams')
      .select([
        'id',
        'name',
        'kind',
        'custodian_type',
        'custodian_id',
        'league_id'
      ])
      .where('name', 'like', `% ${nonce}`)
      .execute()
    for (const [key, name] of Object.entries(TEAM_NAMES)) {
      const row = teams.find(team => team.id === ids[key])
      expect(row?.name, key).equals(`${name} ${nonce}`)
    }
    const foxes = teams.find(team => team.id === ids.Foxes)
    expect(foxes).deep.include({
      kind: 'external',
      custodian_type: 'division',
      custodian_id: ids.division
    })
    expect(teams.find(team => team.id === ids.Eagles)?.league_id).equals(
      ids.leagueB
    )
    const active = await the()
      .selectFrom('division_teams')
      .select('team_id')
      .where('division_id', '=', ids.division)
      .where('active', '=', true)
      .execute()
    expect(active.map(row => row.team_id).sort()).deep.equals(
      ['Hawks', 'Eagles', 'Comets', 'Owls', 'Foxes', 'Unscheduled', ...UNPLAYED]
        .map(key => ids[key])
        .sort()
    )
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'user_id'])
      .where('role', '=', 'admin')
      .execute()
    const adminOf = (scope: string): string[] =>
      roles.filter(row => row.scope_id === scope).map(row => row.user_id)
    expect(adminOf(ids.league)).deep.equals([first.accounts.admin.userId])
    expect(adminOf(ids.Hawks)).deep.equals([first.accounts.admin.userId])
    expect(adminOf(ids.Eagles)).deep.equals([first.accounts.opponent.userId])
    expect(adminOf(ids.Visitors)).deep.equals([first.accounts.visitors.userId])
    expect(adminOf(ids.Comets)).deep.equals([])
    const credits = await the()
      .selectFrom('league_sponsor_credits')
      .select('league_id')
      .where('league_id', '=', ids.league)
      .execute()
    expect(credits.length).greaterThan(0)
  })

  it('holds the results, the settings games, the box score and the pending proposal', async function () {
    const { ids } = first
    const games = await the()
      .selectFrom('games')
      .selectAll()
      .where('division_id', '=', ids.division)
      .execute()
    // The proposal makes no game until it is accepted.
    expect(games).length(RESULTS.length + 2)
    for (const [key, home, away, , hs, as, exhibition] of RESULTS) {
      const game = games.find(row => row.id === ids[key])
      expect(game, key).deep.include({
        home_team_id: ids[home],
        away_team_id: ids[away],
        status: 'final',
        home_score: hs,
        away_score: as,
        exhibition
      })
      expect(new Date(game!.start_at).getTime()).lessThan(Date.now())
    }
    const settings = games.find(row => row.id === ids.game)
    expect(settings).deep.include({
      home_team_id: ids.Hawks,
      away_team_id: ids.Eagles,
      status: 'scheduled',
      venue: 'Demo Field'
    })
    expect(new Date(settings!.start_at).getTime()).greaterThan(Date.now())
    expect(games.find(row => row.id === ids.managedGame)?.away_team_id).equals(
      ids.Comets
    )
    const stats = await the()
      .selectFrom('game_player_stats')
      .innerJoin(
        'gumbo_ids',
        'gumbo_ids.gumbo_id',
        'game_player_stats.gumbo_id'
      )
      .select(['gumbo_ids.user_id', 'game_player_stats.h'])
      .where('game_player_stats.game_id', '=', ids.hawksEagles)
      .execute()
    expect(stats).deep.equals([{ user_id: first.accounts.child.userId, h: 2 }])
    const request = await the()
      .selectFrom('group_requests')
      .selectAll()
      .where('id', '=', ids.pending)
      .executeTakeFirstOrThrow()
    expect(request).deep.include({
      kind: 'game',
      status: 'pending',
      sender_scope_type: 'team',
      sender_scope_id: ids.Hawks
    })
    expect(
      (request.terms as { game: { awayTeamId: string } }).game.awayTeamId
    ).equals(ids.Visitors)
  })

  it('seeds twice under two nonces without a clash', function () {
    expect(second.nonce).not.equals(first.nonce)
    for (const key of ['league', 'division', 'Hawks', 'game', 'pending'])
      expect(second.ids[key], key).not.equals(first.ids[key])
    for (const role of Object.keys(first.accounts))
      expect(second.accounts[role].email).not.equals(first.accounts[role].email)
  })

  it('refuses to run where test settings are off', async function () {
    const saved = serverConfig.testSettings
    serverConfig.testSettings = false
    try {
      expect(
        await rejection(
          async () =>
            await runFixture({
              world: 'division-refinements',
              mailbox: MAILBOX
            })
        )
      ).includes('testSettings')
    } finally {
      serverConfig.testSettings = saved
    }
  })
})
