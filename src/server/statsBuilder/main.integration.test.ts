import { connect, createServer, type Socket } from 'node:net'

import { expect } from 'chai'
import { EventEmitter } from 'events'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { migrations } from '../../migrate/migrations'
import { migrateUp } from '../../migrate/runner'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { listenToGames } from '../../test/gameNotices'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { until } from '../../test/scoreboardKit'
import { FEED_APPLICATION_NAME, PostgresFeed } from '../changeFeed/postgresFeed'
import type { Database } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { replaceGameEvents } from '../events/eventWrite'
import { type AfterReadHook, BUILD_GAP_MS, drain } from './builder'
import { runMain, runStatsBuilder } from './main'
import { requestGameStats, wakeGameStats } from './request'

const adminUrl = testDatabaseUrl
const scratchName = `teamstation_stats_main_${Date.now()}`
const scratchUrl = adminUrl.replace(/\/[^/]*$/, `/${scratchName}`)
/**
 * The scratch database through a stand-in on `port`, as the test database's own
 * user: a URL with no user would sign in as whoever runs the tests.
 */
const throughPort = (port: number): string => {
  const url = new URL(scratchUrl)
  url.hostname = '127.0.0.1'
  url.port = String(port)
  url.searchParams.set('sslmode', 'disable')
  return url.toString()
}

