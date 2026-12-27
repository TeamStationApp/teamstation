import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type ClassedRequest,
  FAIL_MESSAGE,
  HOLD_CAP_MS,
  REQUEST_CLASSES,
  requestClass,
  RequestRules,
  type RuleEvent,
  ruleProblem,
  type RuleSpec,
  rulesRoute,
  type RuleTimers,
  withoutFields
} from './requestRules'

const C = '/api/v1/chat/conversations/cnv_1'

/** A clock whose timers run only when it is moved on. */
class FakeClock implements RuleTimers {
  at = 0
  private readonly timers = new Map<number, { due: number; run: () => void }>()
  private next = 1
  set = (run: () => void, ms: number): unknown => {
    const id = this.next++
    this.timers.set(id, { due: this.at + ms, run })
    return id
  }

  clear = (timer: unknown): void => {
    this.timers.delete(timer as number)
  }

  tick(ms: number): void {
    this.at += ms
    for (const [id, timer] of [...this.timers]) {
      if (timer.due <= this.at) {
        this.timers.delete(id)
        timer.run()
      }
    }
  }

  get pending(): number {
    return this.timers.size
  }
}

/** A response that records what it was answered. */
class FakeResponse extends EventEmitter {
  status = 0
  body = ''
  headers: Record<string, unknown> = {}
  ended = false
  writeHead(status: number, headers: Record<string, unknown>): this {
    this.status = status
    this.headers = headers
    return this
  }

  end(body = ''): void {
    this.body = body
    this.ended = true
  }
}

function exchange(): {
  req: IncomingMessage
  res: FakeResponse
  forwarded: () => number
  forward: () => void
} {
  let count = 0
  const req = Object.assign(new PassThrough(), {
    method: 'GET',
    url: '/'
  }) as unknown as IncomingMessage
  return {
    req,
    res: new FakeResponse(),
    forwarded: () => count,
    forward: () => {
      count++
    }
  }
}

function classed(method: string, url: string): ClassedRequest {
  const request = requestClass(method, url)
  if (request == null) throw new Error(`${method} ${url} is in no class`)
  return request
}

function rulesWith(clock = new FakeClock()): {
  rules: RequestRules
  events: RuleEvent[]
  clock: FakeClock
} {
  const events: RuleEvent[] = []
  const rules = new RequestRules({
    onEvent: event => events.push(event),
    now: () => clock.at,
    timers: clock
  })
  return { rules, events, clock }
}

/** Claims and acts on a request as the proxy does; whether a rule took it. */
function run(
  rules: RequestRules,
  request: ClassedRequest,
  person: string | null,
  x: ReturnType<typeof exchange>
): boolean {
  const rule = rules.claim(request, person)
  if (rule == null) return false
  rules.act(
    rule,
    request,
    person,
    x.req,
    x.res as unknown as ServerResponse,
    x.forward
  )
  return true
}

