// The stack's restart-api control route, beside the fault server's.
//
// TeamStation's harness calls `POST <origin>/__e2e/restart-api` (its
// stack.control.restartApi) with the stack's fault token as a bearer, and
// takes any 2xx JSON answer as done. The fault server runs as `teamstation`,
// which may not restart a systemd unit, so this small server, root's, answers
// that one route: Caddy sends /__e2e/restart-api here and every other
// /__e2e/ route to the fault server (caddyfileOf). It restarts the API's
// unit with `systemctl restart`, then waits until the API's health endpoint
// answers 2xx, and answers
//
//   200 { restarted: '<unit>', ms }     the API is back and healthy
//   401 { error }                      no token, or the wrong one
//   500 { error }                      systemctl failed (its message)
//   504 { error }                      the API was not healthy in time
//
// A restart asked for while one is under way waits for that one and gets its
// answer.
//
// It also answers `POST <origin>/__e2e/store` (stack.control.store), a store
// outage: `{ state: 'down' }` (or `?state=down`) stops Valkey's unit and
// answers once Valkey refuses connections; `up` starts it and answers once it
// answers PING with PONG:
//
//   200 { store: 'down' | 'up', ms }
//   400 { error }                      no state, or not down or up
//   500 { error }                      systemctl failed
//   504 { error }                      Valkey did not reach the state in time GET /health, with no token, says the server is up; Caddy routes
// nothing else here, so it is reached from the droplet alone.
//
// On the droplet (pool.mjs's deploy writes it to RESTARTER.file):
//
//   node restarter.mjs --listen 127.0.0.1:9500 --token-file <file> \
//     --unit teamstation --health http://127.0.0.1:9100/api/v1/health
//
// It imports nothing but node's own modules: it runs alone on the droplet.
import { execFile } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'

export const ROUTE = '/__e2e/restart-api'
export const STORE_ROUTE = '/__e2e/store'
/** How long Valkey has to stop refusing, or start answering, after systemctl. */
export const STORE_TIMEOUT_MS = 30_000
/** Under the harness's own 120 s control timeout, so a slow API is our 504, not its abort. */
export const RESTART_TIMEOUT_MS = 90_000
export const HEALTH_EVERY_MS = 500
/** One health probe's own limit. */
export const PROBE_MS = 3000

// An Error's message, never a thrown value's own text: anything else is an unexpected failure.
const message = error =>
  error instanceof Error ? error.message : 'unexpected failure'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Whether the request carries `Bearer <token>`, compared in constant time. */
export function authorized(req, token) {
  const given = Buffer.from(String(req.headers.authorization ?? ''))
  const wanted = Buffer.from(`Bearer ${token}`)
  return given.length === wanted.length && timingSafeEqual(given, wanted)
}

/** `systemctl <action> <unit>`, rejecting with systemctl's own words. */
export function systemctlRun(action, unit, run = execFile) {
  return new Promise((resolve, reject) => {
    run(
      'systemctl',
      [action, unit],
      { timeout: RESTART_TIMEOUT_MS },
      (error, _stdout, stderr) => {
        if (error == null) resolve()
        else
          reject(
            new Error(
              `systemctl ${action} ${unit} failed: ${String(stderr ?? '').trim() || message(error)}`
            )
          )
      }
    )
  })
}

/** `systemctl restart <unit>`. */
export function systemctlRestart(unit, run = execFile) {
  return systemctlRun('restart', unit, run)
}

/** Whether the Valkey at host:port answers PING with PONG now; a refusal, an error or 1 s of silence is no. */
export function pingStore({ host, port }, connectFn = connect) {
  return new Promise(resolve => {
    let said = ''
    const socket = connectFn({ host, port })
    const done = answer => {
      socket.destroy()
      resolve(answer)
    }
    socket.setTimeout?.(1000, () => done(false))
    socket.on('connect', () => socket.write('PING\r\n'))
    socket.on('data', chunk => {
      said += chunk.toString('utf8')
      if (said.includes('\r\n')) done(said.startsWith('+PONG'))
    })
    socket.on('error', () => done(false))
  })
}

/** Waits until pinging the store answers `up`; rejects with 504 after `timeoutMs`. */
export async function waitStore(
  up,
  {
    ping,
    timeoutMs = STORE_TIMEOUT_MS,
    everyMs = HEALTH_EVERY_MS,
    now = Date.now,
    wait = sleep
  }
) {
  const until = now() + timeoutMs
  for (;;) {
    if ((await ping()) === up) return
    if (now() >= until) {
      const error = new Error(
        `Valkey was not ${up ? 'answering' : 'refusing'} within ${Math.round(timeoutMs / 1000)} s`
      )
      error.status = 504
      throw error
    }
    await wait(everyMs)
  }
}

/** A request's JSON body, or {} when it has none or it is not JSON. */
async function bodyOf(req) {
  if (typeof req[Symbol.asyncIterator] !== 'function') return {}
  let text = ''
  for await (const chunk of req) text += chunk.toString()
  try {
    return text === '' ? {} : JSON.parse(text)
  } catch {
    return {}
  }
}

/** One probe of the health endpoint: its status, or why there is none. */
export async function probe(url, fetchFn = fetch) {
  try {
    const reply = await fetchFn(url, { signal: AbortSignal.timeout(PROBE_MS) })
    await reply.arrayBuffer().catch(() => undefined)
    return { ok: reply.ok, last: `${reply.status}` }
  } catch (error) {
    return { ok: false, last: message(error) }
  }
}

