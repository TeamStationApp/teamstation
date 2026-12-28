import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Duplex } from 'node:stream'

import express from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Kysely } from 'kysely'
import { Pool } from 'pg'

import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../common/gameSocket'
import { makeId } from '../common/ids'
import {
  type ArgonParameters,
  DEFAULT_PASSWORD_COSTS
} from '../common/passwordProtocol'
import { userIdOfGumbo } from '../common/userId'
import { migrations } from '../migrate/migrations'
import {
  createMigratedDatabase,
  dropLater,
  host,
  sweepOrphanHarnesses,
  testDatabaseUrl,
  waitForNoSessions
} from '../migrate/testDatabase'
import { nativeArgon, PasswordHasher } from '../server/auth/passwords'
import { createSession } from '../server/auth/sessions'
import { makeToken } from '../server/auth/tokens'
import type { Database, PooledDatabase } from '../server/db/database'
import { makeDatabase } from '../server/db/database'
import { jsonBody } from '../server/jsonBody'
import type { MediaContext } from '../server/media/mediaContext'
import type { SpaceSettings } from '../server/media/spacesHls'
import { withApiKeyCeiling } from '../server/middleware/apiKeyCeiling'
import { withAudit } from '../server/middleware/withAudit'
import { spokenRequests, withActor } from '../server/middleware/withAuth'
import { errorHandler } from '../server/middleware/withErrors'
import { accountRoutes } from '../server/routes/account'
import { authRoutes } from '../server/routes/auth'
import { meRoutes } from '../server/routes/me'
import { playerRoutes } from '../server/routes/players'
import { teamRoutes } from '../server/routes/teams'
import { attachSearchSocket } from '../server/search/socket'
import { serverConfig } from '../server/serverConfig'
import { claimUpgrade, leaveUpgrade } from '../server/socket/bindUpgrades'
import { traceHttp } from './httpTrace'
import { insertFixtureUsers } from './insertFixtureUsers'

/**
 * More routes for one fixture, mounted after every API route the harness
 * mounts itself and before the web app's catch-all, so a path they answer is
 * never handed `index.html`.
 */
export type MountExtra = (
  app: express.Express,
  fixture: { db: Kysely<Database>; media: MediaContext }
) => void

/** What a test may replace in the harness's hasher, to hold a check or a wait open. */
export interface HasherControls {
  digest: typeof nativeArgon
  sleep: (ms: number) => Promise<void>
}
export const hasherDefaults: Readonly<HasherControls> = {
  digest: nativeArgon,
  sleep: async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
}

/**
 * A hasher that checks an unknown address, and has it wait, at the default
 * costs, not the made-up ones it was answered, which would take seconds for
 * each. Every other hash runs as it is.
 */
export class HarnessHasher extends PasswordHasher {
  constructor(readonly controls: HasherControls = { ...hasherDefaults }) {
    super(
      async (input, parameters) => await controls.digest(input, parameters),
      {
        sleep: async ms => {
          await controls.sleep(ms)
        }
      }
    )
  }

  override async checkUnknown(
    input: Uint8Array,
    parameters: ArgonParameters,
    addressKey: string
  ): Promise<string | undefined> {
    return await super.checkUnknown(
      input,
      { ...parameters, iterations: DEFAULT_PASSWORD_COSTS.iterations * 4 },
      addressKey
    )
  }
}