describe('request classes', function () {
  it('maps each table row and refuses near misses', function () {
    const name = (method: string, url: string): string | undefined =>
      requestClass(method, url)?.class
    expect(name('GET', `${C}/messages`)).equals('history')
    expect(name('GET', `${C}/messages?after=3`)).equals('history')
    expect(name('GET', `${C}/messages?before=3&limit=50`)).equals(
      'history-page'
    )
    expect(name('POST', `${C}/messages`)).equals('send')
    expect(name('PATCH', `${C}/preferences`)).equals('preferences')
    expect(name('GET', `${C}/epochs?boxesAfter=2`)).equals('epochs')
    expect(name('GET', `${C}/epochs`)).equals(undefined)
    expect(name('POST', `${C}/epochs`)).equals('epoch-post')
    expect(name('GET', '/api/v1/chat/attachments/a')).equals('attachment')
    expect(name('GET', '/api/v1/users?slug=moob-7k2q9xwd')).equals(
      'person-by-slug'
    )
    expect(name('GET', '/api/v1/users?q=moob-7k2q9xwd')).equals(undefined)
    expect(name('GET', '/api/v1/users/usr_1?slug=moob-7k2q9xwd')).equals(
      undefined
    )
    expect(name('POST', '/api/v1/users?slug=moob-7k2q9xwd')).equals(undefined)
    expect(name('GET', '/api/v1/players/usr_1')).equals('player')
    expect(name('GET', '/api/v1/players/usr_1?forTeam=tem_1')).equals('player')
    expect(name('GET', '/api/v1/players')).equals(undefined)
    expect(name('PATCH', '/api/v1/players/usr_1')).equals(undefined)
    expect(name('GET', '/api/v1/chat/dm-reach?userId=usr_1')).equals('dm-reach')
    expect(name('POST', '/api/v1/chat/dm-reach')).equals(undefined)
    expect(name('POST', '/api/v1/chat/dms')).equals('dm-start')
    expect(name('GET', '/api/v1/chat/dms')).equals(undefined)
    expect(name('POST', '/api/v1/chat/dms/cnv_1/members')).equals(undefined)
    expect(requestClass('GET', '/api/v1/players/usr_1')?.conversation).equals(
      null
    )
    expect(name('GET', '/socket')).equals('socket')
    expect(name('GET', `${C}/messages/x`)).equals(undefined)
    expect(name('DELETE', `${C}/messages`)).equals(undefined)
    expect(name('GET', '/api/v1/chat/conversations/cnv_1/x/messages')).equals(
      undefined
    )
    expect(name('GET', '/api/v1/teams')).equals(undefined)
    expect(requestClass('POST', `${C}/messages`)?.conversation).equals('cnv_1')
    expect(
      requestClass('GET', '/api/v1/chat/attachments/a')?.conversation
    ).equals(null)
    expect(
      requestClass('GET', '/api/v1/users?slug=moob-7k2q9xwd')
    ).deep.include({ conversation: null, query: { slug: 'moob-7k2q9xwd' } })
    expect(REQUEST_CLASSES.map(row => row.name)).includes('history-page')
  })

  it('names a team, league or division group read by its group, and no other read of it', function () {
    expect(requestClass('GET', '/api/v1/divisions/div_1')).deep.equals({
      class: 'group-read',
      method: 'GET',
      path: '/api/v1/divisions/div_1',
      conversation: 'div_1',
      query: {}
    })
    expect(
      requestClass('GET', '/api/v1/leagues/lea_1?x=1')?.conversation
    ).equals('lea_1')
    expect(requestClass('GET', '/api/v1/teams/tea_1')?.conversation).equals(
      'tea_1'
    )
    expect(requestClass('GET', '/api/v1/teams/search')).equals(null)
    expect(requestClass('PUT', '/api/v1/divisions/div_1')).equals(null)
    expect(requestClass('GET', '/api/v1/divisions/div_1/games')?.class).equals(
      'division-games'
    )
    expect(requestClass('GET', '/api/v1/groups/division/div_1')).equals(null)
  })

  it('names a league’s Umpire requirements read by its league', function () {
    expect(
      requestClass('GET', '/api/v1/leagues/lea_1/umpire-requirements')
    ).deep.equals({
      class: 'umpire-requirements-read',
      method: 'GET',
      path: '/api/v1/leagues/lea_1/umpire-requirements',
      conversation: 'lea_1',
      query: {}
    })
    expect(
      requestClass('PUT', '/api/v1/leagues/lea_1/umpire-requirements')
    ).equals(null)
  })

  it('names what the pages with a hero card ask, and no other request of theirs', function () {
    const asked: Array<[request: string, name: string | undefined]> = [
      ['GET /me/roles', 'roles'],
      ['GET /me/roles/x', undefined],
      ['GET /teams/tem_1/players/usr_1/guardians', 'player-guardians'],
      ['POST /teams/tem_1/players/usr_1/guardians', 'player-guardians'],
      ['DELETE /teams/tem_1/players/usr_1/guardians/usr_2', 'player-guardians'],
      ['DELETE /teams/tem_1/players/usr_1/guardians', undefined],
      ['GET /events/evt_1/info', 'event-replies'],
      ['GET /events/evt_1', undefined],
      ['PUT /events/evt_1/rsvps/usr_1', 'event-reply'],
      ['PUT /events/evt_1/rsvps', undefined],
      ['GET /sponsor-rows?teamId=tem_1', 'sponsor-rows'],
      ['PUT /sponsor-rows', undefined],
      ['GET /players/usr_1/highlights?before=3', 'player-highlights'],
      ['GET /videos/vid_1/highlights', undefined],
      ['GET /players/usr_1/stats', 'player-stats'],
      ['GET /teams/tem_1/stats', undefined],
      ['PUT /teams/tem_1/players/usr_1/settings', 'player-save'],
      ['PUT /players/usr_1/settings', 'player-save'],
      ['GET /players/usr_1/settings', undefined],
      ['PUT /people/usr_1/age', 'person-age'],
      ['PUT /me/account/age', undefined],
      ['GET /teams/search?query=a', undefined],
      ['GET /teams?view=public', undefined],
      ['PUT /teams/tem_1', undefined],
      ['GET /teams/tem_1/people/usr_1', 'person-page'],
      ['GET /leagues/lea_1/people/usr_1', 'person-page'],
      ['GET /teams/tem_1/people', undefined],
      ['GET /teams/tem_1/games?limit=9', 'team-games'],
      ['POST /teams/tem_1/games', undefined],
      ['GET /divisions/div_1/games?public', 'division-games'],
      ['GET /events?division=div_1&limit=20', 'division-games'],
      ['GET /events?team=tem_1', undefined],
      ['GET /divisions/div_1/teams', 'division-teams'],
      ['GET /teams/tem_1/teams', undefined],
      ['GET /divisions/div_1/stats', 'division-stats'],
      ['GET /divisions/div_1/people', 'level-people'],
      ['GET /leagues/lea_1/people', 'level-people'],
      ['GET /divisions?view=public&query=hawks', 'group-search'],
      ['GET /divisions?view=public', undefined],
      ['GET /divisions/div_1/standings', 'standings'],
      ['GET /invites?scopeType=team', 'scope-invites'],
      ['GET /invites/inv_1', undefined],
      ['GET /me/follows', 'follows'],
      ['PUT /me/follows/team/tem_1', 'follow'],
      ['DELETE /me/follows/team/tem_1', 'unfollow'],
      ['PUT /manage/team/tem_1/people/usr_1/roles/coach', 'role-give'],
      ['DELETE /manage/team/tem_1/people/usr_1/roles/coach', undefined],
      ['PUT /manage/team/tem_1/people/usr_1/roles', undefined],
      ['PUT /groups/division/div_1', 'group-save'],
      ['GET /manage/league/lea_1', 'group-people'],
      ['GET /manage/league/lea_1/people', undefined],
      ['GET /game-requests?scopeKind=team', 'game-requests'],
      ['POST /game-requests', undefined],
      ['PUT /manage/league/lea_1/safesport', 'safesport-save'],
      ['PUT /manage/team/tem_1/safesport', undefined],
      ['PUT /leagues/lea_1/umpire-settings', 'umpire-save'],
      ['GET /leagues/lea_1/umpire-settings', undefined],
      ['DELETE /manage/team/tem_1/people/usr_1', 'person-remove'],
      ['DELETE /divisions/div_1/memberships/tem_1', 'participation-end'],
      ['PUT /divisions/div_1/memberships/tem_1', undefined],
      ['PUT /parent-links', 'parent-leave'],
      ['GET /seasons?league=lea_1&limit=20', 'league-seasons'],
      ['POST /parent-previews', 'parent-preview'],
      ['GET /parent-previews', undefined],
      ['POST /relationship-requests', 'relationship-request'],
      ['POST /relationship-requests/rel_1/accept', undefined],
      ['GET /me/account', 'account'],
      ['PUT /me/account/name', 'account-save'],
      ['PUT /me/account/photo', 'account-save'],
      ['PUT /me/account/password', 'account-save'],
      ['PUT /me/account/emails/primary', 'account-save'],
      ['POST /me/account/password/reset', 'account-code'],
      ['POST /me/account/emails/request', 'account-code'],
      ['POST /me/account/emails/confirm', 'account-code'],
      ['DELETE /me/account', 'account-delete'],
      ['DELETE /me/account/photo', undefined],
      ['GET /chat/blocks', 'chat-blocks'],
      ['DELETE /chat/blocks/usr_1', 'chat-unblock'],
      ['POST /chat/blocks', undefined],
      ['GET /me/affiliations', 'affiliations'],
      ['GET /me/api-keys?areas=a', 'api-keys'],
      ['DELETE /me/api-keys/key_1', 'api-key-delete'],
      ['POST /me/api-keys', undefined],
      ['GET /users?view=administration&query=a', 'user-directory'],
      ['GET /users?query=a', undefined],
      ['GET /users/usr_1/administration', 'user-administration'],
      ['PUT /users/usr_1/administration', undefined],
      ['GET /node/logins?cursor=a', 'node-logins'],
      ['GET /node/sessions', 'node-sessions']
    ]
    for (const [request, wanted] of asked) {
      const [method, path] = request.split(' ')
      const found = requestClass(method, `/api/v1${path}`)
      expect(found?.class, request).equals(wanted)
      // Only chat's paths name a conversation.
      expect(found?.conversation ?? null, request).equals(null)
      // And only under the API.
      expect(requestClass(method, path), path).equals(null)
    }
  })
})

