import { inspect } from 'node:util'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { WaitTimeout } from './masonPage'
import {
  exchangeLine,
  frameJson,
  logPosition,
  type NetworkEntry,
  type NetworkEntryType,
  networkLog,
  sentAmong
} from './networkLog'
import { HarnessError } from './result'

const ORIGIN = 'https://stack.example.test'
/** What no error or printed entry may show. */
const SECRETS = ['tok-in-query', 'session-cookie', 'typed-password', 'reply-id']

interface Read {
  since: number
  url?: string
  types?: NetworkEntryType[]
  entries?: boolean
}

/** A Mason browser's log: entries are given their seq as they are added, and one already there can change, as Mason's do. */
class FakeLog {
  entries: any[] = []
  next = 1
  reads: Read[] = []
  answered: number[] = []
  /** The first seq still kept. */
  first = 1
  /** How many entries one answer holds. */
  page = Infinity
  fails: Error | undefined
  idle: Error | undefined
  idleSteps: unknown[] = []
  clock = 0
  /** What happens at each wait, by its number from 1. */
  onSleep: (turn: number) => void = () => undefined
  sleeps: number[] = []

  add(entry: Partial<NetworkEntry> & Record<string, unknown>): any {
    const added = {
      seq: this.next++,
      time: '2026-01-01T00:00:00.000Z',
      source: 'page',
      tab: 1,
      ...entry
    }
    this.entries.push(added)
    return added
  }

  request(id: string, path: string, more: Record<string, unknown> = {}): any {
    return this.add({
      type: 'request',
      requestId: id,
      url: ORIGIN + path,
      method: 'GET',
      resourceType: 'Fetch',
      headers: { cookie: 'session-cookie' },
      ...more
    })
  }

  /** As Mason's, it names no resource type. */
  response(id: string, path: string, more: Record<string, unknown> = {}): any {
    return this.add({
      type: 'response',
      requestId: id,
      url: ORIGIN + path,
      method: 'GET',
      status: 200,
      finished: true,
      headers: { 'set-cookie': 'session-cookie' },
      ...more
    })
  }

  frame(id: string, path: string, event: string, payload?: string): any {
    return this.add({
      type: 'webSocket',
      requestId: id,
      url: ORIGIN.replace('https', 'wss') + path,
      event,
      ...(payload == null ? {} : { payload })
    } as any)
  }

  readonly device = {
    getNetworkLog: async (step: any): Promise<unknown> => {
      if (this.fails != null) throw this.fails
      if (step.entries === false)
        return { data: { entries: [], nextSeq: this.next, dropped: 0 } }
      const read: Required<Read> = step
      this.reads.push(read)
      const since = read.since
      const found = this.entries.filter(
        (entry: NetworkEntry): boolean =>
          entry.seq >= Math.max(since, this.first) &&
          entry.url.includes(read.url.replaceAll('*', '')) &&
          read.types.includes(entry.type)
      )
      const some = found.slice(0, this.page)
      const more = some.length < found.length
      this.answered.push(some.length)
      return {
        // A new object a read, as an answer over the wire is.
        data: {
          entries: structuredClone(some),
          nextSeq: more ? some[some.length - 1].seq + 1 : this.next,
          dropped: Math.max(0, this.first - Math.max(since, 1)),
          ...(more ? { more: true } : {})
        }
      }
    },
    waitForNetworkIdle: async (step: unknown): Promise<unknown> => {
      this.idleSteps.push(step)
      if (this.idle != null) throw this.idle
      return undefined
    }
  }

  log(bodies = false): ReturnType<typeof networkLog> {
    return networkLog(
      this.device,
      { bodies },
      {
        now: () => this.clock,
        sleep: async ms => {
          this.clock += ms
          this.sleeps.push(ms)
          this.onSleep(this.sleeps.length)
        }
      }
    )
  }
}

/** What `run` threw. */
async function thrown(run: () => unknown): Promise<Error> {
  try {
    await run()
  } catch (error) {
    return error as Error
  }
  throw new Error('it did not throw')
}

