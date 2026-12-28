import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'
import { WebSocket } from 'ws'

import { GAME_SOCKET_PROTOCOL } from '../../common/gameSocket'
import { buildSchedule, engineResult } from '../../common/scheduler/engine'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import { type Actor, createSession } from '../auth/sessions'
import { completePreview, preparePreview } from '../autoScheduler/previews'
import { publishPreview } from '../autoScheduler/publish'
import { type Database, makeDatabase } from '../db/database'
import { attachInt8Parser } from '../db/int8'
import { makeNonce } from '../dev/fixtures/accounts'
import { NODE_SETTINGS } from '../dev/fixtures/nodeSettings'
import { runPackedLeague } from '../dev/fixtures/packedLeague'
import { insertUser } from '../users/insertUser'
import { attachGameSocket, type GameSocketHandle } from './gameSocket'

const GAMES = 338
/** An API worker's pool. */
const POOL = 10
const BYSTANDERS = 20
/** How often the pool is looked at, and asked something of its own. */
const SAMPLE_MS = 10
/** How long the worker has asked nothing before the burst is over. */
const QUIET_MS = 500
const PROBE = 'select 1 as probe'
/**
 * The most probes unanswered at once. A database that stalls then holds these
 * and a pass's reads, which fit the pool: a waiter is the worker's own doing.
 */
const PROBES = 3

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

interface Holder {
  ws: WebSocket
  told: () => number
}

/**
 * What publishing a packed league costs one API worker: the notices its
 * requests send, and the reads the worker makes to work out whose bell they
 * concern, on a pool of the size it has.
 */
