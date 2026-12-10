import { randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

/**
 * The OpenSearch a stack's log collector (`src/logServer`, service
 * `log-collector`) stores its rows in, standing in for a real cluster. The
 * stack runs the real collector; only its store is this stand-in. It answers
 * exactly the calls `src/logServer/openSearch.ts` makes, over TLS on its own
 * certificate (the collector takes only an `https:` store it can verify),
 * and refuses with 401 any request whose Basic credentials are not its own,
 * as OpenSearch does:
 *
 *   GET  /_plugins/_ism/policies/<name>  the policy, or 404 before one is put
 *   PUT  /_plugins/_ism/policies/<name>  keeps it
 *   PUT  /_index_template/<name>         keeps it
 *   PUT  /<indexes>/_mapping             acknowledged
 *   POST /_bulk                          `index` and `create` actions, NDJSON
 *   POST /<indexes>/_search              the bounded query `searchQuery` makes:
 *                                        `range` and `term` filters, `size`,
 *                                        `sort`, and a `terms` aggregation
 *
 * Its documents are kept in memory and on disk, as lines of `store.ndjson`
 * under its config's `dir`, which it reads back when it starts again.
 *
 *   node -r sucrase/register e2e/faults/openSearchStandIn.ts --config <search.json>
 *
 * `search.json` is the deploy's (`/srv/e2e/logs/search.json` on a stack):
 * `{ listen, cert, key, username, password, dir }`, with `cert` and `key`
 * the PEM files' paths. The fault server starts it when that file exists.
 */

export interface StandInConfig {
  listen: { host: string; port: number }
  /** The certificate and key, PEM text. */
  cert: string
  key: string
  username: string
  password: string
  /** Where the documents are kept. */
  dir: string
}

/** The stand-in's config from its `search.json`, with the certificate and key read. */
export function readStandInConfig(
  file: string,
  read: (path: string) => string = path => readFileSync(path, 'utf8')
): StandInConfig {
  const raw = JSON.parse(read(file)) as Record<string, unknown>
  for (const key of ['listen', 'cert', 'key', 'username', 'password', 'dir']) {
    if (typeof raw[key] !== 'string' || raw[key] === '') {
      throw new Error(`${file}: ${key} is a non-empty string`)
    }
  }
  const listen = String(raw.listen)
  const at = listen.lastIndexOf(':')
  const port = Number(listen.slice(at + 1))
  if (at < 1 || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${file}: listen is host:port, not ${listen}`)
  }
  return {
    listen: { host: listen.slice(0, at), port },
    cert: read(String(raw.cert)),
    key: read(String(raw.key)),
    username: String(raw.username),
    password: String(raw.password),
    dir: String(raw.dir)
  }
}

type Source = Record<string, unknown>

/** One line of `store.ndjson`. */
type StoreLine =
  | { kind: 'policy'; name: string; value: unknown }
  | { kind: 'template'; name: string; value: unknown }
  | { kind: 'doc'; index: string; id: string; source: Source }

/** The stand-in's state: policies, templates and documents by index and id. */
export class SearchStore {
  readonly policies = new Map<string, unknown>()
  readonly templates = new Map<string, unknown>()
  readonly indexes = new Map<string, Map<string, Source>>()
  private readonly file: string | undefined

  /** With a `dir`, what is kept there is read back, and every change is written there. */
  constructor(dir?: string) {
    if (dir == null) return
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, 'store.ndjson')
    if (!existsSync(this.file)) return
    for (const text of readFileSync(this.file, 'utf8').split('\n')) {
      if (text.trim() === '') continue
      this.apply(JSON.parse(text) as StoreLine)
    }
  }

  private apply(line: StoreLine): boolean {
    if (line.kind === 'policy') this.policies.set(line.name, line.value)
    else if (line.kind === 'template') this.templates.set(line.name, line.value)
    else {
      const index = this.indexes.get(line.index) ?? new Map<string, Source>()
      this.indexes.set(line.index, index)
      const replaced = index.has(line.id)
      index.set(line.id, line.source)
      return replaced
    }
    return false
  }

  /** Applies a change and keeps it; true when it replaced a document. */
  write(line: StoreLine): boolean {
    return this.writeAll([line])[0]
  }

  /**
   * Applies changes and keeps them in one append, so a bulk of many
   * documents blocks the fault server's loop once; each true when it
   * replaced a document.
   */
  writeAll(lines: StoreLine[]): boolean[] {
    if (this.file != null && lines.length > 0)
      appendFileSync(
        this.file,
        lines.map(line => `${JSON.stringify(line)}\n`).join('')
      )
    return lines.map(line => this.apply(line))
  }

  /** The documents of every index `pattern` names (comma-separated, `*` wildcards). */
  documents(
    pattern: string
  ): Array<{ index: string; id: string; source: Source }> {
    const matchers = pattern.split(',').map(
      part =>
        new RegExp(
          `^${part
            .split('*')
            .map(text => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')}$`
        )
    )
    const found: Array<{ index: string; id: string; source: Source }> = []
    for (const [index, docs] of this.indexes) {
      if (!matchers.some(matcher => matcher.test(index))) continue
      for (const [id, source] of docs) found.push({ index, id, source })
    }
    return found
  }
}

/** A field of a document by its dotted path (`P.ec`). */
function fieldOf(source: Source, path: string): unknown {
  let value: unknown = source
  for (const part of path.split('.')) {
    if (value == null || typeof value !== 'object') return undefined
    value = (value as Record<string, unknown>)[part]
  }
  return value
}

/** Orders two field values, dates by their time, as OpenSearch orders a date field. */
function compare(a: unknown, b: unknown): number {
  const left = typeof a === 'string' ? Date.parse(a) : NaN
  const right = typeof b === 'string' ? Date.parse(b) : NaN
  if (Number.isFinite(left) && Number.isFinite(right)) return left - right
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b))
}

