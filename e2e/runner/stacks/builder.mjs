// The stack's builder: other web builds and API builds of TeamStation, made
// and served on the stack itself, behind the fault token.
//
// A stack brought up with `stack-builds` (pool.mjs BROUGHT_UP) serves its web
// build through the symlink <root>/web, and runs its API from the ref's own
// checkout. This server, root's, makes a named build of another commit (a
// pinned baseline, the branch's merge base with develop, or the stack's own
// commit built with test opt-ins) and switches the stack to it and back,
// while the database, the origin and every browser's storage stay:
//
//   POST /__e2e/builds { name, ref?, mergeBaseWith?, webEnv?, api? }
//     202 { name, job }    the build is queued; one runs at a time
//   GET  /__e2e/builds/<name>
//     200 { state: 'building' | 'ready' | 'failed', sha, log }   the log's last 40 lines
//   POST /__e2e/serve { web?: <name> | 'current', api?: <name> | 'current', config? }
//     200 { web, api, ms }  served, the API healthy again when it moved
//     502 { error, log }    the switched API was not healthy: the API log's last lines
//
// and 400 for a name, ref, webEnv or config key outside what it takes, 401
// without the fault token, 404 for a build it has none of, 409 for one not
// ready. `{ web: 'current', api: 'current' }` restores the stack's own.
//
// A build keeps its own blobless clone of the public repository, adds a git
// worktree at the commit (`ref`, default the stack's; or the merge base of
// the stack's commit with origin/<mergeBaseWith>), installs that commit's own
// Rust toolchain, runs `npm ci` and `npm run build.web` with the stack's
// media origins and Sentry DSN and the caller's webEnv, `npm run build` too
// when `api`, and gives the build to the API's user, as the deploy does for
// the ref's checkout. Each build of a name, commit, env and api is a
// directory of its own under <root>/builds/<name>/, so one asked again is
// reused, and nothing is ever deleted. Serving an API writes a runtime
// drop-in for its unit (dropInOf) and restarts it; the build gets the stack's
// serverConfig.json without the keys its own schema does not name, and
// `config` (CONFIG_ALLOWED) over it. `api: 'current'` with `config` runs the
// stack's own code from <root>/current-api, its entries linked to the ref's
// checkout but for a serverConfig.json of its own, so the stack's file is
// never written.
//
// On the machine (pool.mjs's deploy writes it to BUILDER.file, beside the
// restarter, whose token check and health wait it shares):
//
//   node builder.mjs --listen 127.0.0.1:9600 --token-file <file> --root /srv/e2e \
//     --app /srv/e2e/app --repository <url> --sha <stack commit> [--dsn <dsn>] [--dry-systemd]
//
// --dry-systemd records the systemctl, chown and chmod calls in
// <root>/dry-systemd.log instead of making them, for a run off a stack.
import { spawn } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { authorized, RESTART_TIMEOUT_MS, waitHealthy } from './restarter.mjs'

export const BUILDER_PORT = 9600
export const BUILDS_ROUTE = '/__e2e/builds'
export const SERVE_ROUTE = '/__e2e/serve'
/** The webEnv names a build takes: the web build's test opt-ins (TeamStation's src/buildTestOptIns.mjs). */
export const BUILD_ENV_ALLOWED = [
  'TS_DECLARED_AGE_STANDIN',
  'TS_DECLARED_AGE_LOWER',
  'TS_DECLARED_AGE_UPPER',
  'TS_CHAT_BENCH'
]
/** The serverConfig.json keys a serve may set over the stack's; another only when a spec needs it, with a test. */
export const CONFIG_ALLOWED = ['chatHistoryRecoveryEnabled']
/** How many of a build's log lines GET answers. */
export const LOG_LINES = 40
/** The builds yield to the stack's own services. */
export const NICE = ['nice', '-n', '10']
/** The API unit's own entry, relative, so it resolves in the drop-in's WorkingDirectory. */
export const API_ENTRY = 'lib/server/index.js'
/** The commit's own Rust toolchain, as the deploy installs the ref's. */
export const TOOLCHAIN =
  'if [ -d crates/chat-crypto ]; then cd crates/chat-crypto && rustup toolchain install --no-self-update; fi'
/** What --dry-systemd records instead of running. */
export const DRY_COMMANDS = ['systemctl', 'chown', 'chmod']
/** The API's runtime drop-in's file name. */
export const DROP_IN = 'e2e-build.conf'
/** The API's and the builds' user. */
export const OWNER = 'teamstation:teamstation'

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/
// An Error's message, never a thrown value's own text: anything else is an unexpected failure.
const message = error =>
  error instanceof Error ? error.message : 'unexpected failure'
