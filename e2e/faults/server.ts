import { spawn } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createClient } from 'redis'

import { asJevControl, JevStub } from '../core/jevStub'
import { PLACES_ANSWERS, startPlacesStub } from '../core/placesStub'
import { ApiLogTail } from './apiLog'
import { stackBroadcasts } from './broadcast'
import { FAULTS } from './catalogue'
import { ChatRecording, recordingRoute } from './chatRecording'
import {
  clearRateLimits,
  rateLimitsAsk,
  setRateLimitScale,
  sqlProblem,
  type StackDatabase,
  stackDatabase
} from './database'
import { stackGeneratedMedia } from './generatedMedia'
import {
  asGoogleControl,
  GOOGLE_AUTHORIZE_ROUTE,
  type GoogleClient,
  GoogleStandIn
} from './googleStandIn'
import {
  MailStore,
  signInLogger,
  type SmtpCapture,
  startSmtpCapture
} from './mailCapture'
import {
  type OpenSearchStandIn,
  readStandInConfig,
  startOpenSearchStandIn
} from './openSearchStandIn'
import {
  isPagesRequest,
  type PageScript,
  PagesStandIn,
  scriptProblem
} from './pages'
import { type FaultProxy, requestLogLine, startFaultProxy } from './proxy'
import { PushCapture } from './pushCapture'
import {
  type RemuxActions,
  RemuxError,
  type RemuxHandler,
  runBelowTheStack,
  stackRemux,
  stackServerConfig
} from './remux'
import { RequestRules, rulesRoute } from './requestRules'
import {
  captureOf,
  googleClientOf,
  mapSettings,
  readLivePlacesProfile
} from './stackConfig'
import {
  indexReader,
  type MediaCatalogue,
  readCatalogue,
  stackCatalogueMedia
} from './stackMedia'
import {
  beaconRoute,
  delayFor,
  gateEvent,
  logForwarded,
  placesOverride,
  refuseRequest,
  standInRoute,
  type StandIns,
  startStandIns
} from './standIns'
import { StreamInjector } from './streamFaults'
import { stackTestPatternLive } from './testPatternLive'

/**
 * The fault server a droplet stack runs between Caddy and its API, with the
 * Places stand-in beside it, which also answers as the Jev stand-in
 * (`e2e/core/jevStub.ts`):
 *
 *   node -r sucrase/register e2e/faults/server.ts --listen 127.0.0.1:9200 \
 *     --target http://127.0.0.1:9100 --places 127.0.0.1:9300 --token-file <file> \
 *     [--api-log <file>]
 *
 * It forwards everything to the API, recording each 5xx, and breaks the
 * matched routes while a fault is set. Its control routes, under /__e2e/,
 * need the stack's token as a bearer, except the health check and the
 * stream route:
 *
 *   GET  /__e2e/health                    no token: { ok, services }, the
 *                                         services it supplies (`mail-capture`,
 *                                         `push-capture`) when they are wired
 *   GET  /__e2e/stream/<mac>/<n>[/<name>]
 *                                         no token: a map or segment a media
 *                                         playlist rewritten under a stream fault
 *                                         named (`streamFaults.ts`); a player
 *                                         cannot send the token, so `<n>`'s
 *                                         HMAC, which only a rewritten playlist
 *                                         that named it carries, stands in
 *   GET  /__e2e/fault                     { fault }
 *   PUT  /__e2e/fault  { fault | null }   a proxy or stream fault from the
 *                                         catalogue, or none
 *   GET  /__e2e/errors?since=<ms>         { errors } newer than `since`
 *   GET  /__e2e/injections?since=<ms>     { injections } newer than `since`
 *   GET  /__e2e/api-log?since=<ms>        { lines: [{ at, text }] } the API's log
 *                                         lines read since then (`apiLog.ts`)
 *   GET  /__e2e/jev                       the Jev stand-in's script and requests
 *   PUT  /__e2e/jev    { passThrough?, rule?, queries? }
 *                                         replaces the script, forgetting the requests
 *   GET  /__e2e/google/authorize?<Google's own query>
 *                                         no token: the Google sign-in stand-in's
 *                                         account page (`googleStandIn.ts`)
 *   GET  /__e2e/google                    its script, the scopes asked and the
 *                                         codes traded
 *   PUT  /__e2e/google { people?, fault? }
 *                                         replaces the script, forgetting both
 *   POST /__e2e/seed   { world, mailbox } seeds a scripted world on the stack's
 *                                         database and answers its manifest
 *   POST /__e2e/sql    { text, values? }  runs a statement on the stack's database
 *   POST /__e2e/rate-limits { clear?, scale? }  clears sign-in limits' rows, scales the limits
 *   POST /__e2e/remux  { action, ... }    media work on the stack (`remux.ts`),
 *                                         and its fake broadcaster (`broadcast.ts`)
 *   PUT  /__e2e/pages  { [path]: page }   scripts the pages stand-in (`pages.ts`)
 *   GET  /__e2e/pages                     the scripted paths
 *   GET  /__e2e/pages/requests?since=<ms> { requests } the pages site served
 *   GET  /__e2e/mail?to=<a>&since=<ms>    { messages } every one the mail capture
 *                                         took for that address since then,
 *                                         newest last (`mailCapture.ts`)
 *   GET  /__e2e/push?since=<ms>           { pushes } the server sent
 *                                         (`pushCapture.ts`)
 *   PUT  /__e2e/rules  { rule }           installs a request rule (`requestRules.ts`)
 *   GET  /__e2e/rules                     { rules } with their live counts
 *   POST /__e2e/rules/<id>/release        { settled } what the rule holds now
 *   DELETE /__e2e/rules[/<id>]            { cleared, settled } one rule or every one
 *   GET  /__e2e/recording?after=<n>&person=&conversation=&type=
 *                                         { events, lastEvent, firstEvent } the
 *                                         recording's events numbered above
 *                                         `after`, and the oldest it holds
 *                                         (`chatRecording.ts`)
 *   GET  /__e2e/recording/sockets?person= { sockets } open through the proxy
 *   GET  /__e2e/logs/collector            { origin, project } where the stack's
 *                                         builds send their logs and crashes
 *   POST /__e2e/logs/search  { query }    { rows } the stack's log collector
 *                                         stored (`collectorLink`); both 404
 *                                         on a stack with no collector
 *   GET  /__e2e/caller                    { address } the caller's address, as
 *                                         the stack's Caddy forwards it
 *
 * Each request to a logged route (`LOGGED_ROUTES` in `proxy.ts`: a game's
 * events and tags, and the app's analytics POSTs) is a line of its log, its
 * standard output: route, method, path, status (0 when unanswered), time
 * taken and when it came (`requestLogLine`), never in `errors`.
 *
 * A request Caddy marks `X-E2E-Site: pages` (the stack's pages port) is the
 * pages stand-in's, whatever its path, and never reaches the API.
 *
 * On a stack it also hosts the stand-ins `standIns.ts` describes, the
 * scripted model and the recogniser on their own ports, with their routes
 * under /__e2e/ (model, speech, delay, places, beacon, requests) and the public
 * /__tess/beacon.
 */
