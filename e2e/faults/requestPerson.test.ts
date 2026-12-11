import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { PERSON_CACHE_MS, PersonLookup } from './requestPerson'

describe('who a request is', function () {
  let api: Server
  let target: string
  const asked: IncomingHttpHeaders[] = []

  before(async function () {
    api = createServer((req, res) => {
      asked.push(req.headers)
      const auth = String(req.headers.authorization ?? req.headers.cookie ?? '')
      if (req.url !== '/api/v1/auth/me' || auth.includes('stale')) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end('{"code":"unauthorized","message":"no"}')
      } else if (auth.includes('garbled')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('<<<')
      } else if (auth.includes('nameless')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"displayName":"x"}')
      } else {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({ id: auth.includes('tok_b') ? 'usr_b' : 'usr_a' })
        )
      }
    })
    await new Promise<void>(resolve => api.listen(0, '127.0.0.1', resolve))
    target = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
  })

  after(function () {
    api.close()
  })

  it("asks the API with the request's authorization and cookie, and answers the user id", async function () {
    asked.length = 0
    const persons = new PersonLookup({ target })
    expect(
      await persons.person({ authorization: 'Bearer tok_a', cookie: 'x=1' })
    ).equals('usr_a')
    expect(await persons.person({ cookie: 'x=1; ts_session=tok_b' })).equals(
      'usr_b'
    )
    expect(asked.map(h => [h.authorization, h.cookie])).deep.equals([
      ['Bearer tok_a', 'x=1'],
      [undefined, 'x=1; ts_session=tok_b']
    ])
  })

  it('serves the same credential from its cache, and asks again after a minute', async function () {
    asked.length = 0
    let clock = 1_000
    const persons = new PersonLookup({ target, now: () => clock })
    const headers = { authorization: 'Bearer tok_a' }
    expect(await persons.person(headers)).equals('usr_a')
    clock += PERSON_CACHE_MS - 1
    expect(await persons.person(headers)).equals('usr_a')
    expect(asked).length(1)
    clock += 1
    expect(await persons.person(headers)).equals('usr_a')
    expect(asked).length(2)
  })

  it('caches no refusal, and answers no person for one or for an answer without an id', async function () {
    asked.length = 0
    const persons = new PersonLookup({ target })
    expect(await persons.person({ authorization: 'Bearer stale' })).equals(null)
    expect(await persons.person({ authorization: 'Bearer stale' })).equals(null)
    expect(await persons.person({ authorization: 'Bearer garbled' })).equals(
      null
    )
    expect(await persons.person({ authorization: 'Bearer nameless' })).equals(
      null
    )
    expect(asked).length(4)
  })

  it('asks once for requests with the same credential that arrive together', async function () {
    asked.length = 0
    const failures: unknown[] = []
    const persons = new PersonLookup({
      target,
      onFailure: (failure, asker) => failures.push([failure, asker])
    })
    const a = { authorization: 'Bearer tok_a' }
    expect(
      await Promise.all([
        persons.person(a),
        persons.person(a),
        persons.person({ cookie: 'ts_session=tok_a' }),
        persons.person({ authorization: 'Bearer tok_b' })
      ])
    ).deep.equals(['usr_a', 'usr_a', 'usr_a', 'usr_b'])
    expect(asked).length(2)
    const stale = { authorization: 'Bearer stale' }
    const first = {
      class: 'history',
      method: 'GET',
      path: '/api/v1/chat/conversations/cnv_1/messages',
      conversation: 'cnv_1'
    }
    const second = { ...first, class: 'send', method: 'POST' }
    expect(
      await Promise.all([
        persons.person(stale, first),
        persons.person(stale, second)
      ])
    ).deep.equals([null, null])
    expect(asked).length(3)
    // A shared question is told with the request that asked it first.
    expect(failures).deep.equals([
      [{ status: 401, reason: 'status 401' }, first]
    ])
    // A refusal is not remembered: the next request asks again.
    expect(await persons.person(stale)).equals(null)
    expect(asked).length(4)
  })

  it('tells onFailure why each lookup named nobody', async function () {
    const failures: unknown[] = []
    const persons = new PersonLookup({
      target,
      onFailure: failure => failures.push(failure)
    })
    await persons.person({ authorization: 'Bearer stale' })
    await persons.person({ authorization: 'Bearer garbled' })
    await persons.person({ authorization: 'Bearer nameless' })
    await persons.person({})
    expect(failures).deep.equals([
      { status: 401, reason: 'status 401' },
      { status: 200, reason: 'no user id' },
      { status: 200, reason: 'no user id' }
    ])
  })

  it('never asks for a request with no credential', async function () {
    asked.length = 0
    const persons = new PersonLookup({ target })
    expect(await persons.person({})).equals(null)
    expect(
      await persons.person({ cookie: 'other=1', authorization: 'Basic x' })
    ).equals(null)
    expect(asked).length(0)
  })

  it('answers no person, and does not throw, when the API cannot be reached', async function () {
    const closed = createServer()
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve))
    const port = (closed.address() as AddressInfo).port
    await new Promise<void>(resolve =>
      closed.close(() => {
        resolve()
      })
    )
    const failures: unknown[] = []
    const persons = new PersonLookup({
      target: `http://127.0.0.1:${port}`,
      onFailure: failure => failures.push(failure)
    })
    expect(await persons.person({ authorization: 'Bearer tok_a' })).equals(null)
    expect(failures).deep.equals([{ status: null, reason: 'ECONNREFUSED' }])
  })
})