/** Waits until `url` answers 2xx, probing every `everyMs`; rejects, with the last answer, after `timeoutMs`. */
export async function waitHealthy(
  url,
  {
    timeoutMs = RESTART_TIMEOUT_MS,
    everyMs = HEALTH_EVERY_MS,
    fetchFn = fetch,
    now = Date.now,
    wait = sleep
  } = {}
) {
  const until = now() + timeoutMs
  let last = 'no answer'
  for (;;) {
    const probed = await probe(url, fetchFn)
    if (probed.ok) return
    last = probed.last
    if (now() >= until) {
      const error = new Error(
        `the API was not healthy within ${Math.round(timeoutMs / 1000)} s of its restart (${url}: ${last})`
      )
      error.status = 504
      throw error
    }
    await wait(everyMs)
  }
}

/**
 * The route's handler. `restart` restarts the API, `healthy` waits for it;
 * both are given in tests. Requests while a restart runs share it.
 */
export function restarter({
  token,
  unit = 'teamstation',
  health,
  restart = () => systemctlRestart(unit),
  healthy = () => waitHealthy(health),
  storeUnit = 'valkey-server',
  store = { host: '127.0.0.1', port: 6379 },
  storeAction = action => systemctlRun(action, storeUnit),
  storeReached = up => waitStore(up, { ping: () => pingStore(store) }),
  now = Date.now,
  log = () => {}
}) {
  if (typeof token !== 'string' || token.length < 32)
    throw new Error('the stack token is too short')
  let running = null
  // One store change at a time: a second waits for the first.
  let storing = Promise.resolve()
  const setStore = async state => {
    const started = now()
    log(
      `store ${state}: systemctl ${state === 'down' ? 'stop' : 'start'} ${storeUnit}`
    )
    await storeAction(state === 'down' ? 'stop' : 'start')
    await storeReached(state === 'up')
    const ms = now() - started
    log(`store ${state} in ${ms} ms`)
    return { store: state, ms }
  }
  const once = async () => {
    const started = now()
    log(`restarting ${unit}`)
    await restart()
    await healthy()
    const ms = now() - started
    log(`${unit} restarted and healthy in ${ms} ms`)
    return { restarted: unit, ms }
  }
  return async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store'
      })
      res.end(JSON.stringify(body))
    }
    const url = new URL(req.url ?? '/', 'http://restarter')
    const path = url.pathname
    if (path === STORE_ROUTE) {
      if (!authorized(req, token)) {
        req.resume?.()
        return json(401, { error: 'the stack token is needed' })
      }
      if (req.method !== 'POST') {
        req.resume?.()
        return json(405, { error: `${STORE_ROUTE} takes POST` })
      }
      const state = url.searchParams.get('state') ?? (await bodyOf(req)).state
      if (state !== 'down' && state !== 'up')
        return json(400, {
          error: `${STORE_ROUTE} takes { state: 'down' | 'up' }`
        })
      const change = storing.then(() => setStore(state))
      storing = change.catch(() => undefined)
      try {
        return json(200, await change)
      } catch (error) {
        log(`store ${state} failed: ${message(error)}`)
        return json(error.status ?? 500, { error: message(error) })
      }
    }
    req.resume?.()
    if (path === '/health' && req.method === 'GET')
      return json(200, { ok: true })
    if (path !== ROUTE)
      return json(404, { error: `no route ${req.method} ${path}` })
    if (!authorized(req, token))
      return json(401, { error: 'the stack token is needed' })
    if (req.method !== 'POST')
      return json(405, { error: `${ROUTE} takes POST` })
    running ??= once().finally(() => {
      running = null
    })
    try {
      json(200, await running)
    } catch (error) {
      log(`restart failed: ${message(error)}`)
      json(error.status ?? 500, { error: message(error) })
    }
  }
}

/** The command line: --listen host:port, --token-file, --unit, --health, and --store-unit, --store host:port for the store outage. */
export function optionsOf(argv, read = path => readFileSync(path, 'utf8')) {
  const values = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (
      ![
        '--listen',
        '--token-file',
        '--unit',
        '--health',
        '--store-unit',
        '--store'
      ].includes(argv[i])
    )
      throw new Error(`unknown option ${argv[i]}`)
    if (argv[i + 1] == null) throw new Error(`${argv[i]} needs a value`)
    values[argv[i]] = argv[i + 1]
  }
  for (const flag of ['--listen', '--token-file', '--health'])
    if (values[flag] == null) throw new Error(`${flag} is required`)
  const [host, port] = values['--listen'].split(':')
  if (host === '' || !(Number(port) > 0))
    throw new Error(`--listen ${values['--listen']} is not host:port`)
  const options = {
    host,
    port: Number(port),
    token: read(values['--token-file']).trim(),
    unit: values['--unit'] ?? 'teamstation',
    health: values['--health']
  }
  if (values['--store-unit'] != null) options.storeUnit = values['--store-unit']
  if (values['--store'] != null) {
    const [storeHost, storePort] = values['--store'].split(':')
    if (storeHost === '' || !(Number(storePort) > 0))
      throw new Error(`--store ${values['--store']} is not host:port`)
    options.store = { host: storeHost, port: Number(storePort) }
  }
  return options
}

/** Starts the server; resolves with it once it listens. */
export async function start({ host, port, ...options }) {
  const handle = restarter(options)
  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      // Headers already sent: the answer can only end.
      if (res.headersSent) return res.end()
      res.writeHead(500, {
        'content-type': 'application/json',
        'cache-control': 'no-store'
      })
      res.end(JSON.stringify({ error: message(error) }))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  return server
}

/* c8 ignore start: the droplet's entry point */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = optionsOf(process.argv.slice(2))
  const log = line => console.log(`${new Date().toISOString()} ${line}`)
  start({ ...options, log }).then(
    () =>
      log(
        `restarter on http://${options.host}:${options.port}${ROUTE}, for ${options.unit}`
      ),
    error => {
      console.error(message(error))
      process.exit(1)
    }
  )
}
/* c8 ignore stop */
