import {
  createServer,
  type IncomingMessage,
  request as httpRequest,
  type Server,
  type ServerResponse
} from 'node:http'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'

import { sendReply, upstreamFailed } from '../core/forward'
import type { ServerError } from '../core/invariants'
import { PersonLookup } from './requestPerson'
import type { RequestRules } from './requestRules'
import type { ScoringOutage } from './scoringOutage'

/**
 * Sits between the app and a server, recording every 5xx, and breaking the matched
 * routes when a fault is named. With none it only records. The fault can be
 * changed while it runs (`setFault`), from the next request on.
 */
export interface FaultProxyOptions {
  target: string
  scoringOutage?: ScoringOutage
  fault?: string
  match?: RegExp
  host?: string
  port?: number
  /** Answers a request first; true when it did, so the proxy leaves it. */
  control?: (req: IncomingMessage, res: ServerResponse) => boolean
  /** A game-specific test gate may answer or resume a single event POST. */
  gate?: (
    req: IncomingMessage,
    res: ServerResponse,
    resume: () => void
  ) => boolean
  /** How long to hold a request for this path before handling it; none by default. */
  delay?: (path: string) => number
  /** Told of each request the proxy handles, with its path. */
  onRequest?: (method: string, path: string) => void
  /**
   * Told of each request to a logged route (`LOGGED_ROUTES`) once it is
   * answered or its connection closes, whoever answered it (the API, a
   * fault, a gate or a stand-in), for the fault server's log
   * (`watchLoggedRequest`).
   */
  logRequest?: (row: LoggedRequest) => void
  /**
   * Request rules (`requestRules.ts`), asked about each request after the
   * gates and before the delay, and about each socket upgrade; none by default.
   */
  rules?: RequestRules
  /** Who a request is, for a rule that names a person; one asking `target` by default. */
  persons?: PersonLookup
}

/** A route whose every request is a line of the fault server's log. */
export interface LoggedRoute {
  /** The line's first word. */
  name: string
  /** Its path under the API's prefix, without the query. */
  path: RegExp
  /** The methods logged; every one when absent. */
  methods?: string[]
}

/**
 * The routes the fault server logs each request to. A game's events route
 * (`src/server/routes/events.ts`) is where the scoring outbox sends its
 * edits (POST) and a game's plays are read (GET); a game's tags route, in
 * the same file, is where a play's tags are put and taken off (PUT and
 * DELETE `/games/:gameId/tags/:targetId`); the analytics route
 * (`src/server/observability/routes.ts`) is where the app sends its events.
 */
export const LOGGED_ROUTES: LoggedRoute[] = [
  { name: 'events', path: /^\/api\/v1\/games\/[^/]+\/events$/ },
  { name: 'tags', path: /^\/api\/v1\/games\/[^/]+\/tags(?:\/[^/]+)?$/ },
  {
    name: 'analytics',
    path: /^\/api\/v1\/analytics\/events$/,
    methods: ['POST']
  }
]

/** The logged route a request is for, or undefined for any other. */
export function loggedRoute(
  method: string,
  path: string,
  routes: LoggedRoute[] = LOGGED_ROUTES
): LoggedRoute | undefined {
  return routes.find(
    route =>
      route.path.test(path) &&
      (route.methods == null || route.methods.includes(method))
  )
}

/** One request to a logged route, as the fault server logs it. */
export interface LoggedRequest {
  /** The logged route's name. */
  route: string
  /** When it reached the proxy, in ms. */
  at: number
  method: string
  /** Without its query. */
  path: string
  /** What it was answered, or 0 when its connection closed unanswered. */
  status: number
  /** From its arrival to its answer's end, or to the close. */
  ms: number
}

/**
 * Tells `log` of `req` once `res` is done, when it is for a logged route;
 * any other request is left alone.
 */
export function watchLoggedRequest(
  req: IncomingMessage,
  res: ServerResponse,
  log: (row: LoggedRequest) => void,
  now: () => number = Date.now,
  routes: LoggedRoute[] = LOGGED_ROUTES
): void {
  const method = req.method ?? 'GET'
  const path = new URL(req.url ?? '/', 'http://proxy').pathname
  const route = loggedRoute(method, path, routes)
  if (route == null) return
  const at = now()
  res.once('close', () => {
    log({
      route: route.name,
      at,
      method,
      path,
      status: res.writableFinished ? res.statusCode : 0,
      ms: now() - at
    })
  })
}

/** A logged request as one short line of the fault server's log: no headers or bodies. */
export function requestLogLine(row: LoggedRequest): string {
  return `${row.route} ${row.method} ${row.path} ${row.status} ${row.ms}ms at ${new Date(row.at).toISOString()}`
}

export interface FaultProxy {
  url: string
  port: number
  errors: ServerError[]
  /** What the proxy broke on purpose. */
  injections: Array<{ at: number; fault: string; path: string }>
  /** The fault it applies now, or null for none. */
  fault: () => string | null
  setFault: (fault: string | null) => void
  close: () => Promise<void>
}

