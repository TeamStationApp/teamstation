import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { describe, it } from 'mocha'

import { masonPage } from '../core/masonPage'
import type { Web } from '../core/webReads'
import {
  changeAnswers,
  HELD_REQUESTS,
  holdAnswer,
  holdRequests,
  watchRequests
} from './heldRequests'

/** A page that runs Mason's scripts, and the requests its own `fetch` sent. */
interface Page {
  web: Web
  win: any
  sent: string[]
  /** What the server answers from now on. */
  answer: { status: number; body: unknown }
  /** Opens a page afresh, its init scripts run first. */
  open: () => void
}

function page(scripts: string[] = []): Page {
  const named = new Map<string, string>()
  const made: Page = {
    sent: [],
    answer: { status: 200, body: { version: 1, name: 'Blue Jays' } },
    open: () => {
      const dom = new JSDOM('<!doctype html><body></body>', {
        url: 'https://stack.example.test/leagues/lea_1',
        runScripts: 'outside-only'
      })
      const win = dom.window as any
      Object.assign(win, { Response, Request, URL })
      win.fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const { url, method } =
          input instanceof Request
            ? input
            : { url: new URL(input, win.location.href).href, method: 'GET' }
        made.sent.push(`${init?.method ?? method} ${url}`)
        return new Response(JSON.stringify(made.answer.body), {
          status: made.answer.status
        })
      }
      for (const script of [...scripts, ...named.values()]) win.eval(script)
      made.win = win
    }
  } as unknown as Page
  const m = {
    evalBrowserScript: async ({ script }: { script: string }) => ({
      data: await made.win.eval(`(async () => { ${script} })()`)
    }),
    command: async (name: string, step: { name: string; script: string }) => {
      expect(name).equals('addInitScript')
      named.set(step.name, step.script)
    }
  }
  let now = 0
  made.web = {
    m,
    web: masonPage(m, {
      now: () => now,
      sleep: async ms => {
        now += ms
      }
    })
  }
  made.open()
  return made
}

const ENTRY = 'https://stack.example.test/api/v1/entries/1'

/** What `work` has come to once everything waiting has run: undefined while it is under way. */
async function outcome(work: Promise<unknown>): Promise<unknown> {
  return await Promise.race([
    work.then(
      value => ({ value }),
      (error: unknown) => ({ error })
    ),
    new Promise(resolve => setTimeout(resolve, 20))
  ])
}

async function thrown(work: Promise<unknown>): Promise<Error> {
  try {
    await work
  } catch (error) {
    return error as Error
  }
  throw new Error('nothing was thrown')
}

