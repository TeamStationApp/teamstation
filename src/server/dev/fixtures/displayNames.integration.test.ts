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
import { visibleScopes } from '../../access'
import { addEmail } from '../../auth/emails'
import { readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { teamRoster } from '../../teams/teamRoster'
import { personAffiliations } from '../../users/personAffiliations'
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import { runDisplayNames } from './displayNames'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_display_names_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('the display-names world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const seed = async (): Promise<FixtureManifest> =>
    await runDisplayNames({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })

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

  it('makes the tree’s accounts and its own, each signing in by password', async function () {
    const world = await seed()
    expect(world.world).equals('display-names')
    expect(
      Object.fromEntries(
        Object.entries(world.accounts).map(([role, a]) => [role, a.displayName])
      )
    ).deep.equals({
      leagueAdmin: 'Babe Ruth',
      leagueBAdmin: 'Lou Gehrig',
      standaloneAdmin: 'Mike Trout',
      bystander: 'Ichiro Suzuki',
      nodeAdmin: 'José Alvarez',
      outsider: 'Tim Raines',
      secondAdmin: 'Cal Ripken',
      member: 'Barry Larkin',
      heldGuardian: 'Dave Winfield',
      divisionCoach: 'Kirby Puckett'
    })
    for (const [role, account] of Object.entries(world.accounts)) {
      expect(account.email).equals(
        `testmailbox+display-names-${role.toLowerCase()}-${world.nonce}@example.test`
      )
      const row = await the()
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(readPasswordRecord(row.password_hash), role).not.equals(null)
    }
    // The players, guardians and coach who never sign in have no address.
    const people = [
      'joshSmith',
      'joshStaumont',
      'kenGriffey',
      'tonyGwynn',
      'louPiniella',
      'rickeyHenderson'
    ].map(key => world.ids[key])
    const names = await the()
      .selectFrom('users')
      .select(['id', 'display_name', 'login_enabled'])
      .where('id', 'in', people as never[])
      .execute()
    expect(names.map(row => row.display_name).sort()).deep.equals([
      'Josh Smith',
      'Josh Staumont',
      'Ken Griffey',
      'Lou Piniella',
      'Rickey Henderson',
      'Tony Gwynn'
    ])
    for (const row of names) expect(row.login_enabled).not.equals(true)
    expect(
      await the()
        .selectFrom('user_emails')
        .select('email')
        .where('user_id', 'in', people as never[])
        .execute()
    ).deep.equals([])
  })

  it('names the league, with no picture yet, its admins, member, teams and coaches', async function () {
    const world = await seed()
    const { ids, accounts } = world
    const league = await the()
      .selectFrom('leagues')
      .select(['name', 'picture_catalog_id', 'logo_path'])
      .where('id', '=', ids.leagueA)
      .executeTakeFirstOrThrow()
    expect(league.name).equals(`Demo Majors ${world.nonce}`)
    expect(league.picture_catalog_id).equals(null)
    expect(league.logo_path).equals(null)
    const division = await the()
      .selectFrom('divisions')
      .select(['picture_catalog_id', 'logo_path'])
      .where('id', '=', ids.divisionA)
      .executeTakeFirstOrThrow()
    expect(division).deep.equals({ picture_catalog_id: null, logo_path: null })
    const owls = await the()
      .selectFrom('teams')
      .innerJoin('division_team_parents', 'team_id', 'teams.id')
      .select(['name', 'division_id'])
      .where('teams.id', '=', ids.owls)
      .executeTakeFirstOrThrow()
    expect(owls).deep.equals({
      name: `Demo Owls ${world.nonce}`,
      division_id: ids.divisionA
    })
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where('user_id', 'in', [
        accounts.secondAdmin.userId,
        ids.louPiniella,
        accounts.divisionCoach.userId,
        accounts.member.userId
      ] as never[])
      .execute()
    expect(
      roles.map(r => `${r.user_id} ${r.scope_type} ${r.scope_id} ${r.role}`)
    ).to.have.members([
      `${accounts.secondAdmin.userId} league ${ids.leagueA} admin`,
      `${ids.louPiniella} team ${ids.teamA} coach`,
      `${accounts.divisionCoach.userId} division ${ids.divisionA} coach`
    ])
    const members = await the()
      .selectFrom('league_members')
      .select('user_id')
      .where('league_id', '=', ids.leagueA)
      .execute()
    expect(members.map(m => m.user_id)).deep.equals([accounts.member.userId])
    const players = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id', 'is_player'])
      .where('team_id', 'in', [ids.teamA, ids.owls])
      .execute()
    expect(
      players.map(p => `${p.user_id} ${p.team_id} ${String(p.is_player)}`)
    ).to.include.members([
      `${ids.joshSmith} ${ids.teamA} true`,
      `${ids.joshStaumont} ${ids.owls} true`,
      `${ids.rickeyHenderson} ${ids.owls} true`
    ])
    const links = await the()
      .selectFrom('user_links')
      .select(['user_id', 'related_user_id', 'kind'])
      .where('related_user_id', 'in', [
        ids.joshSmith,
        ids.joshStaumont,
        ids.rickeyHenderson
      ] as never[])
      .execute()
    expect(
      links.map(l => `${l.user_id} ${l.kind} ${l.related_user_id}`)
    ).to.have.members([
      `${ids.kenGriffey} guardian ${ids.joshSmith}`,
      `${ids.tonyGwynn} guardian ${ids.joshStaumont}`,
      `${accounts.heldGuardian.userId} guardian ${ids.rickeyHenderson}`
    ])
  })

  it('puts four people on a team as plain members, and gives Josh Smith his hands', async function () {
    const { ids, accounts } = await seed()
    const plain = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id', 'role'])
      .where('team_id', 'in', [ids.teamA, ids.owls])
      .where('is_player', '=', false)
      .execute()
    expect(
      plain.map(m => `${m.user_id} ${m.team_id} ${m.role}`)
    ).to.have.members([
      `${accounts.leagueAdmin.userId} ${ids.teamA} member`,
      `${ids.louPiniella} ${ids.teamA} member`,
      `${accounts.secondAdmin.userId} ${ids.owls} member`,
      `${accounts.member.userId} ${ids.owls} member`
    ])
    const josh = await the()
      .selectFrom('users')
      .select(['bats', 'throws'])
      .where('id', '=', ids.joshSmith as never)
      .executeTakeFirstOrThrow()
    expect(josh).deep.equals({ bats: 'right', throws: 'right' })
  })

  it('names those four’s teams to the league’s admin and member, not to an outsider', async function () {
    const { ids, accounts, nonce } = await seed()
    const people = [
      accounts.leagueAdmin.userId,
      ids.louPiniella,
      accounts.secondAdmin.userId,
      accounts.member.userId
    ]
    const linesFor = async (role: string): Promise<string[]> => {
      const { userId } = accounts[role]
      const lines = await personAffiliations(the(), people, {
        reader: { userId, isAdmin: false },
        scopes: await visibleScopes(the(), userId, false)
      })
      return people.map(id => lines.get(id) ?? 'none')
    }
    const teams = [
      `Demo Hawks ${nonce}`,
      `Demo Hawks ${nonce}`,
      `Demo Owls ${nonce}`,
      `Demo Owls ${nonce}`
    ]
    expect(await linesFor('leagueAdmin')).deep.equals(teams)
    expect(await linesFor('member')).deep.equals(teams)
    expect(await linesFor('bystander')).deep.equals(['', '', '', ''])
  })

  it('keeps those four where their roles and the league put them on both rosters', async function () {
    const { ids, accounts } = await seed()
    const placed = async (teamId: string): Promise<Record<string, unknown>> => {
      const roster = await teamRoster(the(), undefined, teamId)
      return Object.fromEntries(
        roster.map(row => [row.userId, [row.section, row.inheritedFrom]])
      )
    }
    const hawks = await placed(ids.teamA)
    const owls = await placed(ids.owls)
    for (const roster of [hawks, owls]) {
      for (const role of ['leagueAdmin', 'secondAdmin'])
        expect(roster[accounts[role].userId], role).deep.equals([
          'admin',
          { level: 'league', role: 'admin' }
        ])
      expect(roster[accounts.member.userId]).deep.equals([
        'spectator',
        { level: 'league', role: 'member' }
      ])
    }
    expect(hawks[ids.louPiniella]).deep.equals(['staff', null])
    expect(owls).not.to.have.property(ids.louPiniella)
  })

  it('holds Rickey Henderson by an open add his guardian may reject, and the practice', async function () {
    const { ids, accounts } = await seed()
    const add = await the()
      .selectFrom('group_requests')
      .innerJoin('group_request_sides', 'request_id', 'group_requests.id')
      .select(['kind', 'status', 'sender_scope_id', 'scope_id'])
      .where('sender_scope_id', '=', ids.owls)
      .execute()
    expect(add).deep.equals([
      {
        kind: 'playerAdd',
        status: 'applied',
        sender_scope_id: ids.owls,
        scope_id: accounts.heldGuardian.userId
      }
    ])
    const practice = await the()
      .selectFrom('team_events')
      .select(['team_id', 'event_type'])
      .where('id', '=', ids.practice)
      .executeTakeFirstOrThrow()
    expect(practice).deep.equals({ team_id: ids.teamA, event_type: 'practice' })
    const going = await the()
      .selectFrom('team_event_rsvps')
      .select(['user_id', 'response'])
      .where('event_id', '=', ids.practice)
      .execute()
    expect(going.map(g => `${g.user_id} ${g.response}`)).to.have.members([
      `${ids.louPiniella} yes`,
      `${ids.joshSmith} yes`
    ])
  })

  it('makes the league’s, division’s and teams’ chats', async function () {
    const { ids } = await seed()
    const chats = await the()
      .selectFrom('chat_conversations')
      .select('scope_id')
      .where('scope_id', 'in', [
        ids.leagueA,
        ids.divisionA,
        ids.teamA,
        ids.owls
      ])
      .execute()
    expect(new Set(chats.map(c => c.scope_id))).to.have.keys(
      ids.leagueA,
      ids.divisionA,
      ids.teamA,
      ids.owls
    )
  })

  it('adds a disjoint copy on a second run with a new nonce', async function () {
    const first = await seed()
    const second = await seed()
    expect(second.nonce).not.equals(first.nonce)
    for (const key of Object.keys(first.ids))
      expect(second.ids[key], key).not.equals(first.ids[key])
    const firstUsers = Object.values(first.accounts).map(a => a.userId)
    const firstEmails = Object.values(first.accounts).map(a => a.email)
    for (const account of Object.values(second.accounts)) {
      expect(firstUsers).not.includes(account.userId)
      expect(firstEmails).not.includes(account.email)
    }
  })

  it('refuses a database holding an address that is not the mailbox’s', async function () {
    const world = await seed()
    expect(await refuseRealAddresses(the(), MAILBOX)).includes(
      world.accounts.member.email
    )
    await addEmail(
      the(),
      world.accounts.member.userId,
      'someone@example.test',
      { isPrimary: false, source: 'manual' }
    )
    let refusal = ''
    try {
      await refuseRealAddresses(the(), MAILBOX)
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error)
    }
    expect(refusal).includes('fixtures refuse')
  })
})