const quiet = (text: string): void => {
  for (const secret of SECRETS) expect(text).not.contains(secret)
}

describe('networkLog: exchanges', function () {
  it('pairs each request with its answer, a hop at a time, in the order sent', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/one?t=tok-in-query')
    fake.request('b', '/api/two', { method: 'POST', tab: 2 })
    fake.response('b', '/api/two', { status: 201 })
    fake.response('a', '/api/one', { status: 302 })
    fake.request('a', '/api/moved')
    fake.response('a', '/api/moved')
    fake.request('c', '/api/three')
    fake.add({
      type: 'failed',
      requestId: 'c',
      url: `${ORIGIN}/api/three`,
      method: 'GET',
      errorText: 'net::ERR_ABORTED'
    } as any)
    fake.request('d', '/api/four')
    const found = await fake.log().exchanges({ url: '/api/' })
    expect(found.map(exchangeLine)).deep.equals([
      'GET /api/one 302',
      'POST /api/two 201',
      'GET /api/moved 200',
      'GET /api/three failed net::ERR_ABORTED',
      'GET /api/four not answered'
    ])
    expect(found.map(exchange => exchange.tab)).deep.equals([1, 2, 1, 1, 1])
    expect(found[0].url).equals(`${ORIGIN}/api/one?t=tok-in-query`)
    expect(found[0].request.headers).deep.equals({ cookie: 'session-cookie' })
  })

  it('narrows by method, predicate and mark, and leaves out an answer to an earlier request', async function () {
    const fake = new FakeLog()
    const network = fake.log()
    fake.request('old', '/api/old')
    const since = await network.mark()
    fake.response('old', '/api/old')
    fake.request('a', '/api/a')
    fake.request('b', '/api/b', { method: 'PUT' })
    fake.request('c', '/api/c', { method: 'PUT' })
    const paths = async (match: any): Promise<string[]> =>
      (await network.exchanges({ url: '/api/', ...match }, { since })).map(
        exchange => exchange.path
      )
    expect(await paths({})).deep.equals(['/api/a', '/api/b', '/api/c'])
    expect(await paths({ method: 'PUT' })).deep.equals(['/api/b', '/api/c'])
    expect(
      await paths({
        method: 'PUT',
        where: (request: { url: string }) => request.url.endsWith('/c')
      })
    ).deep.equals(['/api/c'])
  })

  it('asks Mason for the requests alone when only what was sent matters', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    const network = fake.log()
    await network.exchanges({ url: '/api/' }, { need: 'sent' })
    await network.exchanges({ url: '/api/' })
    await network.frames({ url: '/api/' })
    expect(fake.reads.map(read => [read.url, read.types])).deep.equals([
      ['/api/', ['request']],
      ['/api/', ['request', 'response', 'failed']],
      ['/api/', ['webSocket']]
    ])
  })

  it('reads a long log to its end, and in order', async function () {
    const fake = new FakeLog()
    for (let i = 0; i < 7; i++) fake.request(`r${i}`, `/api/${i}`)
    fake.page = 3
    const found = await fake.log().exchanges({ url: '/api/' })
    expect(found.map(exchange => exchange.path)).deep.equals(
      [0, 1, 2, 3, 4, 5, 6].map(i => `/api/${i}`)
    )
    expect(fake.answered).deep.equals([3, 3, 1])
  })

  it('answers what came before a later mark to a caller with an earlier one, and one that reads at the same time', async function () {
    const fake = new FakeLog()
    const network = fake.log()
    fake.request('a', '/api/a')
    fake.request('b', '/api/b')
    const [late, early] = await Promise.all([
      network.exchanges({ url: '/api/' }, { since: 2 }),
      network.exchanges({ url: '/api/' }, { since: 1 })
    ])
    expect(late.map(exchange => exchange.path)).deep.equals(['/api/b'])
    expect(early.map(exchange => exchange.path)).deep.equals([
      '/api/a',
      '/api/b'
    ])
    fake.request('c', '/api/c')
    expect(
      await network.exchanges({ url: '/api/' }, { since: 1 })
    ).to.have.length(3)
    expect(fake.answered).deep.equals([1, 2, 1])
  })
})