const fail = (status, text) => Object.assign(new Error(text), { status })

/**
 * The API unit's runtime drop-in serving the API from `dir`: exactly four
 * lines. The unit is Type=simple with its own ExecStart, and systemd refuses
 * a second one, so the empty ExecStart= resets the list first.
 */
export const dropInOf = dir =>
  `[Service]\nWorkingDirectory=${dir}\nExecStart=\nExecStart=/opt/node/bin/node ${API_ENTRY}\n`

/**
 * A build's commands, in order, each `{ argv, cwd, env? }`: the commit's own
 * toolchain, `npm ci`, `npm run build.web` (with the stack's media origins
 * and DSN, and webEnv, on its line alone), `npm run build` when `api`, all
 * under nice; then the build given to the API's user and group, as the
 * deploy does for the ref's checkout.
 */
export function buildSteps({
  dir,
  webEnv = {},
  api = false,
  mediaOrigins = '',
  dsn = ''
}) {
  return [
    { argv: [...NICE, 'bash', '-c', TOOLCHAIN], cwd: dir },
    {
      argv: [
        ...NICE,
        'npm',
        'ci',
        '--no-audit',
        '--fund=false',
        '--loglevel=error'
      ],
      cwd: dir
    },
    {
      argv: [...NICE, 'npm', 'run', 'build.web'],
      cwd: dir,
      env: { TS_MEDIA_ORIGINS: mediaOrigins, TS_SENTRY_DSN: dsn, ...webEnv }
    },
    ...(api ? [{ argv: [...NICE, 'npm', 'run', 'build'], cwd: dir }] : []),
    { argv: ['chown', '-R', OWNER, dir], cwd: dir },
    { argv: ['chmod', '-R', 'g+rX,o-rwx', dir], cwd: dir }
  ]
}

/** The keys a commit's serverConfigSchema.ts names, printed as JSON, run in its checkout. */
export const SCHEMA_PROGRAM =
  'try{require("sucrase/register")}catch{};process.stdout.write(JSON.stringify(Object.keys(require("./src/server/serverConfigSchema").asServerConfig.shape)))'

/** A command, its output collected: `{ code, stdout, stderr }`, never a throw. */
export function runCommand(argv, { cwd, env } = {}) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout.on('data', chunk => (stdout += chunk))
    child.stderr.on('data', chunk => (stderr += chunk))
    child.on('error', error =>
      resolve({ code: 127, stdout, stderr: `${stderr}${message(error)}\n` })
    )
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

/** A request's JSON body; a body that is not a JSON object is a 400. */
async function bodyOf(req) {
  let text = ''
  for await (const chunk of req) text += chunk.toString()
  if (text === '') return {}
  try {
    const body = JSON.parse(text)
    if (body != null && typeof body === 'object' && !Array.isArray(body))
      return body
  } catch {
    // answered below
  }
  throw fail(400, 'the body is not a JSON object')
}

/** A build request's fields, or a 400 naming the first it does not take. */
export function buildRequestOf(body) {
  const { name, ref, mergeBaseWith, webEnv = {}, api = false } = body
  if (typeof name !== 'string' || !NAME.test(name) || name === 'current')
    throw fail(
      400,
      `a build's name is lower-case letters, digits and dashes, and not current: ${JSON.stringify(name)}`
    )
  for (const [field, value] of [
    ['ref', ref],
    ['mergeBaseWith', mergeBaseWith]
  ]) {
    if (
      value != null &&
      (typeof value !== 'string' || !REF.test(value) || value.includes('..'))
    )
      throw fail(
        400,
        `${field} is not a branch, tag or commit: ${JSON.stringify(value)}`
      )
  }
  if (ref != null && mergeBaseWith != null)
    throw fail(400, 'a build takes ref or mergeBaseWith, not both')
  if (webEnv == null || typeof webEnv !== 'object' || Array.isArray(webEnv))
    throw fail(400, 'webEnv is an object of names to text')
  for (const [key, value] of Object.entries(webEnv)) {
    if (!BUILD_ENV_ALLOWED.includes(key))
      throw fail(
        400,
        `webEnv takes ${BUILD_ENV_ALLOWED.join(', ')}, not ${key}`
      )
    if (typeof value !== 'string') throw fail(400, `webEnv.${key} is not text`)
  }
  if (typeof api !== 'boolean') throw fail(400, 'api is true or false')
  return { name, ref, mergeBaseWith, webEnv, api }
}