describe('the live-streams class', function () {
  const LIVE = '/api/v1/games/g1/live-streams'

  it("U9 takes a GET of a game's cameras, with the game as its conversation, and nothing near it", function () {
    expect(requestClass('GET', LIVE)).deep.equals({
      class: 'live-streams',
      method: 'GET',
      path: LIVE,
      conversation: 'g1',
      query: {}
    })
    expect(requestClass('GET', `${LIVE}?after=2`)?.class).equals('live-streams')
    expect(requestClass('POST', LIVE)).equals(null)
    expect(requestClass('GET', `${LIVE}/s1`)).equals(null)
    expect(requestClass('GET', '/api/v1/games/g1/x/live-streams')).equals(null)
    // A chat request keeps its own class.
    expect(requestClass('GET', `${C}/messages`)?.class).equals('history')
    expect(
      ruleProblem({
        class: 'live-streams',
        action: 'hold-then-release',
        conversation: 'g1',
        times: 1,
        holdMs: 180_000
      })
    ).equals(null)
  })

  it('U9 holds the first read of the game with times 1, forwards the next at once, and forwards the held one on release', function () {
    const { rules, events } = rulesWith()
    const view = rules.install({
      class: 'live-streams',
      action: 'hold-then-release',
      conversation: 'g1',
      times: 1,
      holdMs: 180_000
    })
    const read = classed('GET', LIVE)
    // Another game's read is not the rule's.
    expect(
      run(
        rules,
        classed('GET', '/api/v1/games/g2/live-streams'),
        null,
        exchange()
      )
    ).equals(false)
    const first = exchange()
    expect(run(rules, read, null, first)).equals(true)
    const second = exchange()
    expect(run(rules, read, null, second)).equals(false)
    expect(first.forwarded()).equals(0)
    expect(rules.list()[0]).includes({ matched: 1, held: 1 })
    expect(rules.release(view.id)).equals(1)
    expect(first.forwarded()).equals(1)
    expect(rules.list()[0]).includes({ matched: 1, held: 0 })
    expect(
      events.map(event =>
        event.type === 'rule-matched'
          ? [event.type, event.class, event.conversation]
          : [event.type, event.by, event.outcome]
      )
    ).deep.equals([
      ['rule-matched', 'live-streams', 'g1'],
      ['rule-settled', 'release', 'forwarded']
    ])
  })
})

