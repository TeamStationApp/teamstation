import type { IncomingMessage, ServerResponse } from 'node:http'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  chatHint,
  ChatRecording,
  historyRows,
  recordingRoute
} from './chatRecording'
import { requestClass } from './requestRules'
import { encodeFrame } from './socketFrames'

const C = '/api/v1/chat/conversations/cnv_1/messages'

/** A request with just a URL and a method, as the recording reads one. */
function fakeRequest(url?: string, method = 'GET'): IncomingMessage {
  const req: Partial<IncomingMessage> = { method }
  if (url != null) req.url = url
  return req as IncomingMessage
}

function recordingAt(): { recording: ChatRecording; clock: { at: number } } {
  const clock = { at: 1000 }
  return { recording: new ChatRecording({ now: () => clock.at }), clock }
}

/** A history page the API answered, for `actorId` in `cnv_1`. */
function page(
  recording: ChatRecording,
  actorId: string | null,
  body: unknown,
  url = C
): void {
  recording.historyPage({
    actorId,
    conversationId: 'cnv_1',
    query: requestClass('GET', url)!.query,
    status: 200,
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  })
}

class FakeResponse {
  status = 0
  body = ''
  writeHead(status: number): this {
    this.status = status
    return this
  }

  end(body = ''): void {
    this.body = body
  }
}

function ask(
  recording: ChatRecording,
  method: string,
  url: string
): { handled: boolean; status: number; body: any } {
  const res = new FakeResponse()
  const path = new URL(url, 'http://x').pathname.slice('/__e2e/'.length)
  const handled = recordingRoute(
    recording,
    path,
    fakeRequest(url, method),
    res as unknown as ServerResponse
  )
  return {
    handled,
    status: res.status,
    body: res.body === '' ? null : JSON.parse(res.body)
  }
}