describe('networkLog: waitForResponse', function () {
  it('answers a response already there without waiting', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    fake.response('a', '/api/a', { status: 204 })
    const { response } = await fake.log().waitForResponse({ url: '/api/a' })
    expect(response.status).equals(204)
    expect(fake.sleeps).deep.equals([])
  })

  it('waits for one that arrives later, past a failed first try', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    fake.onSleep = turn => {
      if (turn === 1)
        fake.add({
          type: 'failed',
          requestId: 'a',
          url: `${ORIGIN}/api/a`,
          method: 'GET'
        } as any)
      if (turn === 2) fake.request('b', '/api/a')
      if (turn === 3) fake.response('b', '/api/a')
    }
    const { seq } = await fake.log().waitForResponse({ url: '/api/a' })
    expect(seq).equals(3)
    expect(fake.sleeps).deep.equals([250, 250, 250])
  })

  it('waits for the end of a response when asked for a finished one', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    const answer = fake.response('a', '/api/a', { finished: false })
    fake.onSleep = turn => {
      if (turn === 2) answer.finished = true
    }
    const network = fake.log()
    await network.waitForResponse({ url: '/api/a' })
    expect(fake.sleeps).to.have.length(0)
    await network.waitForResponse({ url: '/api/a' }, { need: 'finished' })
    expect(fake.sleeps).to.have.length(2)
  })

  it('waits for a body that comes after the end, though a response names no resource type', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    const answer = fake.response('a', '/api/a')
    fake.onSleep = turn => {
      if (turn === 1) answer.body = '{"ok":true}'
    }
    const network = fake.log(true)
    const exchange = await network.waitForResponse(
      { url: '/api/a' },
      { need: 'body' }
    )
    expect(fake.sleeps).to.have.length(1)
    expect(network.json(exchange)).deep.equals({ ok: true })
  })

  it('reads the end of every open response, in whatever order they were answered', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    fake.request('b', '/api/b')
    const second = fake.response('b', '/api/b', { finished: false })
    const first = fake.response('a', '/api/a', { finished: false })
    const network = fake.log(true)
    const ends = async (need: 'finished' | 'body'): Promise<unknown[]> =>
      (await network.exchanges({ url: '/api/' }, { need })).map(
        ({ path, response }) => [path, response?.finished, response?.body]
      )
    expect(await ends('body')).deep.equals([
      ['/api/a', false, undefined],
      ['/api/b', false, undefined]
    ])
    // The later request's answer ends while the earlier one's is still open.
    Object.assign(second, { finished: true, body: '{"b":1}' })
    expect(await ends('body')).deep.equals([
      ['/api/a', false, undefined],
      ['/api/b', true, '{"b":1}']
    ])
    Object.assign(first, { finished: true, body: '{"a":1}' })
    expect(await ends('body')).deep.equals([
      ['/api/a', true, '{"a":1}'],
      ['/api/b', true, '{"b":1}']
    ])
  })

  it('ends a wait for a body at once on a response that will have none', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/moved')
    fake.response('a', '/api/moved', { status: 302 })
    fake.request('b', '/img/a.png', { resourceType: 'Image' })
    fake.response('b', '/img/a.png')
    const network = fake.log(true)
    for (const url of ['/api/moved', '/img/a.png']) {
      const exchange = await network.waitForResponse({ url }, { need: 'body' })
      expect(fake.sleeps, url).deep.equals([])
      const error = await thrown(() => network.json(exchange))
      expect(error.message, url).contains('its response has no body')
    }
  })

  it('names what was sent when the time runs out', async function () {
    const fake = new FakeLog()
    const network = fake.log()
    const none = await thrown(
      async () =>
        await network.waitForResponse(
          { url: '/api/a?t=tok-in-query', method: 'POST' },
          { timeout: 600 }
        )
    )
    expect(none).instanceOf(WaitTimeout)
    expect(none.message).equals(
      'network.waitForResponse: no answer to POST /api/a within 600 ms (none was sent)'
    )
    expect(fake.sleeps).deep.equals([250, 250, 100])
    fake.request('a', '/api/b?t=tok-in-query')
    const open = await thrown(
      async () =>
        await network.waitForResponse(
          { url: '/api/b' },
          { timeout: 0, need: 'finished' }
        )
    )
    expect(open.message).equals(
      'network.waitForResponse: no finished response to any method /api/b within 0 ms (sent: GET /api/b not answered)'
    )
  })
})

