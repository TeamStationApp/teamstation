import type { MaestroDevice } from './maestro'
import { WaitTimeout } from './masonPage'
import { HarnessError } from './result'

/**
 * What a browser sent and received, read from Mason's network log
 * (`getNetworkLog`, mason#77) when a spec asks. Nothing is filled in the
 * background: a list a spec asserts on is read at the assertion, so a write
 * sent just before it is in it.
 *
 * It never answers an empty list for a failure: a read that failed, entries
 * the log let go of since the mark, and a body or payload that was cut all
 * throw.
 *
 * Entries hold cookies and tokens as the browser sent them. What this module
 * throws names a request by method, path and status only, and an entry's
 * address, headers, bodies and payload are kept out of what an assertion or
 * `JSON.stringify` prints of it (`guarded`).
 */

/** The entry types of Mason's log. */
export type NetworkEntryType = 'request' | 'response' | 'failed' | 'webSocket'

/** What every entry has. The types here are the parts of Mason's own that specs read (`@edge.app/mason-types`, which only the runner's folder installs). */
interface EntryBase {
  /** Its place in the session's log. */
  seq: number
  /** The browser machine's clock: compare it only with another entry's. */
  time: string
  /** The same for a request, its redirects and its outcome, and for one socket's events. */
  requestId: string
  url: string
  source: 'page' | 'iframe' | 'worker' | 'shared_worker' | 'service_worker'
  /** Counted from 1 as the tabs opened; absent for shared and service workers. */
  tab?: number
}

export interface NetworkRequestEntry extends EntryBase {
  type: 'request'
  method: string
  /** Chrome's own: Document, Fetch, XHR, Script, Image, … */
  resourceType: string
  headers?: Record<string, string>
  postData?: string
  postDataTruncated?: boolean
}

export interface NetworkResponseEntry extends EntryBase {
  type: 'response'
  method: string
  status: number
  mimeType?: string
  headers?: Record<string, string>
  fromCache?: boolean
  finished?: boolean
  timing?: { responseMs?: number; finishedMs?: number }
  body?: string
  bodyBase64?: boolean
  bodyTruncated?: boolean
  /** Why there is no `body`. */
  bodyError?: string
}

export interface NetworkFailedEntry extends EntryBase {
  type: 'failed'
  method: string
  errorText?: string
  canceled?: boolean
  blockedReason?: string
  /** Mason's `blockNetwork` refused it. */
  blocked?: boolean
}

export interface NetworkSocketEntry extends EntryBase {
  type: 'webSocket'
  event:
    'created' | 'handshake' | 'frameSent' | 'frameReceived' | 'error' | 'closed'
  payload?: string
  payloadTruncated?: boolean
}

export type NetworkEntry =
  | NetworkRequestEntry
  | NetworkResponseEntry
  | NetworkFailedEntry
  | NetworkSocketEntry

/** What one `getNetworkLog` answers. */
interface LogAnswer {
  entries: NetworkEntry[]
  /** The `since` that reads on from here. */
  nextSeq: number
  /** How many entries from `since` on the log had let go. */
  dropped: number
  /** The answer stopped at Mason's size limit: read on from `nextSeq`. */
  more?: boolean
}

/** How often a wait reads the log, in ms, one read a poll. */
export const NETWORK_POLL_MS = 250
const WAIT_TIMEOUT_MS = 30000

/**
 * How far along the exchanges a caller reads have to be, which decides what
 * is read again: Mason adds a response's end and its body to an entry
 * already answered. `body` needs a session opened with
 * `observeNetwork: 'bodies'`.
 */
export type Need = 'sent' | 'answered' | 'finished' | 'body'

export interface ExchangeMatch {
  /** Mason's own pattern: text the address holds, or parts joined by `*`. */
  url: string
  method?: string
  /** Narrows what `url` let through. */
  where?: (request: NetworkRequestEntry) => boolean
}

export interface FrameMatch {
  /** Mason's own pattern, of the socket's address. */
  url: string
  /** Narrows what `url` let through. */
  where?: (frame: NetworkFrame) => boolean
}

