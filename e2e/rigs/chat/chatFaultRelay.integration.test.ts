import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { after, afterEach, before, describe, it } from 'mocha'

import { stackControl } from '../../core/harness'
import type { StackControl } from '../../core/spec'
import { HOLD_CAP_MS } from '../../faults/requestRules'
import { startFaultServer } from '../../faults/server'
import {
  type ChatFaultRelay,
  chatFaultRelay,
  UNTIL_CLEAR
} from './chatFaultRelay'

/**
 * The chat fault relay against a fault server started here, in front of a
 * stand-in API: each control's rule is installed, matched by person,
 * conversation and class, held, failed, emptied and settled by the real
 * request rules, and the audit is read from the real recording, through the
 * harness's own stack control.
 */

const TOKEN = 'r'.repeat(64)
const CONVERSATION = 'cnv_relay01'
/** Each session token, and the user the stand-in API says it is. */
const SESSIONS: Record<string, string> = {
  'tok-holder': 'usr_holder01',
  'tok-reader': 'usr_reader01'
}
const ACTORS = {
  holder: { userId: 'usr_holder01', conversationId: CONVERSATION },
  reader: { userId: 'usr_reader01', conversationId: CONVERSATION }
}

const MESSAGES = `/api/v1/chat/conversations/${CONVERSATION}/messages`
const EPOCHS = `/api/v1/chat/conversations/${CONVERSATION}/epochs`

async function listen(server: Server): Promise<number> {
  return await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Polls `check` every 10 ms for up to 5 s; fails naming `what`. */
async function until(
  what: string,
  check: () => Promise<boolean>
): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await check()) return
    await sleep(10)
  }
  throw new Error(`timed out waiting until ${what}`)
}