describe('held requests', function () {
  it('holds a matching request in the page, and sends it once let go', async function () {
    const { web, win, sent } = page([HELD_REQUESTS])
    const hold = await holdRequests(web, { url: '*/entries/*', method: 'PUT' })
    const saved = win.fetch(ENTRY, { method: 'put' })
    await hold.caught()
    expect(await outcome(saved)).equals(undefined)
    expect(sent).deep.equals([])
    // Another method, and another address, go by.
    expect((await win.fetch(ENTRY)).status).equals(200)
    expect((await win.fetch('/api/v1/teams', { method: 'PUT' })).status).equals(
      200
    )
    await hold.release()
    expect(await (await saved).json()).deep.equals({
      version: 1,
      name: 'Blue Jays'
    })
    await hold.ended()
    expect(sent.slice(2)).deep.equals([`put ${ENTRY}`])
    // It still holds: only `stop` takes it off.
    const again = win.fetch(new Request(ENTRY, { method: 'PUT' }))
    await hold.caught()
    await hold.stop()
    expect((await again).status).equals(200)
    expect((await win.fetch(new URL(ENTRY), { method: 'PUT' })).status).equals(
      200
    )
  })

  it('holds the requests of several addresses as one', async function () {
    const { web, win, sent } = page([HELD_REQUESTS])
    const hold = await holdRequests(web, {
      url: ['*/assessments?*', '*/drafts?*']
    })
    const lists = [
      win.fetch('/api/v1/leagues/lea_1/assessments?state=open'),
      win.fetch('/api/v1/leagues/lea_1/drafts?state=live')
    ]
    await hold.caught(2)
    await win.fetch('/api/v1/leagues/lea_1/seasons?state=open')
    expect(sent.length).equals(1)
    await hold.stop()
    await Promise.all(lists)
    expect(sent.length).equals(3)
  })

  it('refuses what it holds as the server would, without sending it', async function () {
    const { web, win, sent } = page([HELD_REQUESTS])
    const hold = await holdRequests(web, { url: '*/entries/*' })
    const saved = win.fetch(ENTRY)
    await hold.caught()
    await hold.fail('Connection interrupted')
    const refused = await saved
    expect(refused.status).equals(500)
    expect(await refused.json()).deep.equals({
      error: { code: 'internal', message: 'Connection interrupted' }
    })
    expect(sent).deep.equals([])
  })

  it('gives a held request up when the page does, as fetch would', async function () {
    const { web, win, sent } = page([HELD_REQUESTS])
    const hold = await holdRequests(web, { url: '*/entries/*' })
    const given = new AbortController()
    const read = win.fetch(ENTRY, { signal: given.signal })
    await hold.caught()
    given.abort()
    expect((await thrown(read)).name).equals('AbortError')
    expect(
      (await thrown(win.fetch(ENTRY, { signal: given.signal }))).name
    ).equals('AbortError')
    await hold.ended()
    await hold.release()
    expect(sent).deep.equals([])
  })

  it('passes on a request that fails once let go, and counts it as ended', async function () {
    const made = page()
    made.win.fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    made.win.eval(HELD_REQUESTS)
    const hold = await holdRequests(made.web, { url: '*/entries/*' })
    const read = made.win.fetch(ENTRY)
    await hold.caught()
    await hold.release()
    expect((await thrown(read)).message).equals('Failed to fetch')
    await hold.ended()
  })

  it('holds the next page’s first requests, and as many as it is told to', async function () {
    const made = page([HELD_REQUESTS])
    const hold = await holdRequests(
      made.web,
      { url: '*/entries/*', times: 1 },
      'nextPage'
    )
    expect((await made.win.fetch(ENTRY)).status).equals(200)
    made.open()
    const first = made.win.fetch(ENTRY)
    await hold.caught()
    expect((await made.win.fetch(ENTRY)).status).equals(200)
    await hold.stop()
    expect((await first).status).equals(200)
    // The page after is held no more.
    made.open()
    expect((await made.win.fetch(ENTRY)).status).equals(200)
  })

  it('says a page opened without the script cannot be held, and can after watchRequests', async function () {
    const made = page()
    expect(
      (await thrown(holdRequests(made.web, { url: '*' }))).message
    ).contains('opened without HELD_REQUESTS')
    await watchRequests(made.web)
    made.open()
    await holdRequests(made.web, { url: '*' })
  })

  it('takes its address whole and as written, but for *', async function () {
    const { web, win } = page([HELD_REQUESTS])
    await holdRequests(web, {
      url: '*/v1/entries?a=(1)*',
      except: '*a=(1)&b'
    })
    expect((await win.fetch(ENTRY)).status).equals(200)
    expect((await win.fetch('/api/v1/entries?a=(1)&b')).status).equals(200)
    expect(await outcome(win.fetch('/api/v1/entries?a=(1)'))).equals(undefined)
  })

  it('merges fields into what a read is answered with, without the parameter dropped', async function () {
    const made = page([HELD_REQUESTS])
    const { web, win, sent } = made
    const change = await changeAnswers(
      web,
      { url: '*/drafts/1*', method: 'GET' },
      ['since']
    )
    const read = async (): Promise<any> =>
      await win.fetch('/api/v1/drafts/1?since=4&whole=1')
    expect(await (await read()).json()).deep.equals(made.answer.body)
    await change.set({ name: 'Cardinals' })
    expect(await (await read()).json()).deep.equals({
      version: 1,
      name: 'Cardinals'
    })
    expect(sent[1]).equals(
      'GET https://stack.example.test/api/v1/drafts/1?whole=1'
    )
    // A refusal is the server's own.
    made.answer = { status: 403, body: { code: 'forbidden' } }
    expect((await read()).status).equals(403)
    made.answer = { status: 200, body: { version: 2 } }
    await change.stop()
    expect(await (await read()).json()).deep.equals({ version: 2 })
  })

  it('makes the fields it merges of the answer itself, given a function', async function () {
    const made = page([HELD_REQUESTS])
    const change = await changeAnswers(made.web, { url: '*/drafts/1*' })
    await change.set(answered =>
      Number(answered.version) > 1 ? { name: 'Cardinals' } : {}
    )
    const read = async (): Promise<unknown> =>
      await (await made.win.fetch('/api/v1/drafts/1')).json()
    expect(await read()).deep.equals({ version: 1, name: 'Blue Jays' })
    made.answer = { status: 200, body: { version: 2, name: 'Blue Jays' } }
    expect(await read()).deep.equals({ version: 2, name: 'Cardinals' })
    await change.set({ name: 'Orioles' })
    expect(await read()).deep.equals({ version: 2, name: 'Orioles' })
  })

  it('keeps back the next answer that brings another version, and no other', async function () {
    const made = page([HELD_REQUESTS])
    const { web, win } = made
    const hold = await holdAnswer(web, { url: '*/drafts/1*', method: 'GET' })
    const read = (): any => win.fetch('/api/v1/drafts/1')
    // Nothing waits until it is asked to.
    expect((await read()).status).equals(200)
    await hold.catch()
    // The version the page has goes by, as do a refusal.
    expect((await read()).status).equals(200)
    made.answer = { status: 403, body: { code: 'forbidden' } }
    expect((await read()).status).equals(403)
    made.answer = { status: 200, body: { version: 2 } }
    const newer = read()
    await hold.caught()
    expect(await outcome(newer)).equals(undefined)
    // Only the one.
    expect((await read()).status).equals(200)
    await hold.release()
    expect(await (await newer).json()).deep.equals({ version: 2 })
    await hold.catch()
    made.answer = { status: 200, body: { version: 3 } }
    const last = read()
    await hold.caught()
    await hold.stop()
    expect(await (await last).json()).deep.equals({ version: 3 })
  })

  it('lets a kept answer go as the page hears a key, or from a script', async function () {
    const made = page([HELD_REQUESTS])
    const { web, win } = made
    const hold = await holdAnswer(web, { url: '*/drafts/1*' })
    await hold.catch()
    const first = win.fetch('/api/v1/drafts/1')
    await hold.caught()
    await hold.releaseOn('keydown')
    win.document.dispatchEvent(new win.Event('pointerdown'))
    expect(await outcome(first)).equals(undefined)
    win.document.dispatchEvent(new win.Event('keydown'))
    expect((await first).status).equals(200)
    await hold.catch()
    made.answer = { status: 200, body: { version: 2 } }
    const second = win.fetch('/api/v1/drafts/1')
    await hold.caught()
    win.eval(hold.releasing)
    expect((await second).status).equals(200)
  })

  it('leaves the requests of a frame alone', function () {
    const { win } = page()
    const real = win.fetch
    const script = HELD_REQUESTS.replace(
      'window !== window.top',
      'window !== null'
    )
    win.eval(script)
    expect(win.fetch).equals(real)
  })
})