describe('networkLog: what a wait costs', function () {
  // 5,000 settled entries, then an answer that arrives on the last of 20 polls.
  for (const need of ['answered', 'finished', 'body'] as const) {
    it(`reads each settled entry once while it waits for ${need}`, async function () {
      const fake = new FakeLog()
      const settled = need === 'body' ? { body: '{}' } : {}
      fake.request('hop', '/api/hop')
      fake.response('hop', '/api/hop', { status: 302 })
      fake.request('hop', '/api/hopped')
      fake.response('hop', '/api/hopped', settled)
      fake.request('image', '/api/image', { resourceType: 'Image' })
      fake.response('image', '/api/image')
      for (let i = 0; i < 2497; i++) {
        fake.request(`r${i}`, `/api/list/${i}`)
        fake.response(`r${i}`, `/api/list/${i}`, settled)
      }
      // Left open throughout: `url` lets it through and `where` does not.
      fake.request('other', '/api/other')
      fake.response('other', '/api/other', { finished: false })
      fake.page = 2000
      let wanted: any
      fake.onSleep = turn => {
        // A little other traffic every poll.
        fake.request(`t${turn}`, `/api/tick/${turn}`)
        fake.response(`t${turn}`, `/api/tick/${turn}`, settled)
        if (turn === 1) {
          fake.request('wanted', '/api/wanted')
          if (need !== 'answered')
            wanted = fake.response('wanted', '/api/wanted', { finished: false })
        }
        if (turn === 20) {
          if (need === 'answered') fake.response('wanted', '/api/wanted')
          else Object.assign(wanted, { finished: true }, settled)
        }
      }
      const network = fake.log(true)
      const deadline = 60_000
      // Each poll is a call of its own with a new match, as a caller's own wait makes it.
      let found: unknown
      const perPoll: number[] = []
      while (found == null && fake.clock < deadline) {
        const before = fake.reads.length
        const sent = await network.exchanges(
          {
            url: '/api/',
            where: request => !request.url.endsWith('/other')
          },
          { since: 1, need }
        )
        perPoll.push(fake.reads.length - before)
        found = sent.find(
          ({ path, response }) =>
            path === '/api/wanted' &&
            response?.finished === true &&
            (need !== 'body' || response.body != null)
        )
        if (found == null) {
          fake.clock += 250
          fake.sleeps.push(250)
          fake.onSleep(fake.sleeps.length)
        }
      }
      expect(fake.sleeps).to.have.length(20)
      // The first poll pages to the end of the log; every later one is one read.
      expect(perPoll).deep.equals([3, ...Array(20).fill(1)])
      for (const read of fake.reads) {
        expect(read.url).equals('/api/')
        expect(read.types).deep.equals(['request', 'response', 'failed'])
      }
      const later = fake.answered.slice(3)
      if (need === 'answered') {
        // Only what was added since the poll before.
        expect(later).deep.equals([3, ...Array(18).fill(2), 3])
      } else {
        // Again from the one open response that is waited for, never from the other or the settled ones.
        expect(Math.max(...later)).is.at.most(2 * 20 + 2)
      }
    })
  }

  it('makes one read a poll in its own wait', async function () {
    const fake = new FakeLog()
    fake.onSleep = turn => {
      if (turn === 20) {
        fake.request('a', '/api/a')
        fake.response('a', '/api/a')
      }
    }
    await fake.log().waitForResponse({ url: '/api/a' })
    expect(fake.reads).to.have.length(21)
  })
})

