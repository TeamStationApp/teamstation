import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import {
  Agent,
  createServer as createHttpServer,
  get as httpGet,
  type IncomingMessage,
  request as httpRequest
} from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'
import { createClient } from 'redis'
import { generateVAPIDKeys } from 'web-push'
import WebSocket from 'ws'

import { SCOREBOARD_CLOSE } from '../common/scoreboard'
import { SEARCH_SOCKET_PATH } from '../common/search/types'
import { userIdOfGumbo } from '../common/userId'
import { migrations } from '../migrate/migrations'
import { migrateUp } from '../migrate/runner'
import { dropScratchDatabase, testDatabaseUrl } from '../migrate/testDatabase'
import { insertFixtureUsers } from '../test/insertFixtureUsers'
import { pushTestPrefix } from '../test/pushQueueKit'
import { testRedisUrl } from '../test/scoreboardKit'
import { eventually, scaledBudgetMs } from '../test/testTime'
import { createSession } from './auth/sessions'
import { makeDatabase } from './db/database'
import type { HealthBody } from './routes/health'
import { ratePrefix } from './valkey/apiBudgets'

/**
 * The server as `npm start` runs it, in its own process on a scratch
 * database: one process that is both the API and the ingest, and a primary
 * with two workers. Each answers a chat route through the whole app, and
 * stops on SIGTERM.
 */
const ROOT = resolve(__dirname, '../..')

/** How far the ingest's health listener sits above `listenPort` by default. */
const INGEST_HEALTH_OFFSET = 1000

/** How long one wait for the workers' health answers may take. */
const WORKERS_WAIT_MS = 35_000

/** Whether nothing listens on 127.0.0.1:`port` right now. */
async function portIsFree(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const probe = createServer()
    probe.once('error', () => {
      resolve(false)
    })
    probe.listen(port, '127.0.0.1', () => {
      probe.close(() => {
        resolve(true)
      })
    })
  })
}

/** An unused port the system offers, by binding port 0. */
async function offeredPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port =
        typeof address === 'object' && address != null ? address.port : 0
      probe.close(() => {
        resolve(port)
      })
    })
  })
}

const givenPorts: number[] = []

/**
 * Every port this file uses: a server's `listenPort` or the test Valkey's.
 * The system offers it free, and `port + 1000`, where a server's ingest puts
 * its health listener, is free too: a taken health port stops the server
 * with no "cannot listen" to start again on. Neither it nor `port + 1000` is
 * a port handed out before in this process or another such port's `+ 1000`,
 * so no server's health listener lands on another's port.
 */
async function testPort(): Promise<number> {
  const taken = new Set(
    givenPorts.flatMap(given => [given, given + INGEST_HEALTH_OFFSET])
  )
  for (let tries = 0; tries < 200; tries++) {
    const port = await offeredPort()
    if (port + INGEST_HEALTH_OFFSET > 65535) continue
    if (taken.has(port) || taken.has(port + INGEST_HEALTH_OFFSET)) continue
    if (!(await portIsFree(port + INGEST_HEALTH_OFFSET))) continue
    givenPorts.push(port)
    return port
  }
  throw new Error(
    `no port with a free health port in 200 tries; given ${givenPorts.join(', ')}`
  )
}

/** The end of what a server said, for a failure message. */
function tail(said: string): string {
  return said.slice(-3000)
}

/**
 * Asks `/api/v1/health` until `workers` distinct pids have answered 200 with
 * a body `accept` takes, and returns one such body per pid. Any other answer,
 * a refused connection included, is "not yet". Past the deadline it fails,
 * naming the last status, the last body and the tail of what the server said.
 */
async function healthOfWorkers(
  base: string,
  said: () => string,
  workers: number,
  what: string,
  accept: (body: HealthBody) => boolean,
  deadline = Date.now() + scaledBudgetMs(WORKERS_WAIT_MS),
  stop?: AbortSignal
): Promise<HealthBody[]> {
  const bodies = new Map<number, HealthBody>()
  let last = 'no answer'
  while (bodies.size < workers) {
    // The server is gone (or the wait no longer matters): stop polling it.
    if (stop?.aborted === true)
      throw new Error(`${what}: stopped waiting; last ${last}`)
    if (Date.now() > deadline)
      throw new Error(
        `${what}: ${bodies.size} of ${workers} worker(s) by the deadline; last ${last}; the server said: ${tail(said())}`
      )
    // A worker that accepts and then stalls must not hold the wait past its
    // deadline or past `stop`: the request (body included) ends at either.
    const due = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
    const signal = stop == null ? due : AbortSignal.any([stop, due])
    try {
      // Its own address, so it spends no guest allowance a test counts.
      const r = await fetch(base + '/api/v1/health', {
        headers: { connection: 'close', 'x-forwarded-for': '192.0.2.49' },
        signal
      })
      const text = await r.text()
      last = `status ${r.status}, body ${text.slice(0, 500)}`
      if (r.status === 200) {
        const body = JSON.parse(text) as HealthBody
        if (accept(body)) bodies.set(body.pid, body)
      }
    } catch (error) {
      last = `error ${String(error)}`
    }
    // The readiness monitor is a guest too. Keep it below its 240/minute budget.
    if (bodies.size < workers)
      await new Promise(resolve => setTimeout(resolve, 300))
  }
  return [...bodies.values()]
}

/** What one request over a kept connection came back with. */
interface KeptAnswer {
  status: number | undefined
  keepAlive: string | string[] | undefined
  /** Whether the request went out on a connection an earlier one left open. */
  reused: boolean
  /** This end's port, which names the connection. */
  localPort: number | undefined
}