describe('statsBuilder main', function () {
  this.timeout(60000)

  let admin: Pool
  let pool: Pool
  let db: Kysely<Database>
  const home = makeId('team')
  const away = makeId('team')
  const held = new Set<number>()
  function mint(): { userId: number; legacyId: string } {
    const made = mintUserId(id => held.has(id))
    held.add(made.userId)
    return made
  }
  const batter = mint()
  const pitcher = mint()
  const clockNow = new Date('2026-09-25T12:00:00.000Z')

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: adminUrl })
    await admin.query('select 1')
    await admin.query(`create database ${scratchName}`)
    pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
    const now = new Date()
    await db
      .insertInto('teams')
      .values([
        { id: home, name: 'Home', kind: 'full' },
        { id: away, name: 'Away', kind: 'full' }
      ])
      .execute()
    for (const user of [batter, pitcher]) {
      await insertFixtureUsers(db, {
        id: userIdOfGumbo(user.userId),
        legacyId: user.legacyId,
        display_name: 'P',
        created_at: now,
        updated_at: now
      })
    }
  })

  after(async function () {
    await db.destroy()
    await admin.query(`drop database if exists ${scratchName}`)
    await admin.end()
  })

  function play(): GumboPlay {
    return {
      about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
      result: { eventType: 'single', awayScore: 0, homeScore: 0 },
      count: { outs: 0 },
      matchup: {
        batter: { id: batter.userId },
        pitcher: { id: pitcher.userId }
      },
      runners: [
        {
          movement: { start: null, end: '1B', isOut: false },
          details: {
            eventType: 'single',
            runner: { id: batter.userId }
          }
        }
      ]
    }
  }

  /**
   * A final game in a division of its own, with a ground ball a radar read
   * at 55 mph, and the speed it was last counted by.
   */
  async function radarGame(): Promise<{
    gameId: string
    speed: (mph: number) => Promise<void>
    countedBy: () => Promise<number | null>
  }> {
    const divisionId = makeId('division')
    await db
      .insertInto('divisions')
      .values({
        id: divisionId,
        name: 'Demo Division',
        year: 2026,
        starts_on: '2026-03-01',
        ends_on: '2026-05-31'
      })
      .execute()
    const gameId = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        division_id: divisionId,
        start_at: new Date(),
        status: 'final'
      })
      .execute()
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [
        {
          gumbo: {
            ...play(),
            playEvents: [
              {
                index: 0,
                isPitch: true,
                details: { code: 'D' },
                hitData: { trajectory: 'ground_ball', launchSpeed: 55 }
              }
            ]
          },
          source: 'manual'
        }
      ]
    })
    return {
      gameId,
      speed: async mph => {
        await db
          .updateTable('divisions')
          .set({ hard_hit_mph: mph })
          .where('id', '=', divisionId)
          .execute()
      },
      countedBy: async () =>
        (
          await db
            .selectFrom('game_stats_state')
            .select('hard_hit_mph')
            .where('game_id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).hard_hit_mph
    }
  }

  it('looks for games counted by an old hard-hit speed at the start and when one changed, not on every drain', async function () {
    const originalLog = console.log
    console.log = () => undefined
    const game = await radarGame()
    const other = await radarGame()
    const start = async (
      afterRead?: AfterReadHook
    ): ReturnType<typeof runStatsBuilder> =>
      await runStatsBuilder({
        databaseUrl: scratchUrl,
        signals: new EventEmitter(),
        afterRead
      })
    const builtOf = async (gameId: string): Promise<number> =>
      Number(
        (
          await db
            .selectFrom('game_stats_state')
            .select('built_generation')
            .where('game_id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).built_generation
      )
    let onRead: AfterReadHook = async () => undefined
    let handle = await start()
    try {
      expect(await game.countedBy()).equals(50)
      await handle.stop('SIGTERM')
      // Changed while no builder ran: the next one finds it as it starts.
      await game.speed(60)
      handle = await start(async read => {
        await onRead(read)
      })
      expect(await game.countedBy()).equals(60)

      // Changed with no notice: a drain for another game does not look.
      await game.speed(65)
      const before = await builtOf(other.gameId)
      await requestGameStats(db, other.gameId)
      await until(
        'the other game',
        async () => (await builtOf(other.gameId)) > before,
        5000
      )
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(await game.countedBy()).equals(60)

      await wakeGameStats(db)
      await until(
        'the recount',
        async () => (await game.countedBy()) === 65,
        5000
      )

      // Changed, with its notice, once a build in hand has read the old one.
      onRead = async ({ gameId }) => {
        if (gameId !== game.gameId) return
        onRead = async () => undefined
        await game.speed(70)
        await wakeGameStats(db)
      }
      await requestGameStats(db, game.gameId)
      await until(
        'the second recount',
        async () => (await game.countedBy()) === 70,
        5000
      )
    } finally {
      await handle.stop('SIGTERM')
      console.log = originalLog
    }
  })

  it('drains on start, on notify, schedules retry_at, and stops cleanly', async function () {
    const gameId = makeId('game')
    // Final, so its rebuilds on this fixed clock do not wait out a live
    // game's gap.
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date(),
        status: 'final'
      })
      .execute()
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [{ gumbo: play(), source: 'manual' }]
    })

    const signals = new EventEmitter()
    const logs: string[] = []
    const originalLog = console.log
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
      originalLog(...args)
    }

    let handle: Awaited<ReturnType<typeof runStatsBuilder>> | undefined
    try {
      handle = await runStatsBuilder({
        databaseUrl: scratchUrl,
        clock: () => new Date(clockNow),
        signals
      })

      expect(
        (
          await db
            .selectFrom('game_stats_state')
            .select('status')
            .where('game_id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).status
      ).equals('built')

      await replaceGameEvents(db, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: [{ gumbo: play(), source: 'manual' }]
      })
      const deadline = Date.now() + 1000
      let status = 'pending'
      while (Date.now() < deadline) {
        status = (
          await db
            .selectFrom('game_stats_state')
            .select('status')
            .where('game_id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).status
        if (status === 'built') break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      expect(status).equals('built')

      const retryAt = new Date(clockNow.getTime() + 5_000)
      await sql`
        update game_stats_state
        set requested_generation = built_generation + 1,
            status = 'failed',
            attempts = 1,
            retry_at = ${retryAt}
        where game_id = ${gameId}
      `.execute(db)
      await sql`select pg_notify('game_stats', ${gameId})`.execute(db)
      await new Promise(resolve => setTimeout(resolve, 150))
      const delay = handle.lastTimerMs()
      expect(delay).equals(5_000)

      await handle.stop('SIGTERM')
      expect(
        logs.some(line => line.includes('stats builder: stopped on SIGTERM'))
      ).equals(true)
      handle = undefined

      // SIGINT, double-stop, and listen error with an injected signal bus.
      handle = await runStatsBuilder({
        databaseUrl: scratchUrl,
        clock: () => new Date(clockNow),
        signals
      })
      const firstStop = handle.stop('SIGINT')
      const secondStop = handle.stop('SIGKILL')
      await firstStop
      await secondStop
      expect(logs.some(line => line.includes('stopped on SIGINT'))).equals(true)
      handle = undefined

      handle = await runStatsBuilder({
        databaseUrl: scratchUrl,
        clock: () => new Date(clockNow),
        signals,
        setTimeout: ((fn: () => void) => {
          // Fire immediately to exercise the timer callback path.
          fn()
          return 0 as unknown as NodeJS.Timeout
        }) as typeof setTimeout
      })
      await requestGameStats(db, gameId)
      await new Promise(resolve => setTimeout(resolve, 50))
      signals.emit('SIGINT')
      await new Promise(resolve => setTimeout(resolve, 100))
      await handle.stop('SIGTERM')
      handle = undefined

      // pokedDuringDrain: hold the first build, poke again mid-drain, release.
      let releaseHold: (() => void) | undefined
      const hold = new Promise<void>(resolve => {
        releaseHold = resolve
      })
      let afterReadCalls = 0
      handle = await runStatsBuilder({
        databaseUrl: scratchUrl,
        clock: () => new Date(clockNow),
        signals,
        afterRead: async () => {
          afterReadCalls++
          if (afterReadCalls === 1) await hold
        }
      })
      await requestGameStats(db, gameId)
      await until('the first read', () => afterReadCalls >= 1, 2000)
      expect(afterReadCalls).equals(1)
      await requestGameStats(db, gameId)
      await new Promise(resolve => setTimeout(resolve, 50))
      releaseHold!()
      await until('the poked read', () => afterReadCalls >= 2, 2000)
      // Stopping waits out the game in hand, so its build has committed.
      await handle.stop('SIGTERM')
      handle = undefined
      expect(
        (
          await db
            .selectFrom('game_stats_state')
            .select('status')
            .where('game_id', '=', gameId)
            .executeTakeFirstOrThrow()
        ).status
      ).equals('built')

      // A drain error with an injected signal bus (no process.exit): the
      // failure is reported before the builder gives up.
      const reported: unknown[] = []
      let clockFails = false
      handle = await runStatsBuilder({
        databaseUrl: scratchUrl,
        clock: () => {
          if (clockFails) throw new Error('drain boom')
          return new Date(clockNow)
        },
        signals,
        report: async error => {
          reported.push(error)
        }
      })
      clockFails = true
      await requestGameStats(db, gameId)
      await until('the report', () => reported.length > 0, 2000)
      expect(process.exitCode).equals(1)
      expect(reported.map(error => (error as Error).message)).deep.equals([
        'drain boom'
      ])
      process.exitCode = 0
      handle = undefined
    } finally {
      console.log = originalLog
      if (handle != null) await handle.stop('SIGTERM')
    }
  })

  it("wakes at the end of a live game's gap and builds its last generation", async function () {
    const originalLog = console.log
    console.log = () => undefined
    const gameId = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date(),
        status: 'inProgress'
      })
      .execute()
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [{ gumbo: play(), source: 'manual' }]
    })
    const began = clockNow.getTime()
    let now = began
    const timers: Array<() => void> = []
    const handle = await runStatsBuilder({
      databaseUrl: scratchUrl,
      clock: () => new Date(now),
      signals: new EventEmitter(),
      setTimeout: ((fn: () => void) => {
        timers.push(fn)
        return 0 as unknown as NodeJS.Timeout
      }) as typeof setTimeout,
      clearTimeout: () => undefined
    })
    const stateOf = async (): Promise<{ status: string; built: number }> => {
      const row = await db
        .selectFrom('game_stats_state')
        .select(['status', 'built_generation'])
        .where('game_id', '=', gameId)
        .executeTakeFirstOrThrow()
      return { status: row.status, built: Number(row.built_generation) }
    }
    try {
      expect(await stateOf()).deep.equals({ status: 'built', built: 1 })
      now = began + 1000
      const armed = timers.length
      await requestGameStats(db, gameId)
      await requestGameStats(db, gameId)
      await until(
        'the gap timer',
        () => timers.length > armed && handle.lastTimerMs() === 2000,
        2000
      )
      expect(await stateOf()).deep.equals({ status: 'pending', built: 1 })

      now = began + 3000
      timers[timers.length - 1]()
      for (const deadline = Date.now() + 2000; Date.now() < deadline;) {
        if ((await stateOf()).status === 'built') break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(await stateOf()).deep.equals({ status: 'built', built: 3 })
    } finally {
      await handle.stop('SIGTERM')
      console.log = originalLog
    }
  })

  it("announces a play inside a live game's gap from its own timer, with nothing after the play", async function () {
    const gameId = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date(),
        status: 'inProgress'
      })
      .execute()
    const post = async (plays: GumboPlay[]): Promise<void> => {
      await replaceGameEvents(db, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: plays.map(gumbo => ({ gumbo, source: 'manual' as const }))
      })
    }
    const batted = async (): Promise<number | undefined> =>
      (
        await db
          .selectFrom('game_player_stats')
          .select('pa')
          .where('game_id', '=', gameId)
          .where('gumbo_id', '=', batter.userId)
          .executeTakeFirst()
      )?.pa
    const builtAt = async (): Promise<number> => {
      const { built_at: at } = await db
        .selectFrom('game_stats_state')
        .select('built_at')
        .where('game_id', '=', gameId)
        .executeTakeFirstOrThrow()
      return new Date(at!).getTime()
    }
    const notices = await listenToGames(scratchUrl)
    const builds = (): number =>
      notices.heard(gameId).filter(({ kind }) => kind === 'boxScore').length
    // The clock and the timers are the builder's own: nothing here wakes it.
    const handle = await runStatsBuilder({
      databaseUrl: scratchUrl,
      signals: new EventEmitter()
    })
    try {
      await post([play()])
      await until('the first build', () => builds() === 1)
      const first = await builtAt()
      const second = play()
      second.about.atBatIndex = 1
      await post([play(), second])
      expect(Date.now() - first).below(BUILD_GAP_MS)
      expect(await batted()).equals(1)

      await until('the second build', () => builds() === 2, 10_000)
      expect(await batted()).equals(2)
      expect((await builtAt()) - first).least(BUILD_GAP_MS)
    } finally {
      await handle.stop('SIGTERM')
      await notices.close()
    }
  })

  it('drains when the feed returns after a loss, and keeps running', async function () {
    const originalLog = console.log
    console.log = () => undefined
    const lines: string[] = []
    const reported: unknown[] = []
    const exitCode = process.exitCode
    const feed = new PostgresFeed({
      databaseUrl: scratchUrl,
      retryMs: 300,
      log: line => lines.push(line)
    })
    const radar = await radarGame()
    const handle = await runStatsBuilder({
      databaseUrl: scratchUrl,
      feed,
      signals: new EventEmitter(),
      report: async error => {
        reported.push(error)
      }
    })
    try {
      expect(handle.feed).equals(feed)
      const gameId = makeId('game')
      const statusOf = async (): Promise<string | undefined> =>
        (
          await db
            .selectFrom('game_stats_state')
            .select('status')
            .where('game_id', '=', gameId)
            .executeTakeFirst()
        )?.status
      await sql`
        select pg_terminate_backend(pid) from pg_stat_activity
        where datname = ${scratchName}
          and application_name = ${FEED_APPLICATION_NAME}`.execute(db)
      await until(
        'the loss',
        () => lines.some(line => line.includes('lost the feed')),
        2000
      )
      // Asked for while nobody hears: only the return can find it.
      await db
        .insertInto('games')
        .values({
          id: gameId,
          home_team_id: home,
          away_team_id: away,
          start_at: new Date()
        })
        .execute()
      await replaceGameEvents(db, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: [{ gumbo: play(), source: 'manual' }]
      })
      // And a division's speed changed, whose notice nobody heard either.
      expect(await radar.countedBy()).equals(50)
      await radar.speed(60)
      expect(await statusOf()).not.equals('built')
      for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
        if ((await statusOf()) === 'built') break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      expect(await statusOf()).equals('built')
      await until(
        'the recount',
        async () => (await radar.countedBy()) === 60,
        5000
      )
      expect(reported).deep.equals([])
      expect(process.exitCode).equals(exitCode)
    } finally {
      await handle.stop('SIGTERM')
      console.log = originalLog
    }
  })

  it('asks again when no connection comes in time, rather than exiting', async function () {
    const originalLog = console.log
    const originalError = console.error
    console.log = () => undefined
    const complaints: string[] = []
    console.error = (...args: unknown[]) => {
      complaints.push(args.map(String).join(' '))
    }
    const reported: unknown[] = []
    const exitCode = process.exitCode
    const delays: number[] = []
    // Takes every connection and answers none until the test lets it through.
    const target = new URL(adminUrl)
    let through = false
    const sockets: Socket[] = []
    const door = createServer(inbound => {
      inbound.on('error', () => undefined)
      sockets.push(inbound)
      if (!through) return
      const outbound = connect(Number(target.port), target.hostname)
      outbound.on('error', () => undefined)
      sockets.push(outbound)
      inbound.pipe(outbound)
      outbound.pipe(inbound)
    })
    await new Promise<void>(resolve => {
      door.listen(0, '127.0.0.1', resolve)
    })
    const address = door.address() as { port: number }
    const gameId = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date()
      })
      .execute()
    await replaceGameEvents(db, {
      gameId,
      homeTeamId: home,
      awayTeamId: away,
      plays: [{ gumbo: play(), source: 'manual' }]
    })
    const statusOf = async (): Promise<string | undefined> =>
      (
        await db
          .selectFrom('game_stats_state')
          .select('status')
          .where('game_id', '=', gameId)
          .executeTakeFirst()
      )?.status
    // Counted by a speed since changed: the first drain, which fails, is the
    // one that would have looked for it.
    const radar = await radarGame()
    await drain(db, () => new Date())
    await db
      .updateTable('game_stats_state')
      .set({ built_generation: 0, built_at: null, status: 'pending' })
      .where('game_id', '=', gameId)
      .execute()
    await radar.speed(60)
    const handle = await runStatsBuilder({
      databaseUrl: scratchUrl,
      requestUrl: throughPort(address.port),
      signals: new EventEmitter(),
      setTimeout: ((work: () => void, ms: number) => {
        delays.push(ms)
        return setTimeout(work, Math.min(ms, 50))
      }) as typeof setTimeout,
      report: async error => {
        reported.push(error)
      }
    })
    try {
      // It came up with no connection, and stands ready to try again.
      expect(handle.lastTimerMs()).equals(5000)
      expect(delays).deep.equals([5000])
      expect(complaints.join('\n')).includes('asking again')
      expect(await statusOf()).not.equals('built')
      through = true
      for (const socket of sockets) socket.destroy()
      await until(
        'the build',
        async () => (await statusOf()) === 'built',
        20000
      )
      await until(
        'the recount',
        async () => (await radar.countedBy()) === 60,
        5000
      )
      expect(reported).deep.equals([])
      expect(process.exitCode).equals(exitCode)
    } finally {
      await handle.stop('SIGTERM')
      for (const socket of sockets) socket.destroy()
      door.close()
      console.log = originalLog
      console.error = originalError
    }
  })

  it('fails to start on a database it cannot reach, leaving nothing open', async function () {
    const signals = new EventEmitter()
    const lines: string[] = []
    const missing = adminUrl.replace(/\/[^/]*$/, `/${scratchName}_missing`)
    const failure = await runStatsBuilder({
      databaseUrl: missing,
      feed: new PostgresFeed({
        databaseUrl: missing,
        log: line => lines.push(line)
      }),
      signals
    }).then(
      () => undefined,
      (error: unknown) => error
    )
    expect(String(failure)).includes('does not exist')
    expect(lines.length).equals(1)
    expect(signals.listenerCount('SIGTERM')).equals(0)
    await new Promise(resolve => setTimeout(resolve, 1200))
    expect(lines.length).equals(1)
  })

  it('fails to start on a database nothing answers for, leaving nothing open', async function () {
    const closed = createServer()
    await new Promise<void>(resolve => {
      closed.listen(0, '127.0.0.1', resolve)
    })
    const { port } = closed.address() as { port: number }
    await new Promise(resolve => closed.close(resolve))
    const absent = throughPort(port)
    const originalError = console.error
    console.error = () => undefined
    const signals = new EventEmitter()
    const lines: string[] = []
    try {
      const failure = await runStatsBuilder({
        databaseUrl: absent,
        feed: new PostgresFeed({
          databaseUrl: absent,
          log: line => lines.push(line)
        }),
        signals
      }).then(
        () => undefined,
        (error: unknown) => error
      )
      expect((failure as { code?: unknown }).code).equals('ECONNREFUSED')
      expect(signals.listenerCount('SIGTERM')).equals(0)
      const heard = lines.length
      await new Promise(resolve => setTimeout(resolve, 1200))
      expect(lines.length).equals(heard)
    } finally {
      console.error = originalError
    }
  })

  it('asks again when the database goes away after starting', async function () {
    const originalLog = console.log
    const originalError = console.error
    console.log = () => undefined
    const complaints: string[] = []
    console.error = (...args: unknown[]) => {
      complaints.push(args.map(String).join(' '))
    }
    const reported: unknown[] = []
    const exitCode = process.exitCode
    const target = new URL(adminUrl)
    const sockets = new Set<Socket>()
    const door = createServer(inbound => {
      const outbound = connect(Number(target.port), target.hostname)
      for (const socket of [inbound, outbound]) {
        socket.on('error', () => undefined)
        sockets.add(socket)
      }
      inbound.pipe(outbound)
      outbound.pipe(inbound)
    })
    await new Promise<void>(resolve => {
      door.listen(0, '127.0.0.1', resolve)
    })
    const { port } = door.address() as { port: number }
    const gameId = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: home,
        away_team_id: away,
        start_at: new Date()
      })
      .execute()
    const delays: number[] = []
    const handle = await runStatsBuilder({
      databaseUrl: scratchUrl,
      requestUrl: throughPort(port),
      signals: new EventEmitter(),
      setTimeout: ((work: () => void, ms: number) => {
        delays.push(ms)
        return setTimeout(work, Math.min(ms, 50))
      }) as typeof setTimeout,
      report: async error => {
        reported.push(error)
      }
    })
    try {
      // Now nothing answers at that address: every attempt is refused.
      await new Promise<void>(resolve => {
        door.close(() => {
          resolve()
        })
        for (const socket of sockets) socket.destroy()
      })
      await until(
        'a refused attempt',
        async () => complaints.join('\n').includes('asking again'),
        20000
      )
      expect(delays).includes(5000)
      await replaceGameEvents(db, {
        gameId,
        homeTeamId: home,
        awayTeamId: away,
        plays: [{ gumbo: play(), source: 'manual' }]
      })
      // It answers again at the same address, and what is owed gets built.
      await new Promise<void>(resolve => {
        door.listen(port, '127.0.0.1', resolve)
      })
      await until(
        'the build',
        async () =>
          (
            await db
              .selectFrom('game_stats_state')
              .select('status')
              .where('game_id', '=', gameId)
              .executeTakeFirst()
          )?.status === 'built',
        20000
      )
      expect(reported).deep.equals([])
      expect(process.exitCode).equals(exitCode)
    } finally {
      await handle.stop('SIGTERM')
      for (const socket of sockets) socket.destroy()
      door.close()
      console.log = originalLog
      console.error = originalError
    }
  })

  it('queries through the request address as its role, and listens on the database', async function () {
    const originalLog = console.log
    console.log = () => undefined
    const namesOn = async (config: {
      databaseUrl: string
      databasePoolUrl: string
    }): Promise<string[]> => {
      const handle = await runMain({
        ...config,
        changeFeed: 'postgres',
        redis: { url: 'redis://127.0.0.1:1', prefix: '', caFile: '' }
      })
      const { rows } = await sql<{ name: string; query: string }>`
        select application_name as name, query from pg_stat_activity
        where datname = ${scratchName}
          and application_name <> ''
          and pid <> pg_backend_pid()`.execute(db)
      await handle.stop('SIGTERM')
      return rows.map(row => row.name).sort()
    }
    try {
      expect(
        await namesOn({ databaseUrl: scratchUrl, databasePoolUrl: '' })
      ).deep.equals([FEED_APPLICATION_NAME, 'teamstation-statsBuilder'])
      // The name a URL carries beats the role's, so it shows which URL it is.
      expect(
        await namesOn({
          databaseUrl: scratchUrl,
          databasePoolUrl: `${scratchUrl}?application_name=thePool`
        })
      ).deep.equals([FEED_APPLICATION_NAME, 'thePool'])
    } finally {
      console.log = originalLog
    }
  })
})