/** One request with its outcome. A redirect is one exchange a hop. */
export interface NetworkExchange {
  seq: number
  method: string
  /** The address's path, without its query. */
  path: string
  /** The full address; not printed, as it may hold a token. */
  url: string
  /** The tab it came from, counted from 1; absent for a shared or service worker. */
  tab?: number
  request: NetworkRequestEntry
  response?: NetworkResponseEntry
  failed?: NetworkFailedEntry
}

/** One event of a WebSocket. */
export interface NetworkFrame {
  seq: number
  /** The browser machine's clock: compare it only with another entry's. */
  time: string
  /** The same for every event of one socket. */
  socket: string
  path: string
  /** The full address; not printed. */
  url: string
  tab?: number
  event: NetworkSocketEntry['event']
  /** Which way a frame went; absent for the socket's other events. */
  direction?: 'sent' | 'received'
  /** A frame's text as logged; not printed. `frameJson` refuses one that was cut. */
  payload?: string
  truncated: boolean
}

export interface NetworkLog {
  /** The log's position now: what is recorded from here on is `since` it. */
  mark: () => Promise<number>
  /** The matching requests sent since the mark, in order, each with its outcome so far. */
  exchanges: (
    match: ExchangeMatch,
    options?: { since?: number; need?: Need }
  ) => Promise<NetworkExchange[]>
  /** The matching WebSocket events since the mark, in order. */
  frames: (
    match: FrameMatch,
    options?: { since?: number }
  ) => Promise<NetworkFrame[]>
  /**
   * The first matching request sent since the mark that has its response,
   * already or in time: ended with `need: 'finished'`, and with its body
   * read with `'body'`.
   */
  waitForResponse: (
    match: ExchangeMatch,
    options?: { since?: number; timeout?: number; need?: Exclude<Need, 'sent'> }
  ) => Promise<NetworkExchange & { response: NetworkResponseEntry }>
  /** The response's body, parsed. */
  json: (exchange: NetworkExchange) => any
  /** The request's body, parsed. */
  postJson: (exchange: NetworkExchange) => any
  /** Waits until the current tab has had no request running for `idleMs`. */
  settled: (options?: { idleMs?: number; timeout?: number }) => Promise<void>
}

/** The Mason steps this reads with. */
export interface NetworkDevice {
  getNetworkLog: (step: {
    since?: number
    url?: string
    types?: NetworkEntryType[]
    entries?: boolean
  }) => Promise<unknown>
  waitForNetworkIdle: (step: {
    idleMs: number
    timeout: number
  }) => Promise<unknown>
}

