import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'

import {
  optionsOf,
  pingStore,
  probe,
  RESTART_TIMEOUT_MS,
  restarter,
  ROUTE,
  start,
  STORE_ROUTE,
  systemctlRestart,
  systemctlRun,
  waitHealthy,
  waitStore
} from './restarter.mjs'

const TOKEN = 't'.repeat(40)

/** A request and response pair, as node's server hands the handler. */
function exchange({ method = 'POST', url = ROUTE, token = TOKEN } = {}) {
  const req = {
    method,
    url,
    headers: token == null ? {} : { authorization: `Bearer ${token}` },
    resume() {}
  }
  const res = {
    status: undefined,
    headers: undefined,
    body: undefined,
    headersSent: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
      this.headersSent = true
    },
    end(text) {
      this.body = text === undefined ? undefined : JSON.parse(text)
    }
  }
  return { req, res }
}

async function ask(handle, options) {
  const { req, res } = exchange(options)
  await handle(req, res)
  return res
}

describe('the restart-api route', () => {
  it('restarts the API, waits for its health, and answers what it restarted', async () => {
    const calls = []
    let clock = 1000
    const handle = restarter({
      token: TOKEN,
      health: 'http://127.0.0.1:9100/api/v1/health',
      now: () => clock,
      restart: async () => {
        calls.push('restart')
        clock += 1500
      },
      healthy: async () => {
        calls.push('healthy')
        clock += 500
      }
    })
    const res = await ask(handle)
    assert.equal(res.status, 200)
    assert.equal(res.headers['content-type'], 'application/json')
    assert.deepEqual(res.body, { restarted: 'teamstation', ms: 2000 })
    assert.deepEqual(calls, ['restart', 'healthy'])
  })

  it('needs the stack token, and names a refusal', async () => {
    let restarted = 0
    const handle = restarter({
      token: TOKEN,
      health: 'h',
      restart: async () => restarted++,
      healthy: async () => {}
    })
    assert.equal((await ask(handle, { token: null })).status, 401)
    assert.equal((await ask(handle, { token: 'x'.repeat(40) })).status, 401)
    assert.deepEqual((await ask(handle, { token: 'short' })).body, {
      error: 'the stack token is needed'
    })
    assert.equal((await ask(handle, { method: 'GET' })).status, 405)
    assert.deepEqual((await ask(handle, { url: '/__e2e/other' })).body, {
      error: 'no route POST /__e2e/other'
    })
    // Its own health, for the deploy, needs no token.
    assert.deepEqual(
      (await ask(handle, { method: 'GET', url: '/health', token: null })).body,
      { ok: true }
    )
    assert.equal(restarted, 0)
    assert.throws(() => restarter({ token: 'short', health: 'h' }), /too short/)
  })

  it("answers 500 with systemctl's words, and 504 when the API stays unhealthy", async () => {
    const lines = []
    const failing = restarter({
      token: TOKEN,
      health: 'h',
      log: line => lines.push(line),
      restart: async () => {
        throw new Error(
          'systemctl restart teamstation failed: Unit teamstation.service not found.'
        )
      }
    })
    const failed = await ask(failing)
    assert.equal(failed.status, 500)
    assert.match(failed.body.error, /Unit teamstation\.service not found/)
    assert.ok(lines.some(line => line.startsWith('restart failed: ')))
    const slow = restarter({
      token: TOKEN,
      health: 'h',
      restart: async () => {},
      healthy: () =>
        waitHealthy('http://api/health', {
          timeoutMs: 1000,
          fetchFn: async () => new Response('', { status: 503 }),
          now: (() => {
            let t = 0
            return () => (t += 600)
          })(),
          wait: async () => {}
        })
    })
    const timedOut = await ask(slow)
    assert.equal(timedOut.status, 504)
    assert.equal(
      timedOut.body.error,
      'the API was not healthy within 1 s of its restart (http://api/health: 503)'
    )
  })

  it("gives requests during a restart that restart's answer, and restarts afresh after", async () => {
    let restarts = 0
    let release
    const handle = restarter({
      token: TOKEN,
      health: 'h',
      restart: async () => {
        restarts++
        if (restarts === 1) await new Promise(resolve => (release = resolve))
      },
      healthy: async () => {}
    })
    const first = ask(handle)
    const second = ask(handle)
    await new Promise(resolve => setImmediate(resolve))
    release()
    const answers = await Promise.all([first, second])
    assert.deepEqual(
      answers.map(res => res.status),
      [200, 200]
    )
    assert.equal(restarts, 1)
    await ask(handle)
    assert.equal(restarts, 2)
  })
})