const CONTROL = '/__e2e/'

/** The catalogue's faults this server can apply: the proxy's and the stream faults. */
export const SERVER_FAULTS = Object.entries(FAULTS)
  .filter(([, fault]) => fault.how === 'proxy' || fault.how === 'stream')
  .map(([name]) => name)

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function authorized(req: IncomingMessage, token: string): boolean {
  const given = Buffer.from(String(req.headers.authorization ?? ''))
  const wanted = Buffer.from(`Bearer ${token}`)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** Reads a JSON body, answering 400 for one that is not JSON. */
function withJson(
  req: IncomingMessage,
  res: ServerResponse,
  then: (body: unknown) => void
): void {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    let body: unknown
    try {
      body = JSON.parse(Buffer.concat(chunks).toString())
    } catch {
      json(res, 400, { error: 'the body is not JSON' })
      return
    }
    then(body)
  })
}

/** Seeds a world and answers the manifest the fixtures CLI printed. */
export type Seeder = (world: string, mailbox: string) => Promise<unknown>

/**
 * Runs the checkout's `src/server/dev/fixtures/cli.ts <world> --json
 * --mailbox <m>` against `databaseUrl`, from a scratch directory whose
 * server config names that database and allows fixtures, as `seedOnStack`
 * does over SSH. The config names the database's password, so it goes as
 * soon as the seed does.
 */