describe('networkLog: frames', function () {
  it('answers each socket’s events in order, with a frame’s direction and payload', async function () {
    const fake = new FakeLog()
    fake.frame('s1', '/api/v1/search?t=tok-in-query', 'created')
    fake.frame('s2', '/api/v1/search', 'created')
    fake.frame('s1', '/api/v1/search', 'frameSent', '{"seq":1}')
    fake.frame('s2', '/api/v1/search', 'frameSent', '{"seq":9}')
    fake.frame('s1', '/api/v1/search', 'frameReceived', '{"seq":1,"rows":[]}')
    fake.frame('s1', '/api/v1/search', 'closed')
    const network = fake.log()
    const all = await network.frames({ url: '/api/v1/search' })
    expect(
      all.map(frame => [frame.socket, frame.event, frame.direction])
    ).deep.equals([
      ['s1', 'created', undefined],
      ['s2', 'created', undefined],
      ['s1', 'frameSent', 'sent'],
      ['s2', 'frameSent', 'sent'],
      ['s1', 'frameReceived', 'received'],
      ['s1', 'closed', undefined]
    ])
    const received = await network.frames({
      url: '/api/v1/search',
      where: frame => frame.direction === 'received'
    })
    expect(received.map(frameJson)).deep.equals([{ seq: 1, rows: [] }])
    const since = await network.mark()
    fake.frame('s2', '/api/v1/search', 'frameReceived', '{"seq":9}')
    const later = await network.frames({ url: '/api/v1/search' }, { since })
    expect(later.map(frame => frame.socket)).deep.equals(['s2'])
    // The second and third reads went on from the last: no frame was read twice.
    expect(fake.answered).deep.equals([6, 0, 1])
  })
})

describe('networkLog: settled', function () {
  it('waits through Mason, for half a second and 30 seconds unless told', async function () {
    const fake = new FakeLog()
    await fake.log().settled()
    await fake.log().settled({ idleMs: 900, timeout: 5000 })
    expect(fake.idleSteps).deep.equals([
      { idleMs: 500, timeout: 30000 },
      { idleMs: 900, timeout: 5000 }
    ])
  })

  it('names the requests Mason still counts as open, without their queries', async function () {
    const fake = new FakeLog()
    fake.idle = new Error(
      `waitForNetworkIdle: the network was not quiet for 500ms within 5000ms; still running: 1 request: GET ${ORIGIN}/api/slow?t=tok-in-query`
    )
    const busy = await thrown(async () => {
      await fake.log().settled()
    })
    expect(busy).instanceOf(WaitTimeout)
    expect(busy.message).contains(`GET ${ORIGIN}/api/slow`)
    quiet(busy.message)
    fake.idle = new Error('socket hang up')
    const broken = await thrown(async () => {
      await fake.log().settled()
    })
    expect(broken).instanceOf(HarnessError)
  })
})

