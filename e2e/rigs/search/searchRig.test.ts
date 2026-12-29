import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BlockedError, HarnessError } from '../../core/result'
import type { E2eContext, WebSession } from '../../core/spec'
import { type FakeNetwork, fakeNetwork } from '../scoring/fakeNetwork'
import { fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  alerts,
  answered,
  apiBase,
  byLabel,
  byLabelStart,
  exactly,
  fieldPlacement,
  fieldText,
  jevOf,
  MILES_FROM_SAN_DIEGO,
  Overtaken,
  ownRows,
  pathname,
  proveLog,
  readRows,
  ringProblems,
  rowCity,
  rowKind,
  rowName,
  SEARCH_FIELD,
  searchFrameLog,
  type SearchRow,
  searchSpec,
  serverLogCount,
  watchSearchFrames,
  within
} from './searchRig'

const row = (label: string, ...lines: string[]): SearchRow => ({
  label: `Open ${label}`,
  text: [label, ...lines].join('\n'),
  follow: null
})

const context = (stack: Record<string, unknown>, runDir = ''): E2eContext =>
  ({
    stack: { origin: 'https://e2e-01.example.test', ...stack },
    artifact: (name: string) => join(runDir, name)
  }) as unknown as E2eContext

/** The result rows as the Search tab's markup. */
const rowsHtml = (rows: SearchRow[]): string =>
  rows
    .map(
      ({ label, text, follow }) =>
        `<div data-testid="search-result-row"><div aria-label="${label}">${text}</div>${follow == null ? '' : `<div aria-label="${follow}"></div>`}</div>`
    )
    .join('')

/**
 * A mesh browser showing the rows `next` answers: it is asked just before
 * each read of the page.
 */
const showing = (next: () => SearchRow[]): WebSession => {
  const web = fakeWeb('')
  const evaluate = web.m.evalBrowserScript
  web.m.evalBrowserScript = async (value: { script: string }) => {
    web.dom.window.document.body.innerHTML = rowsHtml(next())
    return await evaluate(value)
  }
  return meshSession(web)
}

const SOCKET = 'wss://stack.example.test/api/v1/search'

/** A search of the page's, or an answer to one, in its browser's network log. */
const asks = (
  net: FakeNetwork,
  socket: string,
  seq: number,
  text: string,
  time = 0
): void => {
  net.frame(
    socket,
    'sent',
    SOCKET,
    JSON.stringify({ type: 'search', seq, text }),
    time
  )
}
const hears = (
  net: FakeNetwork,
  socket: string,
  seq: number,
  stage: string,
  time = 0
): void => {
  net.frame(
    socket,
    'received',
    SOCKET,
    JSON.stringify({ type: 'results', seq, stage }),
    time
  )
}