export interface NetworkLogDeps {
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** What one filter's reads have answered so far: every entry from `from` up to `next`. */
interface Kept {
  from: number
  next: number
  entries: Map<number, NetworkEntry>
  /** The read under way: one filter's reads go one after another, so no gap opens between two. */
  reading: Promise<unknown>
}

const REQUESTS: NetworkEntryType[] = ['request']
const EXCHANGES: NetworkEntryType[] = ['request', 'response', 'failed']
const FRAMES: NetworkEntryType[] = ['webSocket']

/** The resource types whose bodies Mason reads. */
const WITH_BODY = new Set(['Document', 'XHR', 'Fetch'])

/** The fields that may hold a credential or a person's data. */
const GUARDED = ['url', 'headers', 'postData', 'body', 'payload']

/** `value`, whose fields that may hold a credential can be read but are not listed, so nothing that prints it shows them. */
function guarded<T extends object>(value: T): T {
  for (const key of GUARDED) {
    if (key in value)
      Object.defineProperty(value, key, {
        value: value[key as keyof T],
        enumerable: false
      })
  }
  return value
}

/** An address's path: no origin, query or fragment. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url.split(/[?#]/)[0]
  }
}

/**
 * `text` with the query and fragment of every address in it gone. A query may
 * hold any punctuation, so all up to a space or a double quote goes with it.
 */
function withoutQueries(text: string): string {
  return text.replace(/[?#][^\s"]*/g, '')
}

function reasonOf(error: unknown): string {
  return withoutQueries(error instanceof Error ? error.message : String(error))
}

/** An exchange as an error or a note may say it: method, path and status. */
export function exchangeLine(exchange: NetworkExchange): string {
  const { method, path, response, failed } = exchange
  const outcome =
    failed != null
      ? `failed${failed.errorText == null ? '' : ` ${failed.errorText}`}`
      : response != null
        ? String(response.status)
        : 'not answered'
  return `${method} ${path} ${outcome}`
}

/**
 * The seq the next entry gets, from Mason itself. Its errors pass through as
 * they are, so a caller can tell a Mason without the log (`masonCannot`).
 */
export async function logPosition(
  m: Pick<NetworkDevice, 'getNetworkLog'> | MaestroDevice
): Promise<number> {
  return answerOf(await m.getNetworkLog({ entries: false })).nextSeq
}

function answerOf(reply: unknown): LogAnswer {
  const data = (reply as { data?: Partial<LogAnswer> } | undefined)?.data
  if (typeof data?.nextSeq !== 'number' || !Array.isArray(data.entries))
    throw new HarnessError('getNetworkLog answered no log')
  return data as LogAnswer
}

/** The requests among `entries`, in order, each with its outcome. An answer to a request sent before them is left out. */
function exchangesOf(entries: NetworkEntry[]): NetworkExchange[] {
  const found: NetworkExchange[] = []
  // A redirect keeps its request's id, so an answer is the latest hop's.
  const latest = new Map<string, NetworkExchange>()
  for (const entry of entries) {
    if (entry.type === 'request') {
      const exchange = guarded<NetworkExchange>({
        seq: entry.seq,
        method: entry.method,
        path: pathOf(entry.url),
        url: entry.url,
        ...(entry.tab == null ? {} : { tab: entry.tab }),
        request: entry
      })
      latest.set(entry.requestId, exchange)
      found.push(exchange)
    } else if (entry.type === 'response') {
      const exchange = latest.get(entry.requestId)
      if (exchange != null) exchange.response = entry
    } else if (entry.type === 'failed') {
      const exchange = latest.get(entry.requestId)
      if (exchange != null) exchange.failed = entry
    }
  }
  return found
}

function frameOf(entry: NetworkSocketEntry): NetworkFrame {
  return guarded<NetworkFrame>({
    seq: entry.seq,
    time: entry.time,
    socket: entry.requestId,
    path: pathOf(entry.url),
    url: entry.url,
    ...(entry.tab == null ? {} : { tab: entry.tab }),
    event: entry.event,
    ...(entry.event === 'frameSent' ? { direction: 'sent' as const } : {}),
    ...(entry.event === 'frameReceived'
      ? { direction: 'received' as const }
      : {}),
    ...(entry.payload == null ? {} : { payload: entry.payload }),
    truncated: entry.payloadTruncated === true
  })
}

/** Whether Mason will add nothing more that `need` waits for to this exchange's response. */
function settledFor(exchange: NetworkExchange, need: Need): boolean {
  const { request, response, failed } = exchange
  if (need === 'sent' || need === 'answered' || failed != null) return true
  // Its response, when it comes, is an entry of its own.
  if (response == null) return true
  if (need === 'finished') return response.finished === true
  if (response.body != null || response.bodyError != null) return true
  if (response.finished !== true) return false
  // Mason reads no body for a redirect, nor for an image, a script or a style.
  return isRedirect(response) || !WITH_BODY.has(request.resourceType)
}

function isRedirect(response: NetworkResponseEntry): boolean {
  return [301, 302, 303, 307, 308].includes(response.status)
}

/** Whether `exchange` has all that a wait for `need` asked: a response, ended or with its body read. */
function has(
  exchange: NetworkExchange,
  need: Need
): exchange is NetworkExchange & { response: NetworkResponseEntry } {
  if (exchange.response == null) return false
  if (need === 'answered') return true
  return exchange.failed == null && settledFor(exchange, need)
}

function parsed(exchange: NetworkExchange, what: string, text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    // The parser's own message quotes the text.
    throw new HarnessError(`${exchangeLine(exchange)}: the ${what} is no JSON`)
  }
}

/**
 * The matching requests sent since the mark, for a row that says there were
 * none. A log that saw nothing cannot show that: it throws when it holds no
 * request to `among` either, an address the page is known to ask.
 */
export async function sentAmong(
  network: Pick<NetworkLog, 'exchanges'>,
  match: ExchangeMatch,
  among: string,
  { since }: { since?: number } = {}
): Promise<NetworkExchange[]> {
  const sent = await network.exchanges(match, { since, need: 'sent' })
  if (sent.length > 0) return sent
  const seen = await network.exchanges({ url: among }, { since, need: 'sent' })
  if (seen.length === 0)
    throw new HarnessError(
      `the browser's network log saw no request to ${withoutQueries(among)} either, so it cannot show what the page never sent`
    )
  return sent
}

/** A frame's payload, parsed. */
export function frameJson(frame: NetworkFrame): any {
  const line = `${frame.path} ${frame.event}`
  if (frame.truncated)
    throw new HarnessError(`${line}: Mason cut the payload short`)
  if (frame.payload == null)
    throw new HarnessError(`${line}: it carries no payload`)
  try {
    return JSON.parse(frame.payload)
  } catch {
    throw new HarnessError(`${line}: the payload is no JSON`)
  }
}

export function networkLog(
  m: NetworkDevice | MaestroDevice,
  options: { bodies?: boolean } = {},
  deps: NetworkLogDeps = {}
): NetworkLog {
  const sleep =
    deps.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  const now = deps.now ?? Date.now
  const store = new Map<string, Kept>()

  /** One read from `start` to the present, or how many entries from there on the log let go of. */
  const readFrom = async (
    start: number,
    url: string,
    types: NetworkEntryType[]
  ): Promise<
    { next: number; entries: NetworkEntry[] } | { dropped: number }
  > => {
    const entries: NetworkEntry[] = []
    let next = start
    for (;;) {
      let answer: LogAnswer
      try {
        answer = answerOf(await m.getNetworkLog({ since: next, url, types }))
      } catch (error) {
        throw new HarnessError(
          `could not read the browser's network log: ${reasonOf(error)}`
        )
      }
      if (answer.dropped > 0) return { dropped: answer.dropped }
      entries.push(...answer.entries)
      if (answer.more === true && answer.nextSeq <= next)
        throw new HarnessError(
          "could not read the browser's network log: a read did not move on"
        )
      next = answer.nextSeq
      if (answer.more !== true) return { next, entries }
    }
  }

  /**
   * The entries of one filter from `since` to the present, each settled one
   * read once: `open` names the oldest kept entry Mason may still add to.
   */
  const read = async (
    url: string,
    types: NetworkEntryType[],
    since: number,
    open: (kept: NetworkEntry[]) => number | undefined = () => undefined
  ): Promise<NetworkEntry[]> => {
    const key = JSON.stringify([url, types])
    let kept = store.get(key)
    if (kept == null) {
      kept = {
        from: since,
        next: since,
        entries: new Map(),
        reading: Promise.resolve()
      }
      store.set(key, kept)
    }
    const at = kept
    const from = (seq: number): NetworkEntry[] =>
      [...at.entries.values()]
        .filter(entry => entry.seq >= seq)
        .sort((a, b) => a.seq - b.seq)
    const reading = at.reading.then(async () => {
      let start =
        since < at.from
          ? since
          : Math.min(at.next, open(from(since)) ?? at.next)
      let answer = await readFrom(start, url, types)
      if ('dropped' in answer && start < since) {
        // Only what came before this mark may be gone: read from the mark itself.
        at.entries.clear()
        at.from = since
        at.next = since
        start = since
        answer = await readFrom(since, url, types)
      }
      if ('dropped' in answer)
        throw new HarnessError(
          `the browser's network log let go of ${answer.dropped} entries since the mark, so what it answers is not all that was sent`
        )
      for (const entry of answer.entries)
        at.entries.set(entry.seq, guarded(entry))
      at.from = Math.min(at.from, start)
      at.next = Math.max(at.next, answer.next)
      return from(since)
    })
    at.reading = reading.catch(() => undefined)
    return await reading
  }

  const matching = (
    match: ExchangeMatch,
    entries: NetworkEntry[]
  ): NetworkExchange[] =>
    exchangesOf(entries).filter(
      ({ method, request }) =>
        (match.method == null || match.method === method) &&
        (match.where == null || match.where(request))
    )

  const exchanges: NetworkLog['exchanges'] = async (match, asked = {}) => {
    const { since = 0, need = 'answered' } = asked
    if (need === 'body' && options.bodies !== true)
      throw new HarnessError(
        "a response's body is read only in a session opened with observeNetwork: 'bodies'"
      )
    const entries = await read(
      match.url,
      need === 'sent' ? REQUESTS : EXCHANGES,
      since,
      // Answers end in any order, so the oldest one still open need not be the
      // first request's.
      kept => {
        const open = matching(match, kept).flatMap(exchange =>
          exchange.response == null || settledFor(exchange, need)
            ? []
            : [exchange.response.seq]
        )
        return open.length === 0 ? undefined : Math.min(...open)
      }
    )
    return matching(match, entries)
  }

  const bodyOf = (exchange: NetworkExchange): string => {
    const { response } = exchange
    const refuse = (why: string): never => {
      throw new HarnessError(`${exchangeLine(exchange)}: ${why}`)
    }
    if (response == null) return refuse('it has no response to read')
    if (response.bodyError != null)
      return refuse(
        `Mason could not read the response's body: ${withoutQueries(response.bodyError)}`
      )
    if (response.bodyTruncated === true)
      return refuse("Mason cut the response's body short")
    if (response.body == null) return refuse('its response has no body')
    return response.bodyBase64 === true
      ? Buffer.from(response.body, 'base64').toString('utf8')
      : response.body
  }

  return {
    mark: async () => {
      try {
        return await logPosition(m)
      } catch (error) {
        throw new HarnessError(
          `could not read the browser's network log: ${reasonOf(error)}`
        )
      }
    },
    exchanges,
    frames: async (match, asked = {}) => {
      const entries = await read(match.url, FRAMES, asked.since ?? 0)
      return entries
        .map(entry => frameOf(entry as NetworkSocketEntry))
        .filter(frame => match.where == null || match.where(frame))
    },
    waitForResponse: async (match, asked = {}) => {
      const { timeout = WAIT_TIMEOUT_MS, need = 'answered', since } = asked
      const deadline = now() + timeout
      for (;;) {
        const sent = await exchanges(match, { since, need })
        const answered = sent.find(
          (
            exchange
          ): exchange is NetworkExchange & { response: NetworkResponseEntry } =>
            has(exchange, need)
        )
        if (answered != null) return answered
        const left = deadline - now()
        if (left <= 0) {
          const what = `${match.method ?? 'any method'} ${withoutQueries(match.url)}`
          const seen =
            sent.length === 0
              ? 'none was sent'
              : `sent: ${sent.map(exchangeLine).join(', ')}`
          throw new WaitTimeout(
            `network.waitForResponse: no ${need === 'answered' ? 'answer' : `${need} response`} to ${what} within ${timeout} ms (${seen})`
          )
        }
        await sleep(Math.min(NETWORK_POLL_MS, left))
      }
    },
    json: exchange => parsed(exchange, "response's body", bodyOf(exchange)),
    postJson: exchange => {
      const { postData, postDataTruncated } = exchange.request
      if (postDataTruncated === true)
        throw new HarnessError(
          `${exchangeLine(exchange)}: Mason cut the request's body short`
        )
      if (postData == null)
        throw new HarnessError(
          `${exchangeLine(exchange)}: the request has no body`
        )
      return parsed(exchange, "request's body", postData)
    },
    settled: async (asked = {}) => {
      try {
        await m.waitForNetworkIdle({
          idleMs: asked.idleMs ?? 500,
          timeout: asked.timeout ?? WAIT_TIMEOUT_MS
        })
      } catch (error) {
        const said = `network.settled: ${reasonOf(error)}`
        // Mason's own timeout names the requests still running: the page was busy, nothing broke.
        if (said.includes('was not quiet')) throw new WaitTimeout(said)
        throw new HarnessError(said)
      }
    }
  }
}