describe('the chat recording', function () {
  it('numbers events in one rising sequence across types', function () {
    const { recording, clock } = recordingAt()
    expect(recording.lastEvent).equals(0)
    recording.rule({
      type: 'rule-matched',
      at: 5,
      rule: 'r1',
      class: 'send',
      action: 'defer',
      method: 'POST',
      path: C,
      person: 'usr_a',
      conversation: 'cnv_1',
      query: {}
    })
    clock.at = 2000
    recording.mediaRequest({
      actorId: 'usr_a',
      method: 'GET',
      path: '/api/v1/chat/attachments/att_1'
    })
    page(recording, 'usr_b', [])
    recording.rule({
      type: 'rule-settled',
      at: 9,
      rule: 'r1',
      class: 'send',
      person: 'usr_a',
      conversation: 'cnv_1',
      by: 'clear',
      outcome: 'dropped',
      status: null
    })
    const { events, lastEvent } = recording.events()
    expect(lastEvent).equals(4)
    expect(events.map(event => [event.event, event.type])).deep.equals([
      [1, 'rule-matched'],
      [2, 'media-request'],
      [3, 'history-page'],
      [4, 'rule-settled']
    ])
    expect(events[0]).deep.equals({
      event: 1,
      at: 5,
      actorId: 'usr_a',
      conversationId: 'cnv_1',
      type: 'rule-matched',
      ruleId: 'r1',
      action: 'defer',
      class: 'send',
      method: 'POST',
      path: C,
      query: {}
    })
    expect(events[1]).deep.equals({
      event: 2,
      at: 2000,
      actorId: 'usr_a',
      type: 'media-request',
      method: 'GET',
      path: '/api/v1/chat/attachments/att_1'
    })
    expect(events[3]).deep.equals({
      event: 4,
      at: 9,
      actorId: 'usr_a',
      conversationId: 'cnv_1',
      type: 'rule-settled',
      ruleId: 'r1',
      class: 'send',
      by: 'clear',
      outcome: 'closed',
      status: null
    })
  })

  it('filters by after, person, conversation and type', function () {
    const { recording } = recordingAt()
    page(recording, 'usr_a', [])
    page(recording, 'usr_b', [])
    recording.historyPage({
      actorId: 'usr_a',
      conversationId: null,
      query: {},
      status: 500,
      body: null
    })
    recording.mediaRequest({ actorId: 'usr_a', method: 'GET', path: '/m' })
    const numbers = (
      filter: Parameters<ChatRecording['events']>[0]
    ): number[] => recording.events(filter).events.map(event => event.event)
    expect(numbers({ after: 2 })).deep.equals([3, 4])
    expect(numbers({ person: 'usr_a' })).deep.equals([1, 3, 4])
    expect(numbers({ conversation: 'cnv_1' })).deep.equals([1, 2])
    expect(numbers({ type: 'media-request' })).deep.equals([4])
    expect(
      numbers({ after: 1, person: 'usr_a', type: 'history-page' })
    ).deep.equals([3])
    expect(recording.events({ after: 4 })).deep.equals({
      events: [],
      lastEvent: 4,
      firstEvent: 1
    })
  })

  it('keeps the newest events up to its cap, and lastEvent stays the highest', function () {
    const recording = new ChatRecording({ cap: 3 })
    expect([recording.firstEvent, recording.lastEvent]).deep.equals([1, 0])
    for (let i = 0; i < 5; i++)
      recording.mediaRequest({ actorId: null, method: 'GET', path: `/m${i}` })
    const { events, lastEvent, firstEvent } = recording.events()
    expect(events.map(event => event.event)).deep.equals([3, 4, 5])
    expect(events.map(event => (event as { path: string }).path)).deep.equals([
      '/m2',
      '/m3',
      '/m4'
    ])
    expect([firstEvent, lastEvent]).deep.equals([3, 5])
    const full = new ChatRecording()
    for (let i = 0; i < 20_001; i++)
      full.mediaRequest({ actorId: null, method: 'GET', path: '/m' })
    expect(full.events().events.length).equals(20_000)
    expect(full.events().events[0].event).equals(2)
    expect(full.firstEvent).equals(2)
  })

  it('answers the events above after across the wrap, and none above the newest', function () {
    const recording = new ChatRecording({ cap: 4 })
    for (let i = 0; i < 7; i++)
      recording.mediaRequest({ actorId: null, method: 'GET', path: `/m${i}` })
    const numbers = (after: number): number[] =>
      recording.events({ after }).events.map(event => event.event)
    expect(numbers(0)).deep.equals([4, 5, 6, 7])
    expect(numbers(3)).deep.equals([4, 5, 6, 7])
    expect(numbers(5)).deep.equals([6, 7])
    expect(numbers(7)).deep.equals([])
    expect(numbers(99)).deep.equals([])
    expect(recording.events({ after: 99 }).firstEvent).equals(4)
  })

  it('records a lookup that named nobody, with its status and reason', function () {
    const { recording } = recordingAt()
    recording.personLookupFailed({ status: 429, reason: 'status 429' })
    recording.personLookupFailed({ status: null, reason: 'timeout' })
    expect(
      recording
        .events({ type: 'person-lookup-failed' })
        .events.map(({ event, actorId, status, reason }: any) => ({
          event,
          actorId,
          status,
          reason
        }))
    ).deep.equals([
      { event: 1, actorId: null, status: 429, reason: 'status 429' },
      { event: 2, actorId: null, status: null, reason: 'timeout' }
    ])
  })

  it('records the request a failed lookup was for, so a conversation read shows it', function () {
    const { recording } = recordingAt()
    recording.personLookupFailed(
      { status: 401, reason: 'status 401' },
      {
        class: 'history',
        method: 'GET',
        path: '/api/v1/chat/conversations/cnv_1/messages',
        conversation: 'cnv_1'
      }
    )
    recording.personLookupFailed(
      { status: null, reason: 'timeout' },
      {
        class: 'attachment',
        method: 'GET',
        path: '/api/v1/chat/attachments/a1',
        conversation: null
      }
    )
    const { events } = recording.events({ conversation: 'cnv_1' })
    expect(events.map(({ at: _, ...event }: any) => event)).deep.equals([
      {
        event: 1,
        actorId: null,
        conversationId: 'cnv_1',
        type: 'person-lookup-failed',
        status: 401,
        reason: 'status 401',
        class: 'history',
        method: 'GET',
        path: '/api/v1/chat/conversations/cnv_1/messages'
      }
    ])
    // A person filter leaves it out: the lookup named nobody.
    expect(
      recording.events({ person: 'usr_a', conversation: 'cnv_1' }).events
    ).deep.equals([])
    expect('conversationId' in recording.events({ after: 1 }).events[0]).equals(
      false
    )
  })

  it('records a history page as id, seq and kind, with empty, operationsOnly and injected', function () {
    const { recording } = recordingAt()
    page(
      recording,
      'usr_a',
      [
        { id: 'msg_1', seq: 3, kind: 'post', body: 'secret' },
        { id: 'msg_2', seq: 4, kind: 'reaction' }
      ],
      `${C}?before=412&limit=50&order=old`
    )
    page(recording, 'usr_a', [
      { id: 'msg_3', seq: 5, kind: 'reaction' },
      { id: 'msg_4', seq: 6, kind: 'edit' }
    ])
    page(recording, 'usr_a', [])
    page(recording, 'usr_a', 'not json')
    page(recording, 'usr_a', [null, { id: 7 }])
    recording.rule({
      type: 'rule-matched',
      at: 1,
      rule: 'r2',
      class: 'history-page',
      action: 'empty',
      method: 'GET',
      path: C,
      person: 'usr_a',
      conversation: 'cnv_1',
      query: { before: 9 }
    })
    recording.rule({
      type: 'rule-matched',
      at: 1,
      rule: 'r3',
      class: 'epochs',
      action: 'fail',
      method: 'GET',
      path: '/x',
      person: null,
      conversation: null,
      query: {}
    })
    const pages = recording
      .events({ type: 'history-page' })
      .events.map(event => {
        const { event: _n, at: _at, actorId: _a, ...rest } = event
        return rest
      })
    expect(pages).deep.equals([
      {
        conversationId: 'cnv_1',
        type: 'history-page',
        query: { before: 412, limit: 50, order: 'old' },
        status: 200,
        rows: [
          { id: 'msg_1', seq: 3, kind: 'post' },
          { id: 'msg_2', seq: 4, kind: 'reaction' }
        ],
        empty: false,
        operationsOnly: false,
        injected: false
      },
      {
        conversationId: 'cnv_1',
        type: 'history-page',
        query: {},
        status: 200,
        rows: [
          { id: 'msg_3', seq: 5, kind: 'reaction' },
          { id: 'msg_4', seq: 6, kind: 'edit' }
        ],
        empty: false,
        operationsOnly: true,
        injected: false
      },
      {
        conversationId: 'cnv_1',
        type: 'history-page',
        query: {},
        status: 200,
        rows: [],
        empty: true,
        operationsOnly: false,
        injected: false
      },
      {
        conversationId: 'cnv_1',
        type: 'history-page',
        query: {},
        status: 200,
        empty: false,
        operationsOnly: false,
        injected: false
      },
      {
        conversationId: 'cnv_1',
        type: 'history-page',
        query: {},
        status: 200,
        rows: [
          { id: null, seq: null, kind: null },
          { id: null, seq: null, kind: null }
        ],
        empty: false,
        operationsOnly: true,
        injected: false
      },
      {
        conversationId: 'cnv_1',
        type: 'history-page',
        query: { before: 9 },
        status: 200,
        rows: [],
        empty: true,
        operationsOnly: false,
        injected: true
      }
    ])
    expect(historyRows(null)).deep.equals({
      empty: false,
      operationsOnly: false
    })
  })

  it("parses a history page's query: before, after and limit as numbers when present", function () {
    expect(requestClass('GET', `${C}?after=3&limit=20`)!.query).deep.equals({
      after: 3,
      limit: 20
    })
    expect(requestClass('GET', C)!.query).deep.equals({})
  })

  it('reads a chat hint only from a chat frame with a conversation', function () {
    expect(
      chatHint(
        { type: 'chat', conversationId: 'cnv_1', seq: 4, kind: 'post' },
        7
      )
    ).deep.equals({ conversationId: 'cnv_1', seq: 4, kind: 'post', at: 7 })
    expect(chatHint({ type: 'chat', conversationId: 'cnv_1' }, 7)).deep.equals({
      conversationId: 'cnv_1',
      seq: null,
      kind: null,
      at: 7
    })
    expect(chatHint({ type: 'game', conversationId: 'cnv_1' }, 7)).equals(null)
    expect(chatHint({ type: 'chat' }, 7)).equals(null)
    expect(chatHint('chat', 7)).equals(null)
    expect(chatHint(null, 7)).equals(null)
  })

  it('follows a socket from open through its bytes and hints to its close', async function () {
    const { recording, clock } = recordingAt()
    const client = new PassThrough()
    const upstream = new PassThrough()
    const mask = Buffer.from([9, 8, 7, 6])
    const record = recording.socket(
      fakeRequest('/socket?v=2'),
      client,
      upstream,
      'usr_a',
      [encodeFrame(1, 'early', { mask })]
    )
    expect(recording.sockets()).deep.equals([
      {
        connectionId: 's1',
        actorId: 'usr_a',
        path: '/socket',
        status: 0,
        openedAt: 1000,
        clientPayloadBytes: 0,
        serverPayloadBytes: 0,
        chatMessageHints: []
      }
    ])
    client.write(encodeFrame(2, Buffer.alloc(10), { mask }))
    expect(record.clientPayloadBytes).equals(0)
    clock.at = 1500
    upstream.write(
      Buffer.concat([
        Buffer.from('HTTP/1.1 101 Switching Protocols\r\n\r\n'),
        encodeFrame(
          1,
          JSON.stringify({
            type: 'chat',
            conversationId: 'cnv_1',
            seq: 12,
            kind: 'post',
            at: 'x'
          })
        ),
        encodeFrame(9, ''),
        encodeFrame(1, '{"type":"game"}')
      ])
    )
    expect(record.status).equals(101)
    expect(record.clientPayloadBytes).equals(15)
    expect(record.chatMessageHints).deep.equals([
      { conversationId: 'cnv_1', seq: 12, kind: 'post', at: 1500 }
    ])
    expect(record.serverPayloadBytes).greaterThan(15)
    expect(recording.sockets('usr_a')).deep.equals([record])
    expect(recording.sockets('usr_b')).deep.equals([])
    clock.at = 2000
    upstream.destroy()
    client.destroy()
    // `close` comes on a later tick.
    await new Promise(resolve => setImmediate(resolve))
    expect(recording.sockets()).deep.equals([])
    expect(recording.closedSockets()).deep.equals([
      { ...record, closedAt: 2000 }
    ])
  })

  it('records a refused upgrade with its status and no payload bytes', function () {
    const { recording } = recordingAt()
    const client = new PassThrough()
    const upstream = new PassThrough()
    const record = recording.socket(
      fakeRequest('/socket'),
      client,
      upstream,
      null
    )
    client.write(encodeFrame(1, 'hello', { mask: Buffer.from([1, 1, 1, 1]) }))
    upstream.write('HTTP/1.1 400 Bad Request\r\ncontent-length: 2\r\n\r\nno')
    expect([
      record.status,
      record.clientPayloadBytes,
      record.serverPayloadBytes,
      record.chatMessageHints
    ]).deep.equals([400, 0, 0, []])
  })

  it('keeps only the newest hundred closed sockets', async function () {
    const recording = new ChatRecording()
    for (let i = 0; i < 101; i++) {
      const client = new PassThrough()
      recording.socket(fakeRequest(), client, new PassThrough(), null)
      client.destroy()
    }
    await new Promise(resolve => setImmediate(resolve))
    const closed = recording.closedSockets()
    expect([closed.length, closed[0].connectionId]).deep.equals([100, 's2'])
  })
})