describe('a rule that leaves fields out', function () {
  it('names a season’s own read by its season', function () {
    expect(requestClass('GET', '/api/v1/seasons/sea_1')).deep.equals({
      class: 'season-read',
      method: 'GET',
      path: '/api/v1/seasons/sea_1',
      conversation: 'sea_1',
      query: {}
    })
    expect(requestClass('PATCH', '/api/v1/seasons/sea_1')).equals(null)
    expect(requestClass('GET', '/api/v1/seasons/sea_1/players')).equals(null)
  })

  it('needs the fields, and only it takes them', function () {
    const rule = { class: 'season-read', action: 'without' }
    expect(ruleProblem({ ...rule, fields: ['canOpenDrafts'] })).equals(null)
    const refused: unknown[] = [
      rule,
      { ...rule, fields: [] },
      { ...rule, fields: [''] },
      { ...rule, fields: 'canOpenDrafts' },
      { ...rule, action: 'fail', fields: ['canOpenDrafts'] }
    ]
    for (const body of refused)
      expect(ruleProblem(body), JSON.stringify(body)).a('string')
  })

  it('forwards the request marked, and no other', function () {
    const { rules } = rulesWith()
    rules.install({
      class: 'season-read',
      action: 'without',
      fields: ['canOpenDrafts'],
      times: 1
    })
    const request = classed('GET', '/api/v1/seasons/sea_1')
    const x = exchange()
    expect(run(rules, request, null, x)).equals(true)
    expect([x.forwarded(), x.res.ended]).deep.equals([1, false])
    expect(rules.leftOut(x.req)).deep.equals(['canOpenDrafts'])
    const next = exchange()
    expect(run(rules, request, null, next)).equals(false)
    expect(rules.leftOut(next.req)).equals(undefined)
  })

  it('takes them off an object, and leaves anything else', function () {
    expect(withoutFields({ a: 1, b: 2 }, ['b', 'c'])).deep.equals({ a: 1 })
    for (const value of [null, 'b', [{ b: 1 }]])
      expect(withoutFields(value, ['b'])).equals(value)
  })
})

