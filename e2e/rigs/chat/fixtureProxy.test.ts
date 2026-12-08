import { expect } from 'chai'
import { describe, it } from 'mocha'

import { fixtureProxy } from './fixtureProxy'

interface Call {
  method: string
  route: string
  body?: unknown
}

/** A fake stack control that records each call and answers from `answers`. */
function fakeControl(answers: (call: Call) => unknown = () => ({})): {
  control: {
    call: (method: string, route: string, body?: unknown) => Promise<any>
  }
  calls: Call[]
} {
  const calls: Call[] = []
  return {
    calls,
    control: {
      call: async (method, route, body) => {
        const call =
          body === undefined ? { method, route } : { method, route, body }
        calls.push(call)
        return answers(call)
      }
    }
  }
}

const query = (route: string): Record<string, string> =>
  Object.fromEntries(new URL(route, 'http://control/').searchParams)

describe('the conversation fixture proxy', function () {
  it('maps each fault phase and mode to its request rule', async function () {
    let next = 0
    const { control, calls } = fakeControl(call => ({
      rule: { ...(call.body as object), id: 'r' + ++next }
    }))
    const proxy = fixtureProxy(control, () => 0, 'usr_viewer')
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [
        { phase: 'send', viewerId: 'usr_a', conversationId: 'cnv_1' },
        {
          class: 'send',
          action: 'fail',
          person: 'usr_a',
          conversation: 'cnv_1'
        }
      ],
      [
        {
          phase: 'send',
          mode: 'defer',
          remaining: 1,
          viewerId: 'usr_a',
          conversationId: 'cnv_1'
        },
        {
          class: 'send',
          action: 'defer',
          person: 'usr_a',
          conversation: 'cnv_1',
          times: 1
        }
      ],
      [
        { phase: 'preferences', mode: 'fail', conversationId: 'cnv_1' },
        {
          class: 'preferences',
          action: 'fail',
          person: 'usr_viewer',
          conversation: 'cnv_1'
        }
      ],
      [
        {
          phase: 'history-jump',
          mode: 'empty',
          viewerId: 'usr_a',
          conversationId: 'cnv_2'
        },
        {
          class: 'history-page',
          action: 'empty',
          person: 'usr_a',
          conversation: 'cnv_2'
        }
      ],
      [
        {
          phase: 'history-original',
          mode: 'defer',
          beforeAtMost: 412,
          viewerId: 'usr_a',
          conversationId: 'cnv_2'
        },
        {
          class: 'history-page',
          action: 'defer',
          person: 'usr_a',
          conversation: 'cnv_2',
          beforeAtMost: 412
        }
      ]
    ]
    const answers = []
    for (const [detail] of cases)
      answers.push(await proxy.answer('fault', detail))
    expect(calls).deep.equals(
      cases.map(([, rule]) => ({ method: 'PUT', route: 'rules', body: rule }))
    )
    expect(answers[1]).deep.equals({
      ok: true,
      rule: {
        id: 'r2',
        mode: 'defer',
        viewerId: 'usr_a',
        conversationId: 'cnv_1',
        remaining: 1,
        phase: 'send'
      }
    })
    expect(answers[0].rule).deep.include({ mode: 'fail', remaining: undefined })
    expect(answers[2].rule).deep.include({ viewerId: 'usr_viewer' })
  })

  it('installs a rule with no conversation when the fault names none', async function () {
    const { control, calls } = fakeControl(() => ({ rule: { id: 'r1' } }))
    const answered = await fixtureProxy(control, () => 0, 'usr_v').answer(
      'fault',
      { phase: 'send' }
    )
    expect(calls[0].body).deep.equals({
      class: 'send',
      action: 'fail',
      person: 'usr_v'
    })
    expect(answered.rule).deep.include({ conversationId: undefined })
  })

  it('refuses an unknown phase or mode, naming it', async function () {
    const { control, calls } = fakeControl()
    const proxy = fixtureProxy(control, () => 0, 'usr_v')
    let failure: unknown
    try {
      await proxy.answer('fault', { phase: 'history-sideways' })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('history-sideways')
    failure = undefined
    try {
      await proxy.answer('fault', { phase: 'send', mode: 'hold' })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('hold')
    expect(calls).deep.equals([])
  })

  it('clears every rule on clear-fault', async function () {
    const { control, calls } = fakeControl(() => ({
      cleared: ['r1', 'r2'],
      settled: 1
    }))
    const answered = await fixtureProxy(control, () => 0, 'usr_v').answer(
      'clear-fault'
    )
    expect(calls).deep.equals([{ method: 'DELETE', route: 'rules' }])
    expect(answered).deep.equals({ ok: true, cleared: true, settled: 1 })
  })

  it('refuses an action it does not answer', async function () {
    const { control } = fakeControl()
    let failure: unknown
    try {
      await fixtureProxy(control, () => 0, 'usr_v').answer('prepare' as never)
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('prepare')
  })

  it('renames the recording events and passes the filters', async function () {
    const { control, calls } = fakeControl(call =>
      query(call.route).after === '0'
        ? { events: [], lastEvent: 3 }
        : {
            events: [
              {
                event: 4,
                type: 'rule-matched',
                action: 'defer',
                ruleId: 'r1',
                actorId: 'usr_a'
              },
              {
                event: 5,
                type: 'history-page',
                status: 200,
                rows: [],
                empty: true
              },
              {
                event: 6,
                type: 'rule-settled',
                ruleId: 'r1',
                outcome: 'forwarded'
              },
              { event: 7, type: 'media-request', method: 'GET', path: '/x' }
            ],
            lastEvent: 9
          }
    )
    const proxy = fixtureProxy(control, () => 0, 'usr_v')
    const start = await proxy.answer('snapshot', { conversationId: 'cnv_1' })
    expect(start).deep.equals({ ok: true, events: [], lastEvent: 1 })
    const answered = await proxy.answer('snapshot', {
      viewerId: 'usr_a',
      conversationId: 'cnv_1',
      afterEvent: start.lastEvent
    })
    expect(calls).to.have.length(2)
    expect(calls[1].method).equals('GET')
    expect(calls[1].route.split('?')[0]).equals('recording')
    // Cursor 1 stands for the recording's event 3.
    expect(query(calls[1].route)).deep.equals({
      after: '3',
      person: 'usr_a',
      conversation: 'cnv_1'
    })
    expect(answered).deep.equals({
      ok: true,
      events: [
        {
          event: 4,
          type: 'fault-matched',
          action: 'defer',
          mode: 'defer',
          ruleId: 'r1',
          actorId: 'usr_a'
        },
        {
          event: 5,
          type: 'history-response',
          status: 200,
          rows: [],
          empty: true
        },
        {
          event: 6,
          type: 'deferred-closed',
          ruleId: 'r1',
          outcome: 'forwarded'
        },
        { event: 7, type: 'media-request', method: 'GET', path: '/x' }
      ],
      lastEvent: 2
    })
  })

  it('reads the adapter viewer’s recording when a snapshot names no one', async function () {
    const { control, calls } = fakeControl(() => ({ events: [], lastEvent: 0 }))
    await fixtureProxy(control, () => 0, 'usr_v').answer('snapshot', {})
    expect(calls[0].route).equals('recording?after=0&person=usr_v')
  })

  it('answers a socket snapshot with the open sockets', async function () {
    const sockets = [{ connectionId: 's1', actorId: 'usr_a', status: 101 }]
    const { control, calls } = fakeControl(() => ({ sockets }))
    const proxy = fixtureProxy(control, () => 0, 'usr_v')
    expect(await proxy.answer('snapshot', { kind: 'socket' })).deep.equals({
      ok: true,
      activeSockets: sockets
    })
    await proxy.answer('snapshot', { kind: 'socket', viewerId: 'usr_a' })
    expect(calls.map(call => call.route)).deep.equals([
      'recording/sockets',
      'recording/sockets?person=usr_a'
    ])
  })

  it('merges recorded media requests with the page’s own after the remembered moment', async function () {
    let clock = 100
    let lastEvent = 10
    const { control, calls } = fakeControl(call =>
      call.route.startsWith('recording?') && query(call.route).type != null
        ? {
            events: [
              {
                event: lastEvent,
                type: 'media-request',
                method: 'GET',
                path: '/api/v1/chat/attachments/a1'
              }
            ],
            lastEvent
          }
        : { events: [], lastEvent }
    )
    const proxy = fixtureProxy(control, () => clock, 'usr_v')
    proxy.pageRequest({ method: 'GET', path: '/early.png' })
    clock = 200
    const start = await proxy.answer('snapshot', {
      viewerId: 'usr_v',
      conversationId: 'cnv_1'
    })
    expect(start.lastEvent).equals(1)
    clock = 300
    proxy.pageRequest({ method: 'GET', path: '/late.png' })
    lastEvent = 12
    const media = await proxy.answer('snapshot', {
      kind: 'media',
      conversationId: 'cnv_1',
      afterEvent: start.lastEvent
    })
    expect(query(calls[1].route)).deep.equals({
      after: '10',
      person: 'usr_v',
      type: 'media-request'
    })
    expect(media).deep.equals({
      ok: true,
      events: [
        {
          event: 12,
          type: 'media-request',
          method: 'GET',
          path: '/api/v1/chat/attachments/a1'
        },
        {
          type: 'media-request',
          source: 'page',
          method: 'GET',
          path: '/late.png',
          at: 300
        }
      ],
      lastEvent: 2
    })
    // From the start, every page request counts.
    const all = await proxy.answer('snapshot', { kind: 'media' })
    expect((all.events as unknown[]).length).equals(3)
  })

  it('reads media with the adapter viewer and no conversation filter', async function () {
    const { control, calls } = fakeControl(() => ({ events: [], lastEvent: 0 }))
    await fixtureProxy(control, () => 0, 'usr_v').answer('snapshot', {
      kind: 'media',
      conversationId: 'cnv_1'
    })
    expect(calls[0].route.split('?')[0]).equals('recording')
    expect(query(calls[0].route)).deep.equals({
      after: '0',
      person: 'usr_v',
      type: 'media-request'
    })
  })

  it('takes the page requests after the later of two answers that share the recording’s last event', async function () {
    let clock = 100
    const { control, calls } = fakeControl(() => ({ events: [], lastEvent: 5 }))
    const proxy = fixtureProxy(control, () => clock, 'usr_v')
    const earlier = await proxy.answer('snapshot', {
      kind: 'media',
      conversationId: 'cnv_1'
    })
    clock = 200
    // The photo load a check waits for, before the next start.
    proxy.pageRequest({ method: 'GET', path: '/photo.png' })
    clock = 300
    const later = await proxy.answer('snapshot', {
      kind: 'media',
      conversationId: 'cnv_1'
    })
    expect([earlier.lastEvent, later.lastEvent]).deep.equals([1, 2])
    clock = 400
    const quiet = await proxy.answer('snapshot', {
      kind: 'media',
      conversationId: 'cnv_1',
      afterEvent: later.lastEvent
    })
    expect(quiet.events).deep.equals([])
    // Both cursors read the recording after its event 5.
    expect(query(calls[2].route).after).equals('5')
    const since = await proxy.answer('snapshot', {
      kind: 'media',
      afterEvent: earlier.lastEvent
    })
    expect(
      (since.events as Array<{ path: string }>).map(event => event.path)
    ).deep.equals(['/photo.png'])
  })

  it('refuses a snapshot after an event it never handed out', async function () {
    const { control } = fakeControl(() => ({ events: [], lastEvent: 3 }))
    let failure: unknown
    try {
      await fixtureProxy(control, () => 0, 'usr_v').answer('snapshot', {
        afterEvent: 2.5
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('event 2.5')
  })

  it('refuses a media snapshot after an event it never handed out', async function () {
    const { control } = fakeControl(() => ({ events: [], lastEvent: 3 }))
    let failure: unknown
    try {
      await fixtureProxy(control, () => 0, 'usr_v').answer('snapshot', {
        kind: 'media',
        afterEvent: 7
      })
    } catch (error) {
      failure = error
    }
    expect(String(failure)).contains('event 7')
  })
})