describe('the recording routes', function () {
  it('answers the events and the open sockets, filtered', function () {
    const { recording } = recordingAt()
    page(recording, 'usr_a', [])
    page(recording, 'usr_b', [])
    recording.mediaRequest({ actorId: 'usr_a', method: 'GET', path: '/m' })
    recording.socket(
      fakeRequest('/socket'),
      new PassThrough(),
      new PassThrough(),
      'usr_b'
    )
    const all = ask(recording, 'GET', '/__e2e/recording')
    expect([
      all.handled,
      all.status,
      all.body.lastEvent,
      all.body.firstEvent
    ]).deep.equals([true, 200, 3, 1])
    expect(all.body.events).has.length(3)
    const some = ask(
      recording,
      'GET',
      '/__e2e/recording?after=1&person=usr_a&conversation=&type=media-request'
    )
    expect(some.body.events.map((event: any) => event.event)).deep.equals([3])
    expect(
      ask(recording, 'GET', '/__e2e/recording?conversation=cnv_1').body.events
    ).has.length(2)
    const sockets = ask(recording, 'GET', '/__e2e/recording/sockets')
    expect(sockets.body.sockets.map((row: any) => row.actorId)).deep.equals([
      'usr_b'
    ])
    expect(
      ask(recording, 'GET', '/__e2e/recording/sockets?person=usr_a').body
    ).deep.equals({ sockets: [] })
  })

  it('answers 400 for a non-numeric after or an unknown type, 404 for another method, and leaves other routes', function () {
    const { recording } = recordingAt()
    expect(ask(recording, 'GET', '/__e2e/recording?after=two')).deep.equals({
      handled: true,
      status: 400,
      body: { error: 'after is an event number' }
    })
    expect(ask(recording, 'GET', '/__e2e/recording?type=page').status).equals(
      400
    )
    expect(ask(recording, 'POST', '/__e2e/recording').status).equals(404)
    expect(ask(recording, 'GET', '/__e2e/recordings').handled).equals(false)
    expect(ask(recording, 'GET', '/__e2e/rules').handled).equals(false)
  })
})
