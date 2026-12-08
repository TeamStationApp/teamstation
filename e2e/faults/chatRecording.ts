import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'

import type { PersonLookupAsker, PersonLookupFailure } from './requestPerson'
import type { RuleAction, RuleEvent } from './requestRules'
import { FrameDecoder } from './socketFrames'

/**
 * The fault server's recording: what the chat asked the API and was
 * answered, as a spec reads it back over `GET /__e2e/recording`
 * (`recordingRoute`). It keeps the newest `RECORDING_CAP` events, each
 * numbered by `event`, which rises by one across the whole server:
 *
 *   rule-matched   a rule claimed a request (`requestRules.ts`)
 *   rule-settled   a held request was settled, or its client closed
 *   history-page   a history request was answered, by the API or an `empty` rule
 *   media-request  an attachment was asked for
 *   person-lookup-failed  the API named no person for a request's session
 *
 * and the sockets open through the proxy now, with their payload bytes and
 * the chat hints the server sent on them (`GET /__e2e/recording/sockets`).
 */

export const RECORDING_CAP = 20_000
/** How many closed sockets are kept for `closedSockets`. */
const CLOSED_CAP = 100

/** A request's parsed query: `before`, `after` and `limit` as numbers (`parsedQuery`). */
export type RecordedQuery = Record<string, string | number>

interface EventBase {
  event: number
  at: number
  actorId: string | null
  conversationId?: string
}

/** One history row as the recording keeps it. */
export interface HistoryRow {
  id: string | null
  seq: number | null
  kind: string | null
}

export type RecordingEvent = EventBase &
  (
    | {
        type: 'rule-matched'
        ruleId: string
        action: RuleAction
        class: string
        method: string
        path: string
        query: RecordedQuery
      }
    | {
        type: 'rule-settled'
        ruleId: string
        class: string
        by: 'release' | 'clear' | 'hold' | 'closed'
        outcome: 'forwarded' | 'failed' | 'closed'
        status: number | null
      }
    | {
        type: 'history-page'
        query: RecordedQuery
        status: number
        /** Absent when the body was not a JSON array. */
        rows?: HistoryRow[]
        empty: boolean
        /** Rows present, none of them a post. */
        operationsOnly: boolean
        /** Answered by a rule, not the API. */
        injected: boolean
      }
    | { type: 'media-request'; method: string; path: string }
    | ({
        type: 'person-lookup-failed'
        /** The request the lookup was for (the first, when several shared it). */
        class?: string
        method?: string
        path?: string
      } & PersonLookupFailure)
  )

export type RecordingEventType = RecordingEvent['type']
export const RECORDING_EVENT_TYPES: RecordingEventType[] = [
  'rule-matched',
  'rule-settled',
  'history-page',
  'media-request',
  'person-lookup-failed'
]

/** One chat frame the server sent on a socket: `{ type: 'chat', conversationId, seq?, kind }`. */
export interface ChatMessageHint {
  conversationId: string
  seq: number | null
  kind: string | null
  at: number
}

/** A socket through the proxy. */
export interface SocketRecord {
  connectionId: string
  actorId: string | null
  path: string
  /** 101, the upstream's refusal, or 0 before its head is read (or when it is too long). */
  status: number
  openedAt: number
  closedAt?: number
  clientPayloadBytes: number
  serverPayloadBytes: number
  chatMessageHints: ChatMessageHint[]
}

export interface RecordingFilter {
  /** Events numbered above this. */
  after?: number
  person?: string
  conversation?: string
  type?: string
}

export interface ChatRecordingOptions {
  cap?: number
  now?: () => number
}

/** What a history page's body says, for its `history-page` event. */
export function historyRows(
  body: Buffer | string | null
): Pick<
  Extract<RecordingEvent, { type: 'history-page' }>,
  'rows' | 'empty' | 'operationsOnly'
> {
  let parsed: unknown
  try {
    parsed = body == null ? null : JSON.parse(String(body))
  } catch {
    parsed = null
  }
  if (!Array.isArray(parsed)) return { empty: false, operationsOnly: false }
  const rows = parsed.map((row): HistoryRow => {
    const one = (row ?? {}) as Record<string, unknown>
    return {
      id: typeof one.id === 'string' ? one.id : null,
      seq: typeof one.seq === 'number' ? one.seq : null,
      kind: typeof one.kind === 'string' ? one.kind : null
    }
  })
  return {
    rows,
    empty: rows.length === 0,
    operationsOnly: rows.length > 0 && rows.every(row => row.kind !== 'post')
  }
}