/** One request through `agent`, its whole answer read: a POST with `json`. */
async function askKept(
  agent: Agent,
  url: string,
  json?: unknown
): Promise<KeptAnswer> {
  const request = httpRequest(url, {
    agent,
    ...(json === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' } })
  })
  request.end(json === undefined ? undefined : JSON.stringify(json))
  const [answer] = (await once(request, 'response')) as [IncomingMessage]
  const localPort = answer.socket.localPort
  answer.resume()
  await once(answer, 'end')
  return {
    status: answer.statusCode,
    keepAlive: answer.headers['keep-alive'],
    reused: request.reusedSocket,
    localPort
  }
}

/** What a server's rate limiter must say before a test gets it. */
type Readiness = 'ready' | 'degraded' | 'failed' | 'none'

/** One signed-out search through the server's search socket: its first frame. */
async function searchSignedOut(
  base: string
): Promise<{ type: string; seq?: number }> {
  const ws = new WebSocket(
    `${base.replace(/^http/, 'ws')}${SEARCH_SOCKET_PATH}`
  )
  try {
    return await new Promise((resolve, reject) => {
      ws.once('error', reject)
      ws.once('message', data => {
        resolve(JSON.parse((data as Buffer).toString('utf8')))
      })
      ws.once('open', () => {
        ws.send(
          JSON.stringify({
            type: 'search',
            seq: 1,
            text: 'nobody here',
            location: null,
            mode: 'all'
          })
        )
      })
    })
  } finally {
    ws.close()
  }
}

describe('the server process', function () {
  // Worst case: three starts (35 s each) in the trace replay, under 120 s;
  // a test that can wait longer sets its own limit.
  this.timeout(scaledBudgetMs(120_000))
  const name = `teamstation_server_start_${Date.now()}_${process.pid}`
  const scratchUrl = testDatabaseUrl.replace(/\/[^/]*$/, `/${name}`)
  const member = userIdOfGumbo(4701)
  // A pair that can sign, so Web Push stays on.
  const webPush = {
    ...generateVAPIDKeys(),
    subject: 'mailto:push@example.test'
  }
  let admin: Pool | undefined
  let dir = ''

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query(`create database ${name}`)
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
    }
    const pool = new Pool({ connectionString: scratchUrl })
    await migrateUp(pool, migrations)
    await pool.end()
    dir = mkdtempSync(join(tmpdir(), 'ts-server-start-'))
  })

  after(async function () {
    if (dir !== '') rmSync(dir, { recursive: true, force: true })
    if (admin != null) {
      await dropScratchDatabase(admin, name, {
        timeoutMs: scaledBudgetMs(20_000)
      })
      await admin.end()
    }
  })

  /**
   * Starts it with `workers` and waits, within one 35-second deadline, until
   * each worker says it listens, `workers` distinct pids answer health with
   * 200, and each one's rate limiter reads `readiness`. Only then does it hand
   * the server to `run`. A server that says its port is taken (EADDRINUSE)
   * starts again on another, up to three tries, unless the caller set the port.
   *
   * `readiness` defaults from the config written: `ready` when the rate
   * limiter is on (the setting's `apiRateLimitMode`, else `observe`) and its
   * store is the test Valkey; `none`, no wait, when it is off or the store is
   * any other, which a test that runs its own waits for itself.
   */
  async function start(
    workers: number,
    run: (base: string, said: () => string) => Promise<void>,
    settings: Record<string, unknown> = {},
    options: { readiness?: Readiness } = {}
  ): Promise<number | null> {
    // A port testPort hands out is free only until then: another process in
    // a busy run can take it before the server binds it. The server then
    // says it cannot listen, and the start goes again on another port. A
    // port the caller set is never swapped: its failure is the test's.
    const ownPort = settings.listenPort === undefined
    for (let attempt = 1; ; attempt++) {
      const home = join(dir, `workers-${workers}`)
      mkdirSync(join(home, 'media'), { recursive: true })
      mkdirSync(join(home, 'work'), { recursive: true })
      const config: Record<string, unknown> = {
        databaseUrl: scratchUrl,
        listenHost: '127.0.0.1',
        listenPort: ownPort ? await testPort() : settings.listenPort,
        clusterWorkers: workers,
        statsBuilder: false,
        logRequests: false,
        // The push queue, and the change feed's keys, on a prefix of its own.
        redis: { url: testRedisUrl, prefix: pushTestPrefix() },
        appLinks: {
          apps: [
            { origin: 'https://app.teamstation.app' },
            { origin: 'https://tv.example.test', tvLogin: true },
            { origin: 'https://tv2.example.test', tvLogin: true }
          ]
        },
        mediaDir: join(home, 'media'),
        workDir: join(home, 'work'),
        // The clustered run names its own uploads directory and a Space
        // nothing answers at, so a chat delete is wired to take its
        // attachments off it.
        ...(workers > 1
          ? {
              uploadsDir: join(home, 'uploads'),
              space: {
                endpoint: 'http://127.0.0.1:1',
                bucket: 'scratch',
                accessKeyId: 'scratch-id',
                secretAccessKey: 'scratch-secret',
                pathStyle: true
              }
            }
          : {}),
        ...settings
      }
      writeFileSync(join(home, 'serverConfig.json'), JSON.stringify(config))
      const port = Number(config.listenPort)
      // The effective mode is the setting's, else the config's default.
      const mode = config.apiRateLimitMode ?? 'observe'
      const store = (config.redis as { url?: string } | undefined)?.url
      const readiness =
        options.readiness ??
        (mode !== 'off' && store === testRedisUrl ? 'ready' : 'none')
      const deadline = Date.now() + scaledBudgetMs(WORKERS_WAIT_MS)
      const server: ChildProcess = spawn(
        process.execPath,
        ['-r', 'sucrase/register', join(ROOT, 'src/server/index.ts')],
        {
          cwd: home,
          env: { ...process.env, NODE_PATH: join(ROOT, 'node_modules') },
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
      let said = ''
      const exited = new Promise<number | null>(resolve => {
        server.once('exit', code => {
          resolve(code)
        })
      })
      const taken = (): boolean =>
        ownPort &&
        new RegExp(
          `cannot listen on 127\\.0\\.0\\.1:${port}: .*EADDRINUSE`
        ).test(said)
      const base = `http://127.0.0.1:${port}`
      try {
        const heard = await new Promise<'listening' | 'taken'>(
          (resolve, reject) => {
            const waited = setTimeout(() => {
              reject(
                new Error(
                  `${workers} worker(s) not listening by the deadline; the server said: ${tail(said)}`
                )
              )
            }, deadline - Date.now())
            const hear = (chunk: Buffer): void => {
              said += chunk.toString('utf8')
              if (taken()) {
                clearTimeout(waited)
                resolve('taken')
              } else if (
                (said.match(/ listening on /g) ?? []).length >= workers
              ) {
                clearTimeout(waited)
                resolve('listening')
              }
            }
            server.stdout?.on('data', hear)
            server.stderr?.on('data', hear)
            exited
              .then(code => {
                clearTimeout(waited)
                if (taken()) resolve('taken')
                reject(
                  new Error(`the server exited ${String(code)}: ${tail(said)}`)
                )
              })
              .catch(reject)
          }
        )
        if (heard === 'taken') {
          server.kill('SIGTERM')
          await exited
          if (attempt < 3) continue
          throw new Error(
            `each port was taken before the server bound it: ${tail(said)}`
          )
        }
        // Health from every worker, with its rate limiter as the test needs it.
        const polling = new AbortController()
        await new Promise<void>((resolve, reject) => {
          healthOfWorkers(
            base,
            () => said,
            workers,
            `health with rate limits ${readiness}`,
            body =>
              readiness === 'none' ||
              body.apiRateLimits?.readiness === readiness,
            deadline,
            polling.signal
          ).then(() => {
            resolve()
          }, reject)
          exited
            .then(code => {
              polling.abort()
              reject(
                new Error(`the server exited ${String(code)}: ${tail(said)}`)
              )
            })
            .catch(reject)
        })
        await run(base, () => said)
      } finally {
        server.kill('SIGTERM')
      }
      return await exited
    }
  }

  it('recovers shared budgets across two workers, a local fallback, a writer restart and ACL changes', async function () {
    // Worst case, 35 s each: the two starts and the twelve worker waits
    // (the restart loop's last wait may begin just before its own deadline),
    // plus the 5.5 s pause: 495.5 s, under 540.
    this.timeout(scaledBudgetMs(540_000))
    const binary = ['valkey-server', 'redis-server'].find(
      bin => spawnSync(bin, ['--version']).status === 0
    )
    if (binary == null) return this.skip()
    const port = await testPort()
    const url = 'redis://127.0.0.1:' + port
    const prefix = pushTestPrefix()
    const db = makeDatabase(scratchUrl)
    const userId = userIdOfGumbo(4858)
    let token: string
    try {
      await insertFixtureUsers(db, {
        id: userId,
        legacyId: 'usr_recovery_fixture',
        login_enabled: true,
        display_name: 'Demo Staff'
      })
      token = (await createSession(db, userId, undefined)).token
    } finally {
      await db.destroy()
    }
    // A full row allowance takes 200 seconds to recover. A replaced worker
    // starts with a fresh local allowance while its sibling still holds debt.
    async function batches(base: string): Promise<number[]> {
      const results: number[] = []
      for (let i = 0; i < 4; i++) {
        const r = await fetch(base + '/api/v1/teams/missing-fixture/games', {
          method: 'POST',
          headers: {
            connection: 'close',
            'content-type': 'application/json',
            authorization: 'Bearer ' + token
          },
          body: JSON.stringify({ games: Array(200).fill({}) })
        })
        await r.arrayBuffer()
        results.push(r.status)
      }
      return results
    }
    const storeDirectory = mkdtempSync(join(dir, 'rate-store-'))
    let child: ChildProcess | undefined
    let stopped: Promise<unknown> | undefined
    async function boot(): Promise<void> {
      child = spawn(
        binary!,
        [
          '--port',
          String(port),
          '--bind',
          '127.0.0.1',
          '--dir',
          storeDirectory,
          '--save',
          '',
          '--appendonly',
          'no'
        ],
        {
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
      stopped = once(child, 'exit')
      const output = child.stdout!
      await Promise.race([
        new Promise<void>(resolve => {
          let tail = ''
          const listen = (chunk: Buffer): void => {
            tail = (tail + chunk.toString().toLowerCase()).slice(-1024)
            if (tail.includes('ready to accept connections')) {
              output.off('data', listen)
              resolve()
            }
          }
          output.on('data', listen)
        }),
        stopped.then(() => {
          throw new Error('Test store exited before it was ready')
        })
      ])
    }
    async function halt(): Promise<void> {
      child?.kill('SIGTERM')
      await stopped
      child = undefined
    }
    const admin = async (): Promise<ReturnType<typeof createClient>> => {
      const c = createClient({ url, socket: { reconnectStrategy: false } })
      c.on('error', () => {})
      await c.connect()
      return c
    }
    let said = (): string => ''
    async function getWorkers(
      base: string,
      readiness: string,
      expected = 2
    ): Promise<number[]> {
      const bodies = await healthOfWorkers(
        base,
        said,
        expected,
        'workers reporting ' + readiness,
        body => body.apiRateLimits?.readiness === readiness
      )
      for (const { apiRateLimits } of bodies) {
        expect(apiRateLimits?.mode).equals('enforce')
        if (readiness === 'ready') expect(apiRateLimits?.degradedMs).equals(0)
        else expect(apiRateLimits?.degradedMs).to.be.at.least(0)
        if (readiness === 'failed')
          expect(apiRateLimits?.fault).equals('permissions')
      }
      return bodies.map(body => body.pid)
    }
    async function burst(
      base: string,
      ip: string,
      count: number
    ): Promise<number[]> {
      const statuses: number[] = []
      for (let i = 0; i < count; i++) {
        const r = await fetch(base + '/api/v1/graphql', {
          method: 'POST',
          headers: {
            connection: 'close',
            'x-forwarded-for': ip,
            'content-type': 'application/json'
          },
          body: '{"query":"{ __typename }"}'
        })
        await r.arrayBuffer()
        statuses.push(r.status)
      }
      return statuses
    }
    const config = {
      apiRateLimitMode: 'enforce',
      backgroundJobs: false,
      redis: { url, prefix }
    }
    try {
      await boot()
      let c = await admin()
      await c.sendCommand(['ACL', 'SETUSER', 'default', '-evalsha'])
      await c.close()
      await start(
        2,
        async (base, heard) => {
          said = heard
          await getWorkers(base, 'failed')
          expect(said()).includes('check writer credentials and ACLs')
          c = await admin()
          await c.sendCommand([
            'ACL',
            'SETUSER',
            'default',
            '+evalsha',
            'resetkeys',
            '~*:expensive'
          ])
          // The script can write expensive keys, but the remaining families are still forbidden.
          await new Promise(resolve => setTimeout(resolve, 5500))
          await getWorkers(base, 'failed')
          await c.sendCommand(['ACL', 'SETUSER', 'default', 'allkeys'])
          const pids = await getWorkers(base, 'ready')
          expect(await c.info('replication')).matches(/role:master/)
          const clients = await c.clientList()
          for (const pid of pids)
            expect(
              clients.some(row => row.name === 'live-playlists-' + pid)
            ).equals(true)
          // A distinct deployment on the very same writable primary has its own four.
          await start(
            1,
            async (other, otherSaid) => {
              said = otherSaid
              await getWorkers(other, 'ready', 1)
              said = heard
              expect(await burst(base, '192.0.2.41', 5)).deep.equals([
                401, 401, 401, 401, 429
              ])
              expect(await burst(other, '192.0.2.41', 5)).deep.equals([
                401, 401, 401, 401, 429
              ])
            },
            { ...config, redis: { url, prefix: prefix + '-other' } },
            { readiness: 'ready' }
          )
          await c.sendCommand(['SCRIPT', 'FLUSH'])
          expect(await burst(base, '192.0.2.42', 1)).deep.equals([401])
          // Give one guest fixture debt long enough to outlast worker and store restarts.
          const key =
            ratePrefix(prefix, 'enforce') + 'guest:192.0.2.43:expensive'
          // Outlasts the rest of the test's waits: 140 s at worst, scaled.
          const debtMs = scaledBudgetMs(300_000)
          await c.set(key, String(Date.now() + debtMs), { PX: debtMs })
          await c.sendCommand(['SAVE'])
          await c.close()
          await halt()
          const previous = await getWorkers(base, 'degraded')
          const local = await burst(base, '192.0.2.43', 16)
          expect(local.filter(s => s === 401)).has.length(8)
          expect(local.filter(s => s === 429)).has.length(8)
          const charged = await batches(base)
          expect(charged.filter(s => s === 404)).has.length(2)
          expect(charged.filter(s => s === 429)).has.length(2)
          // The verified PID belongs to a worker the fixture itself just forked.
          process.kill(previous[0], 'SIGTERM')
          const deadline = Date.now() + scaledBudgetMs(WORKERS_WAIT_MS)
          let restarted = false
          while (!restarted && Date.now() < deadline) {
            const pids = await getWorkers(base, 'degraded', 1)
            restarted = !previous.includes(pids[0])
          }
          expect(restarted).equals(true)
          const afterRestart = await batches(base)
          expect(afterRestart.filter(s => s === 404)).has.length(1)
          expect(afterRestart.filter(s => s === 429)).has.length(3)
          await boot()
          await getWorkers(base, 'ready')
          expect(await burst(base, '192.0.2.43', 1)).deep.equals([429])
          c = await admin()
          try {
            await c.sendCommand(['ACL', 'SETUSER', 'default', '-evalsha'])
            await getWorkers(base, 'failed') // The HTTP health read itself uses admission.
            const restricted = await burst(base, '192.0.2.45', 16)
            expect(restricted.filter(s => s === 401)).has.length(8)
            expect(restricted.filter(s => s === 429)).has.length(8)
            await c.sendCommand(['ACL', 'SETUSER', 'default', '+evalsha'])
            await getWorkers(base, 'ready')
            expect(await burst(base, '192.0.2.45', 5)).deep.equals([
              401, 401, 401, 401, 429
            ])
            expect(said()).includes('shared enforcement is ready again')
          } finally {
            await c.close()
          }
        },
        config,
        { readiness: 'failed' }
      )
    } finally {
      if (child != null) await halt()
    }
  })

  it('shares API limits between workers, sessions, HTTP and the search socket', async function () {
    const prefix = pushTestPrefix()
    const userId = userIdOfGumbo(4851)
    const db = makeDatabase(scratchUrl)
    const client = createClient({ url: testRedisUrl })
    await client.connect()
    try {
      await insertFixtureUsers(db, {
        id: userId,
        legacyId: 'usr_budget_fixture',
        login_enabled: true,
        display_name: 'Demo Reader'
      })
      const a = await createSession(db, userId, undefined)
      const b = await createSession(db, userId, undefined)
      const code = await start(
        2,
        async base => {
          const call = async (ip: string, token?: string): Promise<Response> =>
            await fetch(base + '/api/v1/graphql', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-forwarded-for': ip,
                ...(token == null ? {} : { authorization: 'Bearer ' + token })
              },
              body: JSON.stringify({ query: '{ __typename }' })
            })
          const ip = '192.0.2.7'
          const guests = await Promise.all(
            Array.from({ length: 6 }, async () => await call(ip))
          )
          expect(guests.filter(r => r.status === 401)).has.length(4)
          const refused = guests.filter(r => r.status === 429)
          expect(refused).has.length(2)
          expect(await refused[0].json()).deep.includes({
            code: 'rateLimited',
            details: {
              retryAfterSec: Number(refused[0].headers.get('retry-after'))
            }
          })
          expect((await call(ip, 'expired-fixture')).status).equals(429)
          expect((await call('192.0.2.8')).status).equals(401)
          const accounts = await Promise.all(
            Array.from(
              { length: 8 },
              async (_, i) => await call(ip, i % 2 === 0 ? a.token : b.token)
            )
          )
          expect(accounts.map(r => r.status)).deep.equals(Array(8).fill(200))
          expect((await call('198.51.100.4', b.token)).status).equals(429)
          expect(
            (
              await fetch(base + '/api/v1/time', {
                headers: { authorization: 'Bearer ' + a.token }
              })
            ).status
          ).equals(200)

          // Only release this fixture's GraphQL allowance. The import has a
          // separate row budget, shared across team IDs and sessions.
          await client.del(
            ratePrefix(prefix, 'enforce') + 'account:' + userId + ':expensive'
          )
          const batch = async (team: string): Promise<Response> =>
            await fetch(base + '/api/v1/teams/' + team + '/games', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: 'Bearer ' + a.token,
                'x-forwarded-for': ip
              },
              body: JSON.stringify({ games: Array(200).fill({}) })
            })
          expect((await batch('missing-one')).status).equals(404)
          const nextBatch = await batch('missing-two')
          expect(nextBatch.status).equals(429)
          expect(Number(nextBatch.headers.get('retry-after'))).greaterThan(190)

          // Admission leads to the configured dictation handler's own authentication.
          const dictation = new WebSocket(
            base.replace(/^http/, 'ws') + '/api/v1/dictation'
          )
          const dictationStatus = await new Promise<number>(
            (resolve, reject) => {
              dictation.once('error', reject)
              dictation.once('open', () => {
                dictation.close()
                reject(
                  new Error('Expected the dictation route to require a session')
                )
              })
              dictation.once('unexpected-response', (_, res) => {
                res.resume()
                resolve(res.statusCode!)
              })
            }
          )
          expect(dictationStatus).equals(401)

          // A guest can still reach the scoreboard's own admission check.
          const board = new WebSocket(
            base.replace(/^http/, 'ws') + '/api/v1/scoreboard/missing/socket'
          )
          const boardClose = await new Promise<number>((resolve, reject) => {
            board.once('error', reject)
            board.once('close', resolve)
          })
          expect(boardClose).equals(SCOREBOARD_CLOSE.closed)

          const url = base.replace(/^http/, 'ws') + SEARCH_SOCKET_PATH
          const headers = {
            'x-forwarded-for': ip,
            authorization: 'Bearer ' + b.token
          }
          // A mistyped upgrade path closes without spending a signed operation.
          const aggregateKey =
            ratePrefix(prefix, 'enforce') + 'account:' + userId + ':aggregate'
          const before = await client.get(aggregateKey)
          const unknown = new WebSocket(
            base.replace(/^http/, 'ws') + '/unknown-protocol',
            { headers }
          )
          unknown.on('error', () => undefined)
          await new Promise<void>(resolve =>
            unknown.once('close', () => {
              resolve()
            })
          )
          expect(await client.get(aggregateKey)).equals(before)
          const ws = new WebSocket(url, { headers })
          try {
            await new Promise<void>((resolve, reject) => {
              ws.once('open', resolve)
              ws.once('error', reject)
            })
            // A frame uses the same account budget as an aggregate HTTP read.
            // Place that one fixture key at its burst limit on the shared clock.
            await client.set(
              ratePrefix(prefix, 'enforce') +
                'account:' +
                userId +
                ':aggregate',
              String(Date.now() + 48 * 400 + 5000),
              { PX: 30000 }
            )
            const closed = new Promise<number>(resolve =>
              ws.once('close', resolve)
            )
            ws.send(
              JSON.stringify({
                type: 'search',
                seq: 1,
                text: 'demo',
                location: null,
                mode: 'all'
              })
            )
            expect(await closed).equals(1013)
          } finally {
            ws.terminate()
          }

          // An exhausted arrival budget refuses an upgrade before reading credentials.
          await client.set(
            ratePrefix(prefix, 'enforce') + 'ip:' + ip,
            String(Date.now() + 20000),
            { PX: 30000 }
          )
          const status = await new Promise<number | undefined>(
            (resolve, reject) => {
              const denied = new WebSocket(url, { headers })
              denied.on('error', reject)
              denied.once('unexpected-response', (_, res) => {
                res.resume()
                resolve(res.statusCode)
                denied.terminate()
              })
            }
          )
          expect(status).equals(429)
        },
        {
          apiRateLimitMode: 'enforce',
          redis: { url: testRedisUrl, prefix },
          dictation: { apiKey: 'fixture-placeholder' }
        }
      )
      expect(code).equals(0)
    } finally {
      await client.close()
      await db.destroy()
    }
  })

  it('replays the same gated HTTP, upgrade and open-search trace across modes', async function () {
    const db = makeDatabase(scratchUrl)
    const client = createClient({ url: testRedisUrl })
    await client.connect()
    try {
      const userId = userIdOfGumbo(4861)
      await insertFixtureUsers(db, {
        id: userId,
        legacyId: 'usr_mode_fixture',
        login_enabled: true,
        display_name: 'Demo Reader'
      })
      const session = await createSession(db, userId, undefined)
      const email = 'budget-fixture@example.test'
      await db
        .insertInto('rate_events')
        .values(
          Array.from({ length: 10 }, (_, i) => ({
            id: 'rate-fixture-' + i,
            scope: 'passwordParameters.address',
            key: email
          }))
        )
        .execute()
      const prefix = pushTestPrefix()
      const ip = '192.0.2.40'
      const headers = {
        authorization: 'Bearer ' + session.token,
        'x-forwarded-for': ip,
        'content-type': 'application/json'
      }
      const reports = new Map<string, string[]>()
      for (const mode of ['off', 'observe', 'enforce'] as const) {
        const ns = ratePrefix(prefix, mode)
        const prefill = async (key: string): Promise<void> => {
          // The fixture's controlled debt gives both modes identical decisions
          // despite different process startup and dispatch times.
          if (mode !== 'off')
            await client.set(ns + key, String(Date.now() + 400000), {
              PX: 500000
            })
        }
        let output: () => string = () => ''
        const exit = await start(
          1,
          async (base, said) => {
            output = said
            const enforcing = mode === 'enforce'
            const arrival = 'ip:' + ip
            const account = 'account:' + userId
            const aggregate = account + ':aggregate'
            const rows = account + ':schedule-rows'
            const batch = async (): Promise<Response> =>
              await fetch(base + '/api/v1/teams/missing/games', {
                method: 'POST',
                headers,
                body: JSON.stringify({ games: [{}] })
              })
            const open = (): WebSocket =>
              new WebSocket(base.replace(/^http/, 'ws') + SEARCH_SOCKET_PATH, {
                headers
              })
            const frame = async (
              ws: WebSocket,
              seq: number
            ): Promise<string> => {
              const answer = new Promise<string>((resolve, reject) => {
                const closed = (code: number): void => {
                  ws.off('message', message)
                  resolve(String(code))
                }
                const message = (data: Buffer): void => {
                  ws.off('close', closed)
                  resolve(JSON.parse(data.toString()).type)
                }
                ws.once('close', closed)
                ws.once('message', message)
                ws.once('error', reject)
              })
              ws.send(
                JSON.stringify({
                  type: 'search',
                  seq,
                  text: '',
                  location: null,
                  mode: 'all'
                })
              )
              return await answer
            }
            await prefill(arrival)
            expect((await batch()).status).equals(enforcing ? 429 : 404)
            expect(await client.exists(ns + rows)).equals(0)
            const denied = open()
            try {
              const outcome = await new Promise<number>((resolve, reject) => {
                denied.once('error', reject)
                denied.once('open', () => {
                  resolve(101)
                })
                denied.once('unexpected-response', (_, res) => {
                  res.resume()
                  resolve(res.statusCode!)
                })
              })
              expect(outcome).equals(enforcing ? 429 : 101)
              await client.del(ns + arrival)
              if (!enforcing) expect(await frame(denied, 1)).equals('results')
              expect(await client.exists(ns + aggregate)).equals(0)
            } finally {
              denied.terminate()
            }
            await prefill(account + ':expensive')
            const query = await fetch(base + '/api/v1/graphql', {
              method: 'POST',
              headers,
              body: JSON.stringify({ query: '{ teams { id } }' })
            })
            expect(query.status).equals(enforcing ? 429 : 200)
            if (!enforcing)
              expect((await query.json()).data.teams).to.be.an('array')
            expect(await client.exists(ns + aggregate)).equals(0)
            expect((await batch()).status).equals(enforcing ? 429 : 404)
            expect(await client.exists(ns + rows)).equals(0)
            await client.del(ns + account + ':expensive')
            await prefill(rows)
            expect((await batch()).status).equals(enforcing ? 429 : 404)
            const ws = open()
            try {
              await new Promise<void>((resolve, reject) => {
                ws.once('open', resolve)
                ws.once('error', reject)
              })
              await prefill(aggregate)
              expect(await frame(ws, 1)).equals(enforcing ? '1013' : 'results')
              await client.del(ns + aggregate)
              if (!enforcing) expect(await frame(ws, 2)).equals('results')
              expect(await client.exists(ns + aggregate)).equals(0)
              expect(
                (await fetch(base + '/api/v1/me/roles', { headers })).status
              ).equals(200)
              expect(await client.exists(ns + aggregate)).equals(
                mode === 'off' ? 0 : 1
              )
            } finally {
              ws.terminate()
            }
            const login = await fetch(
              base + '/api/v1/auth/password/parameters',
              {
                method: 'POST',
                headers,
                body: JSON.stringify({ email })
              }
            )
            expect(login.status).equals(429)
            if (mode === 'off')
              expect(await client.keys(ns + '*')).deep.equals([])
          },
          { apiRateLimitMode: mode, redis: { url: testRedisUrl, prefix } }
        )
        expect(exit).equals(0)
        const refusals = output()
          .split('\n')
          .filter(s => s.includes('api_rate_decisions '))
          .map(s => JSON.parse(s.split('api_rate_decisions ')[1]))
          .filter(s => s.decision === 'refused')
          .map(s => [s.tier, s.transport, s.scope, s.n].join('/'))
          .sort()
        reports.set(mode, refusals)
      }
      expect(reports.get('off')).deep.equals([])
      expect(reports.get('observe')).deep.equals(
        [
          'arrival/http/arrivalIp/1',
          'arrival/upgrade/arrivalIp/1',
          'expensive/http/account/2',
          'rows/http/account/1',
          'aggregate/search/account/1'
        ].sort()
      )
      expect(reports.get('enforce')).deep.equals(reports.get('observe'))
    } finally {
      await client.close()
      await db.destroy()
    }
  })

  it('registers production TV links implicitly and excludes companion-only origins', async function () {
    const code = await start(
      1,
      async base => {
        for (const [appOrigin, status] of [
          ['https://app.teamstation.app', 200],
          ['https://companion.example.test', 400]
        ] as const) {
          const response = await fetch(`${base}/api/v1/auth/tv/start`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ platform: 'Apple TV', appOrigin })
          })
          const link = await new Promise<{ status: number; location?: string }>(
            (resolve, reject) => {
              httpGet(
                `${base}/tv-login?token=${'a'.repeat(43)}&server=https%3A%2F%2Fdevelop5.teamstation.app`,
                {
                  headers: { host: 'app.teamstation.app' }
                },
                response => {
                  response.resume()
                  resolve({
                    status: response.statusCode ?? 0,
                    location: response.headers.location
                  })
                }
              ).on('error', reject)
            }
          )
          expect(link.status).equals(302)
          expect(link.location).equals(
            `https://develop5.teamstation.app/account/tv?token=${'a'.repeat(43)}`
          )
          expect(response.status).equals(status)
          if (status === 200) {
            const login = await response.json()
            expect(new URL(login.qrUrl).origin).equals(appOrigin)
          }
        }
      },
      {
        appLinks: {
          knownServers: ['https://develop5.teamstation.app'],
          apps: [
            { origin: 'https://app.teamstation.app' },
            { origin: 'https://companion.example.test' }
          ]
        }
      }
    )
    expect(code).equals(0)
  })

  it('reads its push settings and answers the push routes', async function () {
    const code = await start(
      1,
      async base => {
        // Mounted, and for a signed-in session only.
        const key = await fetch(`${base}/api/v1/push/web-key`)
        expect(key.status).equals(401)
        const register = await fetch(`${base}/api/v1/me/push-registrations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ platform: 'ios', address: '00ab'.repeat(16) })
        })
        expect(register.status).equals(401)
      },
      {
        push: {
          webPush,
          logFile: join(dir, 'push.jsonl')
        }
      }
    )
    expect(code).equals(0)
  })

  it('starts with a push key it cannot read, and leaves only that service off', async function () {
    const code = await start(
      1,
      async (base, said) => {
        const health = await fetch(`${base}/api/v1/health`)
        expect(health.status).equals(200)
        const key = await fetch(`${base}/api/v1/push/web-key`)
        expect(key.status).equals(401)
        // Said by the push sender, the one process that reads the keys.
        const deadline = Date.now() + scaledBudgetMs(30_000)
        while (!said().includes('push sender: started')) {
          if (Date.now() > deadline) throw new Error('no push sender')
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        expect(said()).match(/push: APNs is off, its key cannot be read: /)
        expect(said()).match(/push: FCM is off, its key cannot be read: /)
        expect(said()).not.match(/push: Web Push is off/)
      },
      {
        push: {
          apns: {
            keyId: 'KEY1234567',
            teamId: 'TEAM123456',
            p8Key: '-----BEGIN PRIVATE KEY-----\\nMIGTAgEAMBMG',
            topic: 'app.example.test'
          },
          fcm: {
            projectId: 'demo-project',
            clientEmail: 'push@demo-project.iam.example.test',
            privateKey: 'not a key'
          },
          webPush
        }
      }
    )
    expect(code).equals(0)
  })

  it('stops, rather than saying it listens, when another process holds its port', async function () {
    // Express 5 calls a listen callback on a failed listen too: the server
    // said it listened and sat deaf, while the holder answered its requests.
    const holder = createHttpServer((request, response) => {
      response.writeHead(404).end()
    })
    await new Promise<void>(resolve => {
      holder.listen(0, '127.0.0.1', resolve)
    })
    const address = holder.address()
    const held =
      typeof address === 'object' && address != null ? address.port : 0
    try {
      let problem: unknown
      try {
        await start(
          1,
          async () => {
            throw new Error('it said it was listening')
          },
          { listenPort: held }
        )
      } catch (error) {
        problem = error
      }
      expect(String(problem)).matches(
        new RegExp(
          `the server exited 1: [\\s\\S]*cannot listen on 127\\.0\\.0\\.1:${held}: .*EADDRINUSE`
        )
      )
      expect(String(problem)).not.includes(' listening on ')
    } finally {
      await new Promise(resolve => holder.close(resolve))
    }
  })

  it('starts and serves with Valkey away, and the push queue says so', async function () {
    const code = await start(
      1,
      async (base, said) => {
        const health = await fetch(`${base}/api/v1/health`)
        expect(health.status).equals(200)
        const deadline = Date.now() + scaledBudgetMs(30_000)
        while (!/push queue: .*ECONNREFUSED/.test(said())) {
          if (Date.now() > deadline) throw new Error(`nothing said: ${said()}`)
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      },
      { redis: { url: 'redis://127.0.0.1:1', prefix: 'away' } }
    )
    expect(code).equals(0)
  })

  for (const workers of [1, 2]) {
    it(`serves the chat routes with ${workers === 1 ? 'one process' : 'a primary and two workers'}, and stops on SIGTERM`, async function () {
      const code = await start(workers, async (base, said) => {
        const health = await fetch(`${base}/api/v1/health`)
        expect(health.status).equals(200)
        const tv = await fetch(`${base}/api/v1/auth/tv/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ platform: 'Apple TV' })
        })
        expect(tv.status).equals(200)
        const login = await tv.json()
        expect(new URL(login.qrUrl).origin).equals('https://tv.example.test')
        // Signed out, a chat route answers through the app as it is wired.
        const chats = await fetch(`${base}/api/v1/chat/conversations`)
        expect(chats.status).equals(401)
        // So does the search for a team to follow, which `/teams/:id`, asked
        // first, passes on.
        const teams = await fetch(`${base}/api/v1/teams/search?q=Haw`)
        expect(teams.status).equals(401)
        const unknown = await fetch(`${base}/api/v1/no-such-route`)
        expect(unknown.status).equals(404)
        // The search socket takes its upgrade, signed out too.
        const frame = await searchSignedOut(base)
        expect(frame).include({ type: 'results', seq: 1 })
        // Each worker builds the place catalog's search indexes once it
        // listens, without waiting for a search.
        const deadline = Date.now() + scaledBudgetMs(20_000)
        const ready = (): number =>
          (said().match(/: search places ready in \d+ ms/g) ?? []).length
        while (ready() < workers && Date.now() < deadline)
          await new Promise(resolve => setTimeout(resolve, 50))
        expect(ready()).equals(workers)
      })
      expect(code).equals(0)
    })

    it(`keeps an idle connection for the next request, with ${workers === 1 ? 'one process' : 'a primary and two workers'}`, async function () {
      const agent = new Agent({ keepAlive: true, maxSockets: 1 })
      let output = (): string => ''
      try {
        const code = await start(workers, async (base, said) => {
          output = said
          const first = await askKept(agent, `${base}/api/v1/health`)
          expect(first.status).equals(200)
          expect(first.keepAlive).equals('timeout=150')
          // Node's own default closes an idle connection after 6 seconds, so
          // this wait is what the test checks, not a guess at a condition.
          await new Promise(resolve => setTimeout(resolve, 7_000))
          const second = await askKept(agent, `${base}/api/v1/auth/tv/start`, {
            platform: 'Apple TV'
          })
          expect(second.status).equals(200)
          expect(second.reused).equals(true)
          expect(second.localPort).equals(first.localPort)
          // The connection is left open, so the stop below has one to close.
          // Only a clean exit is checked: that the stop closes it at once,
          // without the cut, is `stopWorker.test.ts`'s to show.
        })
        expect(code).equals(0)
        expect(output()).not.include('stop deadline passed')
        expect(output()).not.include('workers did not stop in time')
      } finally {
        agent.destroy()
      }
    })

    it(`downloads the IP database from ${workers === 1 ? 'the one process' : 'the primary alone'}, and keeps searching when it is unreadable`, async function () {
      const asked: string[] = []
      const standIn = createHttpServer((request, response) => {
        asked.push(request.url ?? '')
        response.end(gzipSync('not a database'))
      })
      await new Promise<void>(resolve => {
        standIn.listen(0, '127.0.0.1', resolve)
      })
      const address = standIn.address()
      const standInPort =
        typeof address === 'object' && address != null ? address.port : 0
      const ipDir = join(dir, `ip-places-${workers}`)
      try {
        const code = await start(
          workers,
          async (base, said) => {
            const deadline = Date.now() + scaledBudgetMs(20_000)
            while (
              !said().includes('no database from') &&
              Date.now() < deadline
            )
              await new Promise(resolve => setTimeout(resolve, 50))
            expect(said().match(/IP places: no database from/g)).length(1)
            const now = new Date()
            const month = now.toISOString().slice(0, 7)
            const last = new Date(
              Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)
            )
              .toISOString()
              .slice(0, 7)
            // Both broken: this month's, then last month's, and no more.
            expect(asked).deep.equals([
              `/dbip-city-lite-${month}.mmdb.gz`,
              `/dbip-city-lite-${last}.mmdb.gz`
            ])
            // Nothing unreadable is swapped in.
            expect(readdirSync(ipDir)).deep.equals([])
            expect(await searchSignedOut(base)).include({
              type: 'results',
              seq: 1
            })
          },
          {
            ipPlaces: {
              dir: ipDir,
              source: `http://127.0.0.1:${standInPort}/dbip-city-lite-{month}.mmdb.gz`
            }
          }
        )
        expect(code).equals(0)
      } finally {
        standIn.close()
      }
    })

    it(`runs background jobs only where the flag is on, with ${workers === 1 ? 'one process' : 'a primary and two workers'}`, async function () {
      // Worst case: two starts (35 s each), the 2 s pause, the drain wait
      // (30 s), the stats build (90 s) and the reminder (30 s): 222 s.
      this.timeout(scaledBudgetMs(240_000))
      const scratch = new Pool({ connectionString: scratchUrl })
      try {
        const marks = async (): Promise<number> => {
          const { rows } = await scratch.query<{ count: string }>(
            'select count(*) from chat_dirty'
          )
          return Number(rows[0].count)
        }
        const connected = async (role: string): Promise<number> => {
          const { rows } = await scratch.query<{ count: string }>(
            `select count(*) from pg_stat_activity
             where datname = $1 and application_name = $2`,
            [name, `teamstation-${role}`]
          )
          return Number(rows[0].count)
        }
        const builders = async (): Promise<number> =>
          await connected('statsBuilder')
        // The stats builder's queue: a game's state row it has not built.
        const gameId = `gm_jobs_${workers}`
        const built = async (): Promise<{
          requested: number
          built: number
        }> => {
          const { rows } = await scratch.query<{
            requested_generation: string
            built_generation: string
          }>(
            `select requested_generation, built_generation
               from game_stats_state where game_id = $1`,
            [gameId]
          )
          return {
            requested: Number(rows[0]?.requested_generation),
            built: Number(rows[0]?.built_generation)
          }
        }
        const senders = async (): Promise<number> =>
          await connected('pushSender')
        const waitFor = async (
          what: string,
          ready: () => Promise<boolean>
        ): Promise<void> => {
          const deadline = Date.now() + scaledBudgetMs(30_000)
          while (!(await ready())) {
            if (Date.now() > deadline)
              throw new Error(`${what}: it never happened`)
            await new Promise(resolve => setTimeout(resolve, 100))
          }
        }

        const reminded = async (): Promise<number> => {
          const { rows } = await scratch.query<{ count: string }>(
            'select count(*) from push_reminders_sent where event_id = $1',
            [eventId]
          )
          return Number(rows[0].count)
        }

        // Somebody who said yes to an event starting within the hour.
        const eventId = `tev_jobs_${workers}`
        await scratch.query(
          `insert into users (id, display_name) values ($1, 'Nolan Ryan')
             on conflict do nothing`,
          [member]
        )
        await scratch.query(
          `insert into teams (id, name) values ('tem_jobs', 'Hawks')
             on conflict do nothing`
        )
        await scratch.query(
          `insert into memberships (id, user_id, team_id)
             values ('mem_jobs', $1, 'tem_jobs') on conflict do nothing`,
          [member]
        )
        // Signed in on a phone with RSVPed events on.
        await scratch.query(
          `insert into auth_sessions (id, user_id, token_hash, expires_at)
             values ('ses_jobs', $1, 'hash_jobs', now() + interval '1 day')
             on conflict do nothing`,
          [member]
        )
        await scratch.query(
          `insert into push_registrations
             (id, user_id, session_id, platform, address_key, address, environment, rsvp_events)
             values ('psh_jobs', $1, 'ses_jobs', 'android', 'token-jobs', 'token-jobs', 'production', true)
             on conflict do nothing`,
          [member]
        )
        await scratch.query(
          `insert into team_events (id, team_id, title, start_at)
             values ($1, 'tem_jobs', 'Batting cage', now() + interval '1 hour')`,
          [eventId]
        )
        await scratch.query(
          `insert into team_event_rsvps (event_id, user_id, response)
             values ($1, $2, 'yes')`,
          [eventId, member]
        )
        // A finished game whose stats are owed, for the stats builder.
        await scratch.query(
          `insert into teams (id, name) values ('tem_jobs_away', 'Owls')
             on conflict do nothing`
        )
        await scratch.query(
          `insert into games (id, home_team_id, away_team_id, start_at, status)
             values ($1, 'tem_jobs', 'tem_jobs_away', now() - interval '1 day', 'final')
             on conflict do nothing`,
          [gameId]
        )
        await scratch.query(
          `insert into game_stats_state (game_id, requested_generation, built_generation, status, retry_at)
             values ($1, 1, 0, 'pending', null)
             on conflict (game_id) do update
               set requested_generation = 1, built_generation = 0,
                 status = 'pending', retry_at = null`,
          [gameId]
        )
        // A mark left for whoever drains on start, and only that one: the
        // rows above mark their team too.
        await scratch.query('delete from chat_dirty')
        await scratch.query(
          "insert into chat_dirty (scope_type, scope_id) values ('team', 'tm_jobs')"
        )
        const off = await start(
          workers,
          async base => {
            const health = await fetch(`${base}/api/v1/health`)
            expect(health.status).equals(200)
            await new Promise(resolve => setTimeout(resolve, 2000))
            expect(await marks()).equals(1)
            expect(await builders()).equals(0)
            expect(await built()).deep.equals({ requested: 1, built: 0 })
            expect(await senders()).equals(0)
            expect(await reminded()).equals(0)
          },
          { backgroundJobs: false, statsBuilder: true }
        )
        expect(off).equals(0)

        let stopped = (): string => ''
        const on = await start(
          workers,
          async (_base, said) => {
            await waitFor(
              'the chat mark drained',
              async () => (await marks()) === 0
            )
            // The stats builder runs: the owed game gets built.
            await eventually(
              `the stats builder built ${gameId}`,
              built,
              state => state.built === state.requested,
              { timeoutMs: scaledBudgetMs(90_000), pollMs: 100 }
            )
            // The primary queues the event's start; its push sender, forked
            // and supervised, reminds of it.
            await waitFor('the RSVP reminder', async () =>
              said().includes(
                `push sender: sent 1 RSVP reminder(s) for teamEvent ${eventId}`
              )
            )
            expect(await senders()).greaterThan(0)
            expect(await reminded()).equals(1)
            stopped = said
          },
          // Its transport: the push log, as a seat without keys has. With
          // none for the phone, the reminder would be given back unsent.
          { statsBuilder: true, push: { logFile: join(dir, 'jobs.jsonl') } }
        )
        expect(on).equals(0)
        // Stopped with the server, its connections gone with it.
        expect(stopped()).match(/push sender: stopped on SIGTERM/)
        expect(await senders()).equals(0)
      } finally {
        await scratch.end()
      }
    })
  }
})