describe("the API's health after a restart", () => {
  it('probes until a 2xx, through refusals and errors', async () => {
    const answers = [
      new Error('connect ECONNREFUSED 127.0.0.1:9100'),
      new Response('', { status: 502 }),
      new Response('ok')
    ]
    const asked = []
    const waits = []
    await waitHealthy('http://api/health', {
      everyMs: 250,
      fetchFn: async (url, init) => {
        asked.push(url)
        assert.ok(init.signal instanceof AbortSignal)
        const next = answers.shift()
        if (next instanceof Error) throw next
        return next
      },
      wait: async ms => waits.push(ms)
    })
    assert.equal(asked.length, 3)
    assert.deepEqual(waits, [250, 250])
  })

  it('names the last failure when the API never answers', async () => {
    let t = 0
    await assert.rejects(
      waitHealthy('http://api/health', {
        timeoutMs: 90_000,
        now: () => (t += 30_000),
        wait: async () => {},
        fetchFn: async () => {
          throw new Error('connect ECONNREFUSED 127.0.0.1:9100')
        }
      }),
      error =>
        error.status === 504 && /within 90 s .*ECONNREFUSED/.test(error.message)
    )
    assert.deepEqual(
      await probe('u', async () => new Response('', { status: 200 })),
      { ok: true, last: '200' }
    )
    assert.ok(
      RESTART_TIMEOUT_MS < 120_000,
      "under the harness's control timeout"
    )
  })
})

describe('systemctl', () => {
  it("restarts the unit, and rejects with systemctl's stderr", async () => {
    const ran = []
    await systemctlRestart('teamstation', (file, args, options, done) => {
      ran.push([file, ...args])
      assert.equal(options.timeout, RESTART_TIMEOUT_MS)
      done(null, '', '')
    })
    assert.deepEqual(ran, [['systemctl', 'restart', 'teamstation']])
    await assert.rejects(
      systemctlRestart('teamstation', (_f, _a, _o, done) =>
        done(
          new Error('exit 5'),
          '',
          'Failed to restart teamstation.service: Unit not found.\n'
        )
      ),
      /^Error: systemctl restart teamstation failed: Failed to restart teamstation\.service: Unit not found\.$/
    )
    await assert.rejects(
      systemctlRestart('teamstation', (_f, _a, _o, done) =>
        done(new Error('spawn systemctl ENOENT'), '', '')
      ),
      /failed: spawn systemctl ENOENT/
    )
  })
})

