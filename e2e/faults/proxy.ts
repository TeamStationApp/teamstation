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
   * Told of each request to a game's events route once it is answered or
   * its connection closes, whoever answered it (the API, a fault, a gate or
   * a stand-in), for the fault server's log (`watchEventsRequest`).
   */
  logEvents?: (row: EventsRequest) => void
}

/**
 * A game's events route, under the API's prefix: `/games/:gameId/events`
 * in `src/server/routes/events.ts`, where the scoring outbox sends its
 * edits (POST) and a game's plays are read (GET).
 */
export const EVENTS_ROUTE = /^\/api\/v1\/games\/[^/]+\/events$/

/** One request to a game's events route, as the fault server logs it. */
export interface EventsRequest {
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
 * Tells `log` of `req` once `res` is done, when it is for a game's events
 * route; any other request is left alone.
 */
export function watchEventsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  log: (row: EventsRequest) => void,
  now: () => number = Date.now
): void {
  const path = new URL(req.url ?? '/', 'http://proxy').pathname
  if (!EVENTS_ROUTE.test(path)) return
  const at = now()
  res.once('close', () => {
    log({
      at,
      method: req.method ?? 'GET',
      path,
      status: res.writableFinished ? res.statusCode : 0,
      ms: now() - at
    })
  })
}

/** An events request as one short line of the fault server's log: no headers or bodies. */
export function eventsLogLine(row: EventsRequest): string {
  const status = row.status === 0 ? 'unanswered' : String(row.status)
  return `events ${row.method} ${row.path} ${status} ${row.ms}ms at ${new Date(row.at).toISOString()}`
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
    const headers = { ...req.headers, host: target.host }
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
    if (options.logEvents != null)
      watchEventsRequest(req, res, options.logEvents)
    if (
      options.control?.(req, res) === true ||
      options.scoringOutage?.request(req) === true
    )
      return
    const path = new URL(req.url ?? '/', 'http://proxy').pathname
    options.onRequest?.(req.method ?? 'GET', path)
    if (
      options.gate?.(req, res, () => {
        handle(req, res, path)
      }) === true
    )
      return
    const ms = options.delay?.(path) ?? 0
    if (ms > 0) {
      setTimeout(() => {
        handle(req, res, path)
      }, ms)
      return
    }
    handle(req, res, path)
  })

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
    const upstream = connect(Number(target.port), target.hostname, () => {
      const lines = Object.entries(req.headers)
        .map(([name, value]) => `${name}: ${String(value)}`)
        .join('\r\n')
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines}\r\n\r\n`)
      upstream.write(head)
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
  })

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