/** A query the stand-in does not answer, which OpenSearch would answer 400. */
export class QueryError extends Error {}

function matches(source: Source, clause: unknown): boolean {
  const entries = Object.entries((clause ?? {}) as Source)
  if (entries.length !== 1) {
    throw new QueryError('a query clause has exactly one kind')
  }
  const [[kind, spec]] = entries
  if (kind === 'match_all') return true
  if (kind === 'term' && spec != null && typeof spec === 'object') {
    return Object.entries(spec).every(([field, wanted]) => {
      const value =
        wanted != null && typeof wanted === 'object' && 'value' in wanted
          ? (wanted as { value: unknown }).value
          : wanted
      return fieldOf(source, field) === value
    })
  }
  if (kind === 'range' && spec != null && typeof spec === 'object') {
    return Object.entries(spec).every(([field, bounds]) => {
      const value = fieldOf(source, field)
      if (value == null) return false
      const { gte, gt, lte, lt } = (bounds ?? {}) as Record<string, unknown>
      return (
        (gte == null || compare(value, gte) >= 0) &&
        (gt == null || compare(value, gt) > 0) &&
        (lte == null || compare(value, lte) <= 0) &&
        (lt == null || compare(value, lt) < 0)
      )
    })
  }
  if (kind === 'bool' && spec != null && typeof spec === 'object') {
    const { filter, must, ...rest } = spec as Record<string, unknown>
    if (Object.keys(rest).length > 0) {
      throw new QueryError(
        `bool takes filter and must, not ${Object.keys(rest).join(', ')}`
      )
    }
    const all = [filter ?? [], must ?? []].flat()
    return all.every(inner => matches(source, inner))
  }
  throw new QueryError(`no query of kind ${kind}`)
}

