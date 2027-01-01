import { execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readlink, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from 'node:net'
import { freemem, tmpdir, totalmem } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'

import { expect } from 'chai'
import express from 'express'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type {
  EventName,
  EventRecord
} from '../../common/observability/contract'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrl } from '../../migrate/testDatabase'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import { eventually } from '../../test/testTime'
import { deleteAccount } from '../account/deleteAccount'
import { jsonBody } from '../jsonBody'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import {
  analyticsBatch,
  eraseAnalytics,
  pruneAnalytics,
  storeAnalytics
} from './analytics'
import { recordOutcome } from './outcomes'
import { AnalyticsReader } from './query'
import { analyticsRoutes } from './routes'
import { startAnalytics } from './service'

const event = (
  E: EventName = 'session_started',
  P: EventRecord['P'] = {}
): EventRecord => ({
  D: new Date().toISOString(),
  A: 'TS web',
  I: randomUUID(),
  E,
  L: 'info',
  R: 1,
  P
})
/** Where the last app process ran, and how its stop went, for `slowStep`. */
const appRun: {
  root?: string
  forced: boolean
  exitMs?: number
  code?: number | null
} = { forced: false }

/** At most `ms` of `work`; its own failure is only logged. */
async function within(
  ms: number,
  work: () => Promise<string>
): Promise<string> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work().catch((error: unknown) => `unavailable (${String(error)})`),
      new Promise<string>(resolve => {
        timer = setTimeout(() => {
          resolve(`no answer in ${ms} ms`)
        }, ms)
        timer.unref()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** The processes still running in the app's working directory (Linux only). */
async function appProcesses(root: string | undefined): Promise<string> {
  if (root == null) return 'no app run'
  const left: string[] = []
  for (const pid of await readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => '')
    if (cwd === root) left.push(pid)
  }
  return left.length === 0 ? 'none' : left.join(' ')
}

/** The test database's sessions and the locks they wait for. */
async function databaseState(database: string): Promise<string> {
  const pool = new Pool({
    connectionString: testDatabaseUrl,
    max: 1,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2000
  })
  try {
    const sessions = await pool.query(
      `SELECT pid, usename, state, wait_event_type, wait_event,
         extract(epoch from now() - query_start)::int AS seconds,
         left(query, 80) AS query
       FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [database]
    )
    const waiting = await pool.query(
      `SELECT l.pid, l.locktype, l.mode, l.relation::regclass::text AS relation
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
       WHERE NOT l.granted AND a.datname = $1`,
      [database]
    )
    return JSON.stringify({ sessions: sessions.rows, waiting: waiting.rows })
  } finally {
    await pool.end().catch(() => undefined)
  }
}

/**
 * Runs one cleanup step as before. Only when it takes over 10 s does it log
 * what it is waiting for: the database's sessions and locks, the app's
 * processes left running, how the app's stop went and the machine's free
 * memory. The log can neither fail the step nor hold it open.
 */
async function slowStep(
  name: string,
  database: string,
  step: () => Promise<unknown>
): Promise<void> {
  const started = Date.now()
  const report = (): void => {
    Promise.all([
      within(3000, async () => await databaseState(database)),
      within(3000, async () => await appProcesses(appRun.root))
    ])
      .then(([db, processes]) => {
        console.error(
          `analytics after(): ${name} has taken ${Date.now() - started} ms; ` +
            `free memory ${Math.round(freemem() / 2 ** 20)} of ${Math.round(totalmem() / 2 ** 20)} MB; ` +
            `app stop ${appRun.forced ? 'took the 10 s force path' : 'was not forced'}, ` +
            `exit ${String(appRun.code)} after ${String(appRun.exitMs)} ms; ` +
            `app processes left: ${processes}; database ${database}: ${db}`
        )
      })
      .catch(() => undefined)
  }
  const timer = setInterval(report, 10_000)
  timer.unref()
  try {
    await step()
  } finally {
    clearInterval(timer)
  }
}

async function fails(run: () => Promise<unknown>): Promise<void> {
  let failed = false
  try {
    await run()
  } catch {
    failed = true
  }
  expect(failed).equals(true)
}

/** Whether any process of group `group` is still running. */
function groupRuns(group: number): boolean {
  try {
    process.kill(-group, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Waits until the stopped application's whole process group is gone: its
 * primary has exited, and with it every worker and the stats builder, or
 * they would hold sessions on the test's database past the test. One left
 * running after its stop is the application's fault, so the test kills the
 * group and fails naming what was left.
 */
async function stoppedWhole(group: number): Promise<void> {
  try {
    await eventually(
      "the application's processes after its stop",
      async () => groupRuns(group),
      runs => !runs
    )
  } catch {
    const left = execFileSync('ps', ['-eo', 'pid=,pgid=,args='], {
      encoding: 'utf8'
    })
      .split('\n')
      .filter(line => line.trim().split(/\s+/)[1] === String(group))
      .map(line => line.trim())
    try {
      process.kill(-group, 'SIGKILL')
    } catch {
      // The group ended between the read and the kill.
    }
    throw new Error(
      'The application left processes after its stop: ' + left.join('; ')
    )
  }
}

/**
 * Keeps a detached group tied to this process while it runs: its own group
 * no longer gets the terminal's Ctrl-C, so a SIGINT or SIGTERM this process
 * gets is sent on to the group before this process stops as it would have,
 * and an exit (mocha's `--exit`) kills the group. The returned function
 * unties it once the group is gone.
 */
function tiedTo(group: number): () => void {
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-group, signal)
    } catch {
      // The group has already ended.
    }
  }
  const forward = (signal: NodeJS.Signals): void => {
    signalGroup(signal)
    untie()
    process.kill(process.pid, signal)
  }
  const kill = (): void => {
    signalGroup('SIGKILL')
  }
  const untie = (): void => {
    process.off('SIGINT', forward)
    process.off('SIGTERM', forward)
    process.off('exit', kill)
  }
  process.on('SIGINT', forward)
  process.on('SIGTERM', forward)
  process.on('exit', kill)
  return untie
}

describe('analytics PostgreSQL and HTTP isolation', function () {
  this.timeout(60000)
  let h: AccountHarness,
    owner: Pool,
    reader: AnalyticsReader,
    readerPool: Pool,
    server: Server,
    origin: string,
    dbUrl: string,
    database: string
  const role = 'analytics_test_' + randomBytes(6).toString('hex')
  const password = randomBytes(24).toString('hex')
  const actor = { userId: userIdOfGumbo(101), isAdmin: false, scopes: [] }
  const admin = { userId: userIdOfGumbo(102), isAdmin: true, scopes: [] }
  before(async () => {
    h = await accountHarness()
    database = (
      await sql<{ name: string }>`SELECT current_database() AS name`.execute(
        h.db
      )
    ).rows[0].name
    const location = new URL(testDatabaseUrl)
    location.pathname = '/' + database
    dbUrl = location.toString()
    owner = new Pool({ connectionString: dbUrl })
    await owner.query(
      `CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD '${password}'`
    )
    await owner.query(
      `REVOKE CREATE,TEMP ON DATABASE ${database} FROM PUBLIC; GRANT CONNECT ON DATABASE ${database} TO ${role}; GRANT USAGE ON SCHEMA analytics TO ${role}; GRANT SELECT ON analytics.events TO ${role}; ALTER ROLE ${role} SET default_transaction_read_only=on`
    )
    location.username = role
    location.password = password
    reader = new AnalyticsReader(location.toString())
    readerPool = new Pool({ connectionString: location.toString() })
    await h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', admin.userId)
      .execute()
    const app = express()
    app.use(withActor(h.db))
    app.use(jsonBody)
    app.use('/api/v1', analyticsRoutes(h.db, reader))
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server.once('listening', resolve))
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    await h.db
      .insertInto('games')
      .values({
        id: 'gam_analytics',
        home_team_id: 'tem_account',
        away_team_id: 'tem_account',
        start_at: new Date()
      })
      .execute()
    await h.db
      .insertInto('videos')
      .values({
        id: 'vid_analytics',
        game_id: 'gam_analytics',
        title: 'Synthetic video',
        kind: 'program',
        storage: 'local',
        status: 'ready'
      })
      .execute()
  })
  after(async () => {
    // Each step logs what holds it only if it takes over 10 s: this hook has
    // timed out in a few gate runs, and a run that passes says nothing.
    const named = database ?? ''
    await slowStep('closing the test server', named, async () => {
      if (server != null)
        await new Promise<void>(resolve =>
          server.close(() => {
            resolve()
          })
        )
    })
    await slowStep('closing the reader', named, async () => {
      await reader?.close()
      await readerPool?.end()
      // The role's grants go while the database is there: the harness drops it
      // after the hook, so the role would still have them at its DROP ROLE.
      if (owner != null && database != null)
        await owner.query(
          `REVOKE ALL ON DATABASE ${database} FROM ${role}; DROP OWNED BY ${role}`
        )
      await owner?.end()
    })
    await slowStep('closing the harness', named, async () => {
      await h?.close()
    })
    await slowStep('dropping the role', named, async () => {
      const cleanup = new Pool({ connectionString: testDatabaseUrl })
      await cleanup.query(`DROP ROLE IF EXISTS ${role}`)
      await cleanup.end()
    })
  })
  async function post(
    path: string,
    body: unknown,
    user?: 101 | 102,
    content = 'application/json'
  ): Promise<Response> {
    return await fetch(origin + '/api/v1' + path, {
      method: 'POST',
      headers: {
        'content-type': content,
        ...(user == null
          ? {}
          : { authorization: 'Bearer ' + h.tokens.get(user)! })
      },
      body: content === 'application/json' ? JSON.stringify(body) : String(body)
    })
  }
  it('stores only main-app committed outcomes and contains analytics failures', async () => {
    await recordOutcome(h.db, 'TS dir', actor, 'processing_ready', {
      vi: 'vid_analytics'
    })
    await recordOutcome(h.db, 'TS', actor, 'processing_ready', {
      vi: 'vid_analytics'
    })
    await recordOutcome(h.db, 'TS web', actor, 'processing_failed', {
      ec: 'internal'
    })
    await recordOutcome(
      h.db,
      'TS',
      { ...actor, userId: userIdOfGumbo(999) },
      'processing_failed'
    )
    const rows = await owner.query(
      "SELECT app,event_name,user_id FROM analytics.events WHERE event_name LIKE 'processing_%' ORDER BY event_name"
    )
    expect(rows.rows).deep.equals([
      { app: 'TS web', event_name: 'processing_failed', user_id: actor.userId },
      { app: 'TS', event_name: 'processing_ready', user_id: actor.userId }
    ])
  })
  it('durably accepts and deduplicates authorized events without trusting identity', async () => {
    const row = event('page_viewed', { pg: 'home' })
    expect((await post('/analytics/events', [row])).status).equals(202)
    expect((await post('/analytics/events', [row])).status).equals(202)
    const stored = await owner.query(
      'SELECT * FROM analytics.events WHERE event_id=$1',
      [row.I]
    )
    expect(stored.rows).length(1)
    expect(stored.rows[0].user_id).equals(null)
    const known = event('login_succeeded', { mt: 'password' })
    expect((await post('/analytics/events', [known], 101)).status).equals(202)
    expect(
      (
        await owner.query(
          'SELECT user_id FROM analytics.events WHERE event_id=$1',
          [known.I]
        )
      ).rows[0].user_id
    ).equals(actor.userId)
    const failed = event('login_failed', { mt: 'password', ec: 'invalid' })
    expect(
      (
        await post(
          '/analytics/events',
          JSON.stringify(failed) + '\n',
          undefined,
          'application/x-ndjson'
        )
      ).status
    ).equals(202)
    expect(
      (
        await owner.query(
          'SELECT user_id FROM analytics.events WHERE event_id=$1',
          [failed.I]
        )
      ).rows[0].user_id
    ).equals(null)
    const playback = event('watch_progress', {
      vi: 'vid_analytics',
      ps: randomUUID(),
      ms: 12000
    })
    expect((await post('/analytics/events', [playback], 101)).status).equals(
      202
    )
    await storeAnalytics(h.db, [event('account_created')], admin, true)
    expect(
      (
        await owner.query(
          "SELECT count(*) FROM analytics.events WHERE event_name='account_created'"
        )
      ).rows[0].count
    ).equals(1)
  })
  it('stores sponsor row views and taps signed out with the device, every sponsor event signed in, and refuses a signed-out reel view', async () => {
    const device = randomUUID()
    const row = { er: 'ser_analytics', lg: 'lea_analytics' }
    const reel = {
      rp: 'srp_analytics',
      rr: 'srl_analytics',
      gm: 'gam_analytics',
      lg: 'lea_analytics',
      at: Date.now(),
      lv: false
    }
    const anonymous = [
      event('sponsor_row_viewed', { ...row, dv: device }),
      event('sponsor_row_tapped', { ...row, dv: device })
    ]
    expect((await post('/analytics/events', anonymous)).status).equals(202)
    const signedIn = [
      { ...event('sponsor_reel_viewed', reel), A: 'TS' as const },
      event('sponsor_row_viewed', row),
      event('sponsor_row_tapped', row)
    ]
    expect((await post('/analytics/events', signedIn, 101)).status).equals(202)
    const stored = await owner.query<{
      event_id: string
      event_name: string
      user_id: string | null
      properties: Record<string, unknown>
    }>(
      'SELECT event_id,event_name,user_id,properties FROM analytics.events WHERE event_id = ANY($1::uuid[])',
      [[...anonymous, ...signedIn].map(row => row.I)]
    )
    const byId = new Map(stored.rows.map(row => [row.event_id, row]))
    for (const sent of anonymous) {
      const kept = byId.get(sent.I)!
      expect(kept.event_name).equals(sent.E)
      expect(kept.user_id).equals(null)
      expect(kept.properties).deep.equals({ ...row, dv: device })
    }
    for (const sent of signedIn) {
      const kept = byId.get(sent.I)!
      expect(kept.event_name).equals(sent.E)
      expect(kept.user_id).equals(actor.userId)
      expect(kept.properties).deep.equals(sent.P)
    }
    const signedOutReel = event('sponsor_reel_viewed', reel)
    expect((await post('/analytics/events', [signedOutReel])).status).equals(
      401
    )
    expect(
      (
        await owner.query(
          'SELECT count(*) FROM analytics.events WHERE event_id=$1',
          [signedOutReel.I]
        )
      ).rows[0].count
    ).equals(0)
  })
  it('stores a signed-out visit to a season page, which anybody may open', async () => {
    const visit = [
      event('page_viewed', { pg: 'season' }),
      event('page_left', { pg: 'season', ms: 1200 })
    ]
    expect((await post('/analytics/events', visit)).status).equals(202)
    const stored = await owner.query<{
      event_name: string
      user_id: string | null
      properties: Record<string, unknown>
    }>(
      'SELECT event_name,user_id,properties FROM analytics.events WHERE event_id = ANY($1::uuid[]) ORDER BY event_name DESC',
      [visit.map(row => row.I)]
    )
    expect(stored.rows).deep.equals([
      {
        event_name: 'page_viewed',
        user_id: null,
        properties: { pg: 'season' }
      },
      {
        event_name: 'page_left',
        user_id: null,
        properties: { pg: 'season', ms: 1200 }
      }
    ])
  })
  it('rejects private properties, wrong identities/apps and unauthorized video references atomically', async () => {
    const denied: Array<[unknown, number, 101 | undefined]> = [
      [[{ ...event(), U: 'usr_forged' }], 400, 101],
      [[event('app_error', { chat: 'secret-canary' })], 400, 101],
      [[{ ...event(), A: 'cam' }], 400, 101],
      [[event('account_created')], 403, 101],
      [[event('login_succeeded', { mt: 'password' })], 401, undefined],
      [[event('page_viewed', { pg: 'settings' })], 403, undefined],
      [
        [event('login_failed', { mt: 'password', ec: 'storage' })],
        400,
        undefined
      ],
      [
        [
          event('watch_progress', {
            vi: 'vid_missing',
            ps: randomUUID(),
            ms: 1
          })
        ],
        403,
        101
      ],
      [[], 400, 101],
      [Array.from({ length: 51 }, () => event()), 400, 101],
      ['invalid', 400, 101],
      [[event('search_submitted', { n: -1 })], 400, 101],
      [[event('signup_started', { mt: 'secret-canary' })], 400, undefined]
    ]
    for (const [body, status, user] of denied)
      expect(
        (await post('/analytics/events', body, user)).status,
        JSON.stringify(body)
      ).equals(status)
    expect(
      (
        await post('/analytics/events', [
          event('watch_progress', {
            vi: 'vid_analytics',
            ps: randomUUID(),
            ms: 1
          })
        ])
      ).status
    ).equals(401)
    const accepted = event()
    expect(
      (
        await post(
          '/analytics/events',
          [accepted, event('account_created')],
          101
        )
      ).status
    ).equals(403)
    expect(
      (
        await owner.query(
          'SELECT count(*) FROM analytics.events WHERE event_id=$1',
          [accepted.I]
        )
      ).rows[0].count
    ).equals(0)
    await fails(async () => {
      await storeAnalytics(h.db, [event()], {
        ...actor,
        userId: userIdOfGumbo(999)
      })
    })
    await h.db
      .updateTable('videos')
      .set({ hidden: true })
      .where('id', '=', 'vid_analytics')
      .execute()
    expect(
      (
        await post(
          '/analytics/events',
          [
            event('watch_progress', {
              vi: 'vid_analytics',
              ps: randomUUID(),
              ms: 1
            })
          ],
          101
        )
      ).status
    ).equals(403)
    await h.db
      .updateTable('videos')
      .set({ hidden: false })
      .where('id', '=', 'vid_analytics')
      .execute()
    for (const body of [
      null,
      {},
      'bad',
      Array.from({ length: 50 }, () => ({
        ...event(),
        extra: 'x'.repeat(2000)
      }))
    ])
      expect(() => analyticsBatch(body)).throws()
    expect(
      (
        await post(
          '/analytics/events',
          'x'.repeat(65537),
          101,
          'application/x-ndjson'
        )
      ).status
    ).equals(413)
  })
  it('requires admin access and the independent restricted reader role', async () => {
    const request = {
      sql: 'select event_name,count(*) as n from analytics.events group by event_name order by n desc'
    }
    expect((await post('/admin/analytics/query', request)).status).equals(401)
    expect((await post('/admin/analytics/query', request, 101)).status).equals(
      403
    )
    const response = await post('/admin/analytics/query', request, 102)
    expect(response.status).equals(200)
    expect(
      ((await response.json()) as { rows: unknown[] }).rows.length
    ).greaterThan(0)
    for (const body of [
      null,
      [],
      { ...request, extra: 1 },
      { sql: 'select * from users' },
      { sql: 'delete from analytics.events' }
    ])
      expect((await post('/admin/analytics/query', body, 102)).status).equals(
        400
      )
    for (const query of [
      'select * from public.users',
      'delete from analytics.events',
      'insert into analytics.events select * from analytics.events',
      'create temporary table probe (x int)',
      'create schema probe'
    ])
      await fails(async () => await readerPool.query(query))
    const ownerReader = new AnalyticsReader(dbUrl)
    try {
      await fails(
        async () => await ownerReader.query('select * from analytics.events')
      )
    } finally {
      await ownerReader.close()
    }
    expect(() => new AnalyticsReader('')).throws()
    const absent = new AnalyticsReader('postgres://localhost:1/absent')
    try {
      await fails(
        async () => await absent.query('select * from analytics.events')
      )
    } finally {
      await absent.close()
    }
    const app = express()
    app.use(withActor(h.db))
    app.use(jsonBody)
    app.use('/api/v1', analyticsRoutes(h.db))
    app.use(errorHandler)
    const missing = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => missing.once('listening', resolve))
    try {
      expect(
        (
          await fetch(
            'http://127.0.0.1:' +
              (missing.address() as AddressInfo).port +
              '/api/v1/admin/analytics/query',
            {
              method: 'POST',
              headers: {
                authorization: 'Bearer ' + h.tokens.get(102)!,
                'content-type': 'application/json'
              },
              body: JSON.stringify(request)
            }
          )
        ).status
      ).equals(503)
    } finally {
      await new Promise<void>(resolve =>
        missing.close(() => {
          resolve()
        })
      )
    }
  })
  it('caps rows, bytes and concurrency, times out on locks, and releases connections', async () => {
    await owner.query(`INSERT INTO analytics.events(occurred_at,event_id,app,event_name,schema_revision,properties)
      SELECT now(),md5(i::text)::uuid,'TS','session_started',1,jsonb_build_object('pg',repeat('x',3000)) FROM generate_series(1,1100) i`)
    const capped = await reader.query('select event_id from analytics.events')
    expect(capped.rows).length(1000)
    expect(capped.truncated).equals(true)
    const bytes = await reader.query('select * from analytics.events')
    expect(bytes.rows.length).lessThan(1000)
    expect(bytes.truncated).equals(true)
    const lock = await owner.connect()
    await lock.query('BEGIN; LOCK analytics.events IN ACCESS EXCLUSIVE MODE')
    try {
      const first = reader.query('select * from analytics.events').then(
        () => false,
        () => true
      )
      const second = reader.query('select * from analytics.events').then(
        () => false,
        () => true
      )
      await fails(
        async () => await reader.query('select * from analytics.events')
      )
      expect(await first).equals(true)
      expect(await second).equals(true)
    } finally {
      await lock.query('ROLLBACK')
      lock.release()
    }
    expect(
      (await reader.query('select count(*) from analytics.events')).rows
    ).length(1)
  })
  it('expires old analytics in bounded work and erases all selected identities', async () => {
    await owner.query(
      "INSERT INTO analytics.events(occurred_at,event_id,app,event_name,schema_revision,properties) VALUES(now()-interval '181 days',$1,'TS','session_started',1,'{}')",
      [randomUUID()]
    )
    await pruneAnalytics(h.db)
    expect(
      (
        await owner.query(
          "SELECT count(*) FROM analytics.events WHERE occurred_at<now()-interval '180 days'"
        )
      ).rows[0].count
    ).equals(0)
    await eraseAnalytics(h.db, [])
    await eraseAnalytics(h.db, [actor.userId, admin.userId])
    expect(
      (
        await owner.query(
          'SELECT count(*) FROM analytics.events WHERE user_id IS NOT NULL'
        )
      ).rows[0].count
    ).equals(0)
    // Force a real rollback failure by terminating the restricted backend while it is waiting.
    const lock = await owner.connect()
    await lock.query('BEGIN; LOCK analytics.events IN ACCESS EXCLUSIVE MODE')
    const query = reader.query('select * from analytics.events').then(
      () => false,
      () => true
    )
    await new Promise(resolve => setTimeout(resolve, 50))
    await owner.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=$1',
      [role]
    )
    expect(await query).equals(true)
    await lock.query('ROLLBACK')
    lock.release()
    await storeAnalytics(h.db, [event()], actor)
    await deleteAccount(h.db, actor.userId)
    expect(
      (
        await owner.query(
          'SELECT count(*) FROM analytics.events WHERE user_id=$1',
          [actor.userId]
        )
      ).rows[0].count
    ).equals(0)
    expect(
      (await post('/analytics/events', [event('login_succeeded')], 101)).status
    ).equals(401)
  })
  it('starts and stops the actual application process with analytics enabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'analytics-server-'))
    const probe = createServer()
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const port = (probe.address() as AddressInfo).port
    await new Promise<void>(resolve =>
      probe.close(() => {
        resolve()
      })
    )
    await writeFile(
      join(root, 'serverConfig.json'),
      JSON.stringify({
        databaseUrl: dbUrl,
        analyticsReaderUrl: dbUrl,
        listenHost: '127.0.0.1',
        listenPort: port,
        clusterWorkers: 2,
        statsBuilder: true,
        primaryUrlOverride: '127.0.0.1:' + port,
        workDir: join(root, 'work'),
        mediaDir: join(root, 'media'),
        live: { enabled: false },
        redis: { url: 'redis://127.0.0.1:1', prefix: 'fixture' },
        space: { accessKeyId: '', secretAccessKey: '' }
      })
    )
    const child = spawn(
      process.execPath,
      [
        '-r',
        require.resolve('sucrase/register'),
        resolvePath('src/server/index.ts')
      ],
      // Its own process group: the primary, its workers and its stats
      // builder, so the test can wait for every one of them to be gone.
      {
        cwd: root,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true
      }
    )
    appRun.root = root
    appRun.forced = false
    const exited = new Promise<number | null>(resolve =>
      child.once('exit', resolve)
    )
    const untie = tiedTo(child.pid!)
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(Error('Application startup timeout'))
          // A first start compiles the server with sucrase, which a busy
          // machine can take well over ten seconds to do.
        }, 60000)
        child.once('exit', () => {
          clearTimeout(timeout)
          reject(Error('Application exited before readiness'))
        })
        child.stdout.on('data', data => {
          if (String(data).includes('listening on')) {
            clearTimeout(timeout)
            resolve()
          }
        })
        // The primary says so when its workers did not stop in time.
        child.stderr.on('data', data => {
          if (String(data).includes('did not stop in time'))
            appRun.forced = true
        })
      })
      const response = await fetch(
        'http://127.0.0.1:' + port + '/api/v1/analytics/events',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify([event()])
        }
      )
      expect(response.status).equals(202)
      // The owner URL is deliberately misconfigured and must never grant query access.
      const query = await fetch(
        'http://127.0.0.1:' + port + '/api/v1/admin/analytics/query',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + h.tokens.get(102)!
          },
          body: JSON.stringify({ sql: 'select * from analytics.events' })
        }
      )
      expect(query.status).equals(503)
    } finally {
      const stopping = Date.now()
      child.kill('SIGTERM')
      appRun.code = await exited
      appRun.exitMs = Date.now() - stopping
      try {
        await stoppedWhole(child.pid!)
      } finally {
        // The group is gone, or stoppedWhole killed it.
        untie()
        await rm(root, { recursive: true, force: true })
      }
    }
    await owner.query(
      "INSERT INTO analytics.events(occurred_at,event_id,app,event_name,schema_revision,properties) VALUES(now()-interval '181 days',$1,'TS','session_started',1,'{}')",
      [randomUUID()]
    )
    const stop = startAnalytics(express(), h.db, undefined, 5)
    // The 5 ms timer prunes on its own schedule: wait until it has, not a
    // fixed time a slower machine can miss.
    try {
      await eventually(
        'the analytics prune of rows past 180 days',
        async () =>
          (
            await owner.query(
              "SELECT count(*) FROM analytics.events WHERE occurred_at<now()-interval '180 days'"
            )
          ).rows[0].count,
        count => Number(count) === 0
      )
    } finally {
      await stop()
    }
  })
})
