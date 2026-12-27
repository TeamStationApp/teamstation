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
import type { ChatRecording } from './chatRecording'
import { PersonLookup } from './requestPerson'
import {
  type ClassedRequest,
  REQUEST_CLASSES,
  requestClass,
  type RequestRules,
  withoutFields
} from './requestRules'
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
  /**
   * The recording (`chatRecording.ts`): told of each history page answered,
   * each attachment asked for and each socket piped; none by default.
   */
  recording?: ChatRecording
  /** Who a request is, for a rule or the recording; one asking `target` by default. */
  persons?: PersonLookup
  /**
   * The stream injector (`streamFaults.ts`), described by shape so this file
   * imports nothing for it. It is offered each matched GET while a fault is
   * set, with the path without its query and a `record` that adds a path to
   * `injections`, and answers true when it took the request: it decides which
   * faults are its own. It is told of every fault change.
   */
  stream?: {
    answer: (
      req: IncomingMessage,
      res: ServerResponse,
      path: string,
      fault: string,
      record: (path: string) => void
    ) => boolean
    setFault: (fault: string | null) => void
  }
}

/** The largest history reply the recording reads; a longer one streams through unrecorded. */
export const MAX_RECORDED_REPLY_BYTES = 2 * 1024 * 1024

/** The classes the recording records every request of, so needs the person of. */
const RECORDED_CLASSES = new Set(['history', 'history-page', 'attachment'])

/** A history request whose reply the recording reads. */
interface HistoryTap {
  request: ClassedRequest
  person: string | null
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
  const recording = options.recording
  const persons =
    rules == null && recording == null
      ? undefined
      : (options.persons ??
        new PersonLookup({
          target: options.target,
          // A lookup that named nobody is why a person's rule missed a
          // request: the recording keeps it for the spec to name.
          onFailure: (failure, asker) => {
            recording?.personLookupFailed(failure, asker)
          }
        }))
  const classOf = (req: IncomingMessage): ClassedRequest | null => {
    const request =
      rules != null
        ? rules.classOf(req.method ?? 'GET', req.url ?? '/')
        : recording != null
          ? requestClass(req.method ?? 'GET', req.url ?? '/', REQUEST_CLASSES)
          : null
    const bytes = req.headers['content-length']
    return request == null || bytes == null
      ? request
      : { ...request, bytes: Number(bytes) }
  }
  /** The history requests whose replies are recorded, until they are forwarded. */
  const taps = new WeakMap<IncomingMessage, HistoryTap>()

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
  /** Records the path it is given as an injection, for the stream injector. */
  const recordInjection = (path: string): void => {
    injections.push({ at: Date.now(), fault: fault ?? '', path })
  }