/** A serve request's fields, or a 400. */
export function serveRequestOf(body) {
  const { web, api, config } = body
  for (const [field, value] of [
    ['web', web],
    ['api', api]
  ]) {
    if (
      value != null &&
      (typeof value !== 'string' || !(value === 'current' || NAME.test(value)))
    )
      throw fail(
        400,
        `${field} is a build's name or current: ${JSON.stringify(value)}`
      )
  }
  if (web == null && api == null)
    throw fail(400, 'a serve names web, api or both')
  if (config != null) {
    if (typeof config !== 'object' || Array.isArray(config))
      throw fail(400, 'config is an object')
    if (api == null) throw fail(400, 'config goes with api')
    const outside = Object.keys(config).filter(
      key => !CONFIG_ALLOWED.includes(key)
    )
    if (outside.length > 0)
      throw fail(
        400,
        `config takes ${CONFIG_ALLOWED.join(', ')}, not ${outside.join(', ')}`
      )
  }
  return { web, api, config }
}

/** The stack's serverConfig.json with the keys `keys` does not name left out, and `config` over it. */
export function configFor(stackConfig, keys, config = {}) {
  const kept =
    keys == null
      ? { ...stackConfig }
      : Object.fromEntries(
          Object.entries(stackConfig).filter(([key]) => keys.includes(key))
        )
  return { ...kept, ...config }
}

/** A text's last `count` lines. */
const lastLines = (text, count = LOG_LINES) =>
  String(text)
    .split('\n')
    .filter(line => line !== '')
    .slice(-count)

/**
 * The routes' handler. `run(argv, { cwd, env })` runs a command (runCommand,
 * or a fake in tests); `healthy()` waits for the API after a switch.
 */
