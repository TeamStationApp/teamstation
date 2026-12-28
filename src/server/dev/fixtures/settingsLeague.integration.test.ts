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
import { type FixtureManifest, makeNonce } from './accounts'
import { runFixture } from './cli'
import {
  AHEAD,
  BEHIND,
  mudcatsGames,
  runSettingsLeague,
  TEAM_NAME
} from './settingsLeague'

const MAILBOX = 'testmailbox@example.test'
const WORLD = 'settings-league'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_settings_league_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)

describe('settings-league world', function () {
  this.timeout(120_000)
  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  let world: FixtureManifest
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const nameOf = async (
    table: 'teams' | 'leagues' | 'divisions',
    id: string
  ): Promise<string> =>
    (
      await the()
        .selectFrom(table)
        .select('name')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).name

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
    // A copy of the migrated template, as the repo's other database tests make
    // theirs: the gate runs many integration files at once on one cluster.
    await createMigratedDatabase(adminPool, scratchName, migrations)
    db = makeDatabase(scratchUrl)
    world = await runSettingsLeague({
      db,
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
  })

  after(async function () {
    await db?.destroy()
    if (adminPool != null) {
      await dropScratchDatabase(adminPool, scratchName)
      await adminPool.end()
    }
  })

  it('makes its six people, each signing in with a password at a confirmed address, the admin a node administrator', async function () {
    expect(world.world).equals(WORLD)
    expect(Object.keys(world.accounts).sort()).deep.equals(
      ['admin', 'coach', 'member', 'player', 'slugger', 'visitor'].sort()
    )
    expect(world.accounts.admin.displayName).equals('Babe Ruth')
    expect(world.accounts.player.displayName).equals('Ichiro Suzuki')
    expect(world.accounts.member.displayName).equals('Tim Raines')
    for (const account of Object.values(world.accounts)) {
      const user = await the()
        .selectFrom('users')
        .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
        .select([
          'users.password_hash',
          'users.is_admin',
          'user_emails.email',
          'user_emails.verified_at'
        ])
        .where('users.id', '=', account.userId)
        .executeTakeFirstOrThrow()
      expect(user.email).equals(account.email)
      expect(user.verified_at, `${account.role} confirmed`).not.equals(null)
      expect(user.email).matches(/^testmailbox\+settings-league-/)
      expect(user.is_admin, account.role).equals(account.role === 'admin')
      const record = readPasswordRecord(user.password_hash)
      expect(record, account.role).not.equals(null)
      const client = await nativeArgon(
        passwordBytes(account.password),
        record!.client
      )
      expect(await passwordMatches(client, user.password_hash)).equals(true)
      const wrong = await nativeArgon(passwordBytes('not it'), record!.client)
      expect(await passwordMatches(wrong, user.password_hash)).equals(false)
    }
  })

  it('holds the settings league: its groups, names, parents and administrators', async function () {
    const { ids, nonce } = world
    expect(await nameOf('leagues', ids.leagueA)).equals(`Willow Woods ${nonce}`)
    expect(await nameOf('leagues', ids.leagueB)).equals(
      `Demo League B ${nonce}`
    )
    expect(await nameOf('divisions', ids.divisionA)).equals(
      `Winter Weekends ${nonce}`
    )
    expect(await nameOf('divisions', ids.playoffs)).equals(
      `Spring Playoffs ${nonce}`
    )
    expect(await nameOf('teams', ids.teamA)).equals(`Winter Wolves ${nonce}`)
    expect(await nameOf('teams', ids.teamB)).equals(`Orchard Owls ${nonce}`)
    expect(await nameOf('teams', ids.standaloneTeam)).equals(
      `Demo Visitors ${nonce}`
    )
    const team = await the()
      .selectFrom('teams')
      .select(['league_id', 'locality', 'kind'])
      .where('id', '=', ids.teamA)
      .executeTakeFirstOrThrow()
    expect(team.league_id).equals(ids.leagueA)
    expect(team.kind).equals('full')
    expect(team.locality).deep.include({ city: 'Demo City', timezone: 'UTC' })
    expect(
      await the()
        .selectFrom('division_team_parents')
        .select('division_id')
        .where('team_id', '=', ids.teamA)
        .execute()
    ).deep.equals([{ division_id: ids.divisionA }])
    const playing = await the()
      .selectFrom('division_teams')
      .select(['division_id', 'active'])
      .where('team_id', '=', ids.teamA)
      .orderBy('division_id')
      .execute()
    expect(playing.map(row => row.division_id).sort()).deep.equals(
      [ids.divisionA, ids.playoffs].sort()
    )
    expect(playing.every(row => row.active)).equals(true)
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['user_id', 'scope_id'])
      .where('role', '=', 'admin')
      .where('scope_id', 'in', [
        ids.leagueA,
        ids.divisionA,
        ids.playoffs,
        ids.teamA,
        ids.leagueB,
        ids.teamB,
        ids.standaloneTeam
      ])
      .execute()
    const adminOf = (scope: string): string | undefined =>
      roles.find(row => row.scope_id === scope)?.user_id
    for (const scope of [ids.leagueA, ids.divisionA, ids.playoffs, ids.teamA])
      expect(adminOf(scope)).equals(world.accounts.admin.userId)
    for (const scope of [ids.leagueB, ids.teamB])
      expect(adminOf(scope)).equals(world.accounts.visitor.userId)
    expect(adminOf(ids.standaloneTeam)).equals(world.accounts.coach.userId)
    const roster = await the()
      .selectFrom('memberships')
      .select(['user_id', 'is_player'])
      .where('team_id', '=', ids.teamA)
      .execute()
    expect(roster).deep.equals([
      { user_id: world.accounts.player.userId, is_player: true }
    ])
  })

  it('holds the evening of 10 April 2027: three games, a practice and a meeting', async function () {
    const { ids } = world
    const games = await the()
      .selectFrom('games')
      .select(['id', 'status', 'home_score', 'away_score', 'venue'])
      .where('home_team_id', '=', ids.teamA)
      .where('away_team_id', '=', ids.teamB)
      .where('division_id', '=', ids.divisionA)
      .execute()
    const status = (id: string): string | undefined =>
      games.find(game => game.id === id)?.status
    expect(games).lengthOf(3)
    expect(status(ids.gameScheduled)).equals('scheduled')
    expect(status(ids.gameLive)).equals('inProgress')
    expect(status(ids.gameFinal)).equals('final')
    expect(games.every(game => game.venue === 'Demo Field')).equals(true)
    const events = await the()
      .selectFrom('team_events')
      .select(['id', 'event_type', 'title', 'start_at'])
      .where('team_id', 'in', [ids.teamA, ids.owls])
      .orderBy('title')
      .execute()
    expect(events.map(row => [row.id, row.event_type, row.title])).deep.equals(
      [
        [ids.practice, 'practice', 'Practice'],
        [ids.owlsPractice, 'practice', 'Practice'],
        [ids.meeting, 'other', 'Team meeting'],
        [ids.owlsMeeting, 'other', 'Team meeting']
      ].sort((a, b) => a[2].localeCompare(b[2]))
    )
    expect(new Date(events[0].start_at).toISOString()).equals(
      '2027-04-10T19:00:00.000Z'
    )
  })

  it('holds the Mudcats division either side of the seed, the slugger’s line, and the Owls’ final', async function () {
    const { ids, nonce } = world
    expect(await nameOf('teams', ids.mudcats)).equals(`${TEAM_NAME} ${nonce}`)
    const games = await the()
      .selectFrom('games')
      .select(['status', 'start_at'])
      .where(eb =>
        eb.or([
          eb('home_team_id', '=', ids.mudcats),
          eb('away_team_id', '=', ids.mudcats)
        ])
      )
      .orderBy('start_at')
      .execute()
    expect(games).lengthOf(BEHIND.length + AHEAD.length)
    expect(games.filter(game => game.status === 'final')).lengthOf(
      BEHIND.length
    )
    expect(new Date(games[BEHIND.length].start_at).getTime()).greaterThan(
      Date.now()
    )
    const mine = await the()
      .selectFrom('memberships')
      .select(['user_id', 'is_player'])
      .where('team_id', '=', ids.mudcats)
      .execute()
    expect(mine).lengthOf(15)
    expect(
      mine.find(row => row.user_id === world.accounts.admin.userId)?.is_player
    ).equals(false)
    const line = await the()
      .selectFrom('game_player_stats')
      .innerJoin(
        'gumbo_ids',
        'gumbo_ids.gumbo_id',
        'game_player_stats.gumbo_id'
      )
      .select(['game_player_stats.game_id', 'game_player_stats.h'])
      .where('gumbo_ids.user_id', '=', world.accounts.slugger.userId)
      .execute()
    expect(line).deep.equals([{ game_id: ids.mudcatsFinal, h: 2 }])
    const owls = await the()
      .selectFrom('memberships')
      .select('user_id')
      .where('team_id', '=', ids.owls)
      .where('is_player', '=', true)
      .execute()
    expect(owls).lengthOf(28)
    const watch = await the()
      .selectFrom('games')
      .select(['status', 'home_team_id', 'away_team_id', 'home_score'])
      .where('id', '=', ids.watchGame)
      .executeTakeFirstOrThrow()
    expect(watch).deep.equals({
      status: 'final',
      home_team_id: ids.owls,
      away_team_id: ids.eagles,
      home_score: 4
    })
  })

  it('lays the Mudcats’ games out a week apart, home and away in turn', function () {
    const now = Date.parse('2027-04-10T17:00:00Z')
    const games = mudcatsGames(now)
    expect(games.map(game => game.opponent)).deep.equals([...BEHIND, ...AHEAD])
    expect(games[0].home).equals(true)
    expect(games[7]).deep.include({ opponent: 'Owls', home: false })
    expect(games[7].startAt.getTime()).equals(now - 7 * 86_400_000)
    expect(games[8]).deep.include({
      opponent: 'Falcons',
      home: true,
      venue: 'Riverside Park',
      status: 'scheduled',
      homeScore: null
    })
    expect(games[1].venue).equals('Bisons Field')
  })

  it('seeds again under another nonce without a clash', async function () {
    const again = await runSettingsLeague({
      db: the(),
      mailbox: MAILBOX,
      nonce: makeNonce()
    })
    expect(again.nonce).not.equals(world.nonce)
    for (const key of Object.keys(world.ids))
      expect(again.ids[key], key).not.equals(world.ids[key])
    for (const role of Object.keys(world.accounts))
      expect(again.accounts[role].email).not.equals(world.accounts[role].email)
    expect(await nameOf('teams', again.ids.teamA)).equals(
      `Winter Wolves ${again.nonce}`
    )
  })

  it('refuses through the script guard unless testSettings is true', async function () {
    const saved = serverConfig.testSettings
    serverConfig.testSettings = false
    try {
      let message = ''
      try {
        await runFixture({ world: WORLD, mailbox: MAILBOX })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).includes('testSettings')
    } finally {
      serverConfig.testSettings = saved
    }
  })
})