  const forward = (
    req: IncomingMessage,
    res: ServerResponse,
    alter: boolean
  ): void => {
    // The app's own Host goes through: the server reads it for app links
    // (/tv-login, the association files), which answer only for their host.
    const headers = { ...req.headers, host: req.headers.host ?? target.host }
    const leftOut = rules?.leftOut(req)
    const change = alter || leftOut != null
    if (change) delete headers['accept-encoding']
    // A recorded history request always gets a full page: a conditional one
    // could be answered 304 with no body, and the page would go unrecorded.
    // So does one whose reply goes on without some of its fields.
    if (taps.has(req) || leftOut != null) {
      delete headers['if-none-match']
      delete headers['if-modified-since']
    }
    const upstream = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
        // A fresh connection each time: a kept-alive one the server closes,
        // as it does at a restart, fails the next request sent on it with a
        // 502 nobody caused.
        agent: false
      },
      reply => {
        const status = reply.statusCode ?? 502
        if (status >= 500) record(req, status)
        const isJson = String(reply.headers['content-type']).includes('json')
        const tap = taps.get(req)
        if (!change && isJson && tap != null) {
          recordReply(reply, res, status, tap)
          return
        }
        if (!change || !isJson) {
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
            const read: unknown = JSON.parse(body.toString())
            const kept = leftOut == null ? read : withoutFields(read, leftOut)
            body = Buffer.from(
              JSON.stringify(alter ? corruptShown(kept) : kept)
            )
            if (alter) inject(req)
          } catch {
            // Not JSON after all: it goes through as it came.
          }
          const out = { ...reply.headers, 'content-length': body.length }
          delete out['transfer-encoding']
          // The tag names the whole reply: with it the app would be answered
          // 304 later, and keep the one that lacks the fields.
          if (leftOut != null) {
            delete out.etag
            delete out['last-modified']
          }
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

  /**
   * Sends a history reply on as it comes, byte for byte, keeping a copy up
   * to `MAX_RECORDED_REPLY_BYTES` for the recording; a longer one, or one
   * that breaks off, is not recorded.
   */
  function recordReply(
    reply: IncomingMessage,
    res: ServerResponse,
    status: number,
    tap: HistoryTap
  ): void {
    const declared = Number(reply.headers['content-length'] ?? 0)
    const kept: Buffer[] = []
    let size = 0
    let over = declared > MAX_RECORDED_REPLY_BYTES
    reply.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_RECORDED_REPLY_BYTES) over = true
      if (!over) kept.push(chunk)
    })
    reply.on('end', () => {
      if (over) return
      recording!.historyPage({
        actorId: tap.person,
        conversationId: tap.request.conversation,
        query: tap.request.query,
        status,
        body: Buffer.concat(kept)
      })
    })
    sendReply(reply, res, status)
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
   * Finds who a request is when a rule or the recording needs it, records
   * it, then lets a claimed rule act on it; `next` takes any request no rule
   * claims, and a held one its rule forwards. A request whose client closes
   * while it is looked up is left alone.
   */
  function applyRules(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ): void {
    const request = classOf(req)
    if (request == null || request.class === 'socket') {
      next()
      return
    }
    const candidates = rules?.candidates(request) ?? []
    const recorded = recording != null && RECORDED_CLASSES.has(request.class)
    if (candidates.length === 0 && !recorded) {
      next()
      return
    }
    const claim = (person: string | null): void => {
      if (recording != null && request.class === 'attachment')
        recording.mediaRequest({
          actorId: person,
          method: request.method,
          path: request.path
        })
      if (recorded && request.class !== 'attachment')
        taps.set(req, { request, person })
      const rule = rules?.claim(request, person)
      if (rule == null) next()
      else rules!.act(rule, request, person, req, res, next)
    }
    // The recording names who asked, so with one the person is looked up
    // for every request it records or a rule may take.
    if (recording == null && !candidates.some(rule => rule.person != null)) {
      claim(null)
      return
    }
    let gone = false
    res.once('close', () => {
      gone = true
    })
    persons!
      .person(req.headers, request)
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
    if (
      matched &&
      fault != null &&
      req.method === 'GET' &&
      options.stream?.answer(req, res, path, fault, recordInjection) === true
    )
      return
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
    const request = classOf(req)
    const candidates =
      request?.class === 'socket' && rules != null
        ? rules.candidates(request)
        : []
    const recorded = recording != null && request?.class === 'socket'
    if (candidates.length === 0 && !recorded) {
      pipeUpstream(req, socket, [head], null)
      return
    }
    // A client gone before the upstream is piped must not throw.
    socket.on('error', () => socket.destroy())
    // What the client sends while it is looked up or held is kept for the
    // upstream, and reading it is how a client that leaves meanwhile is seen.
    const sent = [head]
    const keep = (chunk: Buffer): void => {
      sent.push(chunk)
    }
    const left = (): void => {
      socket.destroy()
    }
    socket.on('data', keep)
    socket.once('end', left)
    const claim = (person: string | null): void => {
      const pipe = (): void => {
        socket.off('data', keep)
        socket.off('end', left)
        socket.pause()
        pipeUpstream(req, socket, sent, person)
      }
      const rule = rules?.claim(request!, person)
      if (rule == null) pipe()
      else rules!.actUpgrade(rule, request!, person, socket, pipe)
    }
    if (!recorded && !candidates.some(rule => rule.person != null)) {
      claim(null)
      return
    }
    persons!
      .person(req.headers, request!)
      .then(person => {
        if (!socket.destroyed) claim(person)
      })
      .catch(() => {
        socket.destroy()
      })
  })

  /**
   * Connects an upgrade to the upstream, sending it `sent` first, and pipes
   * the two; the recording, when there is one, reads both as they pass.
   */
  function pipeUpstream(
    req: IncomingMessage,
    socket: Duplex,
    sent: Buffer[],
    person: string | null
  ): void {
    const upstream = connect(Number(target.port), target.hostname, () => {
      const lines = Object.entries(req.headers)
        .map(([name, value]) => `${name}: ${String(value)}`)
        .join('\r\n')
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines}\r\n\r\n`)
      for (const chunk of sent) upstream.write(chunk)
      if (recording != null && classOf(req)?.class === 'socket')
        recording.socket(req, socket, upstream, person, sent)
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
      options.stream?.setFault(next)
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