describe('the chat fault relay on a fault server', function () {
  this.timeout(20000)
  let api: Server
  let started: Awaited<ReturnType<typeof startFaultServer>>
  let control: StackControl
  let base: string

  before(async function () {
    api = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://api')
      if (url.pathname === '/api/v1/auth/me') {
        const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
        const id = token == null ? undefined : SESSIONS[token]
        res.writeHead(id == null ? 401 : 200, {
          'content-type': 'application/json'
        })
        res.end(JSON.stringify(id == null ? { error: 'no session' } : { id }))
        return
      }
      req.resume()
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          url.pathname === MESSAGES && req.method === 'GET'
            ? JSON.stringify([{ id: 'msg_1', seq: 1, kind: 'post' }])
            : JSON.stringify({ from: 'api', path: url.pathname })
        )
      })
    })
    const apiPort = await listen(api)
    started = await startFaultServer({
      listen: { host: '127.0.0.1', port: 0 },
      target: `http://127.0.0.1:${apiPort}`,
      token: TOKEN,
      modelPort: 0,
      speechPort: 0,
      log: () => {}
    })
    base = started.proxy.url
    control = stackControl({ url: `${base}/__e2e/`, token: TOKEN })
  })

  after(async function () {
    await started.close()
    api.close()
  })

  /** One chat request through the proxy, as the session `token`'s user. */
  const chat = async (
    token: string,
    method: string,
    path: string,
    signal?: AbortSignal
  ): Promise<{ status: number; body: unknown }> => {
    const reply = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
      ...(signal == null ? {} : { signal })
    })
    const text = await reply.text()
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {}
    return { status: reply.status, body }
  }

  const relays: ChatFaultRelay[] = []
  const relay = (): ChatFaultRelay => {
    const made = chatFaultRelay(control, ACTORS)
    relays.push(made)
    return made
  }

  afterEach(async function () {
    for (const made of relays.splice(0)) await made.control(['clear'])
  })

  it('holds only its actor’s history delivery, says so, and forwards it when cleared', async function () {
    const r = relay()
    await r.control(['holder', 'history-delay', 'deliver', '60000'])
    expect(await r.held('deliver')).equals(false)

    const other = await chat('tok-reader', 'GET', `${EPOCHS}?boxesAfter=0`)
    expect(other).deep.equals({
      status: 200,
      body: { from: 'api', path: EPOCHS }
    })

    const held = chat('tok-holder', 'GET', `${EPOCHS}?boxesAfter=0`)
    await until('the delivery is held', async () => await r.held('deliver'))
    await r.control(['clear'])
    expect(await held).deep.equals({
      status: 200,
      body: { from: 'api', path: EPOCHS }
    })
    expect(await r.held('deliver')).equals(false)

    const rows = await r.audit()
    expect(rows.map(({ stackAt: _at, ...row }) => row)).deep.equals([
      {
        gateId: 'deliver',
        remaining: 0,
        method: 'GET',
        mode: 'success'
      },
      {
        gateId: 'deliver',
        remaining: 0,
        event: 'delay-released',
        outcome: 'forwarded'
      }
    ])
    for (const row of rows)
      expect(Number.isNaN(Date.parse(row.stackAt))).equals(false)
    expect((await control.call('GET', 'rules')).rules).deep.equals([])
  })

  it('holds an until-clear send for the fault server’s cap, and forwards it only at the clear', async function () {
    const r = relay()
    await r.control(['holder', 'pending-success', 'barrier', UNTIL_CLEAR])
    const [rule] = (await control.call('GET', 'rules')).rules
    expect([rule.action, rule.holdMs]).deep.equals([
      'hold-then-release',
      HOLD_CAP_MS
    ])
    const held = chat('tok-holder', 'POST', MESSAGES)
    await until('the send is held', async () => await r.held('barrier'))
    await r.control(['clear'])
    expect(await held).deep.equals({
      status: 200,
      body: { from: 'api', path: MESSAGES }
    })
    expect(
      (await r.audit()).map(({ stackAt: _at, ...row }) => row).at(-1)
    ).deep.equals({
      gateId: 'barrier',
      remaining: 0,
      event: 'delay-released',
      outcome: 'forwarded'
    })
  })

  it('fails one send with 503, then lets the next through', async function () {
    const r = relay()
    await r.control(['holder', 'send', 'send-once'])
    expect((await chat('tok-holder', 'POST', MESSAGES)).status).equals(503)
    expect(await chat('tok-holder', 'POST', MESSAGES)).deep.equals({
      status: 200,
      body: { from: 'api', path: MESSAGES }
    })
    expect(
      (await r.audit()).map(({ stackAt: _at, ...row }) => row)
    ).deep.equals([
      {
        gateId: 'send-once',
        remaining: 0,
        method: 'POST',
        mode: 'failure'
      }
    ])
  })

  it('answers one older-history page empty, and the API the next', async function () {
    const r = relay()
    await r.control(['holder', 'empty', 'empty-page'])
    const page = `${MESSAGES}?before=5`
    expect(await chat('tok-holder', 'GET', page)).deep.equals({
      status: 200,
      body: []
    })
    expect(await chat('tok-holder', 'GET', page)).deep.equals({
      status: 200,
      body: [{ id: 'msg_1', seq: 1, kind: 'post' }]
    })
    expect((await r.audit()).map(row => row.mode)).deep.equals(['empty'])
  })

  it('counts an outage down on every retry until it is cleared', async function () {
    const r = relay()
    await r.control(['holder', 'history-outage', 'outage'])
    for (let i = 0; i < 3; i++)
      expect(
        (await chat('tok-holder', 'GET', `${EPOCHS}?boxesAfter=0`)).status
      ).equals(503)
    expect((await r.audit()).map(row => row.remaining)).deep.equals([
      99, 98, 97
    ])
    await r.control(['clear'])
    expect(
      (await chat('tok-holder', 'GET', `${EPOCHS}?boxesAfter=0`)).status
    ).equals(200)
  })

  it('fails a held pending send when its delay ends', async function () {
    const r = relay()
    await r.control(['holder', 'pending-failure', 'pending', '300'])
    const startedAt = Date.now()
    expect((await chat('tok-holder', 'POST', MESSAGES)).status).equals(503)
    expect(Date.now() - startedAt).to.be.at.least(250)
    expect(
      (await r.audit()).map(({ stackAt: _at, ...row }) => row)
    ).deep.equals([
      { gateId: 'pending', remaining: 0, method: 'POST', mode: 'failure' },
      {
        gateId: 'pending',
        remaining: 0,
        event: 'delay-released',
        outcome: 'failed'
      }
    ])
  })

  it('reads a held request whose client left as closed', async function () {
    const r = relay()
    await r.control(['holder', 'delay', 'left', '60000'])
    const abort = new AbortController()
    const held = chat(
      'tok-holder',
      'GET',
      `${MESSAGES}?before=9`,
      abort.signal
    ).catch(() => 'aborted')
    await until('the page is held', async () => await r.held('left'))
    abort.abort()
    expect(await held).equals('aborted')
    await until(
      'the page is no longer held',
      async () => !(await r.held('left'))
    )
    const last = (await r.audit()).at(-1)
    expect(last).deep.include({
      gateId: 'left',
      event: 'closed',
      outcome: 'closed'
    })
  })

  it('counts a rule another caller cleared as gone, and leaves other rules alone', async function () {
    const r = relay()
    await r.control(['holder', 'send', 'mine'])
    const { rule: foreign } = await control.call('PUT', 'rules', {
      class: 'send',
      action: 'fail',
      person: 'usr_someone'
    })
    const mine = (await control.call('GET', 'rules')).rules.find(
      (row: { id: string }) => row.id !== foreign.id
    )
    await control.call('DELETE', `rules/${mine.id}`)
    await r.control(['clear'])
    expect(
      (await control.call('GET', 'rules')).rules.map(
        (row: { id: string }) => row.id
      )
    ).deep.equals([foreign.id])
    await control.call('DELETE', `rules/${foreign.id}`)
  })
})
