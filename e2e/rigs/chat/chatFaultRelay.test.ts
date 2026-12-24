import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError, HarnessError } from '../../core/result'
import { HOLD_CAP_MS } from '../../faults/requestRules'
import {
  type ChatFaultRelay,
  chatFaultRelay,
  type RelayActor,
  relayRule,
  type RuleBody,
  UNTIL_CLEAR
} from './chatFaultRelay'

const ACTOR: RelayActor = { userId: 'usr_hc01', conversationId: 'cnv_dm01' }
const OTHER: RelayActor = { userId: 'usr_hk02', conversationId: 'cnv_dm01' }

interface FakeRule extends RuleBody {
  id: string
  matched: number
  held: number
}

interface FakeStack {
  call: (method: string, route: string, body?: unknown) => Promise<any>
  calls: Array<{ method: string; route: string; body?: unknown }>
  rules: FakeRule[]
  failures: Map<string, { status: number; text: string }>
  match: (id: string, method?: string, hold?: boolean) => void
  settle: (id: string, outcome: 'forwarded' | 'failed' | 'closed') => void
  foreign: () => void
  lookupFailed: (status: number | null, reason: string) => void
  /** Drops the recording's oldest events, as its cap does. */
  forget: (count: number) => void
}

/**
 * The fault server's rule and recording routes as `StackControl.call` reaches
 * them: a non-OK answer throws the `HarnessError` the real call throws.
 */
function fakeStack(): FakeStack {
  const calls: Array<{ method: string; route: string; body?: unknown }> = []
  const rules: FakeRule[] = []
  let events: Array<Record<string, unknown> & { event: number }> = []
  const failures = new Map<string, { status: number; text: string }>()
  let next = 1
  let event = 0
  let firstEvent = 1
  const at = (n: number): number => Date.UTC(2026, 11, 7) + n * 1000
  const refuse = (
    method: string,
    route: string,
    status: number,
    text = ''
  ): never => {
    throw new HarnessError(
      `the stack's control answered ${method} ${route} with ${status}${text === '' ? '' : `: ${text}`}`
    )
  }
  const call = async (
    method: string,
    route: string,
    body?: unknown
  ): Promise<any> => {
    calls.push({ method, route, ...(body === undefined ? {} : { body }) })
    const failure = failures.get(`${method} ${route}`)
    if (failure != null) refuse(method, route, failure.status, failure.text)
    if (method === 'PUT' && route === 'rules') {
      const rule = {
        ...(body as RuleBody),
        id: `r${next++}`,
        matched: 0,
        held: 0
      }
      rules.push(rule)
      return { rule }
    }
    if (method === 'GET' && route === 'rules') return { rules }
    const id = /^rules\/(r\d+)$/.exec(route)?.[1]
    if (method === 'DELETE' && id != null) {
      const at = rules.findIndex(rule => rule.id === id)
      if (at < 0) refuse(method, route, 404, 'no rule')
      rules.splice(at, 1)
      return { cleared: [id], settled: 0 }
    }
    const asked = /^recording\?type=([a-z-]+)&after=(\d+)$/.exec(route)
    if (method === 'GET' && asked != null)
      return {
        events: events.filter(
          row => row.type === asked[1] && row.event > Number(asked[2])
        ),
        lastEvent: event,
        firstEvent
      }
    return refuse(method, route, 404, 'no route')
  }
  return {
    call,
    calls,
    rules,
    failures,
    /** The fault server's rule `id` claims a request. */
    match: (id: string, method = 'POST', hold = false) => {
      const rule = rules.find(row => row.id === id)!
      rule.matched += 1
      if (hold) rule.held += 1
      events.push({
        event: ++event,
        at: at(event),
        type: 'rule-matched',
        actorId: rule.person,
        ruleId: id,
        action: rule.action,
        class: rule.class,
        method,
        path: '/api/v1/chat/conversations/x/messages',
        query: {}
      })
    },
    settle: (id: string, outcome: 'forwarded' | 'failed' | 'closed') => {
      const rule = rules.find(row => row.id === id)
      if (rule != null) rule.held -= 1
      events.push({
        event: ++event,
        at: at(event),
        type: 'rule-settled',
        ruleId: id,
        outcome,
        status: outcome === 'failed' ? 503 : 200
      })
    },
    foreign: () => {
      events.push({
        event: ++event,
        at: at(event),
        type: 'rule-matched',
        ruleId: 'r999',
        method: 'GET'
      })
    },
    lookupFailed: (status, reason) => {
      events.push({
        event: ++event,
        at: at(event),
        type: 'person-lookup-failed',
        actorId: null,
        status,
        reason
      })
    },
    forget: count => {
      events = events.filter(row => row.event >= firstEvent + count)
      firstEvent += count
    }
  }
}