/** What `POST /<indexes>/_search` answers for `body` over `store`'s documents. */
export function searchHits(
  store: SearchStore,
  pattern: string,
  body: unknown
): Record<string, unknown> {
  const request = (body ?? {}) as Record<string, unknown>
  const query = request.query ?? { match_all: {} }
  const found = store
    .documents(pattern)
    .filter(doc => matches(doc.source, query))
  const sort = Array.isArray(request.sort) ? request.sort : []
  for (const key of [...sort].reverse()) {
    const [[field, how]] = Object.entries(key as Source)
    const order =
      how != null && typeof how === 'object'
        ? (how as { order?: unknown }).order
        : how
    const sign = order === 'desc' ? -1 : 1
    found.sort(
      (a, b) =>
        sign * compare(fieldOf(a.source, field), fieldOf(b.source, field))
    )
  }
  const size = typeof request.size === 'number' ? request.size : 10
  const answer: Record<string, unknown> = {
    took: 0,
    timed_out: false,
    hits: {
      total: { value: found.length, relation: 'eq' },
      hits: found.slice(0, size).map(doc => ({
        _index: doc.index,
        _id: doc.id,
        _source: doc.source
      }))
    }
  }
  if (request.aggs != null) {
    const aggregations: Record<string, unknown> = {}
    for (const [name, agg] of Object.entries(request.aggs as Source)) {
      const terms = (agg as { terms?: { field?: unknown; size?: unknown } })
        .terms
      if (terms == null || typeof terms.field !== 'string') {
        throw new QueryError(`aggregation ${name} is not a terms aggregation`)
      }
      const counts = new Map<string, number>()
      for (const doc of found) {
        const value = fieldOf(doc.source, terms.field)
        if (value == null) continue
        const key = typeof value === 'string' ? value : JSON.stringify(value)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const buckets = [...counts]
        .sort((a, b) =>
          b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])
        )
        .slice(0, typeof terms.size === 'number' ? terms.size : 10)
        .map(([key, count]) => ({ key, doc_count: count }))
      aggregations[name] = { buckets }
    }
    answer.aggregations = aggregations
  }
  return answer
}

/** What `POST /_bulk` answers, writing each `index` or `create` action's document, all in one append. */
export function bulkItems(
  store: SearchStore,
  text: string
): Record<string, unknown> {
  const lines = text.split('\n').filter(line => line.trim() !== '')
  // Each item in order: its answer, or the document it writes.
  const pending: Array<
    | { item: unknown }
    | { kind: string; line: Extract<StoreLine, { kind: 'doc' }> }
  > = []
  let errors = false
  for (let i = 0; i < lines.length; i += 2) {
    const action = JSON.parse(lines[i]) as Record<
      string,
      { _index?: unknown; _id?: unknown }
    >
    const [[kind, target]] = Object.entries(action)
    if (
      (kind !== 'index' && kind !== 'create') ||
      typeof target._index !== 'string'
    ) {
      throw new QueryError(`bulk takes index and create actions with an _index`)
    }
    const id = typeof target._id === 'string' ? target._id : randomUUID()
    let source: unknown
    try {
      source = JSON.parse(lines[i + 1] ?? '')
    } catch {
      source = undefined
    }
    if (source == null || typeof source !== 'object' || Array.isArray(source)) {
      errors = true
      pending.push({
        item: {
          [kind]: {
            _index: target._index,
            _id: id,
            status: 400,
            error: { type: 'mapper_parsing_exception' }
          }
        }
      })
      continue
    }
    pending.push({
      kind,
      line: { kind: 'doc', index: target._index, id, source: source as Source }
    })
  }
  const docs = pending.flatMap(entry => ('line' in entry ? [entry.line] : []))
  const replaced = store.writeAll(docs)
  let at = 0
  const items = pending.map(entry => {
    if ('item' in entry) return entry.item
    const updated = replaced[at++]
    return {
      [entry.kind]: {
        _index: entry.line.index,
        _id: entry.line.id,
        result: updated ? 'updated' : 'created',
        status: updated ? 200 : 201
      }
    }
  })
  return { took: 0, errors, items }
}

function answer(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const BODY_LIMIT = 16 * 1024 * 1024

/** The stand-in's request handler over `store`, for the credentials `config` names. */
export function standInHandler(
  store: SearchStore,
  credentials: { username: string; password: string }
): (req: IncomingMessage, res: ServerResponse) => void {
  const wanted = Buffer.from(
    `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`
  )
  return (req, res) => {
    const given = Buffer.from(String(req.headers.authorization ?? ''))
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
      res.setHeader('www-authenticate', 'Basic realm="OpenSearch Security"')
      answer(res, 401, { error: 'Unauthorized', status: 401 })
      req.resume()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let refused = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        refused = true
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (refused) {
        answer(res, 413, { error: 'request too large', status: 413 })
        return
      }
      const text = Buffer.concat(chunks).toString('utf8')
      try {
        route(store, req.method ?? 'GET', req.url ?? '/', text, res)
      } catch (error) {
        // A query the stand-in refuses says why, as OpenSearch does; any other
        // failure is said on standard error and answered without its detail.
        if (!(error instanceof QueryError))
          console.error(error instanceof Error ? error.message : String(error))
        answer(res, 400, {
          error:
            error instanceof QueryError
              ? { type: 'parsing_exception', reason: error.message }
              : {
                  type: 'bad_request',
                  reason: 'the request could not be handled'
                },
          status: 400
        })
      }
    })
  }
}