/** Real DB, real routes, real image uploads; external mail and S3 terminate locally. */
export async function accountHarness(
  webRoot?: string,
  configure?: (
    app: express.Express,
    fixture: {
      tokens: Map<number, string>
      db: PooledDatabase
      space: SpaceSettings
      media: {
        space: SpaceSettings
        ffmpegPath: string
        mediaRoot: string
        mediaSecret: string
        publicUrl: string
      }
      sendCode: (email: string, code: string) => Promise<void>
    }
  ) => void,
  bindHost = '127.0.0.1',
  mountExtra?: MountExtra,
  schema = migrations
): Promise<AccountHarness> {
  // Named for this host and process, so the next process on this host drops
  // it if this one exits first; the first harness of a process starts that
  // sweep, and no harness waits for it.
  sweepOrphanHarnesses().catch(() => {})
  const name = `account_test_${Date.now()}_${Math.floor(Math.random() * 100000)}_${host}_${process.pid}`
  const admin = new Pool({ connectionString: testDatabaseUrl })
  // Deliberately fail, never skip: this feature's coverage needs PostgreSQL.
  await createMigratedDatabase(admin, name, schema)
  const url = testDatabaseUrl.replace(/\/[^/]*$/, `/${name}`)
  const pool = new Pool({ connectionString: url })
  const historical = !schema.some(m => m.name.startsWith('069'))
  const accountId = (id: number): string =>
    historical ? String(id) : userIdOfGumbo(id)
  const db = makeDatabase(url)
  for (const [id, label] of [
    [101, 'Babe Ruth'],
    [102, 'Lou Gehrig']
  ] as const) {
    const email = id === 101 ? 'alex@example.com' : 'casey@example.com'
    const values = {
      id,
      legacyId: `usr_account_${id}`,
      display_name: label,
      login_enabled: true,
      first_name: label.split(' ')[0],
      last_name: label.split(' ')[1]
    }
    if (historical) {
      await pool.query(
        'insert into users(id,"legacyId",display_name,login_enabled,first_name,last_name) values($1,$2,$3,$4,$5,$6)',
        [id, values.legacyId, label, true, values.first_name, values.last_name]
      )
      await db
        .insertInto('user_emails')
        .values({
          id: `email_${id}`,
          user_id: accountId(id),
          email,
          is_primary: true,
          verified_at: new Date(),
          source: 'manual'
        })
        .execute()
    } else
      await insertFixtureUsers(db, { ...values, email, emailId: `email_${id}` })
  }
  await db
    .insertInto('teams')
    .values({ id: 'tem_account', name: 'Demo Hawks' })
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: accountId(101),
      team_id: 'tem_account',
      role: 'member',
      is_player: true
    })
    .execute()
  const tokens = new Map<number, string>()
  const hasher = new HarnessHasher()
  for (const id of [101, 102])
    tokens.set(
      id,
      (await createSession(db, accountId(id), 'account-test')).token
    )
  await pool.end()
  const controls: AccountHarness['controls'] = {
    failMail: false,
    failPut: false
  }
  const objects = new Map<string, Buffer>()
  const objectServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const key = url.pathname
    // A path-style bucket listing: `/<bucket>/?list-type=2&prefix=…`.
    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const bucket = key.replace(/\/+$/, '')
      const prefix = `${bucket}/${url.searchParams.get('prefix') ?? ''}`
      const keys = [...objects.keys()]
        .filter(held => held.startsWith(prefix))
        .map(held => held.slice(bucket.length + 1))
      res.writeHead(200, { 'content-type': 'application/xml' })
      res.end(
        `<ListBucketResult>${keys
          .map(listed => {
            const bytes = objects.get(`${bucket}/${listed}`)!
            const etag = createHash('md5').update(bytes).digest('hex')
            return `<Contents><Key>${listed}</Key><Size>${bytes.length}</Size><ETag>"${etag}"</ETag></Contents>`
          })
          .join('')}<IsTruncated>false</IsTruncated></ListBucketResult>`
      )
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(objects.delete(key) ? 204 : 404)
      res.end()
      return
    }
    if (req.method === 'PUT') {
      const chunks: Buffer[] = []
      req.on('data', chunk => chunks.push(Buffer.from(chunk)))
      req.on('end', () => {
        if (controls.failPut) {
          res.writeHead(503)
          res.end('Unavailable')
          return
        }
        const before = controls.beforePut
        if (before != null) {
          controls.beforePut = undefined
          before().then(
            () => {
              objects.set(key, Buffer.concat(chunks))
              res.writeHead(200)
              res.end()
            },
            (error: unknown) => {
              res.writeHead(500)
              res.end(String(error))
            }
          )
          return
        }
        // A CopyObject: the source's bytes, which never leave the Space.
        const copied = req.headers['x-amz-copy-source']
        if (typeof copied === 'string') {
          const bytes = objects.get(decodeURIComponent(copied))
          if (bytes == null) {
            res.writeHead(404)
            res.end('<Error><Code>NoSuchKey</Code></Error>')
            return
          }
          objects.set(key, bytes)
          res.writeHead(200)
          res.end('<CopyObjectResult/>')
          return
        }
        objects.set(key, Buffer.concat(chunks))
        res.writeHead(200)
        res.end()
      })
    } else {
      const bytes = objects.get(key)
      if (bytes != null && req.headers.range === 'bytes=0-0') {
        res.writeHead(206, {
          'content-range': `bytes 0-0/${bytes.length}`,
          'content-length': '1'
        })
        res.end(bytes.subarray(0, 1))
        return
      }
      res.writeHead(bytes == null ? 404 : 200, { 'content-type': 'image/png' })
      res.end(bytes)
    }
  })
  objectServer.listen(0, bindHost)
  await new Promise<void>(resolve => objectServer.once('listening', resolve))
  const space = {
    endpoint: `http://${bindHost}:${(objectServer.address() as AddressInfo).port}`,
    region: 'test',
    bucket: 'account-test',
    accessKeyId: 'test-key',
    secretAccessKey: makeToken(),
    pathStyle: true
  }
  const mail = new Map<string, string>()
  const links = new Map<string, string>()
  const invitations = new Map<string, object>()
  const sendCode = async (
    email: string,
    code: string,
    link?: string
  ): Promise<void> => {
    if (controls.failMail) throw new Error('Test mail failure')
    mail.set(email, code)
    if (link != null) links.set(email, link)
  }
  const media = {
    space,
    ffmpegPath: process.env.TS_FFMPEG ?? 'ffmpeg',
    mediaRoot: '.',
    mediaSecret: makeToken(),
    publicUrl: ''
  }
  const app = express()
  app.use(spokenRequests())
  app.use(withActor(db))
  app.use(withApiKeyCeiling())
  app.use(jsonBody)
  app.use(withAudit(db))
  configure?.(app, { tokens, db, space, media, sendCode })
  // The same public address as the sign-in routes below, so the cookie a
  // delete clears is the cookie a sign-in set.
  app.use(
    '/api/v1',
    accountRoutes(db, { ...media, sendCode, publicUrl: 'http://localhost' })
  )
  app.use(
    '/api/v1',
    authRoutes(db, {
      hasher,
      space,
      sendCode,
      publicUrl: 'http://localhost',
      // Native fixture builds identify the app independently of the test API.
      appOrigins: ['https://app.teamstation.app']
    })
  )
  app.use('/api/v1', meRoutes(db, undefined, media))
  app.use('/api/v1', teamRoutes(db, media))
  app.use('/api/v1', playerRoutes(db, media))
  mountExtra?.(app, { db, media })
  if (webRoot != null) {
    app.get('/api/v1/health', (_req, res) => {
      res.json({ ok: true, version: 'test', dictation: false })
    })
    app.use(express.static(webRoot, { dotfiles: 'allow' }))
    // Every other path is the web app's page, read from the disk: a limit far
    // above what a test asks keeps a stray loop from flooding it.
    const pages = rateLimit({ windowMs: 1000, limit: 1000 })
    app.get('/{*path}', pages, (_req, res) => {
      res.sendFile(path.resolve(webRoot, 'index.html'), { dotfiles: 'allow' })
    })
  }
  app.use(errorHandler)
  const server = app.listen(0, bindHost)
  // A test's client runs in this process, and its password hashing blocks
  // the event loop for seconds. With Node's default 5 s keep-alive the server
  // would close an idle connection just as the client reuses it, and the
  // request would fail with a reset connection.
  server.keepAliveTimeout = 10 * 60_000
  server.headersTimeout = 11 * 60_000
  await new Promise<void>(resolve => server.once('listening', resolve))
  const origin = `http://${bindHost}:${(server.address() as AddressInfo).port}`
  // The search field's socket, as the server attaches it. A fixture's own
  // socket (the game socket, dictation) listens beside it, so this listener
  // takes only the search path and leaves every other upgrade to them. One
  // that none of them takes is destroyed, as Node does with no listener.
  const searchSocket = attachSearchSocket({
    db,
    deps: { space, jevBaseUrl: serverConfig.jev.baseUrl },
    allowedOrigins: [...serverConfig.corsOrigins, origin]
  })
  // Every upgrade the server has heard, open or pending, so close never
  // waits on one.
  const upgrades = new Set<Duplex>()
  const onSearchUpgrade = (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): void => {
    upgrades.add(socket)
    socket.once('close', () => upgrades.delete(socket))
    if (searchSocket.acceptUpgrade(req, socket, head)) {
      claimUpgrade(socket)
      return
    }
    leaveUpgrade(server, socket, () => {
      socket.destroy()
    })
  }
  server.on('upgrade', onSearchUpgrade)
  let searchAttached = true
  const detachSearchSocket = (): void => {
    if (!searchAttached) return
    searchAttached = false
    server.off('upgrade', onSearchUpgrade)
    searchSocket.close()
  }
  return {
    db,
    mail,
    links,
    invitations,
    space,
    objects,
    controls,
    origin,
    server,
    detachSearchSocket,
    tokens,
    async request(
      method: string,
      route: string,
      body?: unknown,
      user: number | string | null = 101
    ): Promise<Response> {
      const token = typeof user === 'number' ? tokens.get(user) : user
      const response = await fetch(`${origin}/api/v1${route}`, {
        method,
        headers: {
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          ...(token == null ? {} : { authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      await traceHttp(method, route, body, response)
      return response
    },
    async resetLimits(): Promise<void> {
      await db.deleteFrom('rate_events').execute()
    },
    hasher,
    async close(): Promise<void> {
      detachSearchSocket()
      // A socket the server upgraded is no longer one of its connections, and
      // a pending one may never finish: neither may hold the close open.
      for (const socket of upgrades) socket.destroy()
      await new Promise<void>((resolve, reject) =>
        server.close(error => {
          error == null ? resolve() : reject(error)
        })
      )
      await new Promise<void>((resolve, reject) =>
        objectServer.close(error => {
          error == null ? resolve() : reject(error)
        })
      )
      await db.destroy()
      try {
        // A client the test leaked fails the test's own hook here; the drop
        // would otherwise end its session later, in another test.
        await waitForNoSessions(admin, name)
      } finally {
        await admin.end()
      }
      // The drop waits for a checkpoint, seconds on a busy cluster: it runs
      // after the hook, on the process's drop queue.
      dropLater(name)
    }
  }
}
export interface AccountHarness {
  db: Kysely<Database>
  mail: Map<string, string>
  links: Map<string, string>
  /** Each address's last invitation mail that says more than a link. */
  invitations: Map<string, object>
  space: SpaceSettings
  objects: Map<string, Buffer>
  controls: {
    failMail: boolean
    failPut: boolean
    /**
     * Runs once, before the next PUT is kept: a test changes the database
     * while a picture is being uploaded.
     */
    beforePut?: () => Promise<void>
  }
  origin: string
  /** The API's HTTP server, for a fixture that adds a socket to it. */
  server: Server
  /**
   * Closes the search socket the harness attached at `/api/v1/search`, for
   * a test that attaches its own there.
   */
  detachSearchSocket: () => void
  tokens: Map<number, string>
  request: (
    method: string,
    route: string,
    body?: unknown,
    user?: number | string | null
  ) => Promise<Response>
  resetLimits: () => Promise<void>
  /** What the sign-in routes check hashes with. */
  hasher: HarnessHasher
  close: () => Promise<void>
}
export const accountTestPicture = {
  contentType: 'image/webp',
  base64: 'UklGRhwAAABXRUJQVlA4TBAAAAAvD8ADAAcQ/etf/wMR0f8A'
}