/** A chat hint from a frame the server sent, or null for any other frame. */
export function chatHint(value: unknown, at: number): ChatMessageHint | null {
  if (value == null || typeof value !== 'object') return null
  const frame = value as Record<string, unknown>
  if (frame.type !== 'chat' || typeof frame.conversationId !== 'string')
    return null
  return {
    conversationId: frame.conversationId,
    seq: typeof frame.seq === 'number' ? frame.seq : null,
    kind: typeof frame.kind === 'string' ? frame.kind : null,
    at
  }
}

const HISTORY_CLASSES = new Set(['history', 'history-page'])

export class ChatRecording {
  private readonly cap: number
  private readonly now: () => number
  /** A circular buffer: `held` events, the oldest at `oldest`. */
  private readonly ring: RecordingEvent[] = []
  private oldest = 0
  private held = 0
  private last = 0
  private nextSocket = 1
  private readonly open = new Set<SocketRecord>()
  private readonly closed: SocketRecord[] = []

  constructor(options: ChatRecordingOptions = {}) {
    this.cap = options.cap ?? RECORDING_CAP
    this.now = options.now ?? Date.now
  }

  /** The highest event number given so far; 0 before the first. */
  get lastEvent(): number {
    return this.last
  }

  /**
   * The oldest event number still held; `lastEvent + 1` when none is. An
   * event numbered below it fell off the cap.
   */
  get firstEvent(): number {
    return this.last - this.held + 1
  }

  /**
   * Records what a rule did (`RequestRules`' `onEvent`). An `empty` rule's
   * match on a history request is also the page it answered.
   */
  rule(event: RuleEvent): void {
    const who = {
      at: event.at,
      actorId: event.person,
      ...(event.conversation == null
        ? {}
        : { conversationId: event.conversation })
    }
    if (event.type === 'rule-matched') {
      this.add({
        ...who,
        type: 'rule-matched',
        ruleId: event.rule,
        action: event.action,
        class: event.class,
        method: event.method,
        path: event.path,
        query: event.query
      })
      if (event.action === 'empty' && HISTORY_CLASSES.has(event.class))
        this.add({
          ...who,
          type: 'history-page',
          query: event.query,
          status: 200,
          rows: [],
          empty: true,
          operationsOnly: false,
          injected: true
        })
      return
    }
    this.add({
      ...who,
      type: 'rule-settled',
      ruleId: event.rule,
      class: event.class,
      by: event.by,
      outcome: event.outcome === 'dropped' ? 'closed' : event.outcome,
      status: event.status
    })
  }

  /** Records a history page the API answered; `body` is null when it was not kept. */
  historyPage(page: {
    actorId: string | null
    conversationId: string | null
    query: RecordedQuery
    status: number
    body: Buffer | null
  }): void {
    this.add({
      at: this.now(),
      actorId: page.actorId,
      ...(page.conversationId == null
        ? {}
        : { conversationId: page.conversationId }),
      type: 'history-page',
      query: page.query,
      status: page.status,
      ...historyRows(page.body),
      injected: false
    })
  }

  /** Records an attachment request. */
  mediaRequest(request: {
    actorId: string | null
    method: string
    path: string
  }): void {
    this.add({
      at: this.now(),
      actorId: request.actorId,
      type: 'media-request',
      method: request.method,
      path: request.path
    })
  }

  /**
   * Records a request whose session the API named no person for, with the
   * request's class, method, path and conversation when the caller names it.
   */
  personLookupFailed(
    failure: PersonLookupFailure,
    asker?: PersonLookupAsker
  ): void {
    this.add({
      at: this.now(),
      actorId: null,
      ...(asker?.conversation == null
        ? {}
        : { conversationId: asker.conversation }),
      type: 'person-lookup-failed',
      status: failure.status,
      reason: failure.reason,
      ...(asker == null
        ? {}
        : { class: asker.class, method: asker.method, path: asker.path })
    })
  }