function route(
  store: SearchStore,
  method: string,
  url: string,
  text: string,
  res: ServerResponse
): void {
  const path = new URL(url, 'https://stand-in').pathname
  const body = (): unknown => (text.trim() === '' ? {} : JSON.parse(text))
  const policy = /^\/_plugins\/_ism\/policies\/([^/]+)$/.exec(path)
  const template = /^\/_index_template\/([^/]+)$/.exec(path)
  const indexed = /^\/([^/_][^/]*)\/(_search|_mapping)$/.exec(path)
  if (path === '/' && method === 'GET') {
    answer(res, 200, {
      name: 'e2e-opensearch-stand-in',
      version: { distribution: 'opensearch', number: 'stand-in' }
    })
  } else if (policy != null && method === 'GET') {
    const name = decodeURIComponent(policy[1])
    if (!store.policies.has(name)) {
      answer(res, 404, { error: { type: 'status_exception' }, status: 404 })
      return
    }
    answer(res, 200, {
      _id: name,
      _seq_no: 0,
      _primary_term: 1,
      policy: (store.policies.get(name) as { policy?: unknown }).policy
    })
  } else if (policy != null && method === 'PUT') {
    const name = decodeURIComponent(policy[1])
    store.write({ kind: 'policy', name, value: body() })
    answer(res, 201, { _id: name, _seq_no: 0, _primary_term: 1 })
  } else if (template != null && method === 'PUT') {
    const name = decodeURIComponent(template[1])
    store.write({ kind: 'template', name, value: body() })
    answer(res, 200, { acknowledged: true })
  } else if (indexed?.[2] === '_mapping' && method === 'PUT') {
    body()
    answer(res, 200, { acknowledged: true })
  } else if (path === '/_bulk' && method === 'POST') {
    answer(res, 200, bulkItems(store, text))
  } else if (
    indexed?.[2] === '_search' &&
    (method === 'POST' || method === 'GET')
  ) {
    answer(res, 200, searchHits(store, decodeURIComponent(indexed[1]), body()))
  } else {
    answer(res, 404, {
      error: {
        type: 'stand_in_no_route',
        reason: `no route ${method} ${path}`
      },
      status: 404
    })
  }
}

export interface OpenSearchStandIn {
  url: string
  port: number
  store: SearchStore
  close: () => Promise<void>
}

/** Starts the stand-in on `config.listen`, its documents under `config.dir`. */
export async function startOpenSearchStandIn(
  config: StandInConfig
): Promise<OpenSearchStandIn> {
  const store = new SearchStore(config.dir)
  const server: Server = createServer(
    { cert: config.cert, key: config.key },
    standInHandler(store, config)
  )
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.listen.port, config.listen.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return {
    url: `https://${config.listen.host}:${port}/`,
    port,
    store,
    close: async () => {
      await new Promise<void>(resolve => {
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      })
    }
  }
}

/** The command line's config file: `--config <search.json>`. */
export function standInConfigFile(argv: string[]): string {
  if (argv.length !== 2 || argv[0] !== '--config' || argv[1] === '') {
    throw new Error('usage: openSearchStandIn.ts --config <search.json>')
  }
  return argv[1]
}

if (require.main === module) {
  ;(async () => {
    const config = readStandInConfig(standInConfigFile(process.argv.slice(2)))
    const started = await startOpenSearchStandIn(config)
    // Never the password: only where it listens and keeps its documents.
    console.log(`OpenSearch stand-in on ${started.url}, keeping ${config.dir}`)
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => {
        started.close().then(
          () => process.exit(0),
          () => process.exit(1)
        )
      })
    }
  })().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
