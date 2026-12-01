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
import { addEmail } from '../../auth/emails'
import { readPasswordRecord } from '../../auth/passwords'
import { type Database, makeDatabase } from '../../db/database'
import { insertUser } from '../../users/insertUser'
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import {
  PUSH_TEAM_EVENT_LEAD_MS,
  PUSH_TEAM_EVENT_ZONE,
  runPushTeam
} from './pushTeam'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_push_team_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)
const ROLES = ['sender', 'coach', 'scorekeeper', 'fresh', 'refusing', 'rsvper']

describe('the push-team world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const seed = async (now?: Date): Promise<FixtureManifest> =>
    await runPushTeam({ db: the(), mailbox: MAILBOX, nonce: makeNonce() }, now)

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

  it('makes six adults on the mailbox, each signing in by password', async function () {
    const world = await seed()
    expect(world.world).equals('push-team')
    expect(Object.keys(world.accounts)).deep.equals(ROLES)
    for (const role of ROLES) {
      const account = world.accounts[role]
      expect(account.role).equals(role)
      expect(account.email).equals(
        `testmailbox+push-team-${role}-${world.nonce}@example.test`
      )
      const row = await the()
        .selectFrom('users')
        .select(['password_hash', 'is_adult', 'onboarding_step'])
        .where('id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(row.password_hash ?? '').not.includes(account.password)
      expect(readPasswordRecord(row.password_hash ?? '')).not.equals(null)
      expect(row.is_adult, role).equals(true)
      expect(row.onboarding_step).equals('complete')
    }
  })

  it('puts everyone on the team, the coach as its coach, with its Members chat, the DM and the event', async function () {
    const now = new Date('2027-04-01T17:00:00Z')
    const world = await seed(now)
    const { accounts, ids } = world
    const team = await the()
      .selectFrom('teams')
      .select('name')
      .where('id', '=', ids.team)
      .executeTakeFirstOrThrow()
    expect(team.name).equals(`Eagles ${world.nonce}`)
    expect(ids.teamName).equals(team.name)
    const members = await the()
      .selectFrom('memberships')
      .select(['user_id', 'is_player'])
      .where('team_id', '=', ids.team)
      .execute()
    for (const role of ['coach', 'scorekeeper', 'fresh', 'refusing', 'rsvper'])
      expect(
        members.find(row => row.user_id === accounts[role].userId),
        role
      ).not.equals(undefined)
    expect(
      members.find(row => row.user_id === accounts.fresh.userId)?.is_player
    ).equals(true)
    const coach = await the()
      .selectFrom('scope_roles')
      .select('role')
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', ids.team)
      .where('user_id', '=', accounts.coach.userId)
      .execute()
    expect(coach.map(row => row.role)).includes('coach')
    const chats = await the()
      .selectFrom('chat_conversations')
      .select(['id', 'kind'])
      .where('id', 'in', [ids.members, ids.dm])
      .execute()
    expect(chats.find(row => row.id === ids.members)?.kind).equals(
      'teamMembers'
    )
    expect(chats.find(row => row.id === ids.dm)?.kind).equals('dm')
    const inMembers = await the()
      .selectFrom('chat_members')
      .select('user_id')
      .where('conversation_id', '=', ids.members)
      .execute()
    for (const role of ROLES)
      expect(
        inMembers.map(row => row.user_id),
        role
      ).includes(accounts[role].userId)
    const inDm = await the()
      .selectFrom('chat_members')
      .select('user_id')
      .where('conversation_id', '=', ids.dm)
      .execute()
    expect(inDm.map(row => row.user_id).sort()).deep.equals(
      [accounts.sender.userId, accounts.coach.userId].sort()
    )
    const event = await the()
      .selectFrom('team_events')
      .select(['team_id', 'title', 'start_at', 'timezone', 'status'])
      .where('id', '=', ids.event)
      .executeTakeFirstOrThrow()
    expect(event).deep.include({
      team_id: ids.team,
      title: 'Batting cage',
      timezone: PUSH_TEAM_EVENT_ZONE,
      status: 'scheduled'
    })
    expect(new Date(event.start_at).getTime()).equals(
      now.getTime() + PUSH_TEAM_EVENT_LEAD_MS
    )
    const rsvps = await the()
      .selectFrom('team_event_rsvps')
      .select('user_id')
      .where('event_id', '=', ids.event)
      .execute()
    expect(rsvps).deep.equals([])
  })

  it('a second seed under another nonce shares no account, team or chat', async function () {
    const first = await seed()
    const second = await seed()
    expect(second.nonce).not.equals(first.nonce)
    for (const role of ROLES) {
      expect(second.accounts[role].userId).not.equals(
        first.accounts[role].userId
      )
      expect(second.accounts[role].email).not.equals(first.accounts[role].email)
    }
    for (const id of ['team', 'members', 'dm', 'event'])
      expect(second.ids[id], id).not.equals(first.ids[id])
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