describe('the bell notices of a packed league’s publish', function () {
  this.timeout(600_000)
  const name = `teamstation_notice_burst_${process.pid}_${Date.now()}`
  const clock = { now: () => new Date('2026-11-16T08:00:00Z') }
  const holders: Holder[] = []
  const statements: string[] = []
  let admin: Pool
  let writer: Kysely<Database> | undefined
  let pool: Pool | undefined
  let worker: Kysely<Database> | undefined
  let listener: Client | undefined
  let server: Server | undefined
  let socket: GameSocketHandle | undefined
  let socketUrl = ''
  let actor: Actor
  let previewId = ''
  let coaches: string[] = []
  const bystanders: string[] = []
  let requestNotices = 0

  const the = (): Kysely<Database> => {
    if (writer == null) throw new Error('no database')
    return writer
  }

  async function until(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 30_000
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`Never saw ${what}`)
      await wait(5)
    }
  }

  /** A person's socket, holding their bell. */
  async function hold(userId: string): Promise<Holder> {
    const { token } = await createSession(the(), userId, 'notice burst')
    const ws = new WebSocket(socketUrl, {
      headers: { authorization: `Bearer ${token}` }
    })
    const frames: Array<Record<string, unknown>> = []
    ws.on('message', data => {
      frames.push(
        JSON.parse((data as Buffer).toString('utf8')) as Record<string, unknown>
      )
    })
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => {
        resolve()
      })
      ws.once('error', reject)
    })
    ws.send(
      JSON.stringify({
        type: 'subscribe',
        topic: 'badge',
        protocol: GAME_SOCKET_PROTOCOL,
        id: 'bell'
      })
    )
    await until(
      () =>
        frames.some(
          frame => frame.type === 'subscribed' && frame.id === 'bell'
        ),
      'the bell held'
    )
    const holder = {
      ws,
      told: () =>
        frames.filter(
          frame => frame.type === 'userChanged' && frame.topic === 'badge'
        ).length
    }
    holders.push(holder)
    return holder
  }

  before(async function () {
    attachInt8Parser()
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, migrations)
    const db = makeDatabase(testDatabaseUrlOf(name))
    writer = db
    for (const [key, value] of Object.entries(NODE_SETTINGS))
      await db
        .insertInto('system_settings')
        .values({ key, value: value as never })
        .onConflict(oc =>
          oc.column('key').doUpdateSet({ value: value as never })
        )
        .execute()
    const league = await runPackedLeague({
      db,
      mailbox: 'testmailbox@example.test',
      nonce: makeNonce()
    })
    actor = {
      userId: league.accounts.admin.userId,
      isAdmin: false,
      scopes: []
    }
    const prepared = await preparePreview(
      db,
      actor,
      league.ids.league,
      { mode: 'full' },
      clock
    )
    const result = engineResult(await buildSchedule({ input: prepared.input }))
    expect(result.options[0].games).lengthOf(GAMES)
    await completePreview(db, actor, prepared.id, result, clock)
    previewId = prepared.id
    const heads = await db
      .selectFrom('scope_roles')
      .select('user_id')
      .distinct()
      .where('role', '=', 'coach')
      .where('is_head_coach', '=', true)
      .execute()
    coaches = heads.map(row => row.user_id)
    for (let i = 0; i < BYSTANDERS; i++)
      bystanders.push(
        await db.transaction().execute(
          async trx =>
            await insertUser(trx, {
              display_name: `Notice Bystander ${i}`,
              first_name: 'Notice',
              last_name: `Bystander ${i}`,
              birth_year: 1985,
              birth_month: 6,
              login_enabled: true
            })
        )
      )

    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: POOL })
    worker = new Kysely<Database>({
      dialect: new PostgresDialect({ pool }),
      log: event => {
        statements.push(event.query.sql)
      }
    })
    server = createServer()
    await new Promise<void>(resolve => {
      server?.listen(0, '127.0.0.1', resolve)
    })
    socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket`
    socket = attachGameSocket(server, worker, testDatabaseUrlOf(name), {
      pingMs: 60_000,
      stopSignals: null,
      resyncSpreadMs: 0,
      screenNoticeSpreadMs: 0,
      log: () => undefined
    })
    await socket.fanout.listening
    await socket.screenScopes.listening

    const heard = new Client({ connectionString: testDatabaseUrlOf(name) })
    listener = heard
    await heard.connect()
    heard.on('notification', message => {
      const notice = JSON.parse(message.payload ?? '{}') as { r?: string }
      if (notice.r != null) requestNotices += 1
    })
    await heard.query('listen user_notices')
    // The worker's own LISTEN is in place before anything is written.
    await wait(300)
  })

  after(async function () {
    for (const holder of holders) holder.ws.terminate()
    await socket?.close()
    if (server != null)
      await new Promise(resolve => {
        server?.close(resolve)
        server?.closeAllConnections()
      })
    await worker?.destroy()
    await listener?.end()
    await writer?.destroy()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('costs the worker a few passes of reads, leaves its pool free, and tells the staff alone', async function () {
    if (pool == null) throw new Error('no pool')
    const workerPool = pool
    const league = await hold(actor.userId)
    const heads = []
    for (const coach of coaches) heads.push(await hold(coach))
    const others = []
    for (const bystander of bystanders) others.push(await hold(bystander))
    await wait(QUIET_MS)
    statements.length = 0
    requestNotices = 0

    const probes: Array<Promise<void>> = []
    const answered: number[] = []
    let mostWaiting = 0
    let asking = 0
    const sampler = setInterval(() => {
      mostWaiting = Math.max(mostWaiting, workerPool.waitingCount)
      if (asking >= PROBES) return
      asking += 1
      const asked = performance.now()
      probes.push(
        workerPool.query(PROBE).then(() => {
          asking -= 1
          answered.push(performance.now() - asked)
        })
      )
    }, SAMPLE_MS)
    let published: Awaited<ReturnType<typeof publishPreview>>
    try {
      published = await publishPreview(the(), actor, previewId, 0, clock, {})
      let count = -1
      while (count !== statements.length) {
        count = statements.length
        await wait(QUIET_MS)
      }
    } finally {
      clearInterval(sampler)
    }
    await Promise.all(probes)

    answered.sort((a, b) => a - b)
    const figures = {
      games: published.scheduled,
      requestNotices,
      holders: holders.length,
      statements: statements.length,
      mostWaitingForThePool: mostWaiting,
      concurrentReads: answered.length,
      concurrentMedianMs: Number(
        answered[Math.floor(answered.length / 2)].toFixed(1)
      ),
      concurrentLongestMs: Number(answered[answered.length - 1].toFixed(1))
    }
    for (const [key, value] of Object.entries(figures))
      console.log(`      ${key}: ${value}`)

    expect(published.scheduled).equals(GAMES)
    expect(requestNotices).above(GAMES)
    expect(league.told(), 'the league’s admin').above(0)
    for (const head of heads) expect(head.told(), 'a head coach').above(0)
    for (const other of others) expect(other.told(), 'a bystander').equals(0)
    expect(statements.length, 'statements').below(200)
    expect(mostWaiting, 'waiting for the pool').equals(0)
  })
})
