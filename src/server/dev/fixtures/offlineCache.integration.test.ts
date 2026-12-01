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
import { type FixtureManifest, makeNonce } from './accounts'
import { refuseRealAddresses } from './baseline'
import {
  hevcProgrammeArgs,
  OFFLINE_CANDIDATE,
  OFFLINE_NAMES,
  OFFLINE_VIDEO_SECONDS,
  type OfflineVideo,
  putVideoInSpace,
  runOfflineCache
} from './offlineCache'

const MAILBOX = 'testmailbox@example.test'
const adminUrl = testDatabaseUrl
const scratchName = `teamstation_offline_cache_${Date.now()}`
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

describe('the offline-cache world', function () {
  this.timeout(120000)

  let adminPool: Pool | undefined
  let db: Kysely<Database> | undefined
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }
  const put: OfflineVideo[] = []
  const seed = async (): Promise<FixtureManifest> =>
    await runOfflineCache(
      { db: the(), mailbox: MAILBOX, nonce: makeNonce() },
      async video => {
        put.push(video)
      }
    )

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

  it('makes the scorer, who signs in by password, and the named groups', async function () {
    const world = await seed()
    expect(world.world).equals('offline-cache')
    const scorer = world.accounts.scorer
    expect(Object.keys(world.accounts)).deep.equals(['scorer'])
    expect(scorer.displayName).equals('Bruce Bochy')
    expect(scorer.email).matches(/^testmailbox\+offline-cache-scorer-/)
    const row = await the()
      .selectFrom('users')
      .select(['password_hash', 'onboarding_step'])
      .where('id', '=', scorer.userId as never)
      .executeTakeFirstOrThrow()
    expect(readPasswordRecord(row.password_hash)).not.equals(null)
    expect(row.onboarding_step).equals('complete')

    const { ids } = world
    const teams = await the()
      .selectFrom('teams')
      .select(['id', 'name', 'league_id'])
      .where('league_id', '=', ids.league)
      .orderBy('name')
      .execute()
    expect(teams.map(team => team.name)).deep.equals(
      [
        OFFLINE_NAMES.candidates,
        OFFLINE_NAMES.opened,
        OFFLINE_NAMES.unopened,
        OFFLINE_NAMES.opponent
      ].sort()
    )
    const league = await the()
      .selectFrom('leagues')
      .select('name')
      .where('id', '=', ids.league)
      .executeTakeFirstOrThrow()
    expect(league.name).equals(OFFLINE_NAMES.league)
    const season = await the()
      .selectFrom('seasons')
      .select(['name', 'league_id'])
      .where('id', '=', ids.season)
      .executeTakeFirstOrThrow()
    expect(season).deep.equals({
      name: OFFLINE_NAMES.season,
      league_id: ids.league
    })
    const inSeason = await the()
      .selectFrom('season_teams')
      .select('team_id')
      .where('season_id', '=', ids.season)
      .execute()
    expect(inSeason).length(4)
  })

  it('puts the two teams, the league and the season on the scorer’s Home, with their roles', async function () {
    const { accounts, ids } = await seed()
    const user = accounts.scorer.userId as never
    const memberships = await the()
      .selectFrom('memberships')
      .select(['team_id', 'is_player'])
      .where('user_id', '=', user)
      .execute()
    expect(memberships.map(row => row.team_id).sort()).deep.equals(
      [ids.openedTeam, ids.unopenedTeam].sort()
    )
    const roles = await the()
      .selectFrom('scope_roles')
      .select(['scope_id', 'role'])
      .where('user_id', '=', user)
      .execute()
    expect(roles.map(row => row.role).sort()).deep.equals([
      'admin',
      'coach',
      'scorekeeper'
    ])
    expect(new Set(roles.map(row => row.scope_id))).deep.equals(
      new Set([ids.openedTeam])
    )
    const league = await the()
      .selectFrom('league_members')
      .select('league_id')
      .where('user_id', '=', user)
      .execute()
    expect(league).deep.equals([{ league_id: ids.league }])
    const season = await the()
      .selectFrom('season_members')
      .select('season_id')
      .where('user_id', '=', user)
      .execute()
    expect(season).deep.equals([{ season_id: ids.season }])
    const rosters = await the()
      .selectFrom('memberships')
      .select(['team_id'])
      .where('is_player', '=', true)
      .where('team_id', 'in', [ids.openedTeam, ids.opponentTeam])
      .execute()
    expect(rosters.filter(row => row.team_id === ids.openedTeam)).length(9)
    expect(rosters.filter(row => row.team_id === ids.opponentTeam)).length(9)
  })

  it('has a past game with its HEVC video and an upcoming game, the opened team at home', async function () {
    put.length = 0
    const { ids } = await seed()
    const games = await the()
      .selectFrom('games')
      .select(['id', 'status', 'home_team_id', 'away_team_id', 'start_at'])
      .where('id', 'in', [ids.pastGame, ids.upcomingGame])
      .execute()
    const past = games.find(game => game.id === ids.pastGame)
    const upcoming = games.find(game => game.id === ids.upcomingGame)
    expect(past?.status).equals('final')
    expect(upcoming?.status).equals('scheduled')
    for (const game of games) {
      expect(game.home_team_id).equals(ids.openedTeam)
      expect(game.away_team_id).equals(ids.opponentTeam)
    }
    expect(new Date(past!.start_at).getTime()).lessThan(Date.now())
    expect(new Date(upcoming!.start_at).getTime()).greaterThan(Date.now())
    // The bytes were put before the row was written.
    expect(put).deep.equals([
      { videoId: ids.video, seconds: OFFLINE_VIDEO_SECONDS }
    ])
    const video = await the()
      .selectFrom('videos')
      .select(['game_id', 'codecs', 'status', 'storage', 'width', 'height'])
      .where('id', '=', ids.video)
      .executeTakeFirstOrThrow()
    expect(video).deep.equals({
      game_id: ids.pastGame,
      codecs: 'hvc1',
      status: 'ready',
      storage: 'spaces',
      width: 1280,
      height: 720
    })
  })

  it('puts the Add Existing candidate on the fourth team only', async function () {
    const { ids } = await seed()
    const user = await the()
      .selectFrom('users')
      .select(['first_name', 'last_name'])
      .where('id', '=', ids.candidate as never)
      .executeTakeFirstOrThrow()
    expect(user).deep.equals({
      first_name: OFFLINE_CANDIDATE.first,
      last_name: OFFLINE_CANDIDATE.last
    })
    const on = await the()
      .selectFrom('memberships')
      .select(['team_id', 'is_player'])
      .where('user_id', '=', ids.candidate as never)
      .execute()
    expect(on).deep.equals([{ team_id: ids.candidatesTeam, is_player: true }])
  })

  it('adds a disjoint copy on a second run', async function () {
    const first = await seed()
    const second = await seed()
    expect(second.nonce).not.equals(first.nonce)
    expect(second.accounts.scorer.email).not.equals(first.accounts.scorer.email)
    for (const key of Object.keys(first.ids)) {
      expect(second.ids[key], key).not.equals(first.ids[key])
    }
    const games = await the()
      .selectFrom('games')
      .select('id')
      .where('id', 'in', [first.ids.upcomingGame, second.ids.upcomingGame])
      .execute()
    expect(games).length(2)
  })

  it('refuses a database holding an address that is not the mailbox’s', async function () {
    const world = await seed()
    expect(await refuseRealAddresses(the(), MAILBOX)).includes(
      world.accounts.scorer.email
    )
    await addEmail(
      the(),
      world.accounts.scorer.userId,
      'someone@elsewhere.test',
      { isPrimary: false, source: 'manual' }
    )
    expect(
      await rejection(async () => {
        await refuseRealAddresses(the(), MAILBOX)
      })
    ).includes('not test addresses')
  })

  it('encodes an HEVC programme and refuses a server with no Space', async function () {
    expect(hevcProgrammeArgs(6, 'out.mp4')).includes('libx265')
    const space: Parameters<typeof putVideoInSpace>[0]['space'] = {
      endpoint: '',
      region: '',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: ''
    }
    const message = await rejection(async () => {
      await putVideoInSpace({ ffmpegPath: 'ffmpeg', space })({
        videoId: 'vid_offline',
        seconds: 2
      })
    })
    expect(message).includes('No Space is configured')
  })
})