export function builder({
  token,
  root,
  app,
  repository,
  sha,
  dsn = '',
  unit = 'teamstation',
  health,
  apiLog = '/srv/e2e/log/api.log',
  dropInDir = '/run/systemd/system/teamstation.service.d',
  dry = false,
  run = runCommand,
  healthy = () => waitHealthy(health, { timeoutMs: RESTART_TIMEOUT_MS }),
  now = Date.now,
  log = () => {}
}) {
  if (typeof token !== 'string' || token.length < 32)
    throw new Error('the stack token is too short')
  const builds = join(root, 'builds')
  const clone = join(root, 'builder', 'repository')
  const webLink = join(root, 'web')
  const currentApi = join(root, 'current-api')
  const dryLog = join(root, 'dry-systemd.log')
  // What a command answers; under --dry-systemd, systemctl, chown and chmod are written down, not made.
  const exec = (argv, options = {}) => {
    if (dry && DRY_COMMANDS.includes(argv[0])) {
      appendFileSync(dryLog, `${argv.join(' ')}\n`)
      return Promise.resolve({ code: 0, stdout: '', stderr: '' })
    }
    return run(argv, options)
  }
  /** Every build by name: its latest `{ state, sha, key, dir, api, lines }`. */
  const known = new Map()
  let jobs = 0
  let queue = Promise.resolve()
  let serving = Promise.resolve()

  const recordFile = name => join(builds, name, 'build.json')
  const save = (name, build) => {
    const { lines, ...kept } = build
    writeFileSync(recordFile(name), `${JSON.stringify(kept, null, 2)}\n`)
  }
  // A build this process has not seen: the record an earlier builder left, a build cut off by its restart failed.
  const buildOf = name => {
    if (known.has(name)) return known.get(name)
    if (!existsSync(recordFile(name))) return undefined
    const saved = JSON.parse(readFileSync(recordFile(name), 'utf8'))
    const build = {
      ...saved,
      state: saved.state === 'ready' ? 'ready' : 'failed',
      lines: []
    }
    known.set(name, build)
    return build
  }

  const mediaOrigins = async () => {
    if (!existsSync(join(app, 'src', 'deploy', 'mediaOrigins.mjs'))) return ''
    const got = await exec(
      ['node', 'src/deploy/mediaOrigins.mjs', 'serverConfig.json'],
      { cwd: app }
    )
    if (got.code !== 0)
      throw new Error(
        `the stack's media origins could not be read: ${got.stderr.trim()}`
      )
    return got.stdout.trim()
  }

  const job = async (request, build, id) => {
    const say = line => {
      build.lines.push(line)
      if (build.lines.length > 10 * LOG_LINES)
        build.lines.splice(0, build.lines.length - 10 * LOG_LINES)
      // The log on disk is a copy: a disk that refuses it (full, unwritable) leaves the build's lines and its job as they were.
      try {
        appendFileSync(join(builds, request.name, 'build.log'), `${line}\n`)
      } catch {}
    }
    const must = async (argv, options = {}) => {
      say(`$ ${argv.join(' ')}`)
      const got = await exec(argv, options)
      for (const line of lastLines(
        `${got.stdout}\n${got.stderr}`,
        10 * LOG_LINES
      ))
        say(line)
      if (got.code !== 0)
        throw new Error(`${argv.join(' ')} exited ${got.code}`)
      return got.stdout
    }
    try {
      if (!existsSync(join(clone, '.git'))) {
        mkdirSync(join(root, 'builder'), { recursive: true })
        await must([
          'git',
          'clone',
          '-q',
          '--filter=blob:none',
          '--no-checkout',
          repository,
          clone
        ])
      }
      await must([
        'git',
        '-C',
        clone,
        'fetch',
        '-q',
        '--filter=blob:none',
        'origin'
      ])
      await must([
        'git',
        '-C',
        clone,
        'fetch',
        '-q',
        '--filter=blob:none',
        'origin',
        request.ref ?? sha
      ])
      const commit =
        request.mergeBaseWith == null
          ? (
              await must([
                'git',
                '-C',
                clone,
                'rev-parse',
                'FETCH_HEAD^{commit}'
              ])
            ).trim()
          : (
              await must([
                'git',
                '-C',
                clone,
                'merge-base',
                `origin/${request.mergeBaseWith}`,
                sha
              ])
            ).trim()
      // The env's entries sorted (appVariants.mjs runKeyOf): the same env in another key order is the same build.
      const key = JSON.stringify([
        commit,
        Object.entries(request.webEnv).sort(([a], [b]) => a.localeCompare(b)),
        request.api,
        dsn
      ])
      // The same name, commit, env and api built already: that build again.
      const done = readdirSync(join(builds, request.name), {
        withFileTypes: true
      })
        .filter(entry => entry.isDirectory())
        .map(entry => join(builds, request.name, entry.name, 'build-key.json'))
        .find(file => existsSync(file) && readFileSync(file, 'utf8') === key)
      if (done != null) {
        Object.assign(build, {
          state: 'ready',
          sha: commit,
          key,
          dir: join(done, '..')
        })
        say(`reused ${build.dir}, built at ${commit} with the same env`)
        save(request.name, build)
        return
      }
      const dir = join(builds, request.name, id)
      build.dir = dir
      build.sha = commit
      await must([
        'git',
        '-C',
        clone,
        'worktree',
        'add',
        '-q',
        '--detach',
        dir,
        commit
      ])
      for (const step of buildSteps({
        dir,
        webEnv: request.webEnv,
        api: request.api,
        mediaOrigins: await mediaOrigins(),
        dsn
      }))
        await must(step.argv, { cwd: step.cwd, env: step.env })
      writeFileSync(join(dir, 'build-key.json'), key)
      Object.assign(build, { state: 'ready', key })
      say(`${request.name} is ready at ${commit}`)
    } catch (error) {
      build.state = 'failed'
      say(`failed: ${message(error)}`)
    }
    try {
      save(request.name, build)
    } catch (error) {
      // A build whose record cannot be written is failed: a later builder would never find it ready.
      build.state = 'failed'
      say(`failed: its record could not be saved: ${message(error)}`)
    }
    log(`build ${request.name} ${build.state}`)
  }

  const startBuild = request => {
    mkdirSync(join(builds, request.name), { recursive: true })
    jobs += 1
    const id = `${jobs}-${now()}`
    const build = {
      state: 'building',
      sha: null,
      api: request.api,
      job: id,
      lines: [`queued as job ${id}`]
    }
    known.set(request.name, build)
    save(request.name, build)
    // Each job after the one before, whatever it threw: a job that fails never stops the builds queued behind it.
    queue = queue
      .then(() => job(request, build, id))
      .catch(error => {
        if (build.state === 'building') build.state = 'failed'
        try {
          log(`build ${request.name} ${build.state}: ${message(error)}`)
        } catch {}
      })
    return { name: request.name, job: id }
  }

  const link = (target, at) => {
    // A new link renamed over the old: the site is never without one.
    const next = `${at}.next-${process.pid}-${now()}`
    symlinkSync(target, next)
    renameSync(next, at)
  }

  const ready = name => {
    const build = buildOf(name)
    if (build == null) throw fail(404, `no build ${name}`)
    if (build.state !== 'ready')
      throw fail(409, `build ${name} is ${build.state}`)
    return build
  }

  const restartApi = async () => {
    for (const argv of [
      ['systemctl', 'daemon-reload'],
      ['systemctl', 'restart', unit]
    ]) {
      const got = await exec(argv)
      if (got.code !== 0)
        throw fail(500, `${argv.join(' ')} failed: ${got.stderr.trim()}`)
    }
    try {
      await healthy()
    } catch (error) {
      const tail = existsSync(apiLog)
        ? lastLines(readFileSync(apiLog, 'utf8'))
        : []
      throw Object.assign(fail(502, message(error)), { log: tail })
    }
  }

  const writeConfig = async (dir, config) => {
    const file = join(dir, 'serverConfig.json')
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
    chmodSync(file, 0o640)
    await exec(['chown', OWNER, file])
  }

  const stackConfig = () =>
    JSON.parse(readFileSync(join(app, 'serverConfig.json'), 'utf8'))

  // The drop-in `text` (none: the app's own API), written or removed.
  const putDropIn = (dropIn, text) => {
    if (text == null) return rmSync(dropIn, { force: true })
    mkdirSync(dropInDir, { recursive: true })
    writeFileSync(dropIn, text)
  }

  // Restarts the API on the drop-in `text`. When the restart or its health fails, the drop-in that was there goes back and
  // the API is restarted on it, so systemd never keeps running the build that failed; the error then says what the API runs.
  const switchApi = async (dropIn, text) => {
    const before = existsSync(dropIn) ? readFileSync(dropIn, 'utf8') : undefined
    putDropIn(dropIn, text)
    try {
      await restartApi()
    } catch (error) {
      putDropIn(dropIn, before)
      const back =
        before == null ? "the app's own API" : 'the API it served before'
      try {
        await restartApi()
        error.message = `${error.message}; the stack went back to ${back}`
      } catch (again) {
        error.message = `${error.message}; going back to ${back} failed too: ${message(again)}`
      }
      throw error
    }
  }

  const serveApi = async (api, config) => {
    const dropIn = join(dropInDir, DROP_IN)
    if (api === 'current' && config == null)
      return await switchApi(dropIn, undefined)
    let dir = currentApi
    if (api === 'current') {
      mkdirSync(currentApi, { recursive: true, mode: 0o750 })
      await exec(['chown', OWNER, currentApi])
      for (const entry of readdirSync(app).filter(
        entry => entry !== 'serverConfig.json'
      ))
        link(join(app, entry), join(currentApi, entry))
      await writeConfig(currentApi, configFor(stackConfig(), undefined, config))
    } else {
      const build = ready(api)
      if (build.api !== true)
        throw fail(400, `build ${api} was made without its API`)
      dir = build.dir
      const keys = await exec(['node', '-e', SCHEMA_PROGRAM], { cwd: dir })
      if (keys.code !== 0)
        throw fail(
          500,
          `the schema of ${api} could not be read: ${keys.stderr.trim()}`
        )
      await writeConfig(
        dir,
        configFor(stackConfig(), JSON.parse(keys.stdout), config)
      )
    }
    await switchApi(dropIn, dropInOf(dir))
  }

  const serve = async ({ web, api, config }) => {
    const started = now()
    // Every name, and that an API build has its API, is checked before anything moves.
    if (web != null && web !== 'current') ready(web)
    if (api != null && api !== 'current' && ready(api).api !== true)
      throw fail(400, `build ${api} was made without its API`)
    const servedWeb = existsSync(webLink) ? readlinkSync(webLink) : undefined
    if (web != null)
      link(
        web === 'current' ? join(app, 'dist') : join(buildOf(web).dir, 'dist'),
        webLink
      )
    if (api != null) {
      try {
        await serveApi(api, config)
      } catch (error) {
        // The API did not switch (its schema), or switched back after its restart or health failed (switchApi): the site goes back to what it served, never a web build against the API it no longer has.
        if (web != null && servedWeb != null) link(servedWeb, webLink)
        throw error
      }
    }
    log(`serving web ${web ?? '(unchanged)'}, api ${api ?? '(unchanged)'}`)
    return { web: web ?? null, api: api ?? null, ms: now() - started }
  }

  return async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'cache-control': 'no-store'
      })
      res.end(JSON.stringify(body))
    }
    const path = new URL(req.url ?? '/', 'http://builder').pathname
    try {
      if (path === '/health' && req.method === 'GET') {
        req.resume()
        return json(200, { ok: true })
      }
      const isBuild =
        path === BUILDS_ROUTE || path.startsWith(`${BUILDS_ROUTE}/`)
      if (!isBuild && path !== SERVE_ROUTE) {
        req.resume()
        return json(404, { error: `no route ${req.method} ${path}` })
      }
      if (!authorized(req, token)) {
        req.resume()
        return json(401, { error: 'the stack token is needed' })
      }
      if (path === BUILDS_ROUTE && req.method === 'POST')
        return json(202, startBuild(buildRequestOf(await bodyOf(req))))
      if (path.startsWith(`${BUILDS_ROUTE}/`) && req.method === 'GET') {
        req.resume()
        const name = decodeURIComponent(path.slice(BUILDS_ROUTE.length + 1))
        const build = NAME.test(name) ? buildOf(name) : undefined
        if (build == null) return json(404, { error: `no build ${name}` })
        return json(200, {
          state: build.state,
          sha: build.sha,
          log: build.lines.slice(-LOG_LINES)
        })
      }
      if (path === SERVE_ROUTE && req.method === 'POST') {
        const request = serveRequestOf(await bodyOf(req))
        const change = serving.then(() => serve(request))
        serving = change.catch(() => undefined)
        return json(200, await change)
      }
      req.resume()
      return json(405, { error: `${path} does not take ${req.method}` })
    } catch (error) {
      log(`${req.method} ${path} failed: ${message(error)}`)
      return json(error.status ?? 500, {
        error: message(error),
        ...(error.log == null ? {} : { log: error.log })
      })
    }
  }
}