describe('networkLog: it never answers nothing for a failure', function () {
  it('throws when a read or a mark fails', async function () {
    const fake = new FakeLog()
    fake.fails = new Error(`lost ${ORIGIN}/v1/x?t=tok-in-query`)
    const network = fake.log()
    for (const read of [
      async () => await network.mark(),
      async () => await network.exchanges({ url: '/api' }),
      async () => await network.frames({ url: '/api' }),
      async () => await network.waitForResponse({ url: '/api' })
    ]) {
      const error = await thrown(read)
      expect(error).instanceOf(HarnessError)
      expect(error.message).contains("could not read the browser's network log")
      quiet(error.message)
    }
    // Punctuation inside a query ends nothing.
    for (const mark of [',', ';', "'", ')', ']', '`']) {
      fake.fails = new Error(
        `lost ${ORIGIN}/v1/x?ids=1${mark}2&t=tok-in-query then stopped`
      )
      const error = await thrown(async () => await network.mark())
      quiet(error.message)
      expect(error.message).contains('/v1/x then stopped')
    }
    // A read that works after one that failed is not lost to it.
    fake.fails = undefined
    fake.request('a', '/api/a')
    expect(await network.exchanges({ url: '/api' })).to.have.length(1)
  })

  it('leaves Mason’s own refusal as it is for the caller that asks whether there is a log', async function () {
    const fake = new FakeLog()
    fake.fails = Object.assign(new Error('no such step'), {
      code: 'UNSUPPORTED'
    })
    expect(await thrown(async () => await logPosition(fake.device))).equals(
      fake.fails
    )
  })

  it('throws on an answer that is no log, and on one that does not move on', async function () {
    const answers = [
      undefined,
      { data: {} },
      { data: { entries: [], nextSeq: 0, dropped: 0, more: true } }
    ]
    for (const answer of answers) {
      const network = networkLog({
        getNetworkLog: async () => answer,
        waitForNetworkIdle: async () => undefined
      })
      expect(
        await thrown(async () => await network.exchanges({ url: '/api' }))
      ).instanceOf(HarnessError)
    }
  })

  it('throws when the log let go of entries since the mark, and not for older ones', async function () {
    const fake = new FakeLog()
    const network = fake.log()
    for (let i = 0; i < 4; i++) fake.request(`r${i}`, `/api/${i}`)
    await network.exchanges({ url: '/api/' })
    const since = await network.mark()
    // Entries 5 to 8: the first two are gone by the next read, and the mark is after them.
    for (let i = 4; i < 8; i++) fake.request(`r${i}`, `/api/${i}`)
    fake.first = 7
    expect(
      (await network.exchanges({ url: '/api/' }, { since: 7 })).map(
        exchange => exchange.path
      )
    ).deep.equals(['/api/6', '/api/7'])
    const error = await thrown(
      async () => await network.exchanges({ url: '/api/' }, { since })
    )
    expect(error).instanceOf(HarnessError)
    expect(error.message).contains('let go of 2 entries since the mark')
  })

  it('says that nothing was sent only when it saw what was', async function () {
    const log = new FakeLog()
    const network = log.log()
    log.request('0', '/api/v1/me?t=tok-in-query')
    const since = await network.mark()
    const asked = async (): Promise<string[]> =>
      (await sentAmong(network, { url: '/playback' }, '/api/', { since })).map(
        ({ path }) => path
      )
    // The request before the mark is no sign that it sees the page since.
    const error = await thrown(asked)
    expect(error).instanceOf(HarnessError)
    expect(error.message).includes('saw no request to /api/')
    log.request('1', '/api/v1/games/g')
    expect(await asked()).deep.equals([])
    log.request('2', '/api/v1/videos/v/playback')
    expect(await asked()).deep.equals(['/api/v1/videos/v/playback'])
  })

  it('refuses a body in a session that keeps none', async function () {
    const error = await thrown(
      async () =>
        await new FakeLog().log().exchanges({ url: '/api' }, { need: 'body' })
    )
    expect(error).instanceOf(HarnessError)
    expect(error.message).contains("observeNetwork: 'bodies'")
  })

  it('refuses to parse what was cut, could not be read, is missing or is no JSON', async function () {
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ['cut', { body: '{"id":"reply-id', bodyTruncated: true }, /cut the resp/],
      ['unread', { bodyError: 'its page ended first' }, /its page ended first/],
      ['none', {}, /its response has no body/],
      ['text', { body: 'reply-id' }, /the response's body is no JSON/]
    ]
    for (const [id, more, reason] of cases) {
      const fake = new FakeLog()
      fake.request(id, `/api/${id}?t=tok-in-query`)
      fake.response(id, `/api/${id}`, more)
      const network = fake.log(true)
      const [exchange] = await network.exchanges({ url: '/api' })
      const error = await thrown(() => network.json(exchange))
      expect(error, id).instanceOf(HarnessError)
      expect(error.message, id).match(reason)
      expect(error.message, id).contains(`GET /api/${id} 200`)
      quiet(error.message)
    }
    const open = new FakeLog()
    open.request('a', '/api/a')
    const network = open.log()
    const [sent] = await network.exchanges({ url: '/api' })
    expect((await thrown(async () => network.json(sent))).message).equals(
      'GET /api/a not answered: it has no response to read'
    )
  })

  it('parses a body kept as base64', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a')
    fake.response('a', '/api/a', {
      body: Buffer.from('{"name":"Peña"}').toString('base64'),
      bodyBase64: true
    })
    const network = fake.log(true)
    const [exchange] = await network.exchanges({ url: '/api' })
    expect(network.json(exchange)).deep.equals({ name: 'Peña' })
  })

  it('parses a request’s body, and refuses a cut, missing or broken one', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a', { method: 'POST', postData: '{"n":1}' })
    fake.request('b', '/api/b', {
      method: 'POST',
      postData: '{"p":"typed-password',
      postDataTruncated: true
    })
    fake.request('c', '/api/c')
    fake.request('d', '/api/d', { method: 'POST', postData: 'typed-password' })
    const network = fake.log()
    const [whole, cut, none, text] = await network.exchanges({ url: '/api' })
    expect(network.postJson(whole)).deep.equals({ n: 1 })
    for (const [exchange, reason] of [
      [cut, "cut the request's body short"],
      [none, 'the request has no body'],
      [text, "the request's body is no JSON"]
    ] as const) {
      const error = await thrown(() => network.postJson(exchange))
      expect(error).instanceOf(HarnessError)
      expect(error.message).contains(reason)
      quiet(error.message)
    }
  })

  it('refuses a cut, missing or broken payload', async function () {
    const fake = new FakeLog()
    const path = '/socket?t=tok-in-query'
    Object.assign(fake.frame('s', path, 'frameSent', '{"p":"typed-password'), {
      payloadTruncated: true
    })
    fake.frame('s', path, 'closed')
    fake.frame('s', path, 'frameReceived', 'reply-id')
    const [cut, none, text] = await fake.log().frames({ url: '/socket' })
    for (const [frame, reason] of [
      [cut, 'cut the payload short'],
      [none, 'it carries no payload'],
      [text, 'the payload is no JSON']
    ] as const) {
      const error = await thrown(() => {
        frameJson(frame)
      })
      expect(error).instanceOf(HarnessError)
      expect(error.message).contains(reason)
      quiet(error.message)
    }
  })
})

describe('networkLog: nothing it answers prints a credential', function () {
  it('keeps addresses, headers, bodies and payloads out of what a printed entry shows, and readable', async function () {
    const fake = new FakeLog()
    fake.request('a', '/api/a?t=tok-in-query', {
      method: 'POST',
      postData: '{"p":"typed-password"}'
    })
    fake.response('a', '/api/a?t=tok-in-query', { body: '{"id":"reply-id"}' })
    fake.frame('s', '/api/s?t=tok-in-query', 'frameSent', 'typed-password')
    const network = fake.log(true)
    const [exchange] = await network.exchanges({ url: '/api' })
    const [frame] = await network.frames({ url: '/api' })
    for (const value of [exchange, frame]) {
      quiet(JSON.stringify(value))
      quiet(inspect(value, { depth: null }))
      const error = await thrown(() => {
        expect([value]).deep.equals([])
      })
      quiet(error.message)
    }
    expect(exchange.url).contains('tok-in-query')
    expect(network.postJson(exchange)).deep.equals({ p: 'typed-password' })
    expect(network.json(exchange)).deep.equals({ id: 'reply-id' })
    expect(frame.payload).equals('typed-password')
  })
})
