import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'

import { buildSchedule } from '../../../common/scheduler/engine'
import { gumboOfUserId, userIdOfGumbo } from '../../../common/userId'
import { migrations } from '../../../migrate/migrations'
import { migrateUp } from '../../../migrate/runner'
import {
  dropScratchDatabase,
  testDatabaseUrl
} from '../../../migrate/testDatabase'
import { finalGame } from '../../../test/replayGameFixture'
import { canSeeGame, visibleScopes } from '../../access'
import { readPasswordRecord } from '../../auth/passwords'
import { preparePreview } from '../../autoScheduler/previews'
import { createDm } from '../../chat/dms'
import { type Database, makeDatabase } from '../../db/database'
import { accountMailEnabled } from '../../email/accountMail'
import { hasPendingNotifications, inbox } from '../../notifications/inbox'
import { hasRecordedPlays } from '../../replay/replayable'
import { serverConfig } from '../../serverConfig'
import {
  USER_NOTICES_CHANNEL,
  type UserNoticePayload
} from '../../socket/userNotices'
import { createAccount, type FixtureManifest, makeNonce } from './accounts'
import { isTestAddress, splitMailbox, testAddress } from './address'
import { refuseRealAddresses, runBaseline } from './baseline'
import {
  parseFixtureArgs,
  refuseWithoutTestSettings,
  runCli,
  runFixture,
  WORLDS
} from './cli'
import { runCoachGame } from './coachGame'
import { runConversation } from './conversation'
import { runIdentityFullWidth } from './identityFullWidth'
import { DATED_DAYS, runMessaging, runMessagingDated } from './messaging'
import { NODE_SETTINGS, UNSET_SETTINGS } from './nodeSettings'
import { runPackedLeague, runPackedLeagueLimit } from './packedLeague'
import { runPendingHistory } from './pendingHistory'
import { runPlaysGame } from './playsGame'
import { runRefreshNotices } from './refreshNotices'
import { runReplayLeague } from './replayLeague'
import { runScoringField } from './scoringField'
import {
  hasGroupCoordinates,
  runSearch,
  SEARCH_JEV_PLACEHOLDER
} from './search'
import { runSponsors } from './sponsors'
import { runStreaming } from './streaming'
import { runTbdOpponent } from './tbdOpponent'
import { runTeamWithRoster } from './teamWithRoster'
import { RATE_LIMIT_SCALE, runTess } from './tess'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_fixtures_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

/** The message `run` rejects with, or fails when it resolves. */
async function rejection(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('expected a rejection')
}

describe('fixture addresses', function () {
  it('makes only + addresses on the mailbox, and knows one when it sees one', function () {
    expect(testAddress(MAILBOX, 'World-Role-1')).equals(
      'testmailbox+world-role-1@example.test'
    )
    expect(isTestAddress(MAILBOX, 'TestMailbox+a@example.test')).equals(true)
    expect(isTestAddress(MAILBOX, MAILBOX)).equals(false)
    expect(isTestAddress(MAILBOX, 'pat+a@example.test')).equals(false)
    expect(isTestAddress(MAILBOX, 'testmailbox+a@other.test')).equals(false)
  })

  it('refuses a mailbox that is not one', function () {
    for (const bad of [
      '',
      'nobody',
      '@example.test',
      'a@',
      'a+b@example.test'
    ]) {
      expect(() => splitMailbox(bad)).to.throw('not a plain mailbox')
    }
  })
})

describe('the fixtures script', function () {
  it('refuses unless testSettings is true, whatever NODE_ENV says', function () {
    const saved = process.env.NODE_ENV
    for (const env of ['production', 'test', undefined]) {
      process.env.NODE_ENV = env
      expect(() => {
        refuseWithoutTestSettings(false)
      }).to.throw('testSettings')
    }
    process.env.NODE_ENV = saved
    refuseWithoutTestSettings(true)
  })

  it('refuses to run without a mailbox or a known world', function () {
    expect(() => parseFixtureArgs(['baseline', '--json'])).to.throw('Usage')
    expect(() => parseFixtureArgs(['--mailbox', MAILBOX])).to.throw('Usage')
    for (const name of ['constructor', 'toString', '__proto__']) {
      expect(
        () => parseFixtureArgs([name, '--mailbox', MAILBOX]),
        name
      ).to.throw('No fixture world')
    }
    expect(() => parseFixtureArgs(['nowhere', '--mailbox', MAILBOX])).to.throw(
      'No fixture world'
    )
    expect(() =>
      parseFixtureArgs(['baseline', '--mailbox', 'not-a-mailbox'])
    ).to.throw('not a plain mailbox')
    expect(
      parseFixtureArgs(['baseline', '--json', '--mailbox', MAILBOX])
    ).deep.equals({ world: 'baseline', mailbox: MAILBOX })
    expect(Object.keys(WORLDS)).includes('team-with-roster')
    expect(Object.keys(WORLDS)).includes('streaming')
    expect(Object.keys(WORLDS)).includes('packed-league')
    expect(Object.keys(WORLDS)).includes('packed-league-limit')
    expect(Object.keys(WORLDS)).includes('sponsors')
    expect(Object.keys(WORLDS)).includes('plays-game')
    expect(Object.keys(WORLDS)).includes('tbd-opponent')
  })
})