export function fixtureSeeder(
  checkout: string,
  databaseUrl: string,
  spawnFn: typeof spawn = spawn
): Seeder {
  return async (world, mailbox) => {
    const scratch = mkdtempSync(join(tmpdir(), 'e2e-seed-'))
    writeFileSync(
      join(scratch, 'serverConfig.json'),
      JSON.stringify({ testSettings: true, databaseUrl }),
      { mode: 0o600 }
    )
    try {
      const child = spawnFn(
        process.execPath,
        [
          '-r',
          join(checkout, 'node_modules/sucrase/register'),
          join(checkout, 'src/server/dev/fixtures/cli.ts'),
          world,
          '--json',
          '--mailbox',
          mailbox
        ],
        { cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      let stdout = ''
      let stderr = ''
      child.stdout?.on('data', (bytes: Buffer) => (stdout += String(bytes)))
      child.stderr?.on('data', (bytes: Buffer) => (stderr += String(bytes)))
      const status = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      if (status !== 0) {
        throw new Error(`the fixtures CLI failed: ${stderr.slice(-2000)}`)
      }
      return JSON.parse(stdout)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

const WORLD_NAME = /^[a-z0-9][a-z0-9-]*$/

/** POST /__e2e/seed: a world name and a plain mailbox, then the seeder's manifest. */
function seedRoute(
  req: IncomingMessage,
  res: ServerResponse,
  seed: Seeder | undefined
): void {
  if (seed == null) {
    json(res, 501, {
      error:
        'this fault server has no database to seed: start it with DATABASE_URL'
    })
    return
  }
  withJson(req, res, body => {
    const { world, mailbox } = (body ?? {}) as {
      world?: unknown
      mailbox?: unknown
    }
    if (typeof world !== 'string' || !WORLD_NAME.test(world)) {
      json(res, 400, { error: 'world is a fixture world name' })
      return
    }
    if (typeof mailbox !== 'string' || !/^[^@+\s]+@[^@\s]+$/.test(mailbox)) {
      json(res, 400, { error: 'mailbox is a plain mailbox address' })
      return
    }
    seed(world, mailbox).then(
      manifest => {
        json(res, 200, manifest)
      },
      (error: unknown) => {
        json(res, 500, {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    )
  })
}

/** POST /__e2e/sql and /__e2e/rate-limits, on the stack's own database. */
function databaseRoute(
  route: 'sql' | 'rate-limits',
  req: IncomingMessage,
  res: ServerResponse,
  database: StackDatabase | undefined
): void {
  if (database == null) {
    json(res, 501, {
      error: 'this fault server has no database: start it with DATABASE_URL'
    })
    return
  }
  withJson(req, res, body => {
    const answer = (work: Promise<unknown>): void => {
      work.then(
        result => {
          json(res, 200, result)
        },
        (error: unknown) => {
          json(res, 500, {
            error: error instanceof Error ? error.message : String(error)
          })
        }
      )
    }
    if (route === 'sql') {
      const problem = sqlProblem(body)
      if (problem != null) {
        json(res, 400, { error: problem })
        return
      }
      const { text, values } = body as { text: string; values?: unknown[] }
      answer(database.query(text, values ?? []))
      return
    }
    const ask = rateLimitsAsk(body)
    if (typeof ask === 'string') {
      json(res, 400, { error: ask })
      return
    }
    answer(
      (async () => {
        if (ask.scale != null) await setRateLimitScale(database, ask.scale)
        const cleared = await clearRateLimits(database, ask.clear)
        return { cleared, ...(ask.scale == null ? {} : { scale: ask.scale }) }
      })()
    )
  })
}

/** POST /__e2e/remux: one media action on the stack, or why it cannot run. */
function remuxRoute(
  req: IncomingMessage,
  res: ServerResponse,
  remux: RemuxHandler | undefined
): void {
  if (remux == null) {
    json(res, 501, { error: 'this fault server does no media work' })
    return
  }
  withJson(req, res, body => {
    remux(body).then(
      result => {
        json(res, 200, result)
      },
      (error: unknown) => {
        json(res, error instanceof RemuxError ? error.status : 500, {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    )
  })
}

/** GET /__e2e/api-log: the API's log lines read since `since`, or why there are none. */
function apiLogRoute(
  res: ServerResponse,
  apiLog: ApiLogTail | undefined,
  since: number
): void {
  if (apiLog == null) {
    json(res, 501, { error: 'this fault server reads no API log' })
    return
  }
  let lines
  try {
    lines = apiLog.since(Number.isFinite(since) ? since : 0)
  } catch (error) {
    json(res, 503, {
      error: `the API log at ${apiLog.path} cannot be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`
    })
    return
  }
  json(res, 200, { lines })
}

/** What the stack's server sent, as the fault server captured it. */
export interface Captures {
  mail?: MailStore
  push?: PushCapture
}

/** The services the captures and the Google stand-in supply, as the health check names them. */
export function capturedServices(
  captures: Captures | undefined,
  google?: GoogleStandIn
): string[] {
  return [
    ...(captures?.mail == null ? [] : ['mail-capture']),
    ...(captures?.push == null ? [] : ['push-capture']),
    ...(google == null ? [] : ['google-sign-in'])
  ]
}

/** GET /__e2e/mail and /__e2e/push: what was captured since `since`, or why nothing is. */
function captureRoute(
  route: 'mail' | 'push',
  res: ServerResponse,
  captures: Captures | undefined,
  url: URL,
  since: number
): void {
  const from = Number.isFinite(since) ? since : 0
  if (route === 'mail') {
    if (captures?.mail == null) {
      json(res, 501, { error: 'this fault server captures no mail' })
      return
    }
    json(res, 200, {
      messages: captures.mail.since(from, url.searchParams.get('to') ?? '')
    })
    return
  }
  if (captures?.push == null) {
    json(res, 501, { error: 'this fault server captures no pushes' })
    return
  }
  try {
    json(res, 200, { pushes: captures.push.since(from) })
  } catch (error) {
    json(res, 503, {
      error: `the push log at ${captures.push.path} cannot be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`
    })
  }
}

/** One key of the stack's Valkey, as `GET /__e2e/valkey?key=` reads it. */
export interface ValkeyKey {
  key: string
  /** Valkey's TYPE: `string`, `hash`, `list`, `set`, `zset`, or `none` for a missing key. */
  type: string
  /** The value by its type (a hash as an object, a list or set as an array); null when missing. */
  value: unknown
  /** PTTL: milliseconds left, -1 with no expiry, -2 for a missing key. */
  pttl: number
}

/** Reads keys of the stack's Valkey for the `valkey` route. */
export interface ValkeyReader {
  read: (key: string) => Promise<ValkeyKey>
  close: () => Promise<void>
}

/** How long a read waits for a reconnecting Valkey client to be ready. */
const READY_WAIT_MS = 3000

/**
 * A reader on the Valkey at `url` (the stack's, from its server config),
 * connected on its first read. While Valkey is stopped (a store outage) a
 * read fails within READY_WAIT_MS and the route says so; just after it is
 * back, a read waits for the client's reconnect instead of failing.
 */
export function valkeyReader(url: string): ValkeyReader {
  let client: ReturnType<typeof createClient> | undefined
  const connected = async (): Promise<ReturnType<typeof createClient>> => {
    if (client == null) {
      client = createClient({
        url,
        disableOfflineQueue: true,
        socket: { connectTimeout: 2000, reconnectStrategy: () => 500 }
      })
      // A stopped Valkey is expected during an outage; reads report it.
      client.on('error', () => undefined)
      await client.connect()
    }
    return client
  }
  return {
    read: async key => {
      const c = await connected()
      // Just after a store outage the client is still reconnecting, and with
      // no offline queue a command fails at once: give it a moment.
      if (!c.isReady) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, READY_WAIT_MS)
          c.once('ready', () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      const type = await c.type(key)
      const value =
        type === 'string'
          ? await c.get(key)
          : type === 'hash'
            ? await c.hGetAll(key)
            : type === 'list'
              ? await c.lRange(key, 0, -1)
              : type === 'set'
                ? await c.sMembers(key)
                : type === 'zset'
                  ? await c.zRangeWithScores(key, 0, -1)
                  : null
      return { key, type, value, pttl: await c.pTTL(key) }
    },
    close: async () => {
      await client?.quit().catch(() => undefined)
      client = undefined
    }
  }
}

/** GET /__e2e/valkey?key=: one key of the stack's Valkey, or why it can't be read. */
function valkeyRoute(
  res: ServerResponse,
  url: URL,
  valkey: ValkeyReader | undefined
): void {
  const key = url.searchParams.get('key')
  if (key == null || key === '') {
    json(res, 400, { error: 'valkey needs ?key=' })
    return
  }
  if (valkey == null) {
    json(res, 501, {
      error:
        "this fault server has no Valkey: its checkout's serverConfig.json names no redis.url"
    })
    return
  }
  valkey.read(key).then(
    read => {
      json(res, 200, read)
    },
    (error: unknown) => {
      json(res, 503, {
        error: `the stack's Valkey did not answer: ${error instanceof Error ? error.message : String(error)}`
      })
    }
  )
}

/** What the stack's log collector's config.json says the fault server needs. */
export interface CollectorConfig {
  /** The stack's origin, which the collector takes rows from and its builds send to. */
  origin: string
  project: string
  /** The collector's own search route, on loopback, and the token it reads with. */
  searchUrl: string
  readToken: string
}

/**
 * The stack's log collector (`log-collector`), read through its config
 * (`config.json`, `LogServerConfig`, in the collector's directory) each time
 * it is asked, so a collector set up after the fault server started is found.
 */
export interface CollectorLink {
  /** The collector's config, or none when the stack has no collector. */
  config: () => CollectorConfig | undefined
  /** The stored rows the collector's `/search` answers for `query`. */
  search: (config: CollectorConfig, query: unknown) => Promise<unknown[]>
}

/** The collector whose config.json is in `dir` (`/srv/e2e/logs` on a stack). */
export function collectorLink(
  dir: string,
  fetchFn: typeof fetch = fetch
): CollectorLink {
  const file = join(dir, 'config.json')
  return {
    config: () => {
      if (!existsSync(file)) return undefined
      let raw: {
        host?: unknown
        port?: unknown
        origins?: unknown
        projects?: unknown
        readToken?: unknown
      }
      try {
        raw = JSON.parse(readFileSync(file, 'utf8'))
      } catch (error) {
        // Never the parser's message: it quotes the text, which holds secrets.
        throw new Error(
          `${file} is not readable JSON (${(error as NodeJS.ErrnoException).code ?? 'a syntax error'})`
        )
      }
      const origin: unknown = Array.isArray(raw.origins)
        ? raw.origins[0]
        : undefined
      // The web builds' project (app TS web, as a seat's 102), else the first.
      const projects = Object.entries(
        (raw.projects ?? {}) as Record<string, { app?: unknown }>
      )
      const project = (projects.find(([, p]) => p?.app === 'TS web') ??
        projects[0])?.[0]
      if (
        typeof raw.host !== 'string' ||
        typeof raw.port !== 'number' ||
        !Number.isInteger(raw.port) ||
        typeof origin !== 'string' ||
        project == null ||
        typeof raw.readToken !== 'string'
      ) {
        // Never the file's text: it holds the read token and the store's password.
        throw new Error(
          `${file} names no host, port, origin, project or read token`
        )
      }
      return {
        origin,
        project,
        searchUrl: `http://${raw.host}:${raw.port}/search`,
        readToken: raw.readToken
      }
    },
    search: async (config, query) => {
      const reply = await fetchFn(config.searchUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.readToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(query),
        signal: AbortSignal.timeout(10_000)
      })
      const text = await reply.text()
      if (!reply.ok) {
        throw new Error(
          `the log collector answered its search with ${reply.status}: ${text.slice(0, 200)}`
        )
      }
      const hits = (JSON.parse(text) as { hits?: { hits?: unknown } }).hits
        ?.hits
      if (!Array.isArray(hits)) {
        throw new Error('the log collector’s search answered no hits')
      }
      return hits.map(hit => (hit as { _source?: unknown })._source)
    }
  }
}

/** GET /__e2e/logs/collector and POST /__e2e/logs/search, or 404 with no collector. */
function logsRoute(
  route: 'logs/collector' | 'logs/search',
  req: IncomingMessage,
  res: ServerResponse,
  logs: CollectorLink | undefined
): void {
  let config: CollectorConfig | undefined
  try {
    config = logs?.config()
  } catch (error) {
    req.resume()
    json(res, 503, {
      error: `the log collector's config cannot be read: ${error instanceof Error ? error.message : String(error)}`
    })
    return
  }
  if (logs == null || config == null) {
    req.resume()
    json(res, 404, { error: 'this stack has no log collector' })
    return
  }
  if (route === 'logs/collector') {
    req.resume()
    json(res, 200, { origin: config.origin, project: config.project })
    return
  }
  const found = config
  withJson(req, res, body => {
    logs.search(found, body).then(
      rows => {
        json(res, 200, { rows })
      },
      (error: unknown) => {
        json(res, 502, {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    )
  })
}

/**
 * The address a request came from: the first `X-Forwarded-For` hop, which
 * the stack's Caddy sets to its client, else the socket's own peer.
 */
export function callerAddress(req: IncomingMessage): string | undefined {
  const header = req.headers['x-forwarded-for']
  const first = (Array.isArray(header) ? header[0] : header)
    ?.split(',')[0]
    ?.trim()
  if (first != null && first !== '') return first
  return req.socket?.remoteAddress
}

/** The /__e2e/ routes, for `startFaultProxy`'s `control`. */
export function controlRoutes(
  proxy: () => FaultProxy,
  token: string,
  jev?: JevStub,
  standIns?: StandIns,
  seed?: Seeder,
  pages?: PagesStandIn,
  database?: StackDatabase,
  remux?: RemuxHandler,
  apiLog?: ApiLogTail,
  captures?: Captures,
  valkey?: ValkeyReader,
  rules?: RequestRules,
  recording?: ChatRecording,
  logs?: CollectorLink,
  stream?: StreamInjector,
  google?: GoogleStandIn
): (req: IncomingMessage, res: ServerResponse) => boolean {
  return (req, res) => {
    if (pages != null && isPagesRequest(req)) {
      pages.serve(req, res)
      return true
    }
    const url = new URL(req.url ?? '/', 'http://faults')
    if (standIns != null && beaconRoute(standIns, req, res)) return true
    if (!url.pathname.startsWith(CONTROL)) return false
    const route = url.pathname.slice(CONTROL.length)
    if (route === 'health' && req.method === 'GET') {
      json(res, 200, { ok: true, services: capturedServices(captures, google) })
      return true
    }
    if (
      google != null &&
      route === GOOGLE_AUTHORIZE_ROUTE &&
      req.method === 'GET'
    ) {
      google.authorize(req, res)
      return true
    }
    const streamed = /^stream\/([0-9a-f]+)\/(\d+)(?:\/[^/]+)?$/.exec(route)
    if (stream != null && streamed != null && req.method === 'GET') {
      stream.serve(req, res, Number(streamed[2]), streamed[1])
      return true
    }
    if (!authorized(req, token)) {
      json(res, 401, { error: 'the stack token is needed' })
      return true
    }
    const since = Number(url.searchParams.get('since') ?? 0)
    if (route === 'fault' && req.method === 'GET') {
      json(res, 200, { fault: proxy().fault() })
    } else if (route === 'fault' && req.method === 'PUT') {
      withJson(req, res, body => {
        const fault = (body as { fault?: unknown } | null)?.fault
        if (
          fault !== null &&
          (typeof fault !== 'string' || !SERVER_FAULTS.includes(fault))
        ) {
          json(res, 400, {
            error: `fault is null or one of ${SERVER_FAULTS.join(', ')}`
          })
          return
        }
        proxy().setFault(fault)
        json(res, 200, { fault })
      })
    } else if (route === 'errors' && req.method === 'GET') {
      json(res, 200, { errors: proxy().errors.filter(row => row.at >= since) })
    } else if (route === 'injections' && req.method === 'GET') {
      json(res, 200, {
        injections: proxy().injections.filter(row => row.at >= since)
      })
    } else if (route === 'api-log' && req.method === 'GET') {
      apiLogRoute(res, apiLog, since)
    } else if ((route === 'mail' || route === 'push') && req.method === 'GET') {
      captureRoute(route, res, captures, url, since)
    } else if (rules != null && rulesRoute(rules, route, req, res)) {
      // Answered by the rules.
    } else if (
      recording != null &&
      recordingRoute(recording, route, req, res)
    ) {
      // Answered by the recording.
    } else if (route === 'caller' && req.method === 'GET') {
      json(res, 200, { address: callerAddress(req) ?? null })
    } else if (route === 'valkey' && req.method === 'GET') {
      valkeyRoute(res, url, valkey)
    } else if (
      (route === 'logs/collector' && req.method === 'GET') ||
      (route === 'logs/search' && req.method === 'POST')
    ) {
      logsRoute(route, req, res, logs)
    } else if (route === 'seed' && req.method === 'POST') {
      seedRoute(req, res, seed)
    } else if (
      (route === 'sql' || route === 'rate-limits') &&
      req.method === 'POST'
    ) {
      databaseRoute(route, req, res, database)
    } else if (route === 'remux' && req.method === 'POST') {
      remuxRoute(req, res, remux)
    } else if (route.startsWith('pages') && pages == null) {
      json(res, 404, { error: 'this fault server has no pages stand-in' })
    } else if (route === 'pages' && req.method === 'GET') {
      json(res, 200, pages!.view())
    } else if (route === 'pages' && req.method === 'PUT') {
      withJson(req, res, body => {
        const problem = scriptProblem(body)
        if (problem != null) {
          json(res, 400, { error: problem })
          return
        }
        pages!.setScript(body as Record<string, PageScript>)
        json(res, 200, pages!.view())
      })
    } else if (route === 'pages/requests' && req.method === 'GET') {
      json(res, 200, { requests: pages!.since(since) })
    } else if (route === 'jev' && jev == null) {
      json(res, 404, { error: 'this fault server has no Jev stand-in' })
    } else if (route === 'jev' && req.method === 'GET') {
      json(res, 200, jev!.view())
    } else if (route === 'jev' && req.method === 'PUT') {
      withJson(req, res, body => {
        let control
        try {
          control = asJevControl(body)
        } catch (error) {
          json(res, 400, { error: (error as Error).message })
          return
        }
        json(res, 200, jev!.set(control))
      })
    } else if (route === 'google' && google == null) {
      json(res, 404, { error: 'this fault server has no Google stand-in' })
    } else if (route === 'google' && req.method === 'GET') {
      json(res, 200, google!.view())
    } else if (route === 'google' && req.method === 'PUT') {
      withJson(req, res, body => {
        let control
        try {
          control = asGoogleControl(body)
        } catch (error) {
          json(res, 400, { error: (error as Error).message })
          return
        }
        json(res, 200, google!.set(control))
      })
    } else if (
      standIns == null ||
      !standInRoute(standIns, route, req, res, url)
    ) {
      json(res, 404, { error: `no route ${req.method} ${url.pathname}` })
    }
    return true
  }
}

export interface FaultServerOptions {
  listen: { host: string; port: number }
  target: string
  places?: { host: string; port: number }
  setMapProfile?: ReturnType<typeof mapSettings>
  readLivePlaces?: () => ReturnType<typeof readLivePlacesProfile>
  token: string
  /**
   * The stack's Google sign-in settings, for the stand-in on the Places
   * listener; without them its routes answer 404 and the health check names
   * no `google-sign-in`.
   */
  google?: GoogleClient
  /** The stand-ins' ports, their own fixed ones by default (tests use 0). */
  modelPort?: number
  speechPort?: number
  /** Seeds worlds for `POST /__e2e/seed`; without it the route answers 501. */
  seed?: Seeder
  /** The stack's database, for `sql` and `rate-limits`; without it they answer 501. */
  database?: StackDatabase
  /** Makes the `remux` route's handler on the server's pages; without it the route answers 501. */
  remux?: (pages: PagesStandIn) => RemuxHandler
  /** The API's log file, for `api-log`; without it the route answers 501. */
  apiLog?: string
  /** The stack's Valkey, for `valkey`; without it the route answers 501. */
  valkey?: ValkeyReader
  /**
   * The mail capture's SMTP listener and the certificate its STARTTLS
   * offers (`mailCapture.ts`); without it `mail` answers 501 and the health
   * check names no `mail-capture`. A captured sign-in code is also written
   * to `apiLog`, as the server logged it before it had mail to send.
   */
  mail?: {
    host?: string
    port: number
    tls?: { cert: string | Buffer; key: string | Buffer }
  }
  /**
   * The server's push log (`push.logFile`), for `push`; without it the route
   * answers 501 and the health check names no `push-capture`.
   */
  pushLog?: string
  /**
   * The stack's log collector's directory (`/srv/e2e/logs`): when its
   * `search.json` is there the fault server runs the collector's OpenSearch
   * stand-in (`openSearchStandIn.ts`), and the `logs` routes read its
   * `config.json`. Without it, or with neither file, both routes answer 404.
   */
  logs?: string
  /**
   * The fault server's own log, its standard output by default: one line
   * for each request to a logged route (`requestLogLine`), so how often the
   * scoring outbox sent an edit, a play's tags changed or the app sent
   * analytics, and what each was answered, can be read back after a run.
   */
  log?: (line: string) => void
}

export async function startFaultServer(
  options: FaultServerOptions,
  jev: JevStub = new JevStub()
): Promise<{
  proxy: FaultProxy
  placesUrl?: string
  jev?: JevStub
  standIns?: StandIns
  pages: PagesStandIn
  captures: Captures
  /** The mail capture's port, when it listens. */
  mailPort?: number
  /** The log collector's OpenSearch stand-in, when it listens. */
  search?: OpenSearchStandIn
  close: () => Promise<void>
}> {
  if (options.token.length < 32) throw new Error('the stack token is too short')
  // The routes are made before the proxy they answer for, so they find it here.
  const holder: { proxy?: FaultProxy } = {}
  const current = (): FaultProxy => {
    if (holder.proxy == null) throw new Error('the fault proxy has not started')
    return holder.proxy
  }
  // On a stack, beside the Places stand-in: the scripted model, the
  // recogniser, the read delay and the request log (`standIns.ts`).
  const standIns =
    options.places == null
      ? undefined
      : await startStandIns({
          setMapProfile: options.setMapProfile,
          readLivePlaces: options.readLivePlaces,
          ...(options.modelPort == null
            ? {}
            : { modelPort: options.modelPort }),
          ...(options.speechPort == null
            ? {}
            : { speechPort: options.speechPort })
        })
  // It answers on the Places listener, so only with one.
  const google =
    options.places == null || options.google == null
      ? undefined
      : new GoogleStandIn(options.google)
  const pages = new PagesStandIn()
  const apiLog =
    options.apiLog == null ? undefined : new ApiLogTail(options.apiLog)
  const captures: Captures = {}
  let smtp: SmtpCapture | undefined
  if (options.mail != null) {
    const store = new MailStore()
    try {
      smtp = await startSmtpCapture({
        host: options.mail.host ?? '127.0.0.1',
        port: options.mail.port,
        ...(options.mail.tls == null ? {} : { tls: options.mail.tls }),
        store,
        ...(options.apiLog == null
          ? {}
          : { onMail: signInLogger(options.apiLog) })
      })
      captures.mail = store
    } catch (error) {
      // The rest of the fault server still serves; its health names no mail capture.
      console.error(`mail capture: not listening: ${String(error)}`)
    }
  }
  if (options.pushLog != null) captures.push = new PushCapture(options.pushLog)
  // Every rule's match and settlement is an event of the recording.
  const recording = new ChatRecording()
  const rules = new RequestRules({
    onEvent: event => {
      recording.rule(event)
    }
  })
  // The collector's store, which the collector calls as it starts, after this server.
  let search: OpenSearchStandIn | undefined
  const searchConfig =
    options.logs == null ? undefined : join(options.logs, 'search.json')
  if (searchConfig != null && existsSync(searchConfig)) {
    try {
      search = await startOpenSearchStandIn(readStandInConfig(searchConfig))
    } catch (error) {
      // The rest of the fault server still serves; the collector will not start.
      console.error(`OpenSearch stand-in: not listening: ${String(error)}`)
    }
  }
  const stream = new StreamInjector({
    target: options.target,
    injections: () => current().injections,
    log: line => {
      ;(options.log ?? console.log)(line)
    }
  })
  const proxy = await startFaultProxy({
    target: options.target,
    host: options.listen.host,
    port: options.listen.port,
    logRequest: row => {
      ;(options.log ?? console.log)(requestLogLine(row))
    },
    // The Jev stand-in answers on the Places listener, so only with one.
    control: controlRoutes(
      current,
      options.token,
      options.places == null ? undefined : jev,
      standIns,
      options.seed,
      pages,
      options.database,
      options.remux?.(pages),
      apiLog,
      captures,
      options.valkey,
      rules,
      recording,
      options.logs == null ? undefined : collectorLink(options.logs),
      stream,
      google
    ),
    rules,
    recording,
    stream,
    ...(standIns == null
      ? {}
      : {
          scoringOutage: standIns.scoringOutage,
          gate: (req, res, resume) =>
            refuseRequest(standIns, req, res) ||
            gateEvent(standIns, req, res, resume),
          delay: path => delayFor(standIns, path),
          onRequest: (method, path) => {
            logForwarded(standIns, method, path)
          }
        })
  })
  holder.proxy = proxy
  const places =
    options.places == null
      ? undefined
      : await startPlacesStub(
          options.places.host,
          PLACES_ANSWERS,
          options.places.port,
          jev,
          standIns == null ? undefined : placesOverride(standIns),
          google
        )
  return {
    proxy,
    ...(places == null ? {} : { placesUrl: places.url, jev }),
    ...(standIns == null ? {} : { standIns }),
    pages,
    captures,
    ...(smtp == null ? {} : { mailPort: smtp.port }),
    ...(search == null ? {} : { search }),
    close: async () => {
      await search?.close()
      apiLog?.close()
      captures.push?.close()
      await smtp?.close()
      places?.server.close()
      await standIns?.close()
      await options.database?.close()
      await options.valkey?.close()
      await proxy.close()
    }
  }
}

/** `host:port`. */
export function hostPort(
  value: string,
  flag: string
): { host: string; port: number } {
  const at = value.lastIndexOf(':')
  const port = Number(value.slice(at + 1))
  if (at < 1 || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${flag} wants host:port, not ${value}`)
  }
  return { host: value.slice(0, at), port }
}

/**
 * The captures the checkout's `serverConfig.json` is wired to, as
 * `stackConfig.ts` wrote it (`captureOf`), with the mail capture's
 * certificate and key read: none for a checkout with no such config, or
 * one whose files cannot be read, which is said on standard error.
 */
export function capturesFromConfig(
  checkout: string,
  read: (file: string) => string = file => readFileSync(file, 'utf8')
): Pick<FaultServerOptions, 'mail' | 'pushLog'> {
  const file = join(checkout, 'serverConfig.json')
  if (!existsSync(file)) return {}
  let config: unknown
  try {
    config = JSON.parse(read(file))
  } catch (error) {
    console.error(`captures: ${file} cannot be read: ${String(error)}`)
    return {}
  }
  const wired = captureOf(config, checkout)
  let mail: FaultServerOptions['mail']
  if (wired.mail != null) {
    try {
      mail = {
        port: wired.mail.port,
        tls: { cert: read(wired.mail.cert), key: read(wired.mail.key) }
      }
    } catch (error) {
      console.error(
        `mail capture: its certificate cannot be read: ${String(error)}`
      )
    }
  }
  return {
    ...(mail == null ? {} : { mail }),
    ...(wired.pushLog == null ? {} : { pushLog: wired.pushLog })
  }
}

/** The stack's Google sign-in settings, when its serverConfig.json names the stand-in at `places`. */
export function googleFromConfig(
  checkout: string,
  places: string
): Pick<FaultServerOptions, 'google'> {
  let config: unknown
  try {
    config = JSON.parse(
      readFileSync(join(checkout, 'serverConfig.json'), 'utf8')
    )
  } catch {
    return {}
  }
  const google = googleClientOf(config, places)
  return google == null ? {} : { google }
}

/** The stack's Valkey, as its checkout's serverConfig.json names it (`redis.url`), or none. */
export function valkeyFromConfig(checkout: string): { valkey?: ValkeyReader } {
  let url: unknown
  try {
    const config = JSON.parse(
      readFileSync(join(checkout, 'serverConfig.json'), 'utf8')
    ) as { redis?: { url?: unknown } }
    url = config.redis?.url
  } catch {
    return {}
  }
  return typeof url === 'string' && url !== ''
    ? { valkey: valkeyReader(url) }
    : {}
}

/**
 * The command line's options. With `DATABASE_URL` set, the seed route seeds
 * that database from the checkout the server runs from (`--checkout`, by
 * default the working directory). The API's log is `--api-log`, by default
 * `log/api.log` beside the checkout, where a pool stack's API unit appends
 * its output (`/srv/e2e/log/api.log` beside `/srv/e2e/app`). The log
 * collector's directory is `--logs`, by default `logs` beside the checkout
 * (`/srv/e2e/logs`), where log-collector's deploy writes its configs. The
 * mail and push captures are whatever the checkout's `serverConfig.json`
 * sends to (`capturesFromConfig`).
 */
export function parseFaultServerArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd()
): FaultServerOptions {
  const values: Record<string, string> = {}
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]
    if (
      ![
        '--listen',
        '--target',
        '--places',
        '--token-file',
        '--checkout',
        '--api-log',
        '--logs'
      ].includes(flag) ||
      argv[i + 1] == null
    ) {
      throw new Error(`unknown or empty option ${flag}`)
    }
    values[flag] = argv[i + 1]
  }
  for (const flag of ['--listen', '--target', '--token-file']) {
    if (values[flag] == null) throw new Error(`${flag} is needed`)
  }
  const checkout = values['--checkout'] ?? cwd
  const database =
    env.DATABASE_URL == null || env.DATABASE_URL === ''
      ? undefined
      : stackDatabase(env.DATABASE_URL)
  return {
    listen: hostPort(values['--listen'], '--listen'),
    target: values['--target'],
    ...(values['--places'] == null
      ? {}
      : {
          places: hostPort(values['--places'], '--places'),
          readLivePlaces: () =>
            readLivePlacesProfile(join(checkout, 'serverConfig.json')),
          setMapProfile: mapSettings(
            join(checkout, 'serverConfig.json'),
            values['--places']
          )
        }),
    token: readFileSync(values['--token-file'], 'utf8').trim(),
    apiLog: values['--api-log'] ?? join(checkout, '..', 'log', 'api.log'),
    logs: values['--logs'] ?? join(checkout, '..', 'logs'),
    ...(values['--places'] == null
      ? {}
      : googleFromConfig(checkout, values['--places'])),
    ...valkeyFromConfig(checkout),
    ...(database == null
      ? {}
      : {
          seed: fixtureSeeder(checkout, env.DATABASE_URL!),
          database
        }),
    // The media work reads the checkout's own server config, for its Space and FFmpeg.
    remux: pages =>
      stackRemux(
        checkout,
        database,
        pages,
        stackMediaFamily(checkout, database, env, pages)
      ),
    ...capturesFromConfig(checkout)
  }
}

/**
 * The `remux` route's actions beside its own: the fake broadcaster
 * (`broadcast.ts`), the catalogue's test pattern and recordings
 * (`stackMedia.ts`), the test pattern sent live (`testPatternLive.ts`, which
 * answers `broadcast-status` and `broadcast-stop` for its own ids too), and
 * small generated files (`generatedMedia.ts`).
 */
export function stackMediaFamily(
  checkout: string,
  database: StackDatabase | undefined,
  env: { DATABASE_URL?: string; E2E_MEDIA_BUCKET?: string },
  pages: PagesStandIn
): RemuxActions {
  const databaseUrl = env.DATABASE_URL
  const config = (): ReturnType<typeof stackServerConfig> =>
    stackServerConfig(checkout)
  const catalogue = (): MediaCatalogue =>
    readCatalogue(checkout, env.E2E_MEDIA_BUCKET)
  const index = indexReader(
    catalogue,
    async (input, init) => await fetch(input, init)
  )
  const broadcasts = stackBroadcasts(checkout, config)
  return {
    ...broadcasts,
    ...stackCatalogueMedia({
      catalogue,
      config,
      ...(database == null ? {} : { database }),
      ...(databaseUrl == null || databaseUrl === '' ? {} : { databaseUrl }),
      index,
      run: runBelowTheStack
    }),
    ...stackGeneratedMedia({ pages, config, run: runBelowTheStack }),
    ...stackTestPatternLive({ catalogue, index, config, broadcasts })
  }
}

if (require.main === module) {
  startFaultServer(parseFaultServerArgs(process.argv.slice(2))).then(
    started => {
      console.log(
        `fault server on ${started.proxy.url}${started.placesUrl == null ? '' : `, Places and Jev on ${started.placesUrl}`}${started.mailPort == null ? '' : `, mail capture on ${started.mailPort}`}${started.captures.push == null ? '' : `, push capture from ${started.captures.push.path}`}`
      )
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(1)
    }
  )
}
