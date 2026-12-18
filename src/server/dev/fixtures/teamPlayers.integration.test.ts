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
import { runTeamPlayers } from './teamPlayers'

const MAILBOX = 'testmailbox@example.test'
const scratchName = `teamstation_team_players_${Date.now()}`

describe('the team-players world', function () {
  this.timeout(120000)

  let admin: Pool | undefined
  let db: Kysely<Database> | undefined
  const seeds: FixtureManifest[] = []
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
    for (const nonce of ['aa11bb22', 'cc33dd44'])
      seeds.push(await runTeamPlayers({ db, mailbox: MAILBOX, nonce }))
  })

  after(async function () {
    await db?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, scratchName)
      await admin.end()
    }
  })

  it('makes a coach, a scorekeeper and a guardian who can sign in', async function () {
    for (const seed of seeds) {
      expect(seed.world).equals('team-players')
      expect(Object.keys(seed.accounts).sort()).deep.equals([
        'coach',
        'guardian',
        'scorer'
      ])
      for (const account of Object.values(seed.accounts)) {
        expect(account.email).matches(/^testmailbox\+team-players-/)
        expect(account.password).not.equals('')
      }
    }
  })

  it('gives the coach every role on the team and the scorer only scorekeeping', async function () {
    for (const { accounts, ids } of seeds) {
      const rolesOf = async (userId: string): Promise<string[]> =>
        (
          await the()
            .selectFrom('scope_roles')
            .select('role')
            .where('user_id', '=', userId)
            .where('scope_type', '=', 'team')
            .where('scope_id', '=', ids.team)
            .execute()
        )
          .map(row => row.role)
          .sort()
      expect(await rolesOf(accounts.coach.userId)).deep.equals([
        'admin',
        'coach',
        'scorekeeper'
      ])
      expect(await rolesOf(accounts.scorer.userId)).deep.equals(['scorekeeper'])
      const memberships = await the()
        .selectFrom('memberships')
        .select(['user_id', 'team_id'])
        .where('user_id', 'in', [accounts.coach.userId, accounts.scorer.userId])
        .execute()
      expect(
        memberships.map(row => `${row.user_id}:${row.team_id}`).sort()
      ).deep.equals(
        [
          `${accounts.coach.userId}:${ids.team}`,
          `${accounts.coach.userId}:${ids.owls}`,
          `${accounts.scorer.userId}:${ids.team}`
        ].sort()
      )
      const team = await the()
        .selectFrom('teams')
        .select(['name', 'league_id'])
        .where('id', '=', ids.team)
        .executeTakeFirstOrThrow()
      expect(team.name).equals(ids.teamName)
      expect(team.league_id).equals(ids.league)
    }
  })

  it('puts Kershaw on the team, Burnes in its division and Ramirez in another league', async function () {
    for (const { accounts, ids } of seeds) {
      const kershaw = await the()
        .selectFrom('memberships')
        .innerJoin('users', 'users.id', 'memberships.user_id')
        .select([
          'memberships.jersey',
          'memberships.positions',
          'memberships.is_player',
          'users.throws',
          'users.bats',
          'users.first_name'
        ])
        .where('memberships.user_id', '=', ids.kershaw)
        .where('memberships.team_id', '=', ids.team)
        .executeTakeFirstOrThrow()
      expect(kershaw).to.deep.include({
        jersey: '22',
        positions: ['P'],
        is_player: true,
        throws: 'left',
        bats: 'left',
        first_name: 'Clayton'
      })
      const divisionOf = async (teamId: string): Promise<string[]> =>
        (
          await the()
            .selectFrom('division_teams')
            .select('division_id')
            .where('team_id', '=', teamId)
            .execute()
        ).map(row => row.division_id)
      expect(await divisionOf(ids.team)).deep.equals([ids.division])
      expect(await divisionOf(ids.bears)).deep.equals([ids.division])
      expect(await divisionOf(ids.gulls)).deep.equals([ids.otherDivision])
      const teamOf = async (userId: string): Promise<string> =>
        (
          await the()
            .selectFrom('memberships')
            .select('team_id')
            .where('user_id', '=', userId)
            .executeTakeFirstOrThrow()
        ).team_id
      expect(await teamOf(ids.burnes)).equals(ids.bears)
      expect(await teamOf(ids.ramirez)).equals(ids.gulls)
      expect(await teamOf(ids.betts)).equals(ids.owls)
      expect(await teamOf(ids.freeman)).equals(ids.owls)
      const gulls = await the()
        .selectFrom('teams')
        .select('league_id')
        .where('id', '=', ids.gulls)
        .executeTakeFirstOrThrow()
      expect(gulls.league_id).equals(ids.otherLeague)
      const link = await the()
        .selectFrom('user_links')
        .select(['related_user_id', 'kind'])
        .where('user_id', '=', accounts.guardian.userId)
        .executeTakeFirstOrThrow()
      expect(link).deep.equals({ related_user_id: ids.betts, kind: 'guardian' })
      const gumbo = await the()
        .selectFrom('gumbo_ids')
        .select('user_id')
        .where('user_id', '=', ids.kershaw)
        .execute()
      expect(gumbo).has.length(1)
    }
  })

  it('shares no person or group between two seeds, and holds only test addresses', async function () {
    const [first, second] = seeds
    const users = (seed: FixtureManifest): string[] => [
      ...Object.values(seed.accounts).map(account => account.userId),
      seed.ids.kershaw,
      seed.ids.burnes,
      seed.ids.betts,
      seed.ids.freeman,
      seed.ids.ramirez
    ]
    const groups = (seed: FixtureManifest): string[] =>
      [
        'team',
        'bears',
        'owls',
        'gulls',
        'league',
        'otherLeague',
        'division'
      ].map(key => seed.ids[key])
    expect(users(first)).to.not.include.any.members(users(second))
    expect(groups(first)).to.not.include.any.members(groups(second))
    expect(first.ids.teamName).not.equals(second.ids.teamName)
    await refuseRealAddresses(the(), MAILBOX)
  })
})