describe("the restarter's command line and server", () => {
  it('reads its options and the token file', () => {
    const options = optionsOf(
      [
        '--listen',
        '127.0.0.1:9500',
        '--token-file',
        '/etc/t',
        '--health',
        'http://127.0.0.1:9100/api/v1/health'
      ],
      path => {
        assert.equal(path, '/etc/t')
        return `${TOKEN}\n`
      }
    )
    assert.deepEqual(options, {
      host: '127.0.0.1',
      port: 9500,
      token: TOKEN,
      unit: 'teamstation',
      health: 'http://127.0.0.1:9100/api/v1/health'
    })
    assert.equal(
      optionsOf(
        [
          '--listen',
          'h:1',
          '--token-file',
          'f',
          '--health',
          'u',
          '--unit',
          'api'
        ],
        () => TOKEN
      ).unit,
      'api'
    )
    assert.throws(
      () => optionsOf(['--listen', 'h:1', '--health', 'u'], () => TOKEN),
      /--token-file is required/
    )
    assert.throws(
      () => optionsOf(['--port', '1'], () => TOKEN),
      /unknown option --port/
    )
    assert.throws(
      () => optionsOf(['--listen'], () => TOKEN),
      /--listen needs a value/
    )
    assert.throws(
      () =>
        optionsOf(
          ['--listen', 'nope', '--token-file', 'f', '--health', 'u'],
          () => TOKEN
        ),
      /not host:port/
    )
  })

  it('serves the route over HTTP on the loopback', async () => {
    let restarts = 0
    const server = await start({
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      health: 'h',
      restart: async () => restarts++,
      healthy: async () => {}
    })
    try {
      const base = `http://127.0.0.1:${server.address().port}`
      const reply = await fetch(`${base}${ROUTE}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'content-type': 'application/json'
        },
        body: '{}'
      })
      assert.equal(reply.status, 200)
      assert.equal((await reply.json()).restarted, 'teamstation')
      assert.equal(
        (await fetch(`${base}${ROUTE}`, { method: 'POST', body: '{}' })).status,
        401
      )
      assert.equal(restarts, 1)
    } finally {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    await assert.rejects(
      start({ host: '127.0.0.1', port: -1, token: TOKEN, health: 'h' })
    )
  })

  it("answers a throw past the route's own catch as JSON with an Error's message or 'unexpected failure'", async () => {
    // The route answers a failed restart itself; only its log throwing on that answer reaches the server's catch-all.
    for (const [thrown, error] of [
      [{ secret: 'a thrown object' }, 'unexpected failure'],
      ['a thrown string', 'unexpected failure'],
      [new Error('boom'), 'boom']
    ]) {
      const said = []
      const server = await start({
        host: '127.0.0.1',
        port: 0,
        token: TOKEN,
        health: 'h',
        restart: async () => {
          throw new Error('down')
        },
        healthy: async () => {},
        log: line => {
          said.push(line)
          if (line.startsWith('restart failed')) throw thrown
        }
      })
      try {
        const reply = await fetch(
          `http://127.0.0.1:${server.address().port}${ROUTE}`,
          {
            method: 'POST',
            headers: { authorization: `Bearer ${TOKEN}` },
            body: '{}'
          }
        )
        assert.equal(reply.status, 500)
        assert.equal(reply.headers.get('content-type'), 'application/json')
        assert.deepEqual(await reply.json(), { error })
        assert.deepEqual(said, [
          'restarting teamstation',
          'restart failed: down'
        ])
      } finally {
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
      }
    }
  })

  it('only ends an answer whose headers are already sent, and keeps answering', async () => {
    // A BigInt ms makes the 200's JSON.stringify throw after its headers; the 500 that follows cannot be sent.
    const server = await start({
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      health: 'h',
      restart: async () => {},
      healthy: async () => {},
      now: () => 0n
    })
    try {
      const base = `http://127.0.0.1:${server.address().port}`
      const reply = await fetch(`${base}${ROUTE}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: '{}'
      })
      assert.equal(reply.status, 200)
      assert.equal(await reply.text(), '')
      const health = await fetch(`${base}/health`)
      assert.equal(health.status, 200)
      assert.deepEqual(await health.json(), { ok: true })
    } finally {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
  })

  it("runs alone, with node's own modules, as the droplet runs it", () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-restarter-'))
    try {
      writeFileSync(join(dir, 'token'), 'short')
      // A token too short stops it before it listens, with the reason.
      const run = () =>
        execFileSync(
          process.execPath,
          [
            new URL('./restarter.mjs', import.meta.url).pathname,
            '--listen',
            '127.0.0.1:1',
            '--token-file',
            join(dir, 'token'),
            '--health',
            'u'
          ],
          { stdio: 'pipe' }
        )
      assert.throws(run, error => /too short/.test(String(error.stderr)))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the store route', () => {
  const storeHandle = calls =>
    restarter({
      token: TOKEN,
      health: 'http://127.0.0.1:9100/api/v1/health',
      storeAction: async action => {
        calls.push(`systemctl ${action}`)
      },
      storeReached: async up => {
        calls.push(up ? 'answering' : 'refusing')
      }
    })
  const post = async (
    handle,
    { url = STORE_ROUTE, body, token = TOKEN, method = 'POST' } = {}
  ) => {
    const req = Object.assign(
      Readable.from(body == null ? [] : [JSON.stringify(body)]),
      {
        method,
        url,
        headers: token == null ? {} : { authorization: `Bearer ${token}` }
      }
    )
    const { res } = exchange()
    await handle(req, res)
    return res
  }

  it('stops Valkey and answers once it refuses, starts it and answers once it answers', async () => {
    const calls = []
    const handle = storeHandle(calls)
    const down = await post(handle, { body: { state: 'down' } })
    assert.equal(down.status, 200)
    assert.equal(down.body.store, 'down')
    const up = await post(handle, { url: `${STORE_ROUTE}?state=up` })
    assert.equal(up.status, 200)
    assert.equal(up.body.store, 'up')
    assert.deepEqual(calls, [
      'systemctl stop',
      'refusing',
      'systemctl start',
      'answering'
    ])
  })

  it('needs the token, POST and a state, and names a failure', async () => {
    const calls = []
    const handle = storeHandle(calls)
    assert.equal(
      (await post(handle, { token: null, body: { state: 'down' } })).status,
      401
    )
    assert.equal((await post(handle, { method: 'GET' })).status, 405)
    assert.equal(
      (await post(handle, { body: { state: 'sideways' } })).status,
      400
    )
    assert.equal((await post(handle, { body: 'not json' })).status, 400)
    assert.deepEqual(calls, [])
    const failing = restarter({
      token: TOKEN,
      health: 'h',
      storeAction: async () => {
        throw new Error('systemctl stop valkey-server failed: no such unit')
      }
    })
    const res = await post(failing, { body: { state: 'down' } })
    assert.equal(res.status, 500)
    assert.match(res.body.error, /no such unit/)
    const slow = restarter({
      token: TOKEN,
      health: 'h',
      storeAction: async () => {},
      storeReached: async () => {
        const error = new Error('Valkey was not refusing within 30 s')
        error.status = 504
        throw error
      }
    })
    assert.equal((await post(slow, { body: { state: 'down' } })).status, 504)
  })

  it('runs one store change at a time', async () => {
    const calls = []
    let release
    const handle = restarter({
      token: TOKEN,
      health: 'h',
      storeAction: async action => {
        calls.push(`start ${action}`)
        if (action === 'stop') await new Promise(resolve => (release = resolve))
        calls.push(`end ${action}`)
      },
      storeReached: async () => {}
    })
    const first = post(handle, { body: { state: 'down' } })
    const second = post(handle, { body: { state: 'up' } })
    await new Promise(resolve => setImmediate(resolve))
    release()
    await Promise.all([first, second])
    assert.deepEqual(calls, [
      'start stop',
      'end stop',
      'start start',
      'end start'
    ])
  })
})

describe("Valkey's answer", () => {
  /** A fake socket that answers what `said` gives, or errors. */
  const fakeConnect = said => () => {
    const handlers = {}
    const socket = {
      on(event, handler) {
        handlers[event] = handler
        return socket
      },
      setTimeout() {},
      write() {
        setImmediate(() =>
          said == null
            ? handlers.error?.(new Error('ECONNREFUSED'))
            : handlers.data?.(Buffer.from(said))
        )
      },
      destroy() {}
    }
    setImmediate(() =>
      said == null
        ? handlers.error?.(new Error('ECONNREFUSED'))
        : handlers.connect?.()
    )
    return socket
  }

  it('is yes on PONG, no on a refusal or another reply', async () => {
    assert.equal(
      await pingStore({ host: 'h', port: 1 }, fakeConnect('+PONG\r\n')),
      true
    )
    assert.equal(
      await pingStore({ host: 'h', port: 1 }, fakeConnect('-LOADING\r\n')),
      false
    )
    assert.equal(
      await pingStore({ host: 'h', port: 1 }, fakeConnect(null)),
      false
    )
  })

  it('is waited for until it is in the state asked, or 504', async () => {
    let n = 0
    await waitStore(true, { ping: async () => ++n >= 3, wait: async () => {} })
    assert.equal(n, 3)
    let clock = 0
    await assert.rejects(
      waitStore(false, {
        ping: async () => true,
        timeoutMs: 1000,
        now: () => (clock += 600),
        wait: async () => {}
      }),
      error => error.status === 504 && /not refusing/.test(error.message)
    )
  })

  it('reads --store-unit and --store', () => {
    const options = optionsOf(
      [
        '--listen',
        '127.0.0.1:9500',
        '--token-file',
        'f',
        '--health',
        'h',
        '--store-unit',
        'valkey',
        '--store',
        '127.0.0.1:6380'
      ],
      () => 'tok'
    )
    assert.equal(options.storeUnit, 'valkey')
    assert.deepEqual(options.store, { host: '127.0.0.1', port: 6380 })
    assert.throws(
      () =>
        optionsOf(
          [
            '--listen',
            '127.0.0.1:9500',
            '--token-file',
            'f',
            '--health',
            'h',
            '--store',
            'nope'
          ],
          () => 'tok'
        ),
      /not host:port/
    )
  })

  it('stops and starts a unit with systemctl', async () => {
    const seen = []
    await systemctlRun('stop', 'valkey-server', (cmd, args, _options, done) => {
      seen.push([cmd, ...args].join(' '))
      done(null, '', '')
    })
    assert.deepEqual(seen, ['systemctl stop valkey-server'])
  })
})