const relayOn = (stack: FakeStack): ChatFaultRelay =>
  chatFaultRelay(stack, { ios: ACTOR, other: OTHER })

async function refusal(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a refusal')
}

describe('the chat fault relay', function () {
  describe('translation', function () {
    const rows: Array<
      [
        string,
        number | typeof UNTIL_CLEAR,
        Partial<RuleBody> & { class: string },
        number,
        string
      ]
    > = [
      ['send', 0, { class: 'send', action: 'fail', status: 503 }, 1, 'failure'],
      [
        'send',
        15000,
        {
          class: 'send',
          action: 'hold-then-fail',
          holdMs: 15000,
          status: 503
        },
        1,
        'failure'
      ],
      [
        'failure',
        0,
        { class: 'send', action: 'fail', status: 503 },
        1,
        'failure'
      ],
      [
        'pending-failure',
        15000,
        {
          class: 'send',
          action: 'hold-then-fail',
          holdMs: 15000,
          status: 503
        },
        1,
        'failure'
      ],
      [
        'success',
        5,
        { class: 'send', action: 'hold-then-release', holdMs: 5 },
        1,
        'success'
      ],
      [
        'pending-success',
        60000,
        { class: 'send', action: 'hold-then-release', holdMs: 60000 },
        1,
        'success'
      ],
      [
        'page',
        0,
        { class: 'history-page', action: 'fail', status: 503 },
        1,
        'failure'
      ],
      [
        'page',
        15000,
        {
          class: 'history-page',
          action: 'hold-then-fail',
          holdMs: 15000,
          status: 503
        },
        1,
        'failure'
      ],
      ['empty', 0, { class: 'history-page', action: 'empty' }, 1, 'empty'],
      [
        'delay',
        15000,
        { class: 'history-page', action: 'hold-then-release', holdMs: 15000 },
        1,
        'success'
      ],
      [
        'history-delay',
        60000,
        { class: 'epochs', action: 'hold-then-release', holdMs: 60000 },
        1,
        'success'
      ],
      [
        'history-failure',
        0,
        { class: 'epochs', action: 'fail', status: 503 },
        1,
        'failure'
      ],
      [
        'history-failure',
        10,
        { class: 'epochs', action: 'hold-then-fail', holdMs: 10, status: 503 },
        1,
        'failure'
      ],
      [
        'history-outage',
        0,
        { class: 'epochs', action: 'fail', status: 503 },
        100,
        'failure'
      ],
      [
        'history-outage',
        20,
        { class: 'epochs', action: 'hold-then-fail', holdMs: 20, status: 503 },
        100,
        'failure'
      ],
      [
        'history-delay',
        UNTIL_CLEAR,
        { class: 'epochs', action: 'hold-then-release', holdMs: HOLD_CAP_MS },
        1,
        'success'
      ],
      [
        'pending-success',
        UNTIL_CLEAR,
        { class: 'send', action: 'hold-then-release', holdMs: HOLD_CAP_MS },
        1,
        'success'
      ],
      [
        'page',
        UNTIL_CLEAR,
        {
          class: 'history-page',
          action: 'hold-then-fail',
          holdMs: HOLD_CAP_MS,
          status: 503
        },
        1,
        'failure'
      ],
      [
        'pending-upload-success',
        UNTIL_CLEAR,
        {
          class: 'attachment-part',
          action: 'hold-then-release',
          holdMs: HOLD_CAP_MS
        },
        1,
        'success'
      ],
      [
        'pending-upload-failure',
        UNTIL_CLEAR,
        {
          class: 'attachment-part',
          action: 'hold-then-fail',
          holdMs: HOLD_CAP_MS,
          status: 503
        },
        1,
        'failure'
      ],
      [
        'epoch-delay',
        60000,
        { class: 'epoch-post', action: 'hold-then-release', holdMs: 60000 },
        1,
        'success'
      ]
    ]
    for (const [action, delay, expected, times, mode] of rows)
      it(`turns ${action} with delay ${delay} into its ${expected.class} rule`, async function () {
        const translated = relayRule(ACTOR, action, delay)
        expect(translated.rule).deep.equals({
          person: ACTOR.userId,
          // An upload's path names no conversation, so its rule names none.
          ...(expected.class === 'attachment-part'
            ? {}
            : { conversation: ACTOR.conversationId }),
          times,
          ...expected
        })
        expect(translated.rule).not.to.have.property('code')
        expect(translated.times).equals(times)
        expect(translated.mode).equals(mode)
        const stack = fakeStack()
        await relayOn(stack).control(
          delay === 0
            ? ['ios', action, 'gate-1']
            : ['ios', action, 'gate-1', String(delay)]
        )
        expect(stack.calls).deep.equals([
          {
            method: 'GET',
            route: `recording?type=rule-matched&after=${Number.MAX_SAFE_INTEGER}`
          },
          { method: 'PUT', route: 'rules', body: translated.rule }
        ])
      })
  })

  describe('refusals', function () {
    const cases: Array<[string, string[], RegExp]> = [
      ['an unknown action', ['ios', 'teleport', 'g'], /unknown relay action/],
      ['an unknown actor', ['web', 'send', 'g'], /unknown relay actor/],
      [
        'an inherited actor name',
        ['toString', 'send', 'g'],
        /unknown relay actor/
      ],
      ['an empty gateId', ['ios', 'send', ''], /gateId/],
      ['a 121-character gateId', ['ios', 'send', 'g'.repeat(121)], /gateId/],
      ['a gateId with a slash', ['ios', 'send', 'a/b'], /gateId/],
      ['a fractional delay', ['ios', 'send', 'g', '1.5'], /integer/],
      ['a word for a delay', ['ios', 'send', 'g', 'soon'], /integer/],
      ['an empty delay', ['ios', 'send', 'g', ''], /integer/],
      ['a negative delay', ['ios', 'send', 'g', '-1'], /integer/],
      ['a delay above 60000', ['ios', 'send', 'g', '60001'], /integer/],
      [
        'until-clear in another case',
        ['ios', 'send', 'g', 'Until-Clear'],
        /until-clear/
      ],
      [
        'until-clear for an action with no hold',
        ['ios', 'empty', 'g', UNTIL_CLEAR],
        /takes no delay/
      ],
      [
        'a success action with no delay',
        ['ios', 'success', 'g'],
        /needs a delay/
      ],
      [
        'a delay action with no delay',
        ['ios', 'delay', 'g', '0'],
        /needs a delay/
      ],
      ['empty with a delay', ['ios', 'empty', 'g', '10'], /takes no delay/],
      ['two arguments', ['ios', 'send'], /2 arguments/],
      ['five arguments', ['ios', 'send', 'g', '1', 'x'], /5 arguments/],
      ['no arguments', [], /0 arguments/]
    ]
    for (const [name, args, message] of cases)
      it(`refuses ${name} before any request`, async function () {
        const stack = fakeStack()
        const error = await refusal(relayOn(stack).control(args))
        expect(error).instanceOf(Error)
        expect(error).not.instanceOf(BlockedError)
        expect(error.message).match(message)
        expect(stack.calls).deep.equals([])
      })

    it('refuses a malformed actor before any request', async function () {
      for (const actor of [
        { userId: 'hc01', conversationId: 'cnv_dm01' },
        { userId: 'usr_hc01', conversationId: 'dm01' },
        { userId: 'usr_hc01', conversationId: 'cnv_dm/01' }
      ]) {
        const stack = fakeStack()
        const error = await refusal(
          chatFaultRelay(stack, { ios: actor }).control(['ios', 'send', 'g'])
        )
        expect(error.message).match(/is not a (user|conversation) id/)
        expect(stack.calls).deep.equals([])
      }
    })

    it('refuses a gateId it already used, also after clear', async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'send', 'once'])
      const again = await refusal(relay.control(['other', 'page', 'once']))
      expect(again.message).match(/already used/)
      await relay.control(['clear'])
      const calls = stack.calls.length
      const afterClear = await refusal(relay.control(['ios', 'send', 'once']))
      expect(afterClear.message).match(/already used/)
      expect(stack.calls.length).equals(calls)
    })
  })

  describe('blocking', function () {
    it('blocks with no stack control', function () {
      expect(() => chatFaultRelay(undefined, { ios: ACTOR }))
        .to.throw(BlockedError)
        .with.property('message', 'the stack has no control routes')
    })

    it('blocks when the fault server has no request rules', async function () {
      const stack = fakeStack()
      stack.failures.set('PUT rules', { status: 404, text: 'no route' })
      const error = await refusal(relayOn(stack).control(['ios', 'send', 'g']))
      expect(error).instanceOf(BlockedError)
      expect(error.message).equals(
        "the stack's fault server has no request rules"
      )
    })

    it('blocks when the fault server has no recording, before any rule', async function () {
      const stack = fakeStack()
      const route = `recording?type=rule-matched&after=${Number.MAX_SAFE_INTEGER}`
      stack.failures.set(`GET ${route}`, { status: 404, text: 'no route' })
      const error = await refusal(relayOn(stack).control(['ios', 'send', 'g']))
      expect(error).instanceOf(BlockedError)
      expect(error.message).equals("the stack's fault server has no recording")
      expect(stack.rules).deep.equals([])
    })

    it('rethrows a 500 on PUT rules unchanged', async function () {
      const stack = fakeStack()
      stack.failures.set('PUT rules', { status: 500, text: 'boom' })
      const error = await refusal(relayOn(stack).control(['ios', 'send', 'g']))
      expect(error).instanceOf(HarnessError)
      expect(error.message).equals(
        "the stack's control answered PUT rules with 500: boom"
      )
    })

    it('rethrows a 404 on GET recording unchanged', async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'send', 'g'])
      stack.failures.set('GET recording?type=rule-matched&after=0', {
        status: 404,
        text: 'no route'
      })
      const error = await refusal(relay.audit())
      expect(error).instanceOf(HarnessError)
      expect(error).not.instanceOf(BlockedError)
      expect(error.message).equals(
        "the stack's control answered GET recording?type=rule-matched&after=0 with 404: no route"
      )
    })
  })

  describe('clear', function () {
    it("deletes every rule the relay owns by id, an exhausted one too, and no other caller's", async function () {
      const stack = fakeStack()
      await stack.call('PUT', 'rules', { class: 'socket', action: 'fail' })
      const relay = relayOn(stack)
      await relay.control(['ios', 'pending-success', 'a', '60000'])
      await relay.control(['other', 'history-outage', 'b'])
      stack.match('r2', 'POST', true)
      expect(stack.rules[1]).include({ matched: 1, times: 1, held: 1 })
      stack.calls.length = 0
      await relay.control(['clear'])
      expect(stack.calls).deep.equals([
        { method: 'DELETE', route: 'rules/r2' },
        { method: 'DELETE', route: 'rules/r3' }
      ])
      expect(stack.rules.map(rule => rule.id)).deep.equals(['r1'])
    })

    it('counts a 404 as already gone and rethrows a 500, still clearing the rest', async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'send', 'a'])
      await relay.control(['ios', 'page', 'b'])
      await relay.control(['ios', 'empty', 'c'])
      stack.rules.splice(0, 1)
      stack.failures.set('DELETE rules/r2', { status: 500, text: 'stuck' })
      const error = await refusal(relay.control(['clear']))
      expect(error.message).equals(
        "the stack's control answered DELETE rules/r2 with 500: stuck"
      )
      expect(stack.rules.map(rule => rule.id)).deep.equals(['r2'])
      stack.failures.delete('DELETE rules/r2')
      stack.calls.length = 0
      await relay.control(['clear'])
      expect(stack.calls).deep.equals([{ method: 'DELETE', route: 'rules/r2' }])
    })

    it('sends nothing on a second clear, or with no rules', async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['clear'])
      expect(stack.calls).deep.equals([])
      await relay.control(['ios', 'send', 'a'])
      await relay.control(['clear'])
      stack.calls.length = 0
      await relay.control(['clear'])
      expect(stack.calls).deep.equals([])
    })

    it("still answers the cleared gates' audit rows", async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'pending-failure', 'a', '15000'])
      stack.match('r1', 'POST', true)
      await relay.control(['clear'])
      stack.settle('r1', 'failed')
      expect((await relay.audit()).map(row => row.gateId)).deep.equals([
        'a',
        'a'
      ])
    })
  })

  describe('audit', function () {
    it("reads both event types, keeps only the relay's rules, in event order", async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'history-outage', 'outage'])
      await relay.control(['other', 'pending-success', 'send', '60000'])
      await relay.control(['ios', 'page', 'page', '15000'])
      await relay.control(['ios', 'delay', 'gone', '100'])
      stack.match('r1', 'GET')
      stack.match('r2', 'POST', true)
      stack.foreign()
      stack.match('r1', 'GET')
      stack.match('r3', 'GET', true)
      stack.settle('r2', 'forwarded')
      stack.match('r1', 'GET')
      stack.settle('r3', 'failed')
      stack.match('r4', 'GET', true)
      stack.settle('r4', 'closed')
      const audit = await relay.audit()
      expect(stack.calls.slice(-2)).deep.equals([
        { method: 'GET', route: 'recording?type=rule-matched&after=0' },
        { method: 'GET', route: 'recording?type=rule-settled&after=0' }
      ])
      expect(audit).deep.equals([
        {
          gateId: 'outage',
          remaining: 99,
          stackAt: '2026-12-07T00:00:01.000Z',
          method: 'GET',
          mode: 'failure'
        },
        {
          gateId: 'send',
          remaining: 0,
          stackAt: '2026-12-07T00:00:02.000Z',
          method: 'POST',
          mode: 'success'
        },
        {
          gateId: 'outage',
          remaining: 98,
          stackAt: '2026-12-07T00:00:04.000Z',
          method: 'GET',
          mode: 'failure'
        },
        {
          gateId: 'page',
          remaining: 0,
          stackAt: '2026-12-07T00:00:05.000Z',
          method: 'GET',
          mode: 'failure'
        },
        {
          gateId: 'send',
          remaining: 0,
          stackAt: '2026-12-07T00:00:06.000Z',
          event: 'delay-released',
          outcome: 'forwarded'
        },
        {
          gateId: 'outage',
          remaining: 97,
          stackAt: '2026-12-07T00:00:07.000Z',
          method: 'GET',
          mode: 'failure'
        },
        {
          gateId: 'page',
          remaining: 0,
          stackAt: '2026-12-07T00:00:08.000Z',
          event: 'delay-released',
          outcome: 'failed'
        },
        {
          gateId: 'gone',
          remaining: 0,
          stackAt: '2026-12-07T00:00:09.000Z',
          method: 'GET',
          mode: 'success'
        },
        {
          gateId: 'gone',
          remaining: 0,
          stackAt: '2026-12-07T00:00:10.000Z',
          event: 'closed',
          outcome: 'closed'
        }
      ])
      for (const row of audit) expect(row).not.to.have.property('at')
    })

    it("carries an empty rule's mode and answers nothing before any match", async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      expect(await relay.audit()).deep.equals([])
      await relay.control(['ios', 'empty', 'e'])
      stack.match('r1', 'GET')
      expect(await relay.audit()).deep.equals([
        {
          gateId: 'e',
          remaining: 0,
          stackAt: '2026-12-07T00:00:01.000Z',
          method: 'GET',
          mode: 'empty'
        }
      ])
    })
    it('reads only the events since its first gate, and fails once the recording has dropped one of them', async function () {
      const stack = fakeStack()
      stack.foreign()
      stack.foreign()
      const relay = relayOn(stack)
      await relay.control(['ios', 'history-outage', 'outage'])
      stack.match('r1', 'GET')
      stack.match('r1', 'GET')
      const audit = await relay.audit()
      expect(stack.calls.slice(-2).map(call => call.route)).deep.equals([
        'recording?type=rule-matched&after=2',
        'recording?type=rule-settled&after=2'
      ])
      expect(audit.map(row => row.remaining)).deep.equals([99, 98])
      // Events 1 and 2 were before the gate: dropping them changes nothing.
      stack.forget(2)
      expect(await relay.audit()).has.length(2)
      stack.forget(1)
      const error = await refusal(relay.audit())
      expect(error.message).equals(
        "the fault server's recording no longer holds events 3–3, from the relay's first gate on: its audit would miss them"
      )
    })

    it('names the lookups that named nobody since its first gate', async function () {
      const stack = fakeStack()
      stack.lookupFailed(401, 'status 401')
      const relay = relayOn(stack)
      expect(await relay.lookupFailures?.()).deep.equals([])
      await relay.control(['ios', 'page', 'p'])
      stack.lookupFailed(429, 'status 429')
      stack.lookupFailed(null, 'timeout')
      expect(await relay.lookupFailures?.()).deep.equals([
        'event 2: status 429',
        'event 3: timeout'
      ])
    })
  })

  describe('held', function () {
    it('is true while the listing holds the rule with held above 0, also when exhausted', async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'pending-success', 'a', '60000'])
      expect(await relay.held('a')).equals(false)
      stack.match('r1', 'POST', true)
      expect(stack.rules[0]).include({ matched: 1, times: 1 })
      expect(await relay.held('a')).equals(true)
      stack.settle('r1', 'forwarded')
      expect(await relay.held('a')).equals(false)
    })

    it('is false when the rule is gone from the listing, for a cleared gate, and for an unknown one', async function () {
      const stack = fakeStack()
      const relay = relayOn(stack)
      await relay.control(['ios', 'pending-success', 'a', '60000'])
      await relay.control(['ios', 'pending-success', 'b', '60000'])
      stack.match('r1', 'POST', true)
      stack.match('r2', 'POST', true)
      stack.rules.splice(0, 1)
      expect(await relay.held('a')).equals(false)
      await relay.control(['clear'])
      stack.calls.length = 0
      expect(await relay.held('b')).equals(false)
      expect(await relay.held('never')).equals(false)
      expect(stack.calls).deep.equals([])
    })
  })
})