describe('a rule', function () {
  const ok = { class: 'history', action: 'fail' }

  it('accepts the minimal rule, and refuses what it cannot follow', function () {
    expect(ruleProblem(ok)).equals(null)
    expect(
      ruleProblem({ class: 'socket', action: 'fail', person: 'usr_a' })
    ).equals(null)
    for (const action of ['defer', 'hold-then-release', 'hold-then-fail'])
      expect(ruleProblem({ class: 'socket', action }), action).equals(null)
    expect(ruleProblem({ ...ok, code: 'forbidden' })).equals(null)
    expect(ruleProblem({ ...ok, code: 'unavailable' })).equals(null)
    expect(
      ruleProblem({ class: 'history-page', action: 'empty', beforeAtMost: 412 })
    ).equals(null)
    const refused: unknown[] = [
      null,
      [],
      'rule',
      { ...ok, extra: 1 },
      { class: 'nowhere', action: 'fail' },
      { class: 'history', action: 'explode' },
      { class: 'send', action: 'empty' },
      { class: 'epochs', action: 'empty' },
      { ...ok, code: '' },
      { ...ok, code: 42 },
      { ...ok, code: 'serviceUnavailable' },
      { class: 'socket', action: 'empty' },
      { ...ok, times: 0 },
      { ...ok, times: 101 },
      { ...ok, holdMs: 0 },
      { ...ok, holdMs: 600001 },
      { ...ok, status: 399 },
      { ...ok, status: 600 },
      { class: 'history-page', action: 'fail', beforeAtMost: 1.5 },
      { class: 'history-page', action: 'fail', beforeAtMost: '412' },
      { class: 'send', action: 'fail', beforeAtMost: 412 },
      { ...ok, person: '' },
      { ...ok, conversation: 7 }
    ]
    for (const body of refused)
      expect(ruleProblem(body), JSON.stringify(body)).a('string')
  })

  it('matches by person, conversation and beforeAtMost', function () {
    const { rules } = rulesWith()
    rules.install({ class: 'send', action: 'fail', person: 'usr_a' })
    const send = classed('POST', `${C}/messages`)
    expect(rules.match(send, 'usr_b')).equals(undefined)
    expect(rules.match(send, null)).equals(undefined)
    expect(rules.match(send, 'usr_a')?.id).equals('r1')

    rules.install({ class: 'history', action: 'empty', conversation: 'cnv_2' })
    expect(rules.match(classed('GET', `${C}/messages`), null)).equals(undefined)
    expect(
      rules.match(
        classed('GET', '/api/v1/chat/conversations/cnv_2/messages?before=9'),
        null
      )?.id
    ).equals('r2')

    rules.install({ class: 'history-page', action: 'empty', beforeAtMost: 412 })
    expect(
      rules.match(classed('GET', `${C}/messages?before=413`), null)
    ).equals(undefined)
    expect(
      rules.match(classed('GET', `${C}/messages?before=412`), null)?.id
    ).equals('r3')
    expect(rules.match(classed('GET', `${C}/messages`), null)).equals(undefined)
    expect(rules.candidates(send).map(rule => rule.id)).deep.equals(['r1'])
  })

  it('claims one of two concurrent requests with times 1, and every request without times', function () {
    const { rules } = rulesWith()
    rules.install({ class: 'send', action: 'fail', times: 1 })
    const send = classed('POST', `${C}/messages`)
    expect([
      rules.claim(send, null)?.id,
      rules.claim(send, null)?.id
    ]).deep.equals(['r1', undefined])
    expect(rules.list()[0]).includes({ matched: 1, held: 0 })
    rules.install({ class: 'send', action: 'fail' })
    for (let i = 0; i < 5; i++) expect(rules.claim(send, null)?.id).equals('r2')
    expect(rules.list()[1].matched).equals(5)
  })

  it('fails with its status and code, or internal, and answers empty with []', function () {
    const { rules } = rulesWith()
    rules.install({ class: 'send', action: 'fail', times: 1 })
    rules.install({
      class: 'send',
      action: 'fail',
      status: 403,
      code: 'forbidden'
    })
    const first = exchange()
    expect(run(rules, classed('POST', `${C}/messages`), null, first)).equals(
      true
    )
    expect([first.res.status, JSON.parse(first.res.body)]).deep.equals([
      503,
      { code: 'internal', message: FAIL_MESSAGE }
    ])
    const second = exchange()
    run(rules, classed('POST', `${C}/messages`), null, second)
    expect([second.res.status, JSON.parse(second.res.body)]).deep.equals([
      403,
      { code: 'forbidden', message: FAIL_MESSAGE }
    ])
    rules.install({ class: 'history', action: 'empty' })
    const empty = exchange()
    run(rules, classed('GET', `${C}/messages?before=3`), null, empty)
    expect([empty.res.status, empty.res.body, empty.forwarded()]).deep.equals([
      200,
      '[]',
      0
    ])
  })

  it('records a match with its query parsed', function () {
    const { rules, events, clock } = rulesWith()
    clock.at = 77
    rules.install({ class: 'history', action: 'empty' })
    rules.claim(
      classed(
        'GET',
        `${C}/messages?before=412&after=3&limit=50&order=old&id=123`
      ),
      'usr_a'
    )
    rules.claim(classed('GET', `${C}/messages`), null)
    expect(events).deep.equals([
      {
        type: 'rule-matched',
        at: 77,
        rule: 'r1',
        class: 'history-page',
        action: 'empty',
        method: 'GET',
        path: '/api/v1/chat/conversations/cnv_1/messages',
        person: 'usr_a',
        conversation: 'cnv_1',
        query: { before: 412, after: 3, limit: 50, order: 'old', id: '123' }
      },
      {
        type: 'rule-matched',
        at: 77,
        rule: 'r1',
        class: 'history',
        action: 'empty',
        method: 'GET',
        path: '/api/v1/chat/conversations/cnv_1/messages',
        person: null,
        conversation: 'cnv_1',
        query: {}
      }
    ])
  })

  it('defers until released, forwards a hold-then-release at holdMs, and fails a hold-then-fail at holdMs and at release', function () {
    const { rules, events, clock } = rulesWith()
    const send = classed('POST', `${C}/messages`)
    rules.install({ class: 'send', action: 'defer', times: 1 })
    const deferred = exchange()
    run(rules, send, null, deferred)
    clock.tick(HOLD_CAP_MS - 1)
    expect([deferred.forwarded(), rules.list()[0].held]).deep.equals([0, 1])
    expect(rules.release('r1')).equals(1)
    expect([
      deferred.forwarded(),
      rules.list()[0].held,
      rules.list().length
    ]).deep.equals([1, 0, 1])

    rules.install({
      class: 'send',
      action: 'hold-then-release',
      holdMs: 500,
      times: 1
    })
    const released = exchange()
    run(rules, send, null, released)
    clock.tick(499)
    expect(released.forwarded()).equals(0)
    clock.tick(1)
    expect(released.forwarded()).equals(1)

    rules.install({
      class: 'send',
      action: 'hold-then-fail',
      holdMs: 500,
      status: 502,
      times: 2
    })
    const timed = exchange()
    run(rules, send, null, timed)
    clock.tick(500)
    expect([timed.res.status, timed.forwarded()]).deep.equals([502, 0])
    const early = exchange()
    run(rules, send, null, early)
    expect(rules.release('r3')).equals(1)
    expect([early.res.status, JSON.parse(early.res.body).code]).deep.equals([
      502,
      'internal'
    ])
    expect(clock.pending).equals(0)
    expect(
      events
        .filter(event => event.type === 'rule-settled')
        .map(
          event =>
            event.type === 'rule-settled' && [
              event.rule,
              event.by,
              event.outcome,
              event.status
            ]
        )
    ).deep.equals([
      ['r1', 'release', 'forwarded', null],
      ['r2', 'hold', 'forwarded', null],
      ['r3', 'hold', 'failed', 502],
      ['r3', 'release', 'failed', 502]
    ])
  })

  it('settles what a cleared rule held by its action, removes it, and answers the counts', function () {
    const { rules, clock } = rulesWith()
    const send = classed('POST', `${C}/messages`)
    rules.install({ class: 'send', action: 'defer', times: 2 })
    rules.install({ class: 'send', action: 'hold-then-fail', holdMs: 1000 })
    const [a, b, c] = [exchange(), exchange(), exchange()]
    for (const x of [a, b, c]) run(rules, send, null, x)
    expect(rules.list().map(rule => rule.held)).deep.equals([2, 1])
    expect(rules.clear('r1')).deep.equals({ cleared: ['r1'], settled: 2 })
    expect([a.forwarded(), b.forwarded()]).deep.equals([1, 1])
    expect(rules.clear('r1')).equals(null)
    expect(rules.release('r1')).equals(null)
    rules.install({ class: 'history', action: 'defer' })
    const d = exchange()
    run(rules, classed('GET', `${C}/messages`), null, d)
    expect(rules.clear()).deep.equals({ cleared: ['r2', 'r3'], settled: 2 })
    expect([
      c.res.status,
      d.forwarded(),
      rules.list(),
      clock.pending
    ]).deep.equals([503, 1, [], 0])
  })

  it('drops a held request whose client closes, and never forwards it', function () {
    const { rules, events, clock } = rulesWith()
    rules.install({ class: 'send', action: 'defer' })
    const x = exchange()
    run(rules, classed('POST', `${C}/messages`), 'usr_a', x)
    x.res.emit('close')
    expect([rules.list()[0].held, clock.pending]).deep.equals([0, 0])
    expect(rules.release('r1')).equals(0)
    clock.tick(HOLD_CAP_MS)
    expect(x.forwarded()).equals(0)
    expect(events.at(-1)).deep.include({
      type: 'rule-settled',
      by: 'closed',
      outcome: 'dropped',
      person: 'usr_a'
    })
  })

  it('settles a defer without holdMs at the cap', function () {
    const { rules, clock } = rulesWith()
    rules.install({ class: 'send', action: 'defer' })
    const x = exchange()
    run(rules, classed('POST', `${C}/messages`), null, x)
    clock.tick(HOLD_CAP_MS - 1)
    expect(x.forwarded()).equals(0)
    clock.tick(1)
    expect(x.forwarded()).equals(1)
  })

  it('refuses a socket upgrade on the raw socket', function () {
    const { rules } = rulesWith()
    const view = rules.install({
      class: 'socket',
      action: 'fail',
      status: 429,
      code: 'rateLimited'
    })
    let written = ''
    const socket = new PassThrough()
    socket.on('data', chunk => {
      written += String(chunk)
    })
    rules.refuseUpgrade(view, socket)
    const body = JSON.stringify({ code: 'rateLimited', message: FAIL_MESSAGE })
    expect(written).equals(
      'HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\n' +
        `content-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`
    )
    const odd = rules.install({ class: 'socket', action: 'fail', status: 418 })
    let other = ''
    const second = new PassThrough()
    second.on('data', chunk => {
      other += String(chunk)
    })
    rules.refuseUpgrade(odd, second)
    expect(other.split('\r\n')[0]).equals('HTTP/1.1 418 Error')
  })

  /** Claims and acts on a socket upgrade as the proxy does; its raw socket, what was written on it and how often it was forwarded. */
  function upgrade(rules: RequestRules): {
    socket: PassThrough
    written: () => string
    forwarded: () => number
  } {
    const request = classed('GET', '/socket')
    const socket = new PassThrough()
    let written = ''
    let count = 0
    socket.on('data', chunk => {
      written += String(chunk)
    })
    const rule = rules.claim(request, 'usr_a')
    if (rule == null) throw new Error('no rule took the upgrade')
    rules.actUpgrade(rule, request, 'usr_a', socket, () => {
      count++
    })
    return { socket, written: () => written, forwarded: () => count }
  }

  const settlements = (events: RuleEvent[]): unknown[] =>
    events.flatMap(event =>
      event.type === 'rule-settled'
        ? [[event.rule, event.class, event.by, event.outcome, event.status]]
        : []
    )

  it('holds a socket upgrade until it is released, cleared or timed out, then forwards it once', function () {
    const { rules, events, clock } = rulesWith()
    rules.install({ class: 'socket', action: 'defer' })
    const released = upgrade(rules)
    expect([released.forwarded(), rules.list()[0].held]).deep.equals([0, 1])
    expect(rules.release('r1')).equals(1)
    expect([released.forwarded(), rules.list()[0].held]).deep.equals([1, 0])
    const cleared = upgrade(rules)
    expect(rules.clear('r1')).deep.equals({ cleared: ['r1'], settled: 1 })
    expect(cleared.forwarded()).equals(1)

    rules.install({ class: 'socket', action: 'hold-then-release', holdMs: 500 })
    const timed = upgrade(rules)
    clock.tick(499)
    expect(timed.forwarded()).equals(0)
    clock.tick(1)
    expect(timed.forwarded()).equals(1)

    // Once forwarded, the client's leaving is no longer the rule's concern.
    for (const one of [released, cleared, timed]) {
      one.socket.emit('close')
      expect([one.forwarded(), one.written()]).deep.equals([1, ''])
    }
    expect(settlements(events)).deep.equals([
      ['r1', 'socket', 'release', 'forwarded', null],
      ['r1', 'socket', 'clear', 'forwarded', null],
      ['r2', 'socket', 'hold', 'forwarded', null]
    ])
    expect(clock.pending).equals(0)
  })

  it('refuses a hold-then-fail upgrade on the raw socket when its hold ends, and a fail at once', function () {
    const { rules, events, clock } = rulesWith()
    rules.install({
      class: 'socket',
      action: 'hold-then-fail',
      holdMs: 500,
      status: 502,
      times: 1
    })
    const held = upgrade(rules)
    clock.tick(499)
    expect(held.written()).equals('')
    clock.tick(1)
    const body = JSON.stringify({ code: 'internal', message: FAIL_MESSAGE })
    expect(held.written()).equals(
      'HTTP/1.1 502 Bad Gateway\r\ncontent-type: application/json\r\n' +
        `content-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`
    )
    expect(settlements(events)).deep.equals([
      ['r1', 'socket', 'hold', 'failed', 502]
    ])

    rules.install({ class: 'socket', action: 'fail' })
    const refused = upgrade(rules)
    expect(refused.written().split('\r\n')[0]).equals(
      'HTTP/1.1 503 Service Unavailable'
    )
    expect(rules.list()[1].held).equals(0)
    expect([held.forwarded(), refused.forwarded()]).deep.equals([0, 0])
  })

  for (const leaving of ['end', 'close'])
    it(`drops a held upgrade whose client leaves by ${leaving}, once, and never forwards it`, function () {
      const { rules, events, clock } = rulesWith()
      rules.install({ class: 'socket', action: 'defer' })
      const x = upgrade(rules)
      x.socket.emit(leaving)
      x.socket.emit('close')
      expect([rules.list()[0].held, clock.pending]).deep.equals([0, 0])
      expect(rules.release('r1')).equals(0)
      clock.tick(HOLD_CAP_MS)
      expect([x.forwarded(), x.written()]).deep.equals([0, ''])
      expect(settlements(events)).deep.equals([
        ['r1', 'socket', 'closed', 'dropped', null]
      ])
    })

  it('works with real timers by default', async function () {
    const rules = new RequestRules()
    rules.install({ class: 'send', action: 'hold-then-release', holdMs: 5 })
    const x = exchange()
    run(rules, classed('POST', `${C}/messages`), null, x)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(x.forwarded()).equals(1)
  })
})