  /**
   * Opens a socket record for an upgrade the proxy is about to pipe, and
   * reads both directions as they pass: `sent` is what the client sent
   * before the pipe (the bytes behind its upgrade request), then `client`'s
   * data; `upstream` starts with its response head. Nothing is changed.
   */
  socket(
    req: IncomingMessage,
    client: Duplex,
    upstream: Duplex,
    actorId: string | null,
    sent: Buffer[] = []
  ): SocketRecord {
    const record: SocketRecord = {
      connectionId: `s${this.nextSocket++}`,
      actorId,
      path: new URL(req.url ?? '/', 'http://recording').pathname,
      status: 0,
      openedAt: this.now(),
      clientPayloadBytes: 0,
      serverPayloadBytes: 0,
      chatMessageHints: []
    }
    this.open.add(record)
    const fromClient = new FrameDecoder()
    const fromServer = new FrameDecoder({
      responseHead: true,
      onJson: value => {
        const hint = chatHint(value, this.now())
        if (hint != null) record.chatMessageHints.push(hint)
      }
    })
    const clientData = (chunk: Buffer): void => {
      fromClient.feed(chunk)
      // Frames count only once the upstream has accepted the upgrade.
      record.clientPayloadBytes = fromServer.open ? fromClient.payloadBytes : 0
    }
    const serverData = (chunk: Buffer): void => {
      fromServer.feed(chunk)
      record.status = fromServer.status
      record.serverPayloadBytes = fromServer.payloadBytes
      record.clientPayloadBytes = fromServer.open ? fromClient.payloadBytes : 0
    }
    for (const chunk of sent) fromClient.feed(chunk)
    client.on('data', clientData)
    upstream.on('data', serverData)
    const close = (): void => {
      if (!this.open.delete(record)) return
      client.off('data', clientData)
      upstream.off('data', serverData)
      record.closedAt = this.now()
      this.closed.push(record)
      if (this.closed.length > CLOSED_CAP) this.closed.shift()
    }
    // Either side ending its half is the socket closing: a WebSocket is not
    // left half open.
    for (const side of [client, upstream]) {
      side.once('end', close)
      side.once('close', close)
    }
    return record
  }

  /**
   * The events numbered above `after` that pass the filters, oldest first,
   * with the newest and the oldest event number held.
   */
  events(filter: RecordingFilter = {}): {
    events: RecordingEvent[]
    lastEvent: number
    firstEvent: number
  } {
    const after = filter.after ?? 0
    const events: RecordingEvent[] = []
    // Events are numbered without gaps, so the first one above `after` is
    // found by its number.
    const skip = Math.max(0, Math.min(this.held, after - this.firstEvent + 1))
    for (let i = skip; i < this.held; i++) {
      const event = this.ring[(this.oldest + i) % this.cap]
      if (
        (filter.person == null || event.actorId === filter.person) &&
        (filter.conversation == null ||
          event.conversationId === filter.conversation) &&
        (filter.type == null || event.type === filter.type)
      )
        events.push(event)
    }
    return { events, lastEvent: this.last, firstEvent: this.firstEvent }
  }

  /** The sockets open now, for one person when `person` is given. */
  sockets(person?: string): SocketRecord[] {
    return [...this.open].filter(
      record => person == null || record.actorId === person
    )
  }

  /** The most recently closed sockets, oldest first. */
  closedSockets(): SocketRecord[] {
    return [...this.closed]
  }

  private add(event: DistributiveOmit<RecordingEvent, 'event'>): void {
    this.last++
    const numbered = { ...event, event: this.last }
    if (this.held < this.cap) {
      this.ring[(this.oldest + this.held) % this.cap] = numbered
      this.held++
    } else {
      // Full: the newest takes the oldest's place.
      this.ring[this.oldest] = numbered
      this.oldest = (this.oldest + 1) % this.cap
    }
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/**
 * The recording routes under /__e2e/, for the fault server's
 * `controlRoutes`; false when `route` is not one of them.
 *
 *   GET /__e2e/recording?after=<n>&person=&conversation=&type=
 *                                   { events, lastEvent, firstEvent }
 *   GET /__e2e/recording/sockets?person=
 *                                   { sockets }, the open ones
 */
export function recordingRoute(
  recording: ChatRecording,
  route: string,
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  if (route !== 'recording' && route !== 'recording/sockets') return false
  if (req.method !== 'GET') {
    json(res, 404, { error: `no route ${req.method} /__e2e/${route}` })
    return true
  }
  const query = new URL(req.url ?? '/', 'http://recording').searchParams
  const text = (name: string): string | undefined => {
    const value = query.get(name)
    return value == null || value === '' ? undefined : value
  }
  if (route === 'recording/sockets') {
    json(res, 200, { sockets: recording.sockets(text('person')) })
    return true
  }
  const after = text('after')
  if (after != null && !/^\d+$/.test(after)) {
    json(res, 400, { error: 'after is an event number' })
    return true
  }
  const type = text('type')
  if (type != null && !RECORDING_EVENT_TYPES.includes(type as never)) {
    json(res, 400, {
      error: `type is one of ${RECORDING_EVENT_TYPES.join(', ')}`
    })
    return true
  }
  const person = text('person')
  const conversation = text('conversation')
  json(
    res,
    200,
    recording.events({
      ...(after == null ? {} : { after: Number(after) }),
      ...(person == null ? {} : { person }),
      ...(conversation == null ? {} : { conversation }),
      ...(type == null ? {} : { type })
    })
  )
  return true
}