describe('the search rig', function () {
  it('selects by a whole or a starting label, and matches text exactly', function () {
    expect(byLabel('Open "Hawks"')).equals('[aria-label="Open \\"Hawks\\""]')
    expect(byLabelStart('Choose Corbin')).equals(
      '[aria-label^="Choose Corbin"]'
    )
    expect(exactly('No key is set. (Yet?)')).equals(
      'No key is set[.] [(]Yet[?][)]'
    )
    expect(exactly('a]b\\c^d')).equals('a\\]b\\\\c\\^d')
    for (const text of [
      'No key is set. (Yet?)',
      'Choose Corbin [x] $1 a|b {2}',
      'a]b\\c^d'
    ])
      expect(new RegExp(`^${exactly(text)}$`).test(text), text).equals(true)
    expect(new RegExp(`^${exactly('a.c')}$`).test('abc')).equals(false)
  })

  it('reads a row’s world, name, kind and city', function () {
    const rows = [
      row('Demo Hawks 1a2b', 'Team', 'San Diego, CA'),
      row('Demo Hawks 9f9f', 'Team', 'San Diego, CA'),
      row('LaTroy Hawkins', 'Person', 'Ridge Hawks 1a2b')
    ]
    expect(ownRows(rows, '1a2b').map(rowName)).deep.equals(['Demo Hawks 1a2b'])
    expect(rowKind(rows[2])).equals('Person')
    expect(rowKind(row('x'))).equals(undefined)
    expect(rowCity(rows[0])).equals('San Diego, CA')
    expect(rowCity(rows[2])).equals(undefined)
  })

  it('knows San Diego’s suburbs by distance, and rows out of ring order', function () {
    expect(MILES_FROM_SAN_DIEGO['San Diego, CA']).equals(0)
    expect(MILES_FROM_SAN_DIEGO['National City, CA']).within(3, 5)
    expect(MILES_FROM_SAN_DIEGO['Escondido, CA']).within(25, 35)
    expect(MILES_FROM_SAN_DIEGO['Sacramento, CA']).greaterThan(400)
    const sanDiego = row('A', 'San Diego, CA')
    const nationalCity = row('B', 'National City, CA')
    const chulaVista = row('C', 'Chula Vista, CA')
    const laMesa = row('D', 'La Mesa, CA')
    expect(
      ringProblems([sanDiego, nationalCity, laMesa, chulaVista, row('E')])
    ).deep.equals([])
    expect(ringProblems([nationalCity, sanDiego])).deep.equals([
      'Open A (San Diego, CA) is after a farther row'
    ])
  })

  it('asks again until a check passes, and gives up with its last failure', async function () {
    let tries = 0
    expect(
      await within(
        1000,
        async () => {
          if (++tries < 3) throw new Error('not yet')
          return tries
        },
        1
      )
    ).equals(3)
    let failure: unknown
    await within(
      20,
      async () => {
        throw new Error('never')
      },
      5
    ).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).includes('never')
    // A wait that cannot succeed ends at once.
    tries = 0
    failure = undefined
    await within(
      1000,
      async () => {
        tries++
        throw new Overtaken('too late')
      },
      1
    ).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(Overtaken)
    expect(tries).equals(1)
  })

  it('blocks a stack with no Jev stand-in, and finds the API', function () {
    expect(() => jevOf(context({}))).to.throw(BlockedError)
    const jev = { read: async () => undefined, set: async () => undefined }
    expect(jevOf(context({ jev }))).equals(jev)
    expect(apiBase(context({}))).equals('https://e2e-01.example.test/api/v1')
    expect(
      apiBase(context({ attached: { api: 'https://api.example.test/v1/' } }))
    ).equals('https://api.example.test/v1')
  })

  it('writes a proving log to the run directory', function () {
    const runDir = mkdtempSync(join(tmpdir(), 'search-rig-run-'))
    proveLog(context({}, runDir), 'jev-live.log', 'model: x\n')
    expect(readFileSync(join(runDir, 'jev-live.log'), 'utf8')).equals(
      'model: x\n'
    )
  })

  it('counts the API log’s lines through the stack, and nothing without a way to', async function () {
    expect(await serverLogCount(context({}), 'x')).equals(undefined)
    expect(await serverLogCount(context({ control: {} }), 'x')).equals(
      undefined
    )
    const asked: number[] = []
    const lines = [
      { at: 10, text: 'jev: ranked by jev-1 in 80 ms' },
      { at: 11, text: 'search places ready' },
      { at: 12, text: 'jev: ranked by jev-1 in 95 ms' }
    ]
    const control = {
      apiLog: async (since: number) => {
        asked.push(since)
        return lines.filter(line => line.at >= since)
      }
    }
    expect(
      await serverLogCount(context({ control }), 'jev: ranked by jev-1')
    ).equals(2)
    expect(
      await serverLogCount(context({ control }), 'jev: ranked by jev-1', 11)
    ).equals(1)
    expect(await serverLogCount(context({ control }), 'secret-key')).equals(0)
    expect(asked).deep.equals([0, 11, 0])
    // A stack whose control has no api-log route cannot say.
    const refused = {
      apiLog: async () => {
        throw new HarnessError(
          "the stack's control answered GET api-log?since=0 with 404"
        )
      }
    }
    expect(await serverLogCount(context({ control: refused }), 'x')).equals(
      undefined
    )
    const broken = {
      apiLog: async () => {
        throw new TypeError('fetch failed')
      }
    }
    let failure: unknown
    try {
      await serverLogCount(context({ control: broken }), 'x')
    } catch (error) {
      failure = error
    }
    expect(String(failure)).includes('fetch failed')
  })

  it('keeps the search socket’s frames by socket and seq', function () {
    const log = searchFrameLog()
    const search = (seq: number, text: string): string =>
      JSON.stringify({ type: 'search', seq, text, location: null, mode: 'all' })
    const results = (seq: number, stage: string): string =>
      JSON.stringify({
        type: 'results',
        seq,
        stage,
        results: [],
        locations: []
      })
    expect(log.frames.lastSent()).equals(undefined)
    log.sent('a', search(1, 'h'))
    log.sent('a', 'not json')
    log.sent('a', JSON.stringify({ type: 'other', seq: 9, text: 'x' }))
    log.received('a', results(1, 'lexicographic'))
    log.received('a', '{"type":"error","code":"malformed"}')
    log.received('a', '{')
    log.sent('a', search(2, 'hawk'), 1234)
    expect(log.frames.lastSent()).deep.equals({
      socket: 'a',
      seq: 2,
      text: 'hawk',
      at: 1234
    })
    expect(log.frames.sockets()).equals(1)
    expect(log.frames.answers({ socket: 'a', seq: 1 })).deep.equals([
      'lexicographic'
    ])
    expect(log.frames.answers(log.frames.lastSent()!)).deep.equals([])
    // A new socket numbers its frames from 1 again.
    const before = Date.now()
    log.sent('b', search(1, 'hawk'))
    expect(log.frames.lastSent()!.at).within(before, Date.now())
    expect(log.frames.sockets()).equals(2)
    expect(log.frames.answers(log.frames.lastSent()!)).deep.equals([])
    log.received('b', results(1, 'lexicographic'))
    log.received('b', results(1, 'jev'))
    expect(log.frames.answers(log.frames.lastSent()!)).deep.equals([
      'lexicographic',
      'jev'
    ])
    expect(log.frames.stages()).deep.equals([
      'lexicographic',
      'lexicographic',
      'jev'
    ])
  })

  it('reads the rows, the field, the alerts and the path through web', async function () {
    const rows: SearchRow[] = [
      { ...row('Demo Hawks 1a2b', 'Team'), follow: 'Follow Demo Hawks 1a2b' },
      row('LaTroy Hawkins', 'Person')
    ]
    const web = fakeWeb(
      `<div id="box"><input aria-label="${SEARCH_FIELD}" value="hawk"></div>${rowsHtml(rows)}<div data-testid="search-result-row">Loading</div><div role="alert">No answer</div>`,
      'https://stack.example.test/discover?q=1'
    )
    const doc = web.dom.window.document
    const boxed: Pick<DOMRect, 'top' | 'bottom'> = { top: 60, bottom: 104 }
    const first: Pick<DOMRect, 'top'> = { top: 120 }
    doc.querySelector('#box')!.getBoundingClientRect = () => boxed as DOMRect
    doc.querySelector(
      '[data-testid="search-result-row"]'
    )!.getBoundingClientRect = () => first as DOMRect
    // Each reader's page function runs from its source in the page, and here in Node.
    for (const page of [meshSession(web), meshSession(here(web))]) {
      expect(await readRows(page)).deep.equals([
        ...rows,
        { label: '', text: 'Loading', follow: null }
      ])
      expect(await fieldText(page)).equals('hawk')
      expect(await alerts(page)).deep.equals(['No answer'])
      expect(await pathname(page)).equals('/discover')
      expect(
        await fieldPlacement(page, '#box', '[data-testid="search-result-row"]')
      ).deep.equals({
        fieldTop: 60,
        fieldBottom: 104,
        firstTop: 120,
        windowHeight: web.dom.window.innerHeight
      })
      expect(await fieldPlacement(page, '#gone', '#none')).deep.equals({
        fieldTop: null,
        fieldBottom: null,
        firstTop: null,
        windowHeight: web.dom.window.innerHeight
      })
    }
    expect(web.calls.every(([name]) => name === 'evalBrowserScript')).equals(
      true
    )
  })

  it('watches the search socket’s frames in the network log, from when it began', async function () {
    const net = fakeNetwork()
    asks(net, 'old', 1, 'before')
    const frames = await watchSearchFrames(net)
    asks(net, 'a', 1, 'h', 1000)
    net.frame('game', 'sent', 'wss://stack.example.test/socket', 'not json')
    hears(net, 'a', 1, 'lexicographic', 1100)
    asks(net, 'b', 1, 'hawk', 2000)
    expect(frames.lastSent(), 'nothing before a read').equals(undefined)
    await frames.read()
    const sent = frames.lastSent()!
    expect(sent).deep.equals({ socket: 'b', seq: 1, text: 'hawk', at: 2000 })
    expect(frames.sockets()).equals(2)
    // The other socket's answer to its own first search is not this one's.
    expect(frames.answers(sent)).deep.equals([])
    expect(frames.delay(sent, 'jev')).equals(undefined)
    hears(net, 'b', 1, 'lexicographic', 2050)
    hears(net, 'b', 1, 'jev', 3300)
    await frames.read()
    expect(frames.answers(sent)).deep.equals(['lexicographic', 'jev'])
    expect(frames.delay(sent, 'jev')).equals(1300)
    // What was read once is not taken in again.
    await frames.read()
    expect(frames.stages()).deep.equals([
      'lexicographic',
      'lexicographic',
      'jev'
    ])
  })

  it('fails every read after a search frame it could not read', async function () {
    const net = fakeNetwork()
    const frames = await watchSearchFrames(net)
    asks(net, 'a', 1, 'hawks', 1000)
    net.frame('a', 'received', SOCKET, '{"type":"results","se')
    hears(net, 'a', 1, 'lexicographic', 1100)
    const failure = async (): Promise<string> =>
      await frames.read().then(
        () => 'read',
        (error: unknown) => String(error)
      )
    expect(await failure()).includes('the payload is no JSON')
    expect(await failure(), 'asked again').includes('the payload is no JSON')
    expect(frames.stages(), 'nothing after it is taken in').deep.equals([])
  })

  it('reads the frames once a try, and once more after rows Jev may have overtaken', async function () {
    const net = fakeNetwork()
    const frames = await watchSearchFrames(net)
    const whole = [row('Demo Hawks 8cd6', 'Team')]
    let reads = 0
    let overtaken = true
    const web = showing(() => {
      // Jev's frame reaches the log between the rows' two reads.
      if (++reads === 2 && overtaken) hears(net, 'a', 1, 'jev')
      return whole
    })
    asks(net, 'a', 1, '8cd6')
    hears(net, 'a', 1, 'lexicographic')
    net.reads.length = 0
    const asked = { stage: 'lexicographic', settleMs: 1 } as const
    const failure = await answered(web, frames, '8cd6', asked).catch(
      (error: unknown) => error
    )
    expect(failure).instanceOf(Overtaken)
    expect(net.reads, 'before the rows, and after them').deep.equals([2, 1])
    // Typed again: the frames already read do not answer the second search.
    overtaken = false
    asks(net, 'a', 2, '8cd6')
    const early = await answered(web, frames, '8cd6', {
      settleMs: 1,
      timeoutMs: 0
    }).catch((error: unknown) => error)
    expect(String(early)).includes('no results answer')
    hears(net, 'a', 2, 'lexicographic')
    net.reads.length = 0
    expect((await answered(web, frames, '8cd6', asked)).rows).deep.equals(whole)
    expect(net.reads).deep.equals([1, 0])
    net.reads.length = 0
    await answered(web, frames, '8cd6', { settleMs: 1 })
    expect(net.reads, 'one read a try').length(1)
  })

  it('reads the rows only once they answer the whole typed text and hold still', async function () {
    const log = searchFrameLog()
    const shown: SearchRow[][] = []
    let reads = 0
    const web = showing(() => {
      reads++
      return shown.length > 1 ? shown.shift()! : shown[0]
    })
    const prefix = [row('Demo Hawks 8c00', 'Team')]
    const whole = [row('Demo Hawks 8cd6', 'Team')]
    // The answer to a prefix is on screen: not read.
    log.sent('a', JSON.stringify({ type: 'search', seq: 1, text: '8c' }))
    log.received(
      'a',
      JSON.stringify({ type: 'results', seq: 1, stage: 'lexicographic' })
    )
    shown.push(prefix)
    let failure: unknown
    await answered(web, log.frames, '8cd6', {
      timeoutMs: 30,
      settleMs: 1
    }).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).includes('last asked for "8c"')
    expect(reads).equals(0)
    // Asked, not yet answered.
    log.sent('a', JSON.stringify({ type: 'search', seq: 2, text: '8cd6' }))
    failure = undefined
    await answered(web, log.frames, '8cd6', {
      timeoutMs: 30,
      settleMs: 1
    }).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).includes('no results answer')
    failure = undefined
    await answered(web, log.frames, '8cd6', {
      stage: 'jev',
      timeoutMs: 30,
      settleMs: 1
    }).catch((error: unknown) => {
      failure = error
    })
    expect(String(failure)).includes('no jev answer')
    // Answered: the prefix's rows still show once, then the whole text's.
    log.received(
      'a',
      JSON.stringify({ type: 'results', seq: 2, stage: 'lexicographic' })
    )
    shown.push(whole)
    const ready: SearchRow[][] = []
    const got = await answered(web, log.frames, '8cd6', {
      settleMs: 1,
      timeoutMs: 1000,
      ready: rows => {
        ready.push(rows)
      }
    })
    expect(got.rows).deep.equals(whole)
    expect(ready).deep.equals([whole])
    expect(got.seenAt).a('number')
    // `ready` can ask for more, and a custom read is used.
    let calls = 0
    const names = await answered(web, log.frames, '8cd6', {
      settleMs: 1,
      timeoutMs: 1000,
      read: async () => ['Corbin B'],
      ready: () => {
        if (++calls < 2) throw new Error('not yet')
      }
    })
    expect(names.rows).deep.equals(['Corbin B'])
    expect(calls).equals(2)
  })

  it('refuses a lexicographic read once Jev has answered the same seq', async function () {
    const log = searchFrameLog()
    const whole = [row('Demo Hawks 8cd6', 'Team')]
    let reads = 0
    const web = showing(() => {
      // Jev's frame arrives while the rows are being read.
      if (++reads === 2)
        log.received(
          'a',
          JSON.stringify({ type: 'results', seq: 1, stage: 'jev' })
        )
      return whole
    })
    log.sent('a', JSON.stringify({ type: 'search', seq: 1, text: '8cd6' }))
    log.received(
      'a',
      JSON.stringify({ type: 'results', seq: 1, stage: 'lexicographic' })
    )
    let failure: unknown
    await answered(web, log.frames, '8cd6', {
      stage: 'lexicographic',
      settleMs: 1,
      timeoutMs: 1000
    }).catch((error: unknown) => {
      failure = error
    })
    expect(failure).instanceOf(Overtaken)
    expect(String(failure)).includes('before its lexicographic rows')
    expect(reads, 'not asked again').equals(2)
    // Without a stage, or for Jev's, the same rows are fine.
    expect(
      (await answered(web, log.frames, '8cd6', { settleMs: 1 })).rows
    ).deep.equals(whole)
    expect(
      (await answered(web, log.frames, '8cd6', { stage: 'jev', settleMs: 1 }))
        .rows
    ).deep.equals(whole)
    // A new seq, answered only lexicographically so far, reads again.
    log.sent('a', JSON.stringify({ type: 'search', seq: 2, text: '8cd6' }))
    log.received(
      'a',
      JSON.stringify({ type: 'results', seq: 2, stage: 'lexicographic' })
    )
    reads = 10
    expect(
      (
        await answered(web, log.frames, '8cd6', {
          stage: 'lexicographic',
          settleMs: 1
        })
      ).rows
    ).deep.equals(whole)
  })

  it('declares a search spec on a stack, with the search world', function () {
    const spec = searchSpec({
      id: 'app-shell/search/x',
      title: 't',
      covers: ['src/**'],
      minutes: 1,
      scenarios: { a: async () => undefined }
    })
    expect(spec).to.include({ stack: 'isolated', exclusive: true })
    expect(spec.fixtures).deep.equals(['search'])
    expect(spec.secrets).deep.equals([])
    expect(spec.services).deep.equals([])
    expect(spec.surfaces['web-chromium']).deep.equals({
      devices: [],
      browser: { role: 'browser', needs: [] }
    })
    expect(
      searchSpec({
        id: 'people/add-existing/x',
        title: 't',
        covers: ['src/app/scoring/x.tsx'],
        minutes: 1,
        browserNeeds: ['gpu'],
        scenarios: { a: async () => undefined }
      }).surfaces['web-chromium']?.browser?.needs
    ).deep.equals(['gpu'])
  })
})