describe('the rules routes', function () {
  /** Calls `rulesRoute` with a body; its status, JSON answer, and whether it took the route. */
  async function call(
    rules: RequestRules,
    method: string,
    route: string,
    body?: string
  ): Promise<{ taken: boolean; status: number; body: any }> {
    const req = Object.assign(new PassThrough(), {
      method
    }) as unknown as IncomingMessage
    const res = new FakeResponse()
    const done = new Promise<void>(resolve => {
      const end = res.end.bind(res)
      res.end = (text = '') => {
        end(text)
        resolve()
      }
    })
    const taken = rulesRoute(
      rules,
      route,
      req,
      res as unknown as ServerResponse
    )
    ;(req as unknown as PassThrough).end(body)
    if (!taken) return { taken, status: 0, body: null }
    await done
    return { taken, status: res.status, body: JSON.parse(res.body) }
  }

  it('answers each route, 400 for a bad body and 404 for an unknown id', async function () {
    const { rules } = rulesWith()
    expect((await call(rules, 'GET', 'fault')).taken).equals(false)
    const spec: RuleSpec = { class: 'send', action: 'defer', person: 'usr_a' }
    expect(await call(rules, 'PUT', 'rules', JSON.stringify(spec))).deep.equals(
      {
        taken: true,
        status: 200,
        body: { rule: { ...spec, id: 'r1', matched: 0, held: 0 } }
      }
    )
    expect((await call(rules, 'GET', 'rules')).body).deep.equals({
      rules: [{ ...spec, id: 'r1', matched: 0, held: 0 }]
    })
    const x = exchange()
    run(rules, classed('POST', `${C}/messages`), 'usr_a', x)
    expect((await call(rules, 'GET', 'rules')).body.rules[0]).includes({
      matched: 1,
      held: 1
    })
    expect(await call(rules, 'POST', 'rules/r1/release')).deep.include({
      status: 200,
      body: { settled: 1 }
    })
    expect(x.forwarded()).equals(1)
    expect((await call(rules, 'PUT', 'rules', '{nope')).status).equals(400)
    expect(await call(rules, 'PUT', 'rules', '{"class":"send"}')).deep.include({
      status: 400
    })
    expect((await call(rules, 'POST', 'rules/r9/release')).status).equals(404)
    expect((await call(rules, 'DELETE', 'rules/r9')).status).equals(404)
    expect((await call(rules, 'PATCH', 'rules')).status).equals(404)
    await call(rules, 'PUT', 'rules', JSON.stringify(spec))
    expect((await call(rules, 'DELETE', 'rules/r1')).body).deep.equals({
      cleared: ['r1'],
      settled: 0
    })
    expect((await call(rules, 'DELETE', 'rules')).body).deep.equals({
      cleared: ['r2'],
      settled: 0
    })
  })
})