const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE']
/** Sign-in stays up by default, so a fault reaches the screens a scenario checks. */
const API_BUT_SIGN_IN = /^\/api(?!\/v1\/auth(?:\/|$))(?:\/|$)/
const SHOWN_TEXT = /name|title|label|venue/i
const SHOWN_NUMBER = /score|count|runs/i

/** Changes what a person would read, and leaves ids and states the app needs alone. */
export function corruptShown(value: unknown, key = ''): unknown {
  if (typeof value === 'string' && SHOWN_TEXT.test(key)) {
    return 'Corrupted'
  }
  if (typeof value === 'number' && SHOWN_NUMBER.test(key)) return value + 1
  if (Array.isArray(value)) return value.map(row => corruptShown(row, key))
  if (value != null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([name, row]) => [
        name,
        corruptShown(row, name)
      ])
    )
  }
  return value
}

export async function startFaultProxy(
  options: FaultProxyOptions
): Promise<FaultProxy> {
  let fault: string | null = options.fault ?? null
  const match = options.match ?? API_BUT_SIGN_IN
  const target = new URL(options.target)
  const errors: ServerError[] = []
  const injections: FaultProxy['injections'] = []
  const held = new Set<ServerResponse>()
  const open = new Set<Duplex>()
  /** The app's side of each upgraded connection, by the path it asked for. */
  const upgraded = new Map<Duplex, string>()
  const rules = options.rules
  const persons =
    rules == null
      ? undefined
      : (options.persons ?? new PersonLookup({ target: options.target }))

  const inject = (req: IncomingMessage): void => {
    injections.push({
      at: Date.now(),
      fault: fault ?? '',
      path: req.url ?? '/'
    })
  }
  const record = (
    req: IncomingMessage,
    status: number,
    cause?: string
  ): void => {
    errors.push({
      at: Date.now(),
      method: req.method ?? 'GET',
      path: req.url ?? '/',
      status,
      ...(cause == null ? {} : { cause })
    })
  }

  const forward = (
    req: IncomingMessage,
    res: ServerResponse,
    alter: boolean
  ): void => {
    // The app's own Host goes through: the server reads it for app links
    // (/tv-login, the association files), which answer only for their host.
    const headers = { ...req.headers, host: req.headers.host ?? target.host }
    if (alter) delete headers['accept-encoding']
    const upstream = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
        // A fresh connection each time: a kept-alive one the server closes
        // as it idles out (5 s, the app's analytics interval too) fails the
        // next request sent on it with a 502 nobody caused.
        agent: false
      },
      reply => {
        const status = reply.statusCode ?? 502
        if (status >= 500) record(req, status)
        const isJson = String(reply.headers['content-type']).includes('json')
        if (!alter || !isJson) {
          sendReply(reply, res, status)
          return
        }
        const chunks: Buffer[] = []
        reply.on('error', () => {
          upstreamFailed(res)
        })
        reply.on('data', (chunk: Buffer) => chunks.push(chunk))
        reply.on('end', () => {
          let body = Buffer.concat(chunks)
          try {
            body = Buffer.from(
              JSON.stringify(corruptShown(JSON.parse(body.toString())))
            )
            inject(req)
          } catch {
            // Not JSON after all: it goes through as it came.
          }
          const out = { ...reply.headers, 'content-length': body.length }
          delete out['transfer-encoding']
          res.writeHead(status, out)
          res.end(body)
        })
      }
    )
    upstream.on('error', (error: NodeJS.ErrnoException) => {
      record(req, 502, error.code ?? error.message)
      upstreamFailed(res)
    })
    req.pipe(upstream)
  }

  const server: Server = createServer((req, res) => {
    if (options.logRequest != null)
      watchLoggedRequest(req, res, options.logRequest)
    if (
      options.control?.(req, res) === true ||
      options.scoringOutage?.request(req) === true
    )
      return
    const path = new URL(req.url ?? '/', 'http://proxy').pathname
    options.onRequest?.(req.method ?? 'GET', path)
    if (
      options.gate?.(req, res, () => {
        applyRules(req, res, () => {
          handle(req, res, path)
        })
      }) === true
    )
      return
    applyRules(req, res, () => {
      const ms = options.delay?.(path) ?? 0
      if (ms > 0) {
        setTimeout(() => {
          handle(req, res, path)
        }, ms)
        return
      }
      handle(req, res, path)
    })
  })

  /**
   * Finds who a request is when a rule needs it, then lets a claimed rule
   * act on it; `next` takes any request no rule claims, and a held one its
   * rule forwards. A request whose client closes while it is looked up is
   * left alone.
   */
  function applyRules(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ): void {
    const request = rules?.classOf(req.method ?? 'GET', req.url ?? '/')
    if (rules == null || request == null || request.class === 'socket') {
      next()
      return
    }
    const candidates = rules.candidates(request)
    if (candidates.length === 0) {
      next()
      return
    }
    const claim = (person: string | null): void => {
      const rule = rules.claim(request, person)
      if (rule == null) next()
      else rules.act(rule, request, person, req, res, next)
    }
    if (!candidates.some(rule => rule.person != null)) {
      claim(null)
      return
    }
    let gone = false
    res.once('close', () => {
      gone = true
    })
    persons!
      .person(req.headers)
      .then(person => {
        if (!gone) claim(person)
      })
      .catch(() => {
        res.destroy()
      })
  }

  function handle(
    req: IncomingMessage,
    res: ServerResponse,
    path: string
  ): void {
    const matched = match.test(path)
    if (matched && fault === 'api-500') {
      inject(req)
      record(req, 500)
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end('{"error":"injected"}')
      return
    }
    if (matched && fault === 'api-hang') {
      inject(req)
      held.add(res)
      return
    }
    if (matched && fault === 'api-garbage') {
      inject(req)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('<<<not json>>>')
      return
    }
    if (matched && fault === 'not-saved' && WRITES.includes(req.method ?? '')) {
      inject(req)
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    forward(req, res, matched && fault === 'wrong-data')
  }

  /** Whether `socket-drop` drops a socket on this path. */
  const drops = (path: string): boolean => !path.startsWith('/api/v1/none')

  server.on('upgrade', (req, socket, head) => {
    if (options.scoringOutage?.socket(req, socket) === true) return
    open.add(socket)
    const path = new URL(req.url ?? '/', 'http://proxy').pathname
    upgraded.set(socket, path)
    socket.on('close', () => {
      open.delete(socket)
      upgraded.delete(socket)
    })
    if (fault === 'socket-drop' && drops(path)) {
      inject(req)
      socket.destroy()
      return
    }
    const request = rules?.classOf(req.method ?? 'GET', req.url ?? '/')
    const candidates =
      request?.class === 'socket' ? rules!.candidates(request) : []
    if (candidates.length === 0) {
      pipeUpstream(req, socket, [head])
      return
    }
    // A client gone before the upstream is piped must not throw.
    socket.on('error', () => socket.destroy())
    const claim = (person: string | null, sent: Buffer[]): void => {
      const rule = rules!.claim(request!, person)
      if (rule == null) pipeUpstream(req, socket, sent)
      else rules!.refuseUpgrade(rule, socket)
    }
    if (!candidates.some(rule => rule.person != null)) {
      claim(null, [head])
      return
    }
    // What the client sends while it is looked up is kept for the upstream,
    // and reading it is how a client that closes meanwhile is seen.
    const sent = [head]
    let gone = false
    const keep = (chunk: Buffer): void => {
      sent.push(chunk)
    }
    const left = (): void => {
      gone = true
    }
    socket.on('data', keep)
    socket.once('end', left)
    socket.once('close', left)
    persons!
      .person(req.headers)
      .then(person => {
        socket.off('data', keep)
        socket.off('end', left)
        socket.off('close', left)
        socket.pause()
        if (gone || socket.destroyed) {
          socket.destroy()
          return
        }
        claim(person, sent)
      })
      .catch(() => {
        socket.destroy()
      })
  })

  /** Connects an upgrade to the upstream, sending it `sent` first, and pipes the two. */
  function pipeUpstream(
    req: IncomingMessage,
    socket: Duplex,
    sent: Buffer[]
  ): void {
    const upstream = connect(Number(target.port), target.hostname, () => {
      const lines = Object.entries(req.headers)
        .map(([name, value]) => `${name}: ${String(value)}`)
        .join('\r\n')
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines}\r\n\r\n`)
      for (const chunk of sent) upstream.write(chunk)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    // Each side ends with the other, and both are closed with the proxy.
    open.add(upstream)
    upstream.on('close', () => {
      open.delete(upstream)
      socket.destroy()
    })
    socket.on('close', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  }

  const host = options.host ?? '127.0.0.1'
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, host, resolve)
  })
  const { port } = server.address() as { port: number }
  return {
    url: `http://${host}:${port}`,
    port,
    errors,
    injections,
    fault: () => fault,
    setFault: next => {
      fault = next
      // A socket open when socket-drop is set is dropped then, as every one
      // asked for after it is refused.
      if (next === 'socket-drop')
        for (const [socket, path] of upgraded)
          if (drops(path)) {
            injections.push({ at: Date.now(), fault: next, path })
            socket.destroy()
          }
      // Requests api-hang was holding are let go once it is not the fault.
      if (next !== 'api-hang') {
        for (const res of held) res.destroy()
        held.clear()
      }
    },
    close: async () => {
      for (const res of held) res.destroy()
      for (const socket of open) socket.destroy()
      server.closeAllConnections()
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
      })
    }
  }
}