describe('fixture worlds', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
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

  it('baseline makes all its accounts or none, so no password is lost to a failure part way', async function () {
    const { sql } = await import('kysely')
    // The member's insert fails after the admin's has gone in.
    await sql`create function e2e_refuse_griffey() returns trigger language plpgsql as $$
      begin
        if new.last_name = 'Griffey' then raise exception 'refused for the test'; end if;
        return new;
      end $$`.execute(the())
    await sql`create trigger e2e_refuse_griffey before insert on users
      for each row execute function e2e_refuse_griffey()`.execute(the())
    try {
      expect(
        await rejection(async () => await runBaseline(the(), MAILBOX))
      ).includes('refused for the test')
    } finally {
      await sql`drop trigger e2e_refuse_griffey on users`.execute(the())
      await sql`drop function e2e_refuse_griffey()`.execute(the())
    }
    const emails = await the()
      .selectFrom('user_emails')
      .select('email')
      .execute()
    expect(emails).deep.equals([])
  })

  it('baseline succeeds on an empty database, and a second run is idempotent', async function () {
    const first = await runBaseline(the(), MAILBOX)
    expect(Object.keys(first.accounts).sort()).deep.equals(['admin', 'member'])
    const users = async (): Promise<number> =>
      (await the().selectFrom('users').select('id').execute()).length
    const count = await users()
    const second = await runBaseline(the(), MAILBOX)
    expect(second.accounts).deep.equals({})
    expect(await users()).equals(count)
    expect(await accountMailEnabled(the())).equals(true)
    const rows = await the()
      .selectFrom('system_settings')
      .select(['key', 'value'])
      .execute()
    for (const [key, value] of Object.entries(NODE_SETTINGS)) {
      expect(rows.find(row => row.key === key)?.value, key).deep.equals(value)
    }
    const admin = first.accounts.admin
    expect(admin.role).equals('admin')
    const row = await the()
      .selectFrom('users')
      .select(['is_admin', 'password_hash', 'onboarding_step'])
      .where('id', '=', admin.userId as never)
      .executeTakeFirstOrThrow()
    expect(row.is_admin).equals(true)
    expect(row.onboarding_step).equals('complete')
    // F5: stored hashed, in no row in plain text.
    expect(row.password_hash).not.includes(admin.password)
    expect(readPasswordRecord(row.password_hash)).not.equals(null)
  })

  it('baseline refuses a database holding any other address', async function () {
    const other = 'otherbox@example.test'
    expect(
      await rejection(async () => await runBaseline(the(), other))
    ).includes('not test addresses')
    expect(
      await rejection(async () => {
        await refuseRealAddresses(the(), other)
      })
    ).includes('fixtures refuse')
  })

  it('gives two worlds under different nonces no user or team in common', async function () {
    const run = async (): Promise<FixtureManifest> =>
      await runTeamWithRoster({
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      })
    const [a, b] = [await run(), await run()]
    expect(a.nonce).not.equals(b.nonce)
    expect(a.ids.team).not.equals(b.ids.team)
    const ids = (m: FixtureManifest): string[] =>
      Object.values(m.accounts).map(account => account.userId)
    expect(ids(a).filter(id => ids(b).includes(id))).deep.equals([])
    const emails = Object.values(a.accounts).map(account => account.email)
    expect(emails.every(email => isTestAddress(MAILBOX, email))).equals(true)
    const members = await the()
      .selectFrom('memberships')
      .select(['user_id', 'is_player'])
      .where('team_id', '=', a.ids.team)
      .execute()
    expect(members.length).greaterThanOrEqual(2)
    // The two players are on the roster as players.
    for (const role of ['player', 'teammate']) {
      const row = members.find(m => m.user_id === a.accounts[role].userId)
      expect(row?.is_player, role).equals(true)
    }
    const team = await the()
      .selectFrom('teams')
      .select('name')
      .where('id', '=', a.ids.team)
      .executeTakeFirstOrThrow()
    expect(team.name).includes(a.nonce)
  })

  it('packed-league gives its admin a league of six divisions, ready to schedule, under each nonce', async function () {
    const run = async (): Promise<FixtureManifest> =>
      await runPackedLeague({
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      })
    const [a, b] = [await run(), await run()]
    expect(a.world).equals('packed-league')
    expect(a.ids.league).not.equals(b.ids.league)
    const teamsOf = (m: FixtureManifest): string[] =>
      Object.entries(m.ids)
        .filter(([key]) => key.startsWith('tem_'))
        .map(([, id]) => id)
    expect(teamsOf(a)).lengthOf(51)
    expect(teamsOf(a).filter(id => teamsOf(b).includes(id))).deep.equals([])
    expect(a.accounts.admin.userId).not.equals(b.accounts.admin.userId)
    expect(isTestAddress(MAILBOX, a.accounts.admin.email)).equals(true)
    const administers = await the()
      .selectFrom('scope_roles')
      .select('role')
      .where('user_id', '=', a.accounts.admin.userId)
      .where('scope_type', '=', 'league')
      .where('scope_id', '=', a.ids.league)
      .executeTakeFirstOrThrow()
    expect(administers.role).equals('admin')
    const setup = await the()
      .selectFrom('league_schedule_setups')
      .select(['division_ids', 'field_ids', 'avoid_head_coach_conflicts'])
      .where('league_id', '=', a.ids.league)
      .executeTakeFirstOrThrow()
    expect(setup.division_ids).lengthOf(6)
    expect(setup.field_ids).lengthOf(5)
    expect(setup.avoid_head_coach_conflicts).equals(true)
    const settings = await the()
      .selectFrom('division_schedule_settings')
      .select(['division_id', 'field_ids'])
      .where('division_id', 'in', setup.division_ids)
      .execute()
    expect(settings).lengthOf(6)
    for (const row of settings) expect(row.field_ids).lengthOf(1)
    // Six head coaches coach a team in two divisions.
    const coaches = await the()
      .selectFrom('scope_roles')
      .select('user_id')
      .where('is_head_coach', '=', true)
      .where('scope_id', 'in', teamsOf(a))
      .execute()
    expect(coaches).lengthOf(51)
    expect(new Set(coaches.map(row => row.user_id)).size).equals(45)
    // The server's own preparation reads it as the packed league: built by
    // the engine, its divisions get 10, 10, 12, 14, 16 and 16 games per team.
    const prepared = await preparePreview(
      the(),
      { userId: a.accounts.admin.userId, isAdmin: false, scopes: [] },
      a.ids.league,
      { mode: 'full' },
      { now: () => new Date('2026-11-16T08:00:00Z') }
    )
    const built = await buildSchedule({ input: prepared.input })
    if (built.kind !== 'options') expect.fail(built.message)
    expect(
      built.targets.map(target => target.regular).sort((x, y) => x - y)
    ).deep.equals([10, 10, 12, 14, 16, 16])
  })

  it('packed-league-limit is the packed league with a 3 s solver limit', async function () {
    const m = await runPackedLeagueLimit({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(m.world).equals('packed-league-limit')
    const setup = await the()
      .selectFrom('league_schedule_setups')
      .select(['division_ids', 'solver_limit_ms'])
      .where('league_id', '=', m.ids.league)
      .executeTakeFirstOrThrow()
    expect(setup.division_ids).lengthOf(6)
    expect(setup.solver_limit_ms).equals(3000)
    const admin = {
      userId: m.accounts.admin.userId,
      isAdmin: false,
      scopes: []
    }
    const clock = { now: () => new Date('2026-11-16T08:00:00Z') }
    // Only a test server gives the device the league's own limit.
    expect(
      (
        await preparePreview(
          the(),
          admin,
          m.ids.league,
          { mode: 'full' },
          clock,
          {
            testSettings: true
          }
        )
      ).solverLimitMs
    ).equals(3000)
    // Without it, 30 s and half a second for each of its 357 games.
    expect(
      (
        await preparePreview(
          the(),
          admin,
          m.ids.league,
          { mode: 'full' },
          clock
        )
      ).solverLimitMs
    ).equals(208_500)
  })

  it('streaming gives the coach the home team, an empty game and one with two videos', async function () {
    const world = await runStreaming({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const roles = await the()
      .selectFrom('memberships')
      .select(['user_id', 'role', 'is_player'])
      .where('team_id', '=', world.ids.homeTeam)
      .execute()
    const of = (name: string): (typeof roles)[number] | undefined =>
      roles.find(row => row.user_id === world.accounts[name].userId)
    expect(of('coach')?.role).equals('owner')
    expect(of('viewer')?.role).equals('member')
    expect(of('player')?.is_player).equals(true)
    const videos = await the()
      .selectFrom('videos')
      .select(['game_id', 'title'])
      .where('game_id', 'in', [world.ids.game, world.ids.gameWithVideos])
      .execute()
    expect(videos.map(video => video.game_id)).deep.equals([
      world.ids.gameWithVideos,
      world.ids.gameWithVideos
    ])
    expect(videos.map(video => video.title).sort()).deep.equals([
      'First Base',
      'Home Plate'
    ])
  })

  it('pending-history isolates small, empty and paginated inboxes behind resolved history', async function () {
    // What a shared stack's API workers hear while the world is seeded.
    const heard: UserNoticePayload[] = []
    let barrier: (() => void) | undefined
    const listener = new Client({ connectionString: scratchUrl })
    await listener.connect()
    let world: FixtureManifest
    try {
      listener.on('notification', message => {
        if (message.channel === 'fixture_notices_barrier') barrier?.()
        else if (message.payload != null)
          heard.push(JSON.parse(message.payload) as UserNoticePayload)
      })
      await listener.query(`listen ${USER_NOTICES_CHANNEL}`)
      await listener.query('listen fixture_notices_barrier')
      world = await runPendingHistory({
        db: the(),
        mailbox: MAILBOX,
        nonce: makeNonce()
      })
      // Notices arrive in commit order: once this one has, so has the seed's.
      const arrived = new Promise<void>(resolve => {
        barrier = resolve
      })
      await sql`select pg_notify('fixture_notices_barrier', '')`.execute(the())
      await arrived
    } finally {
      await listener.end()
    }
    // Some 60,000 rows, told a role at a time: never a notice a row, which
    // starved a shared stack's pool as each worker asked who to tell.
    expect(heard.filter(notice => notice.r != null).length).equals(0)
    expect(heard.length).lessThan(100)
    const told = (userId: string): boolean =>
      heard.some(
        notice => notice.t === 'badge' && notice.u?.includes(userId) === true
      )
    for (const role of Object.keys(world.accounts))
      expect(told(world.accounts[role].userId), role).equals(true)
    for (const role of ['small', 'empty', 'paged', 'sent', 'history'])
      expect(
        heard.some(
          notice =>
            notice.s?.some(
              ([kind, id]) => kind === 'team' && id === world.ids[`${role}Team`]
            ) === true
        ),
        role
      ).equals(true)
    for (const [role, expected] of [
      ['small', 3],
      ['empty', 0],
      ['paged', 30]
    ] as const) {
      const actor = {
        userId: world.accounts[role].userId,
        isAdmin: false,
        scopes: []
      }
      const page = await inbox(the(), actor, { limit: 100 })
      expect(page.items).has.length(expected)
      if (role === 'small') {
        const removed = page.items.find(
          row => row.type === 'playerAddRejected'
        )!
        expect(removed.title).equals(
          `A coach of another of their teams removed Mike T from Fixture Owls ${world.nonce} small`
        )
        expect(removed.description).equals('Mike T is no longer on it.')
      }
      expect((await hasPendingNotifications(the(), actor)).hasPending).equals(
        expected > 0
      )
    }
    for (const role of ['sent', 'history', 'information', 'inaccessible']) {
      const actor = {
        userId: world.accounts[role].userId,
        isAdmin: false,
        scopes: []
      }
      const pending = await inbox(the(), actor)
      expect(pending.items.length).equals(
        role === 'sent' ? 25 : role === 'inaccessible' ? 1 : 0
      )
      const sent = await inbox(the(), actor, { sent: true })
      expect(sent.items.length).equals(role === 'sent' ? 25 : 0)
      const history = await inbox(the(), actor, { history: true })
      expect(history.items.length).equals(role === 'inaccessible' ? 0 : 25)
      expect(history.hasPending).equals(pending.hasPending)
      expect(history.nextCursor != null).equals(role !== 'inaccessible')
    }
  })

  it("sponsors gives two leagues, four teams with their players, the AL division's two games and the five accounts", async function () {
    const world = await runSponsors({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const { ids, accounts } = world
    const leagues = await the()
      .selectFrom('leagues')
      .select(['id', 'name'])
      .where('id', 'in', [ids.americanLeague, ids.nationalLeague])
      .orderBy('name')
      .execute()
    expect(leagues.map(league => league.name)).deep.equals([
      'American League',
      'National League'
    ])
    const teams = await the()
      .selectFrom('teams')
      .select(['id', 'name', 'league_id'])
      .where('id', 'in', [ids.yankees, ids.redSox, ids.dodgers, ids.cubs])
      .execute()
    const leagueOf = (id: string): string | null | undefined =>
      teams.find(team => team.id === id)?.league_id
    expect(leagueOf(ids.yankees)).equals(ids.americanLeague)
    expect(leagueOf(ids.redSox)).equals(ids.americanLeague)
    expect(leagueOf(ids.dodgers)).equals(ids.nationalLeague)
    expect(leagueOf(ids.cubs)).equals(ids.nationalLeague)
    const players = async (teamId: string): Promise<string[]> =>
      (
        await the()
          .selectFrom('memberships')
          .select('user_id')
          .where('team_id', '=', teamId)
          .where('is_player', '=', true)
          .execute()
      ).map(row => row.user_id)
    expect((await players(ids.yankees)).length).equals(10)
    expect((await players(ids.redSox)).length).equals(9)
    expect((await players(ids.dodgers)).length).equals(12)
    expect((await players(ids.cubs)).length).equals(8)
    expect(await players(ids.yankees)).includes(accounts.yankeesPlayer.userId)
    expect(await players(ids.dodgers)).includes(accounts.dodgersPlayer.userId)
    const games = await the()
      .selectFrom('games')
      .select(['id', 'division_id', 'home_team_id', 'away_team_id'])
      .where('division_id', '=', ids.division)
      .execute()
    const game = (id: string): (typeof games)[number] | undefined =>
      games.find(row => row.id === id)
    expect(games.length).equals(2)
    expect(game(ids.yankeesAtRedSox)).deep.include({
      home_team_id: ids.redSox,
      away_team_id: ids.yankees
    })
    expect(game(ids.dodgersAtYankees)).deep.include({
      home_team_id: ids.yankees,
      away_team_id: ids.dodgers
    })
    const division = await the()
      .selectFrom('divisions')
      .select('league_id')
      .where('id', '=', ids.division)
      .executeTakeFirstOrThrow()
    expect(division.league_id).equals(ids.americanLeague)
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where(
        'user_id',
        'in',
        Object.values(accounts).map(account => account.userId)
      )
      .execute()
    const rolesOf = (role: string): string[] =>
      roles
        .filter(row => row.user_id === accounts[role].userId)
        .map(row => `${row.scope_type}:${row.scope_id}:${row.role}`)
    expect(rolesOf('alAdmin')).deep.equals([
      `league:${ids.americanLeague}:admin`
    ])
    expect(rolesOf('nlAdmin')).deep.equals([
      `league:${ids.nationalLeague}:admin`
    ])
    for (const role of ['yankeesPlayer', 'dodgersPlayer', 'neutral'])
      expect(rolesOf(role), role).deep.equals([])
    const memberships = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id'])
      .where(
        'user_id',
        'in',
        Object.values(accounts).map(account => account.userId)
      )
      .execute()
    const teamsOf = (role: string): string[] =>
      memberships
        .filter(row => row.user_id === accounts[role].userId)
        .map(row => row.team_id)
    expect(teamsOf('yankeesPlayer')).deep.equals([ids.yankees])
    expect(teamsOf('dodgersPlayer')).deep.equals([ids.dodgers])
    for (const role of ['alAdmin', 'nlAdmin', 'neutral'])
      expect(teamsOf(role), role).deep.equals([])
    const videos = await the()
      .selectFrom('videos')
      .select('id')
      .where('game_id', 'in', [ids.yankeesAtRedSox, ids.dodgersAtYankees])
      .execute()
    expect(videos).deep.equals([])
    const streams = await the()
      .selectFrom('live_streams')
      .select('id')
      .where('game_id', 'in', [ids.yankeesAtRedSox, ids.dodgersAtYankees])
      .execute()
    expect(streams).deep.equals([])
    for (const table of [
      'sponsor_media',
      'sponsor_logos',
      'sponsor_reels',
      'sponsor_rows'
    ] as const)
      expect(
        await the()
          .selectFrom(table)
          .select('id')
          .where('league_id', 'in', [ids.americanLeague, ids.nationalLeague])
          .execute(),
        table
      ).deep.equals([])
  })

  it('refresh-notices gives a spectator 320 games on four teams, and a scorekeeper four soon on three of them', async function () {
    const world = await runRefreshNotices({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const teams = world.ids.teams.split(',')
    expect(teams).to.have.length(4)
    const games = await the()
      .selectFrom('games')
      .select(['id', 'start_at', 'status', 'home_team_id', 'away_team_id'])
      .where('home_team_id', 'in', teams)
      .execute()
    expect(games).to.have.length(320)
    const soon = world.ids.soon.split(',')
    const now = Date.now()
    for (const id of soon) {
      const game = games.find(row => row.id === id)!
      const hours = (new Date(game.start_at).getTime() - now) / 3_600_000
      expect(hours).within(0, 96)
      expect(game.status).equals('scheduled')
    }
    const memberships = await the()
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', '=', world.accounts.spectator.userId as never)
      .execute()
    expect(memberships.map(row => row.team_id).sort()).deep.equals(
      [...teams].sort()
    )
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'role'])
      .where('user_id', '=', world.accounts.scorer.userId as never)
      .execute()
    expect(roles.map(row => row.scope_id).sort()).deep.equals(
      teams.slice(0, 3).sort()
    )
    expect(roles.every(row => row.role === 'scorekeeper')).equals(true)
  })

  it('coach-game gives the home team a head coach, an assistant and a scorekeeper, and names its lineup', async function () {
    const world = await runCoachGame({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'role'])
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', world.ids.homeTeam)
      .execute()
    const roleOf = (name: string): string[] =>
      roles
        .filter(row => row.user_id === world.accounts[name].userId)
        .map(row => row.role)
    expect(roleOf('coach')).deep.equals(['coach'])
    expect(roleOf('assistant')).deep.equals(['assistant'])
    expect(roleOf('scorekeeper')).deep.equals(['scorekeeper'])
    expect(roleOf('peer')).deep.equals(['scorekeeper'])
    // The game page's scheduling answers 503 on a node without the cutover.
    const ready = await the()
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', 'creation.hierarchyReady')
      .executeTakeFirstOrThrow()
    expect(ready.value).equals(true)
    for (const account of Object.values(world.accounts)) {
      expect(isTestAddress(MAILBOX, account.email)).equals(true)
    }
    const game = await the()
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id', 'status'])
      .where('id', '=', world.ids.game)
      .executeTakeFirstOrThrow()
    expect(game).deep.equals({
      home_team_id: world.ids.homeTeam,
      away_team_id: world.ids.awayTeam,
      status: 'scheduled'
    })
    const lineup = Array.from(
      { length: 9 },
      (_, i) => world.ids[`homePlayer${i + 1}`]
    )
    expect(new Set(lineup).size).equals(9)
    const jerseys = await the()
      .selectFrom('memberships')
      .innerJoin('gumbo_ids', 'gumbo_ids.user_id', 'memberships.user_id')
      .select(['gumbo_ids.gumbo_id', 'memberships.jersey'])
      .where('memberships.team_id', '=', world.ids.homeTeam)
      .where('memberships.is_player', '=', true)
      .execute()
    expect(
      lineup.map(id => jerseys.find(row => String(row.gumbo_id) === id)?.jersey)
    ).deep.equals(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    // The world runs on a database the baseline accepts: no other address.
    expect(await refuseRealAddresses(the(), MAILBOX)).not.equals(undefined)
  })

  it('replay-league starts its game being played last, and holds a game that has not started', async function () {
    const world = await runReplayLeague({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const ids = world.ids
    const rows = await the()
      .selectFrom('games')
      .select([
        'id',
        'status',
        'start_at',
        'home_team_id',
        'away_team_id',
        'division_id'
      ])
      .where('division_id', '=', ids.division)
      .execute()
    expect(rows).length(6)
    const startOf = (id: string): number =>
      new Date(rows.find(row => row.id === id)!.start_at).getTime()
    const live = startOf(ids.inProgressGame)
    for (const id of [
      ids.finalGame,
      ids.importedThenScoredGame,
      ids.importedGame,
      ids.rallyGame
    ])
      expect(startOf(id), id).equals(live - 60_000)
    // A day after the game being played: still not started however long
    // after the seeding the world is used.
    expect(startOf(ids.notStartedGame)).equals(live + 24 * 60 * 60_000)

    const notStarted = rows.find(row => row.id === ids.notStartedGame)!
    expect(notStarted.status).equals('scheduled')
    const events = await the()
      .selectFrom('events')
      .select('id')
      .where('gameId', '=', ids.notStartedGame)
      .execute()
    expect(events).length(0)
    expect(await hasRecordedPlays(the(), ids.notStartedGame, null)).equals(
      false
    )
    const scope = {
      homeTeamId: notStarted.home_team_id,
      awayTeamId: notStarted.away_team_id,
      divisionId: notStarted.division_id
    }
    for (const role of ['team', 'scorer', 'division', 'league'])
      expect(
        canSeeGame(
          await visibleScopes(the(), world.accounts[role].userId, false),
          scope
        ),
        role
      ).equals(true)
    expect(
      canSeeGame(
        await visibleScopes(the(), world.accounts.outsider.userId, false),
        scope
      )
    ).equals(false)

    // The order the home screen's recent game reads: the game being played
    // is the league's newest played game.
    const newest = await the()
      .selectFrom('games')
      .select('id')
      .where('division_id', '=', ids.division)
      .where('home_score', 'is not', null)
      .orderBy('start_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirstOrThrow()
    expect(newest.id).equals(ids.inProgressGame)
  })

  it('plays-game gives a member, a scorer and an outsider five games of the replay, clocked by the radar, and nothing in common under another nonce', async function () {
    const run = async (): Promise<FixtureManifest> =>
      await runPlaysGame({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })
    const world = await run()
    expect(Object.keys(world.accounts).sort()).deep.equals([
      'member',
      'outsider',
      'scorer'
    ])
    for (const account of Object.values(world.accounts))
      expect(isTestAddress(MAILBOX, account.email)).equals(true)
    const on = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id'])
      .where('user_id', 'in', [
        world.accounts.member.userId,
        world.accounts.scorer.userId,
        world.accounts.outsider.userId
      ] as never)
      .execute()
    const pairs = (rows: string[][]): string[] =>
      rows.map(row => row.join(' ')).sort((a, b) => a.localeCompare(b))
    expect(pairs(on.map(row => [row.user_id, row.team_id]))).deep.equals(
      pairs([
        [world.accounts.member.userId, world.ids.homeTeam],
        [world.accounts.scorer.userId, world.ids.homeTeam]
      ])
    )
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'role'])
      .where('scope_id', '=', world.ids.homeTeam)
      .execute()
    expect(roles).deep.equals([
      { user_id: world.accounts.scorer.userId, role: 'scorekeeper' }
    ])

    const games = await the()
      .selectFrom('games')
      .select(['id', 'status', 'home_team_id', 'away_team_id', 'start_at'])
      .where('id', 'in', [
        world.ids.final,
        world.ids.inProgress,
        world.ids.mixed,
        world.ids.imported,
        world.ids.onePitch,
        world.ids.unplayed
      ])
      .execute()
    const statusOf = (id: string): string | undefined =>
      games.find(game => game.id === id)?.status
    expect(games).length(6)
    expect(statusOf(world.ids.unplayed)).equals('scheduled')
    expect(statusOf(world.ids.final)).equals('final')
    expect(statusOf(world.ids.imported)).equals('final')
    for (const id of [world.ids.inProgress, world.ids.onePitch])
      expect(statusOf(id)).not.equals('final')
    for (const game of games) {
      expect(game.home_team_id).equals(world.ids.homeTeam)
      expect(game.away_team_id).equals(world.ids.awayTeam)
    }

    type Event = Record<string, any>
    const playsOf = async (gameId: string): Promise<Event[]> =>
      (
        await the()
          .selectFrom('events')
          .select('gumbo')
          .where('gameId', '=', gameId)
          .execute()
      ).map(row => row.gumbo as Event)
    const pitchesOf = (plays: Event[]): Event[] =>
      plays.flatMap(play =>
        ((play.playEvents ?? []) as Event[]).filter(
          event => event.isPitch === true
        )
      )

    // Every pitch of the final game has the radar's speed, every fair ball
    // put in play its exit velocity, and the speeds are the readings', not
    // one reading copied to every pitch.
    const finalPitches = pitchesOf(await playsOf(world.ids.final))
    expect(finalPitches.length).equals(
      pitchesOf((await finalGame()).plays as Event[]).length
    )
    const speeds = finalPitches.map(event => event.pitchData?.startSpeed)
    expect(speeds.every(speed => speed >= 70 && speed <= 81)).equals(true)
    expect(new Set(speeds).size).equals(12)
    const inPlay = finalPitches.filter(
      event => event.details?.isInPlay === true
    )
    expect(inPlay.length).greaterThan(0)
    const exits = inPlay
      .map(event => event.hitData?.launchSpeed)
      .filter(speed => speed != null)
    expect(exits.length).greaterThan(0)
    expect(exits.every(speed => speed >= 88 && speed <= 97)).equals(true)

    // The game in progress: Muncy's at-bat with one pitch.
    const live = await the()
      .selectFrom('games')
      .select('currentPlay')
      .where('id', '=', world.ids.inProgress)
      .executeTakeFirstOrThrow()
    expect(pitchesOf([live.currentPlay as Event])).length(1)
    // The first game's only pitch, nothing stored yet.
    const onePitch = await the()
      .selectFrom('games')
      .select('currentPlay')
      .where('id', '=', world.ids.onePitch)
      .executeTakeFirstOrThrow()
    expect(await playsOf(world.ids.onePitch)).deep.equals([])
    expect(pitchesOf([onePitch.currentPlay as Event])).length(1)
    // The mixed game: the first two innings without pitches, then scored.
    const mixed = await playsOf(world.ids.mixed)
    const early = mixed.filter(play => play.about.inning < 3)
    expect(early.length).greaterThan(0)
    expect(pitchesOf(early)).deep.equals([])
    expect(
      pitchesOf(mixed.filter(play => play.about.inning >= 3)).length
    ).greaterThan(0)
    expect(await playsOf(world.ids.unplayed)).deep.equals([])
    // The imported game: every play, not one pitch.
    const imported = await playsOf(world.ids.imported)
    expect(imported.length).greaterThan(0)
    expect(pitchesOf(imported)).deep.equals([])

    const other = await run()
    const userIds = (m: FixtureManifest): string[] =>
      Object.values(m.accounts).map(account => account.userId)
    expect(
      userIds(world).filter(id => userIds(other).includes(id))
    ).deep.equals([])
    const shared = Object.entries(world.ids).filter(
      ([key, id]) =>
        !key.endsWith('Name') && Object.values(other.ids).includes(id)
    )
    expect(shared).deep.equals([])
    const players = async (m: FixtureManifest): Promise<string[]> =>
      (
        await the()
          .selectFrom('memberships')
          .select('user_id')
          .where('team_id', 'in', [m.ids.homeTeam, m.ids.awayTeam])
          .execute()
      ).map(row => row.user_id)
    const mine = await players(world)
    expect((await players(other)).filter(id => mine.includes(id))).deep.equals(
      []
    )
  })

  it('tbd-opponent gives Ravens a coach and a scorekeeper, Herons a coach, each team nine players, their division its administrator, its scorekeeper and two members, and a field, but no game', async function () {
    const world = await runTbdOpponent({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const { ids, accounts } = world
    expect(Object.keys(accounts).sort()).deep.equals([
      'divisionAdmin',
      'divisionScorekeeper',
      'heronsCoach',
      'ravensCoach',
      'ravensScorekeeper'
    ])
    for (const account of Object.values(accounts))
      expect(isTestAddress(MAILBOX, account.email)).equals(true)
    const teams = await the()
      .selectFrom('teams')
      .select(['id', 'name', 'kind'])
      .where('id', 'in', [ids.ravens, ids.herons])
      .orderBy('name')
      .execute()
    expect(teams).deep.equals([
      { id: ids.herons, name: `Herons ${world.nonce}`, kind: 'full' },
      { id: ids.ravens, name: `Ravens ${world.nonce}`, kind: 'full' }
    ])
    expect(ids.ravensName).equals(`Ravens ${world.nonce}`)
    // Nine players a team, wearing 1 to 9 and playing P to RF.
    for (const team of [ids.ravens, ids.herons]) {
      const players = await the()
        .selectFrom('memberships')
        .select(['jersey', 'positions'])
        .where('team_id', '=', team)
        .where('is_player', '=', true)
        .execute()
      expect(
        players.map(player => Number(player.jersey)).sort((a, b) => a - b)
      ).deep.equals([1, 2, 3, 4, 5, 6, 7, 8, 9])
    }
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_type', 'scope_id', 'role'])
      .where(
        'user_id',
        'in',
        Object.values(accounts).map(account => account.userId)
      )
      .execute()
    const roleOf = (name: string): string[] =>
      roles
        .filter(row => row.user_id === accounts[name].userId)
        .map(row => `${row.scope_type}:${row.scope_id}:${row.role}`)
    expect(roleOf('ravensCoach')).deep.equals([`team:${ids.ravens}:coach`])
    expect(roleOf('ravensScorekeeper')).deep.equals([
      `team:${ids.ravens}:scorekeeper`
    ])
    expect(roleOf('heronsCoach')).deep.equals([`team:${ids.herons}:coach`])
    expect(roleOf('divisionAdmin')).deep.equals([
      `division:${ids.division}:admin`
    ])
    expect(roleOf('divisionScorekeeper')).deep.equals([
      `division:${ids.division}:scorekeeper`
    ])
    const members = await the()
      .selectFrom('memberships')
      .select(['user_id', 'team_id'])
      .where('team_id', 'in', [ids.ravens, ids.herons])
      .where('is_player', '=', false)
      .execute()
    expect(members).to.have.deep.members([
      { user_id: accounts.ravensCoach.userId, team_id: ids.ravens },
      { user_id: accounts.ravensScorekeeper.userId, team_id: ids.ravens },
      { user_id: accounts.heronsCoach.userId, team_id: ids.herons }
    ])
    const divisionMembers = await the()
      .selectFrom('division_members')
      .select('user_id')
      .where('division_id', '=', ids.division)
      .execute()
    expect(divisionMembers.map(row => row.user_id).sort()).deep.equals(
      [accounts.heronsCoach.userId, accounts.divisionScorekeeper.userId].sort()
    )
    const divisionTeams = await the()
      .selectFrom('division_teams')
      .select(['team_id', 'active'])
      .where('division_id', '=', ids.division)
      .execute()
    expect(divisionTeams).to.have.deep.members([
      { team_id: ids.ravens, active: true },
      { team_id: ids.herons, active: true }
    ])
    const parents = await the()
      .selectFrom('division_team_parents')
      .select('team_id')
      .where('division_id', '=', ids.division)
      .execute()
    expect(parents.map(row => row.team_id).sort()).deep.equals(
      [ids.ravens, ids.herons].sort()
    )
    const field = await the()
      .selectFrom('venue_fields')
      .innerJoin(
        'venue_claims',
        'venue_claims.venue_id',
        'venue_fields.venue_id'
      )
      .select([
        'venue_fields.venue_id',
        'venue_claims.league_id',
        'venue_claims.status'
      ])
      .where('venue_fields.id', '=', ids.field)
      .executeTakeFirstOrThrow()
    expect(field).deep.equals({
      venue_id: ids.venue,
      league_id: ids.league,
      status: 'approved'
    })
    const games = await the()
      .selectFrom('games')
      .select('id')
      .where(eb =>
        eb.or([
          eb('home_team_id', 'in', [ids.ravens, ids.herons]),
          eb('away_team_id', 'in', [ids.ravens, ids.herons]),
          eb('division_id', '=', ids.division)
        ])
      )
      .execute()
    expect(games).deep.equals([])
    expect(await refuseRealAddresses(the(), MAILBOX)).not.equals(undefined)
  })

  it('search gives each scenario its own named organizations, people in and out of reach, and a Jev key', async function () {
    const { searchOnce } = await import('../../search/engine')
    const { jevKey } = await import('../../nodeSettings')
    const world = await runSearch({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const other = await runSearch({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(Object.keys(world.accounts).sort()).deep.equals([
      'child',
      'coach',
      'divisionPlayer',
      'guardian',
      'hawk',
      'nodeAdmin',
      'reliever',
      'stranger',
      'teammate'
    ])
    expect(await jevKey(the())).equals(SEARCH_JEV_PLACEHOLDER)
    const admin = await the()
      .selectFrom('users')
      .select('is_admin')
      .where('id', '=', world.accounts.nodeAdmin.userId as never)
      .executeTakeFirstOrThrow()
    expect(admin.is_admin).equals(true)
    // Every league and team has the coordinates of its city.
    expect(await hasGroupCoordinates(the())).equals(true)
    const placed = await the()
      .selectFrom('teams')
      .select(['name', 'latitude'])
      .where('name', 'like', `%${world.nonce}`)
      .execute()
    expect(placed.length).equals(9)
    expect(placed.every(row => row.latitude != null)).equals(true)

    const deps = {
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: '',
        pathStyle: false
      },
      jevBaseUrl: 'http://127.0.0.1:1',
      log: () => undefined
    }
    const actor = (
      role: string
    ): { userId: string; isAdmin: boolean; scopes: [] } => ({
      userId: world.accounts[role].userId,
      isAdmin: false,
      scopes: []
    })
    const ask = (
      text: string,
      location: any = null
    ): { text: string; location: any; mode: 'all' } => ({
      text,
      location,
      mode: 'all' as const
    })
    const names = async (
      role: string | null,
      text: string,
      location: any = null
    ): Promise<string[]> =>
      (
        await searchOnce(
          the(),
          role == null ? null : actor(role),
          ask(text, location),
          deps
        )
      ).results.map(result => result.name)
    const tag = world.nonce

    // One field finds the four kinds, the world's own only.
    const coach = await searchOnce(
      the(),
      actor('coach'),
      ask(`hawk ${tag}`),
      deps
    )
    const kinds = new Set(coach.results.map(result => result.kind))
    expect([...kinds].sort()).deep.equals([
      'division',
      'league',
      'person',
      'team'
    ])
    // Another world's match one typed word of two, after all of this one's.
    const mine = coach.results.map(result => result.name.endsWith(tag))
    expect(mine.lastIndexOf(true)).lessThan(
      coach.results.findIndex(result => result.name.endsWith(other.nonce))
    )
    const follow = (name: string): unknown =>
      coach.results.find(result => result.name === `${name} ${tag}`)
    expect((follow('Demo Hawks') as any).follow).equals(null)
    expect((follow('Ridge Hawks') as any).follow).equals('follow')
    const shown = coach.results.map(result => result.name)
    expect(shown.indexOf(`Hawks Blue ${tag}`)).lessThan(
      shown.indexOf(`Hawks Gold ${tag}`)
    )

    // The guardian finds the child's teammate only by both names, shortened.
    expect(await names('guardian', 'Freddie')).includes('Freddie F')
    expect(await names('guardian', 'Freeman')).deep.equals([])
    expect(await names('guardian', 'Freddie Freeman')).deep.equals([
      'Freddie F'
    ])
    expect(await names('guardian', 'Yoshinobu Yamamoto')).deep.equals([])
    // Signed out: organizations, and nobody.
    const signedOut = await names(null, `hawk ${tag}`)
    expect(signedOut).includes(`Ridge Hawks ${tag}`)
    expect(signedOut.some(name => name.startsWith('LaTroy'))).equals(false)
    expect(await names(null, 'LaTroy Hawkins')).deep.equals([])

    // Add Player finds a player of the same division, never one of another league.
    const adding = async (text: string): Promise<string[]> =>
      (
        await searchOnce(
          the(),
          actor('coach'),
          { text, location: null, mode: 'people', forTeam: world.ids.team },
          deps
        )
      ).results.map(result => result.name)
    expect(await adding('Corbin')).deep.equals(['Corbin Burnes'])
    expect(await adding('Yoshinobu Yamamoto')).deep.equals([])
    expect(await adding('Freddie')).deep.equals([])

    // The pills the location scenarios tap.
    const pills = async (text: string): Promise<string[]> =>
      (await searchOnce(the(), actor('coach'), ask(text), deps)).locations.map(
        location => location.label
      )
    expect((await pills('san die'))[0]).equals('San Diego, CA')
    expect(await pills('californ')).includes('California')

    // San Diego first, then the cities around it by distance; no people.
    const sanDiego = {
      kind: 'city',
      id: 'geonames:5391811',
      label: 'San Diego, CA',
      city: 'San Diego',
      region: 'California',
      country: 'US',
      latitude: 32.71571,
      longitude: -117.16472
    }
    const widened = await searchOnce(
      the(),
      actor('coach'),
      ask(`hawk ${tag}`, sanDiego),
      deps
    )
    // Another world's are in the same rings, after this one's in each.
    const teams = widened.results
      .filter(result => result.kind === 'team' && result.name.endsWith(tag))
      .map(result => result.name.replace(` ${tag}`, ''))
    expect(teams).deep.equals([
      'Demo Hawks',
      'Bay Hawks',
      'Ridge Hawks',
      'Hawks Blue',
      'Hawks Gold',
      'East Hawks',
      'North Hawks',
      'Desert Hawks',
      'Capital Hawks'
    ])
    expect(widened.results.some(result => result.kind === 'person')).equals(
      false
    )
    // California only, with no widening.
    const california = await names('coach', `hawk ${tag}`, {
      kind: 'region',
      id: 'region:US:California',
      label: 'California',
      region: 'California',
      country: 'US'
    })
    expect(california).includes(`Capital Hawks ${tag}`)
    expect(california.some(name => name.startsWith('Desert'))).equals(false)
  })

  it('search knows a database without organization coordinates', async function () {
    const { sql } = await import('kysely')
    await the()
      .transaction()
      .execute(async trx => {
        await sql`alter table leagues drop column latitude cascade`.execute(trx)
        expect(await hasGroupCoordinates(trx)).equals(false)
        throw new Error('rolled back')
      })
      .catch((error: unknown) => {
        expect((error as Error).message).equals('rolled back')
      })
    expect(await hasGroupCoordinates(the())).equals(true)
  })

  it('tess gives the admin Demo Hawks in the umpired league, eight games, a player the admin cannot see and room for its sign-in codes, twice over', async function () {
    const worlds = [
      await runTess({ db: the(), mailbox: MAILBOX, nonce: makeNonce() }),
      await runTess({ db: the(), mailbox: MAILBOX, nonce: makeNonce() })
    ]
    const [world, again] = worlds
    expect(again.ids.teamA).not.equals(world.ids.teamA)
    const hawks = await the()
      .selectFrom('teams')
      .select('name')
      .where('id', '=', world.ids.teamA)
      .executeTakeFirstOrThrow()
    expect(hawks.name).equals('Demo Hawks')
    const games = await the()
      .selectFrom('games')
      .select(['id', 'status'])
      .where(eb =>
        eb.or([
          eb('home_team_id', '=', world.ids.teamA),
          eb('away_team_id', '=', world.ids.teamA)
        ])
      )
      .execute()
    expect(games).length(8)
    expect(games.filter(game => game.status === 'final')).length(7)
    const umpire = await the()
      .selectFrom('league_umpires')
      .select('user_id')
      .where('league_id', '=', world.ids.league)
      .executeTakeFirstOrThrow()
    expect(umpire.user_id).equals(world.accounts.admin.userId)
    const hidden = await the()
      .selectFrom('memberships')
      .select(['team_id', 'jersey'])
      .where('user_id', '=', world.ids.hiddenPlayer as never)
      .executeTakeFirstOrThrow()
    expect(hidden.team_id).equals(world.ids.standaloneTeam)
    const adminTeams = await the()
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', '=', world.accounts.admin.userId as never)
      .execute()
    expect(adminTeams.map(row => row.team_id)).not.includes(
      world.ids.standaloneTeam
    )
    const scale = await the()
      .selectFrom('system_settings')
      .select('value')
      .where('key', '=', 'test.rateLimitScale')
      .executeTakeFirstOrThrow()
    expect(scale.value).equals(RATE_LIMIT_SCALE)
  })

  it('messaging gives two adults on one team their direct conversation, and messaging-dated moves its two-file posts back', async function () {
    const context = { db: the(), mailbox: MAILBOX, nonce: makeNonce() }
    const world = await runMessaging(context)
    const { observer, sender } = world.accounts
    expect(isTestAddress(MAILBOX, observer.email)).equals(true)
    expect(isTestAddress(MAILBOX, sender.email)).equals(true)
    const adults = await the()
      .selectFrom('users')
      .select(['id', 'is_adult'])
      .where('id', 'in', [observer.userId, sender.userId] as never)
      .execute()
    expect(adults.map(row => row.is_adult)).deep.equals([true, true])
    const members = await the()
      .selectFrom('chat_members')
      .select('user_id')
      .where('conversation_id', '=', world.ids.conversation)
      .where('left_at', 'is', null)
      .execute()
    expect(members.map(row => row.user_id).sort()).deep.equals(
      [observer.userId, sender.userId].sort()
    )
    // The team's Members chat is what lets the sender name the observer.
    const teamChat = await the()
      .selectFrom('chat_members')
      .innerJoin(
        'chat_conversations',
        'chat_conversations.id',
        'chat_members.conversation_id'
      )
      .select('chat_members.user_id')
      .where('chat_conversations.kind', '=', 'teamMembers')
      .where('chat_conversations.scope_id', '=', world.ids.team)
      .where('chat_members.left_at', 'is', null)
      .execute()
    expect(teamChat.map(row => row.user_id).sort()).deep.equals(
      [observer.userId, sender.userId].sort()
    )
    const conversation = await the()
      .selectFrom('chat_conversations')
      .select(['kind', 'created_by'])
      .where('id', '=', world.ids.conversation)
      .executeTakeFirstOrThrow()
    expect(conversation).deep.equals({ kind: 'dm', created_by: sender.userId })

    // Two posts in the room, one with two files and one with one; only the
    // first moves. They stand in for what a chat engine sends, so the keys and
    // epochs they would name are left out (replica mode skips those checks).
    let made = 0
    const post = async (files: number): Promise<string> => {
      made += 1
      // chat_messages ids are msg_ and 26 base32 letters (a–z, 2–7): no 0 or 1.
      const id = `msg_${'abcdefgh'[made].padStart(26, 'a')}`
      await the()
        .transaction()
        .execute(async trx => {
          await sql`set local session_replication_role = replica`.execute(trx)
          await trx
            .insertInto('chat_messages')
            .values({
              id,
              conversation_id: world.ids.conversation,
              seq: made,
              epoch: 1,
              sender_user_id: observer.userId,
              sender_identity_id: 'idn_test',
              kind: 'post',
              target_ids: null,
              nonce: Buffer.alloc(1),
              ciphertext: Buffer.alloc(1),
              signature: Buffer.alloc(1),
              cleared_at: null
            })
            .execute()
          for (let file = 0; file < files; file++) {
            const attachment = `${id}-file-${file}`
            await trx
              .insertInto('chat_attachments')
              .values({
                id: attachment,
                conversation_id: world.ids.conversation,
                uploader_user_id: observer.userId,
                size: 1,
                object_key: attachment,
                digest: Buffer.alloc(32),
                completed_at: new Date()
              })
              .execute()
            await trx
              .insertInto('chat_message_attachments')
              .values({ message_id: id, attachment_id: attachment })
              .execute()
          }
        })
      return id
    }
    const two = await post(2)
    const one = await post(1)
    const dated = await runMessagingDated({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(dated.ids.moved.split(',')).includes(two)
    expect(dated.ids.moved.split(',')).not.includes(one)
    const times = await the()
      .selectFrom('chat_messages')
      .select(['id', 'created_at'])
      .where('id', 'in', [one, two])
      .execute()
    const at = (id: string): number =>
      new Date(times.find(row => row.id === id)!.created_at).getTime()
    const days = (at(one) - at(two)) / (24 * 60 * 60 * 1000)
    expect(days).greaterThan(DATED_DAYS - 0.01)
  })

  it("conversation world lets the holder name the viewer and the switcher, and the viewer name the holder, and keeps the other chats' members", async function () {
    const world = await runConversation({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    const id = (role: string): string => world.accounts[role].userId
    const members = async (team: string): Promise<string[]> =>
      (
        await the()
          .selectFrom('chat_members')
          .innerJoin(
            'chat_conversations',
            'chat_conversations.id',
            'chat_members.conversation_id'
          )
          .select('chat_members.user_id')
          .where('chat_conversations.kind', '=', 'teamMembers')
          .where('chat_conversations.scope_id', '=', team)
          .where('chat_members.left_at', 'is', null)
          .execute()
      )
        .map(row => row.user_id)
        .sort()
    const roles = (...names: string[]): string[] => names.map(id).sort()
    // Before the Bitterns, both refused with 403 notCandidate.
    const viewerDm = await createDm(the(), id('viewer'), [
      id('holder'),
      id('peer')
    ])
    expect(viewerDm.created).equals(true)
    const holderDm = await createDm(the(), id('holder'), [
      id('viewer'),
      id('switcher')
    ])
    expect(holderDm.created).equals(true)
    expect(await members(world.ids.bitterns)).deep.equals(
      roles('holder', 'viewer', 'switcher')
    )
    expect(await members(world.ids.herons)).deep.equals(
      roles('peer', 'viewer', 'jordanAvery', 'jordanAbbott', 'switcher')
    )
    expect(await members(world.ids.quails)).deep.equals(roles('peer', 'viewer'))
    expect(await members(world.ids.cranes)).deep.equals(roles('peer', 'viewer'))
    expect(await members(world.ids.larks)).deep.equals(
      roles('holder', 'locked')
    )
    expect(await members(world.ids.dippers)).deep.equals(
      roles('holder', 'former')
    )
  })

  it('conversation gives the avatar viewer a DM with a pictured, a broken and an unpictured teammate', async function () {
    const kept: string[] = []
    const keepPicture = async (key: string): Promise<void> => {
      kept.push(key)
    }
    const world = await runConversation(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      { keepPicture }
    )
    expect(world.ids.pictures).equals('stored')
    const { avatarViewer, avatarPhoto, avatarBroken, avatarNone } =
      world.accounts
    const paths = new Map(
      (
        await the()
          .selectFrom('users')
          .select(['id', 'avatar_path'])
          .where(
            'id',
            'in',
            [avatarPhoto, avatarBroken, avatarNone].map(
              account => account.userId
            ) as never
          )
          .execute()
      ).map(row => [row.id, row.avatar_path])
    )
    const photo = paths.get(avatarPhoto.userId)!
    const broken = paths.get(avatarBroken.userId)!
    expect(photo).match(/^images\/user\/[0-9a-f]{32}$/)
    expect(broken).match(/^images\/user\/[0-9a-f]{32}$/)
    expect(paths.get(avatarNone.userId)).equals(null)
    // The photo is in the Space at both sizes; the broken picture is not.
    expect(kept).deep.equals([`${photo}-96.png`, `${photo}-192.png`])
    for (const account of [avatarPhoto, avatarBroken, avatarNone]) {
      const role = account.role
      const members = await the()
        .selectFrom('chat_members')
        .select('user_id')
        .where('conversation_id', '=', world.ids[role])
        .orderBy('user_id')
        .execute()
      expect(members.map(row => row.user_id).sort(), role).deep.equals(
        [avatarViewer.userId, account.userId].sort()
      )
    }
    // The main viewer's list is not the probe's.
    const viewerChats = await the()
      .selectFrom('chat_members')
      .select('conversation_id')
      .where('user_id', '=', world.accounts.viewer.userId as never)
      .execute()
    expect(
      viewerChats.some(row =>
        [world.ids.avatarPhoto, world.ids.jays].includes(row.conversation_id)
      )
    ).equals(false)

    const bare = await runConversation(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      { keepPicture: null }
    )
    expect(bare.ids.pictures).equals('none')
    const none = await the()
      .selectFrom('users')
      .select('avatar_path')
      .where('id', '=', bare.accounts.avatarPhoto.userId as never)
      .executeTakeFirstOrThrow()
    expect(none.avatar_path).equals(null)
    expect('picturesFailure' in bare.ids).equals(false)

    // A Space that refuses the put: no pictures, and the manifest says why.
    const refused = await runConversation(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      {
        keepPicture: async () => {
          throw new Error('the Space answered 403 AccessDenied')
        }
      }
    )
    expect(refused.ids.pictures).equals('none')
    expect(refused.ids.picturesFailure).equals(
      'the Space answered 403 AccessDenied'
    )
  })

  it('identity-full-width gives a full-width viewer with no scoring id and a migrated peer one group', async function () {
    const world = await runIdentityFullWidth({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(world.world).equals('identity-full-width')
    expect(world.identity).deep.equals({
      fullWidthActors: ['fullWidth'],
      legacyActors: ['legacyPeer'],
      i2Target: 'new-empty'
    })
    const { fullWidth, legacyPeer } = world.accounts
    const gumbos = await the()
      .selectFrom('gumbo_ids')
      .select(['user_id', 'gumbo_id'])
      .where('user_id', 'in', [fullWidth.userId, legacyPeer.userId] as never)
      .execute()
    // The viewer is minted at or above 2^53, and no scoring id is its.
    expect(gumboOfUserId(fullWidth.userId)).equals(null)
    expect(gumbos.map(row => row.user_id)).deep.equals([legacyPeer.userId])
    // The peer's id is its scoring id's.
    expect(legacyPeer.userId).equals(userIdOfGumbo(Number(gumbos[0].gumbo_id)))
    const members = await the()
      .selectFrom('chat_members')
      .select('user_id')
      .where('conversation_id', '=', world.ids.group)
      .execute()
    expect(members.map(row => row.user_id).sort()).deep.equals(
      [fullWidth.userId, legacyPeer.userId].sort()
    )
    for (const account of [fullWidth, legacyPeer]) {
      const user = await the()
        .selectFrom('users')
        .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
        .select(['users.is_adult', 'users.login_enabled', 'user_emails.email'])
        .where('users.id', '=', account.userId as never)
        .executeTakeFirstOrThrow()
      expect(user.is_adult, account.role).equals(true)
      expect(user.login_enabled, account.role).equals(true)
      expect(user.email, account.role).equals(account.email)
    }
  })

  it('scoring-field keeps a valid and a broken pair of logos, and gives the teams neither', async function () {
    const kept: string[] = []
    const world = await runScoringField(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      {
        keepPicture: async key => {
          kept.push(key)
        }
      }
    )
    const { ids } = world
    expect(ids.pictures).equals('stored')
    const names = [
      'logoValidAway',
      'logoValidHome',
      'logoBrokenAway',
      'logoBrokenHome'
    ]
    for (const name of names)
      expect(ids[name], name).match(/^images\/team\/[0-9a-f]{32}$/)
    expect(new Set(names.map(name => ids[name])).size).equals(4)
    expect(kept).deep.equals([
      `${ids.logoValidAway}-96.png`,
      `${ids.logoValidAway}-192.png`,
      `${ids.logoValidHome}-96.png`,
      `${ids.logoValidHome}-192.png`
    ])
    const teams = await the()
      .selectFrom('teams')
      .select('logo_path')
      .where('id', 'in', [ids.awayTeam, ids.homeTeam] as never)
      .execute()
    expect(teams.map(team => team.logo_path)).deep.equals([null, null])

    const bare = await runScoringField(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      { keepPicture: null }
    )
    expect(bare.ids.pictures).equals('none')
    expect(names.filter(name => name in bare.ids)).deep.equals([])
    expect('picturesFailure' in bare.ids).equals(false)

    // A Space that refuses the put: no logos, and the manifest says why.
    const refused = await runScoringField(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      {
        keepPicture: async () => {
          throw new Error('the Space answered 507 full')
        }
      }
    )
    expect(refused.ids.pictures).equals('none')
    expect(refused.ids.picturesFailure).equals('the Space answered 507 full')
  })

  it('creates accounts with no role by default and distinct passwords', async function () {
    const context = { db: the(), mailbox: MAILBOX, nonce: makeNonce() }
    const person = { first: 'Pat', last: 'Neshek' }
    const one = await createAccount(context, 'w', 'one', person)
    const two = await createAccount(context, 'w', 'two', person)
    expect(one.password).not.equals(two.password)
    expect(one.email).not.equals(two.email)
    expect(one.displayName).equals('Pat Neshek')
  })

  it('prints the manifest on stdout, and only why it failed on stderr', async function () {
    const saved = serverConfig.testSettings
    const savedUrl = serverConfig.databaseUrl
    const printed: string[] = []
    const failed: string[] = []
    const out = {
      log: (line: string) => printed.push(line),
      error: (line: string) => failed.push(line)
    }
    try {
      serverConfig.testSettings = true
      serverConfig.databaseUrl = scratchUrl
      const argv = ['team-with-roster', '--json', '--mailbox', MAILBOX]
      expect(await runCli(argv, out)).equals(0)
      expect(JSON.parse(printed[0]).world).equals('team-with-roster')
      expect(failed).deep.equals([])
      expect(await runCli(['nowhere', '--mailbox', MAILBOX], out)).equals(1)
      expect(failed[0]).includes('No fixture world')
      expect(printed.length).equals(1)
    } finally {
      serverConfig.testSettings = saved
      serverConfig.databaseUrl = savedUrl
    }
  })

  it('keeps the stats builder off stdout while plays-game drains its games', async function () {
    const saved = serverConfig.testSettings
    const savedUrl = serverConfig.databaseUrl
    const { log, error } = console
    const stdout: unknown[][] = []
    const stderr: unknown[][] = []
    const printed: string[] = []
    const out = {
      log: (line: string) => printed.push(line),
      error: (line: string) => printed.push(`error: ${line}`)
    }
    try {
      serverConfig.testSettings = true
      serverConfig.databaseUrl = scratchUrl
      console.log = (...args: unknown[]) => stdout.push(args)
      console.error = (...args: unknown[]) => stderr.push(args)
      const argv = ['plays-game', '--json', '--mailbox', MAILBOX]
      expect(await runCli(argv, out)).equals(0)
    } finally {
      console.log = log
      console.error = error
      serverConfig.testSettings = saved
      serverConfig.databaseUrl = savedUrl
    }
    expect(stdout).deep.equals([])
    expect(
      stderr.some(args => String(args[0]).startsWith('stats builder:'))
    ).equals(true)
    expect(printed.length).equals(1)
    expect(JSON.parse(printed[0]).world).equals('plays-game')
    expect(console.log).equals(log)
  })

  it('runs through the script guard against the configured database', async function () {
    const saved = serverConfig.testSettings
    const savedUrl = serverConfig.databaseUrl
    serverConfig.testSettings = false
    try {
      expect(
        await rejection(
          async () => await runFixture({ world: 'baseline', mailbox: MAILBOX })
        )
      ).includes('testSettings')
      serverConfig.testSettings = true
      serverConfig.databaseUrl = scratchUrl
      const baseline = await runFixture({ world: 'baseline', mailbox: MAILBOX })
      expect(baseline.world).equals('baseline')
      const world = await runFixture({
        world: 'team-with-roster',
        mailbox: MAILBOX
      })
      expect(world.accounts.coach.role).equals('coach')
      // Every world, not only the baseline, refuses another mailbox's database.
      expect(
        await rejection(
          async () =>
            await runFixture({
              world: 'streaming',
              mailbox: 'otherbox@example.test'
            })
        )
      ).includes('fixtures refuse this database')
    } finally {
      serverConfig.testSettings = saved
      serverConfig.databaseUrl = savedUrl
    }
  })
})

/** Every `.ts` under a directory, tests aside. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : []
  })
}

describe('settings a node holds outside migrations', function () {
  it('names every key the server reads, or says why it needs no row', function () {
    const keys = new Set<string>()
    for (const file of sources('src/server')) {
      if (file.includes('/dev/fixtures/')) continue
      const text = readFileSync(file, 'utf8')
      if (!text.includes('system_settings')) continue
      for (const match of text.matchAll(
        /\.where\('key', '(?:=|like)', '([^']+)'\)/g
      )) {
        keys.add(match[1].replace(/%$/, ''))
      }
      for (const match of text.matchAll(
        /(?:Key|KEY)\s*=\s*'([a-zA-Z]+\.[a-zA-Z.]+)'/g
      )) {
        keys.add(match[1])
      }
    }
    expect(keys.size).greaterThan(0)
    const known = (key: string): boolean =>
      NODE_SETTINGS[key] != null ||
      Object.keys(UNSET_SETTINGS).some(prefix => key.startsWith(prefix))
    expect([...keys].filter(key => !known(key))).deep.equals([])
    // And every setting a fixture writes is one the server reads.
    expect(
      Object.keys(NODE_SETTINGS).filter(key => !keys.has(key))
    ).deep.equals([])
    expect(keys.has('creation.hierarchyReady')).equals(true)
  })
})