/** The command line: --listen host:port, --token-file, --root, --app, --repository, --sha, --dsn, --unit, --health, --api-log, --dropin-dir, --dry-systemd. */
export function optionsOf(argv, read = path => readFileSync(path, 'utf8')) {
  const flags = [
    '--listen',
    '--token-file',
    '--root',
    '--app',
    '--repository',
    '--sha',
    '--dsn',
    '--unit',
    '--health',
    '--api-log',
    '--dropin-dir'
  ]
  const values = {}
  let dry = false
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-systemd') {
      dry = true
      continue
    }
    if (!flags.includes(argv[i])) throw new Error(`unknown option ${argv[i]}`)
    if (argv[i + 1] == null) throw new Error(`${argv[i]} needs a value`)
    values[argv[i]] = argv[i + 1]
    i += 1
  }
  for (const flag of ['--listen', '--token-file', '--repository', '--sha'])
    if (values[flag] == null) throw new Error(`${flag} is required`)
  const [host, port] = values['--listen'].split(':')
  if (host === '' || !(Number(port) > 0))
    throw new Error(`--listen ${values['--listen']} is not host:port`)
  if (!/^[0-9a-f]{40}$/.test(values['--sha']))
    throw new Error(`--sha ${values['--sha']} is not a full commit`)
  return {
    host,
    port: Number(port),
    token: read(values['--token-file']).trim(),
    root: values['--root'] ?? '/srv/e2e',
    app: values['--app'] ?? '/srv/e2e/app',
    repository: values['--repository'],
    sha: values['--sha'],
    dsn: values['--dsn'] ?? '',
    unit: values['--unit'] ?? 'teamstation',
    health: values['--health'] ?? 'http://127.0.0.1:9100/api/v1/health',
    ...(values['--api-log'] == null ? {} : { apiLog: values['--api-log'] }),
    ...(values['--dropin-dir'] == null
      ? {}
      : { dropInDir: values['--dropin-dir'] }),
    dry
  }
}

/** Starts the server; resolves with it once it listens. */
export async function start({ host, port, ...options }) {
  const handle = builder(options)
  const server = createServer((req, res) => {
    handle(req, res)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  return server
}

/* c8 ignore start: the machine's entry point */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = optionsOf(process.argv.slice(2))
  const log = line => console.log(`${new Date().toISOString()} ${line}`)
  start({ ...options, log }).then(
    () =>
      log(
        `builder on http://${options.host}:${options.port}${BUILDS_ROUTE}, for ${options.sha}${options.dry ? ', dry' : ''}`
      ),
    error => {
      console.error(message(error))
      process.exit(1)
    }
  )
}
/* c8 ignore stop */
