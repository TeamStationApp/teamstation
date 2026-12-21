import assert from 'node:assert/strict'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  API_ENTRY,
  BUILD_ENV_ALLOWED,
  buildRequestOf,
  BUILDS_ROUTE,
  buildSteps,
  CONFIG_ALLOWED,
  configFor,
  DROP_IN,
  dropInOf,
  LOG_LINES,
  NICE,
  optionsOf,
  runCommand,
  SCHEMA_PROGRAM,
  SERVE_ROUTE,
  serveRequestOf,
  start,
  TOOLCHAIN
} from './builder.mjs'

const TOKEN = 'b'.repeat(40)
const STACK_SHA = 'a'.repeat(40)
const PINNED = 'c'.repeat(40)
const MERGE_BASE = 'd'.repeat(40)
const REPOSITORY = 'https://example.test/teamstation.git'
const DSN = 'https://develop@pool-01.teamstation.app/102'
const STACK_CONFIG = {
  listenPort: 9100,
  databaseUrl: 'postgres://r@127.0.0.1/teamstation',
  chatHistoryRecoveryEnabled: true,
  jev: { baseUrl: 'http://127.0.0.1:9300' }
}

describe("a build's commands", () => {
  it('installs the toolchain before npm ci, builds under nice with webEnv on the build.web line alone, then gives the build to the API user', () => {
    const steps = buildSteps({
      dir: '/b/x',
      webEnv: { TS_CHAT_BENCH: '1' },
      api: true,
      mediaOrigins: 'https://m.example',
      dsn: DSN
    })
    assert.deepEqual(
      steps.map(step => step.argv),
      [
        [...NICE, 'bash', '-c', TOOLCHAIN],
        [
          ...NICE,
          'npm',
          'ci',
          '--no-audit',
          '--fund=false',
          '--loglevel=error'
        ],
        [...NICE, 'npm', 'run', 'build.web'],
        [...NICE, 'npm', 'run', 'build'],
        ['chown', '-R', 'teamstation:teamstation', '/b/x'],
        ['chmod', '-R', 'g+rX,o-rwx', '/b/x']
      ]
    )
    assert.deepEqual(NICE, ['nice', '-n', '10'])
    assert.equal(
      TOOLCHAIN,
      'if [ -d crates/chat-crypto ]; then cd crates/chat-crypto && rustup toolchain install --no-self-update; fi'
    )
    assert.ok(steps.every(step => step.cwd === '/b/x'))
    assert.deepEqual(
      steps.map(step => step.env),
      [
        undefined,
        undefined,
        {
          TS_MEDIA_ORIGINS: 'https://m.example',
          TS_SENTRY_DSN: DSN,
          TS_CHAT_BENCH: '1'
        },
        undefined,
        undefined,
        undefined
      ]
    )
  })

  it("takes the stack's DSN when its build.web had one, and an empty one when it had none; no API build without api", () => {
    const plain = buildSteps({ dir: '/b/y' })
    assert.equal(plain.length, 5)
    assert.equal(
      plain.some(step => step.argv.includes('build')),
      false
    )
    assert.deepEqual(plain[2].env, { TS_MEDIA_ORIGINS: '', TS_SENTRY_DSN: '' })
    assert.equal(
      buildSteps({ dir: '/b/y', dsn: DSN })[2].env.TS_SENTRY_DSN,
      DSN
    )
  })

  it('serves the API from a directory with a drop-in of exactly four lines, the empty ExecStart before the new one', () => {
    assert.equal(
      dropInOf('/srv/e2e/builds/baseline/1-5'),
      '[Service]\nWorkingDirectory=/srv/e2e/builds/baseline/1-5\nExecStart=\nExecStart=/opt/node/bin/node lib/server/index.js\n'
    )
    assert.equal(API_ENTRY, 'lib/server/index.js')
    const lines = dropInOf('/srv/e2e/current-api').trimEnd().split('\n')
    assert.equal(lines.length, 4)
    assert.ok(
      lines.indexOf('ExecStart=') <
        lines.indexOf('ExecStart=/opt/node/bin/node lib/server/index.js')
    )
  })
})

describe("a builder's requests", () => {
  it('takes a name, a ref or a merge base, webEnv names from its list, and api', () => {
    assert.deepEqual(BUILD_ENV_ALLOWED, [
      'TS_DECLARED_AGE_STANDIN',
      'TS_DECLARED_AGE_LOWER',
      'TS_DECLARED_AGE_UPPER',
      'TS_CHAT_BENCH'
    ])
    assert.deepEqual(
      buildRequestOf({
        name: 'age-18-18',
        webEnv: { TS_DECLARED_AGE_STANDIN: '1' }
      }),
      {
        name: 'age-18-18',
        ref: undefined,
        mergeBaseWith: undefined,
        webEnv: { TS_DECLARED_AGE_STANDIN: '1' },
        api: false
      }
    )
    assert.deepEqual(
      buildRequestOf({ name: 'baseline', ref: PINNED, api: true }).ref,
      PINNED
    )
    assert.equal(
      buildRequestOf({ name: 'base', mergeBaseWith: 'develop' }).mergeBaseWith,
      'develop'
    )
    const refused = [
      [{}, /a build's name/],
      [{ name: 'current' }, /a build's name/],
      [{ name: 'Up' }, /a build's name/],
      [{ name: 'x', ref: '../etc' }, /ref is not/],
      [{ name: 'x', ref: 'a..b' }, /ref is not/],
      [{ name: 'x', mergeBaseWith: 7 }, /mergeBaseWith is not/],
      [{ name: 'x', ref: 'develop', mergeBaseWith: 'develop' }, /not both/],
      [{ name: 'x', webEnv: [] }, /webEnv is an object/],
      [{ name: 'x', webEnv: null }, /webEnv is an object/],
      [
        { name: 'x', webEnv: { NODE_OPTIONS: '--x' } },
        /webEnv takes TS_DECLARED_AGE_STANDIN, .*, not NODE_OPTIONS/
      ],
      [
        { name: 'x', webEnv: { TS_CHAT_BENCH: 1 } },
        /webEnv\.TS_CHAT_BENCH is not text/
      ],
      [{ name: 'x', api: 'yes' }, /api is true or false/]
    ]
    for (const [body, pattern] of refused) {
      const error = (() => {
        try {
          buildRequestOf(body)
        } catch (caught) {
          return caught
        }
      })()
      assert.equal(error?.status, 400, JSON.stringify(body))
      assert.match(error.message, pattern)
    }
  })

  it('serves a named build or current, and config keys from its list alone, with the API', () => {
    assert.deepEqual(CONFIG_ALLOWED, ['chatHistoryRecoveryEnabled'])
    assert.deepEqual(
      serveRequestOf({
        web: 'probe',
        api: 'current',
        config: { chatHistoryRecoveryEnabled: false }
      }),
      {
        web: 'probe',
        api: 'current',
        config: { chatHistoryRecoveryEnabled: false }
      }
    )
    for (const [body, pattern] of [
      [{}, /names web, api or both/],
      [{ web: 'Probe' }, /web is a build's name or current/],
      [{ api: 3 }, /api is a build's name or current/],
      [{ api: 'current', config: [] }, /config is an object/],
      [
        { web: 'current', config: { chatHistoryRecoveryEnabled: false } },
        /config goes with api/
      ],
      [
        { api: 'current', config: { sessionSecret: 'x' } },
        /config takes chatHistoryRecoveryEnabled, not sessionSecret/
      ]
    ]) {
      assert.throws(
        () => serveRequestOf(body),
        error => error.status === 400 && pattern.test(error.message)
      )
    }
  })

  it("gives a build the stack's config less the keys its schema does not name, and the serve's config over it", () => {
    assert.deepEqual(
      configFor(STACK_CONFIG, ['listenPort', 'chatHistoryRecoveryEnabled'], {
        chatHistoryRecoveryEnabled: false
      }),
      { listenPort: 9100, chatHistoryRecoveryEnabled: false }
    )
    assert.deepEqual(
      configFor(STACK_CONFIG, undefined, { chatHistoryRecoveryEnabled: false }),
      { ...STACK_CONFIG, chatHistoryRecoveryEnabled: false }
    )
    assert.deepEqual(configFor(STACK_CONFIG, undefined), STACK_CONFIG)
  })

  it('reads its command line', () => {
    const read = () => `${TOKEN}\n`
    const required = [
      '--listen',
      '127.0.0.1:9600',
      '--token-file',
      '/t',
      '--repository',
      REPOSITORY,
      '--sha',
      STACK_SHA
    ]
    assert.deepEqual(optionsOf(required, read), {
      host: '127.0.0.1',
      port: 9600,
      token: TOKEN,
      root: '/srv/e2e',
      app: '/srv/e2e/app',
      repository: REPOSITORY,
      sha: STACK_SHA,
      dsn: '',
      unit: 'teamstation',
      health: 'http://127.0.0.1:9100/api/v1/health',
      dry: false
    })
    const all = optionsOf(
      [
        ...required,
        '--root',
        '/r',
        '--app',
        '/a',
        '--dsn',
        DSN,
        '--unit',
        'api',
        '--health',
        'http://h/',
        '--api-log',
        '/l',
        '--dropin-dir',
        '/d',
        '--dry-systemd'
      ],
      read
    )
    assert.deepEqual(
      [
        all.root,
        all.app,
        all.dsn,
        all.unit,
        all.health,
        all.apiLog,
        all.dropInDir,
        all.dry
      ],
      ['/r', '/a', DSN, 'api', 'http://h/', '/l', '/d', true]
    )
    assert.throws(
      () => optionsOf(['--port', '1'], read),
      /unknown option --port/
    )
    assert.throws(() => optionsOf(['--listen'], read), /--listen needs a value/)
    assert.throws(
      () => optionsOf(required.slice(2), read),
      /--listen is required/
    )
    assert.throws(
      () => optionsOf(['--listen', ':9600', ...required.slice(2)], read),
      /is not host:port/
    )
    assert.throws(
      () => optionsOf([...required.slice(0, 7), 'develop'], read),
      /--sha develop is not a full commit/
    )
  })
})

describe('the builder', () => {
  let dir
  let root
  let app
  let servers
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-builder-'))
    root = join(dir, 'root')
    app = join(dir, 'app')
    mkdirSync(join(app, 'dist'), { recursive: true })
    mkdirSync(join(app, 'lib'), { recursive: true })
    mkdirSync(root, { recursive: true })
    writeFileSync(
      join(app, 'serverConfig.json'),
      `${JSON.stringify(STACK_CONFIG, null, 2)}\n`
    )
    writeFileSync(join(app, 'package.json'), '{}\n')
    servers = []
  })
  afterEach(async () => {
    for (const server of servers)
      await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  })

  /** Every command, answered as git, npm and node would, recorded; `answer` may say otherwise for one. */
  const fakeRun = (answer = () => undefined) => {
    const calls = []
    let fetched
    const run = async (argv, options = {}) => {
      calls.push({ argv, cwd: options.cwd, env: options.env })
      if (argv.includes('fetch') && argv.length === 8) fetched = argv.at(-1)
      const given = await answer(argv, options)
      if (given != null) return { code: 0, stdout: '', stderr: '', ...given }
      if (argv.includes('worktree')) mkdirSync(argv.at(-2), { recursive: true })
      if (argv[1] === 'clone')
        mkdirSync(join(argv.at(-1), '.git'), { recursive: true })
      if (argv.includes('rev-parse'))
        return { code: 0, stdout: `${fetched}\n`, stderr: '' }
      if (argv.includes('merge-base'))
        return { code: 0, stdout: `${MERGE_BASE}\n`, stderr: '' }
      if (argv[1] === '-e' && argv[2] === SCHEMA_PROGRAM)
        return {
          code: 0,
          stdout: JSON.stringify([
            'listenPort',
            'databaseUrl',
            'chatHistoryRecoveryEnabled'
          ]),
          stderr: ''
        }
      if (argv[1] === 'src/deploy/mediaOrigins.mjs')
        return { code: 0, stdout: 'https://media.example.test\n', stderr: '' }
      return { code: 0, stdout: `ran ${argv.join(' ')}\n`, stderr: '' }
    }
    return { run, calls }
  }

  const builderAt = async (options = {}) => {
    const fake = options.fake ?? fakeRun()
    const said = []
    const healthCalls = []
    const server = await start({
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      root,
      app,
      repository: REPOSITORY,
      sha: STACK_SHA,
      dropInDir: join(dir, 'dropin'),
      apiLog: join(dir, 'api.log'),
      run: fake.run,
      healthy: async () => {
        healthCalls.push(Date.now())
        if (options.unhealthy)
          throw new Error(
            'the API was not healthy within 90 s of its restart (http://127.0.0.1:9100/api/v1/health: 502)'
          )
      },
      log: line => said.push(line),
      ...options.extra
    })
    servers.push(server)
    const base = `http://127.0.0.1:${server.address().port}`
    const call = async (method, path, body, token = TOKEN) => {
      const reply = await fetch(`${base}${path}`, {
        method,
        headers: {
          ...(token == null ? {} : { authorization: `Bearer ${token}` }),
          'content-type': 'application/json'
        },
        ...(body === undefined
          ? {}
          : { body: typeof body === 'string' ? body : JSON.stringify(body) })
      })
      return { status: reply.status, body: await reply.json() }
    }
    const settled = async name => {
      for (let i = 0; i < 500; i += 1) {
        const got = await call('GET', `${BUILDS_ROUTE}/${name}`)
        if (got.body.state !== 'building') return got
        await new Promise(resolve => setTimeout(resolve, 2))
      }
      throw new Error(`${name} never settled`)
    }
    return { ...fake, call, settled, said, healthCalls, base }
  }

  it('answers its health with no token, and every other route only with the fault token', async () => {
    const { call, base } = await builderAt()
    assert.deepEqual(await call('GET', '/health', undefined, null), {
      status: 200,
      body: { ok: true }
    })
    assert.equal((await call('GET', '/elsewhere')).status, 404)
    for (const [method, path] of [
      ['POST', BUILDS_ROUTE],
      ['GET', `${BUILDS_ROUTE}/probe`],
      ['POST', SERVE_ROUTE]
    ]) {
      assert.equal(
        (
          await call(
            method,
            path,
            method === 'POST' ? { name: 'probe' } : undefined,
            null
          )
        ).status,
        401
      )
      assert.equal(
        (
          await call(
            method,
            path,
            method === 'POST' ? { name: 'probe' } : undefined,
            'w'.repeat(40)
          )
        ).status,
        401
      )
    }
    assert.equal((await call('GET', SERVE_ROUTE)).status, 405)
    assert.deepEqual(await call('POST', BUILDS_ROUTE, 'not json'), {
      status: 400,
      body: { error: 'the body is not a JSON object' }
    })
    assert.equal((await call('POST', BUILDS_ROUTE, '[1]')).status, 400)
    assert.equal(
      (
        await call('POST', BUILDS_ROUTE, {
          name: 'probe',
          webEnv: { PATH: '/x' }
        })
      ).status,
      400
    )
    assert.equal((await call('GET', `${BUILDS_ROUTE}/Nope`)).status, 404)
    assert.equal((await call('GET', `${BUILDS_ROUTE}/none`)).status, 404)
    const reply = await fetch(`${base}${BUILDS_ROUTE}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    assert.equal(reply.status, 400)
    await assert.rejects(start({ token: 'short' }), /too short/)
  })

  it('builds a name at a ref in a worktree of its own clone, with the stack media origins and the webEnv, and reuses it for the same commit and env', async () => {
    writeFileSync(join(app, 'src-marker'), '')
    mkdirSync(join(app, 'src', 'deploy'), { recursive: true })
    writeFileSync(join(app, 'src', 'deploy', 'mediaOrigins.mjs'), '')
    const { call, settled, calls, said } = await builderAt({
      extra: { dsn: DSN }
    })
    const posted = await call('POST', BUILDS_ROUTE, {
      name: 'probe',
      ref: PINNED,
      webEnv: { TS_DECLARED_AGE_STANDIN: '1' }
    })
    assert.equal(posted.status, 202)
    assert.equal(posted.body.name, 'probe')
    assert.match(posted.body.job, /^1-\d+$/)
    const ready = await settled('probe')
    assert.equal(ready.status, 200)
    assert.equal(ready.body.state, 'ready')
    assert.equal(ready.body.sha, PINNED)
    assert.ok(ready.body.log.length <= LOG_LINES)
    assert.ok(ready.body.log.includes(`probe is ready at ${PINNED}`))
    const clone = join(root, 'builder', 'repository')
    const build = join(root, 'builds', 'probe', posted.body.job)
    assert.deepEqual(
      calls.map(row => row.argv),
      [
        [
          'git',
          'clone',
          '-q',
          '--filter=blob:none',
          '--no-checkout',
          REPOSITORY,
          clone
        ],
        ['git', '-C', clone, 'fetch', '-q', '--filter=blob:none', 'origin'],
        [
          'git',
          '-C',
          clone,
          'fetch',
          '-q',
          '--filter=blob:none',
          'origin',
          PINNED
        ],
        ['git', '-C', clone, 'rev-parse', 'FETCH_HEAD^{commit}'],
        [
          'git',
          '-C',
          clone,
          'worktree',
          'add',
          '-q',
          '--detach',
          build,
          PINNED
        ],
        ['node', 'src/deploy/mediaOrigins.mjs', 'serverConfig.json'],
        ...buildSteps({ dir: build }).map(step => step.argv)
      ]
    )
    assert.equal(calls[5].cwd, app)
    assert.deepEqual(calls.find(row => row.argv.includes('build.web')).env, {
      TS_MEDIA_ORIGINS: 'https://media.example.test',
      TS_SENTRY_DSN: DSN,
      TS_DECLARED_AGE_STANDIN: '1'
    })
    assert.ok(said.includes('build probe ready'))
    assert.match(
      readFileSync(join(root, 'builds', 'probe', 'build.log'), 'utf8'),
      /\$ nice -n 10 npm ci/
    )
    // Asked again with the same commit and env: the same build, nothing built.
    calls.length = 0
    writeFileSync(join(build, 'dist-marker'), '')
    const again = await call('POST', BUILDS_ROUTE, {
      name: 'probe',
      ref: PINNED,
      webEnv: { TS_DECLARED_AGE_STANDIN: '1' }
    })
    assert.equal((await settled('probe')).body.state, 'ready')
    assert.ok(
      (await call('GET', `${BUILDS_ROUTE}/probe`)).body.log.some(line =>
        line.startsWith(`reused ${build}`)
      )
    )
    assert.equal(
      calls.some(
        row => row.argv.includes('worktree') || row.argv.includes('clone')
      ),
      false
    )
    assert.notEqual(again.body.job, posted.body.job)
    // Another env is another build, beside it.
    calls.length = 0
    const other = await call('POST', BUILDS_ROUTE, {
      name: 'probe',
      ref: PINNED,
      webEnv: { TS_DECLARED_AGE_STANDIN: '0' }
    })
    await settled('probe')
    assert.ok(
      calls.some(
        row =>
          row.argv.includes('worktree') &&
          row.argv.includes(join(root, 'builds', 'probe', other.body.job))
      )
    )
    assert.ok(existsSync(join(build, 'dist-marker')))
  })

  it("builds the stack's own commit by default, and the merge base with a branch when asked", async () => {
    const { call, settled, calls } = await builderAt()
    await call('POST', BUILDS_ROUTE, {
      name: 'bench',
      webEnv: { TS_CHAT_BENCH: '1' }
    })
    assert.deepEqual(
      [(await settled('bench')).body.state, (await settled('bench')).body.sha],
      ['ready', STACK_SHA]
    )
    assert.ok(
      calls.some(row =>
        row.argv
          .join(' ')
          .endsWith(`fetch -q --filter=blob:none origin ${STACK_SHA}`)
      )
    )
    // No mediaOrigins.mjs in the app: no media origins.
    assert.equal(
      calls.find(row => row.argv.includes('build.web')).env.TS_MEDIA_ORIGINS,
      ''
    )
    calls.length = 0
    await call('POST', BUILDS_ROUTE, { name: 'base', mergeBaseWith: 'develop' })
    const base = await settled('base')
    assert.equal(base.body.sha, MERGE_BASE)
    assert.ok(
      calls.some(
        row =>
          row.argv.join(' ') ===
          `git -C ${join(root, 'builder', 'repository')} merge-base origin/develop ${STACK_SHA}`
      )
    )
    // The clone is made once.
    assert.equal(
      calls.some(row => row.argv.includes('clone')),
      false
    )
  })

  it('reuses a build whose env names the same values in another key order', async () => {
    const { call, settled, calls } = await builderAt()
    const posted = await call('POST', BUILDS_ROUTE, {
      name: 'ordered',
      webEnv: { TS_DECLARED_AGE_LOWER: '13', TS_CHAT_BENCH: '1' }
    })
    assert.equal((await settled('ordered')).body.state, 'ready')
    calls.length = 0
    await call('POST', BUILDS_ROUTE, {
      name: 'ordered',
      webEnv: { TS_CHAT_BENCH: '1', TS_DECLARED_AGE_LOWER: '13' }
    })
    assert.equal((await settled('ordered')).body.state, 'ready')
    assert.ok(
      (await call('GET', `${BUILDS_ROUTE}/ordered`)).body.log.some(line =>
        line.startsWith(
          `reused ${join(root, 'builds', 'ordered', posted.body.job)}`
        )
      )
    )
    assert.equal(
      calls.some(row => row.argv.includes('worktree')),
      false
    )
  })

  it('runs one build at a time: a second waits for the first', async () => {
    let release
    const held = new Promise(resolve => (release = resolve))
    const order = []
    const fake = fakeRun(async argv => {
      if (argv.includes('build.web')) {
        order.push(`web ${argv.length}`)
        if (order.length === 1) await held
      }
      return undefined
    })
    const { call, settled } = await builderAt({ fake })
    await call('POST', BUILDS_ROUTE, { name: 'one' })
    await call('POST', BUILDS_ROUTE, { name: 'two' })
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(order.length, 1)
    assert.equal(
      (await call('GET', `${BUILDS_ROUTE}/two`)).body.state,
      'building'
    )
    assert.match(
      (await call('GET', `${BUILDS_ROUTE}/two`)).body.log[0],
      /^queued as job 2-/
    )
    release()
    assert.equal((await settled('one')).body.state, 'ready')
    assert.equal((await settled('two')).body.state, 'ready')
    assert.equal(order.length, 2)
  })

  it("fails a build whose step fails, naming it in the log's last lines, and fails one whose media origins cannot be read", async () => {
    const fake = fakeRun(argv =>
      argv.includes('ci')
        ? { code: 1, stdout: 'npm ERR! the lock file is out of date\n' }
        : undefined
    )
    const { call, settled, said } = await builderAt({ fake })
    await call('POST', BUILDS_ROUTE, { name: 'broken' })
    const failed = await settled('broken')
    assert.equal(failed.body.state, 'failed')
    assert.ok(failed.body.log.includes('npm ERR! the lock file is out of date'))
    assert.match(
      failed.body.log.at(-1),
      /^failed: nice -n 10 npm ci .* exited 1$/
    )
    assert.ok(said.includes('build broken failed'))
    // A failed build is never served.
    assert.deepEqual(await call('POST', SERVE_ROUTE, { web: 'broken' }), {
      status: 409,
      body: { error: 'build broken is failed' }
    })
    mkdirSync(join(app, 'src', 'deploy'), { recursive: true })
    writeFileSync(join(app, 'src', 'deploy', 'mediaOrigins.mjs'), '')
    const origins = await builderAt({
      fake: fakeRun(argv =>
        argv[1] === 'src/deploy/mediaOrigins.mjs'
          ? { code: 1, stderr: 'no space\n' }
          : undefined
      )
    })
    await origins.call('POST', BUILDS_ROUTE, { name: 'origins' })
    assert.equal(
      (await origins.settled('origins')).body.log.at(-1),
      "failed: the stack's media origins could not be read: no space"
    )
  })

  it('keeps only the last lines of a long log', async () => {
    const fake = fakeRun(argv =>
      argv.includes('ci')
        ? {
            stdout: Array.from({ length: 1000 }, (_, i) => `line ${i}`).join(
              '\n'
            )
          }
        : undefined
    )
    const { call, settled } = await builderAt({ fake })
    await call('POST', BUILDS_ROUTE, { name: 'long' })
    const got = await settled('long')
    assert.equal(got.body.log.length, LOG_LINES)
  })

  it('serves a web build by moving the site link, and the stack’s own back', async () => {
    const { call, settled } = await builderAt()
    await call('POST', BUILDS_ROUTE, { name: 'probe' })
    const { body } = await settled('probe')
    assert.equal(body.state, 'ready')
    const served = await call('POST', SERVE_ROUTE, { web: 'probe' })
    assert.equal(served.status, 200)
    assert.deepEqual([served.body.web, served.body.api], ['probe', null])
    assert.match(
      readlinkSync(join(root, 'web')),
      /\/builds\/probe\/1-\d+\/dist$/
    )
    assert.equal(
      (await call('POST', SERVE_ROUTE, { web: 'current' })).status,
      200
    )
    assert.equal(readlinkSync(join(root, 'web')), join(app, 'dist'))
    assert.ok(lstatSync(join(root, 'web')).isSymbolicLink())
    assert.deepEqual(await call('POST', SERVE_ROUTE, { web: 'nothing' }), {
      status: 404,
      body: { error: 'no build nothing' }
    })
  })

  it("serves a build's API through a drop-in, with the stack's config less what its schema does not name, waits for health, and restores", async () => {
    const { call, settled, calls, healthCalls } = await builderAt()
    await call('POST', BUILDS_ROUTE, {
      name: 'baseline',
      ref: PINNED,
      api: true
    })
    const built = await settled('baseline')
    assert.equal(built.body.state, 'ready')
    const job = readdirJob('baseline')
    calls.length = 0
    const served = await call('POST', SERVE_ROUTE, {
      web: 'baseline',
      api: 'baseline'
    })
    assert.equal(served.status, 200, JSON.stringify(served.body))
    assert.deepEqual(
      calls.map(row => row.argv),
      [
        ['node', '-e', SCHEMA_PROGRAM],
        ['chown', 'teamstation:teamstation', join(job, 'serverConfig.json')],
        ['systemctl', 'daemon-reload'],
        ['systemctl', 'restart', 'teamstation']
      ]
    )
    assert.equal(calls[0].cwd, job)
    assert.deepEqual(
      JSON.parse(readFileSync(join(job, 'serverConfig.json'), 'utf8')),
      {
        listenPort: 9100,
        databaseUrl: STACK_CONFIG.databaseUrl,
        chatHistoryRecoveryEnabled: true
      }
    )
    assert.equal(statSync(join(job, 'serverConfig.json')).mode & 0o777, 0o640)
    assert.equal(
      readFileSync(join(dir, 'dropin', DROP_IN), 'utf8'),
      dropInOf(job)
    )
    assert.equal(healthCalls.length, 1)
    // Restored: the link back, the drop-in gone, the API restarted from the app.
    calls.length = 0
    assert.equal(
      (await call('POST', SERVE_ROUTE, { web: 'current', api: 'current' }))
        .status,
      200
    )
    assert.equal(existsSync(join(dir, 'dropin', DROP_IN)), false)
    assert.deepEqual(
      calls.map(row => row.argv),
      [
        ['systemctl', 'daemon-reload'],
        ['systemctl', 'restart', 'teamstation']
      ]
    )
    assert.equal(readlinkSync(join(root, 'web')), join(app, 'dist'))
    assert.equal(healthCalls.length, 2)
    // With a config key the serve may set, over the build's.
    await call('POST', SERVE_ROUTE, {
      api: 'baseline',
      config: { chatHistoryRecoveryEnabled: false }
    })
    assert.equal(
      JSON.parse(readFileSync(join(job, 'serverConfig.json'), 'utf8'))
        .chatHistoryRecoveryEnabled,
      false
    )
  })

  /** The one build directory of a name. */
  const readdirJob = name => {
    const record = JSON.parse(
      readFileSync(join(root, 'builds', name, 'build.json'), 'utf8')
    )
    return record.dir
  }

  it("runs the stack's own API with a config of its own from current-api, never writing the stack's file, and restores", async () => {
    mkdirSync(join(app, 'node_modules'))
    const before = readFileSync(join(app, 'serverConfig.json'))
    const { call, calls } = await builderAt()
    const served = await call('POST', SERVE_ROUTE, {
      api: 'current',
      config: { chatHistoryRecoveryEnabled: false }
    })
    assert.equal(served.status, 200, JSON.stringify(served.body))
    const current = join(root, 'current-api')
    for (const entry of ['dist', 'lib', 'node_modules', 'package.json'])
      assert.equal(readlinkSync(join(current, entry)), join(app, entry))
    assert.equal(
      lstatSync(join(current, 'serverConfig.json')).isSymbolicLink(),
      false
    )
    assert.deepEqual(
      JSON.parse(readFileSync(join(current, 'serverConfig.json'), 'utf8')),
      { ...STACK_CONFIG, chatHistoryRecoveryEnabled: false }
    )
    assert.deepEqual(readFileSync(join(app, 'serverConfig.json')), before)
    assert.equal(
      readFileSync(join(dir, 'dropin', DROP_IN), 'utf8'),
      dropInOf(current)
    )
    assert.deepEqual(
      calls.slice(0, 1).map(row => row.argv),
      [['chown', 'teamstation:teamstation', current]]
    )
    // Restored: the drop-in gone and the API back on the app's own; the directory stays, unused.
    assert.equal(
      (await call('POST', SERVE_ROUTE, { api: 'current' })).status,
      200
    )
    assert.equal(existsSync(join(dir, 'dropin', DROP_IN)), false)
    assert.ok(existsSync(current))
    // A second config serve links again and rewrites its config.
    writeFileSync(
      join(app, 'serverConfig.json'),
      JSON.stringify({ ...STACK_CONFIG, listenPort: 9101 })
    )
    assert.equal(
      (
        await call('POST', SERVE_ROUTE, {
          api: 'current',
          config: { chatHistoryRecoveryEnabled: false }
        })
      ).status,
      200
    )
    assert.equal(
      JSON.parse(readFileSync(join(current, 'serverConfig.json'), 'utf8'))
        .listenPort,
      9101
    )
    assert.equal(
      (
        await call('POST', SERVE_ROUTE, {
          api: 'current',
          config: { sessionSecret: 'x' }
        })
      ).status,
      400
    )
  })

  it('answers 502 with the API log when the switched API is not healthy, 500 when systemctl or the schema fails, and refuses a build made without its API', async () => {
    writeFileSync(
      join(dir, 'api.log'),
      `${Array.from({ length: 60 }, (_, i) => `api line ${i}`).join('\n')}\n`
    )
    const sick = await builderAt({ unhealthy: true })
    const got = await sick.call('POST', SERVE_ROUTE, {
      api: 'current',
      config: { chatHistoryRecoveryEnabled: false }
    })
    assert.equal(got.status, 502)
    assert.match(got.body.error, /not healthy within 90 s/)
    assert.equal(got.body.log.length, LOG_LINES)
    assert.equal(got.body.log.at(-1), 'api line 59')
    rmSync(join(dir, 'api.log'))
    assert.deepEqual(
      (await sick.call('POST', SERVE_ROUTE, { api: 'current' })).body.log,
      []
    )
    const failing = await builderAt({
      fake: fakeRun(argv =>
        argv[0] === 'systemctl' && argv[1] === 'restart'
          ? { code: 1, stderr: 'Unit teamstation.service not found.\n' }
          : undefined
      )
    })
    assert.deepEqual(
      await failing.call('POST', SERVE_ROUTE, { api: 'current' }),
      {
        status: 500,
        body: {
          error:
            "systemctl restart teamstation failed: Unit teamstation.service not found.; going back to the app's own API failed too: systemctl restart teamstation failed: Unit teamstation.service not found."
        }
      }
    )
    const schema = await builderAt({
      fake: fakeRun(argv =>
        argv[2] === SCHEMA_PROGRAM
          ? { code: 1, stderr: 'Cannot find module\n' }
          : undefined
      )
    })
    await schema.call('POST', BUILDS_ROUTE, { name: 'old', api: true })
    await schema.settled('old')
    assert.deepEqual(await schema.call('POST', SERVE_ROUTE, { api: 'old' }), {
      status: 500,
      body: { error: 'the schema of old could not be read: Cannot find module' }
    })
    await schema.call('POST', BUILDS_ROUTE, { name: 'webonly' })
    await schema.settled('webonly')
    assert.deepEqual(
      await schema.call('POST', SERVE_ROUTE, { api: 'webonly' }),
      { status: 400, body: { error: 'build webonly was made without its API' } }
    )
    // A web-only build named for both is refused before the site link moves, and a failed API switch puts the link back.
    const site = join(root, 'web')
    const before = existsSync(site) ? readlinkSync(site) : undefined
    assert.deepEqual(
      await schema.call('POST', SERVE_ROUTE, {
        web: 'webonly',
        api: 'webonly'
      }),
      { status: 400, body: { error: 'build webonly was made without its API' } }
    )
    assert.equal(existsSync(site) ? readlinkSync(site) : undefined, before)
    assert.equal(
      await schema
        .call('POST', SERVE_ROUTE, { web: 'current' })
        .then(got => got.status),
      200
    )
    assert.equal(
      (await schema.call('POST', SERVE_ROUTE, { web: 'old', api: 'old' }))
        .status,
      500
    )
    assert.equal(readlinkSync(site), join(app, 'dist'))
  })

  it("answers a thrown value that is not an Error as 500 'unexpected failure', never its text, and an Error with its message", async () => {
    for (const [thrown, error] of [
      [{ secret: 'a thrown object' }, 'unexpected failure'],
      ['a thrown string', 'unexpected failure'],
      [new Error('chown broke'), 'chown broke']
    ]) {
      const { call, said } = await builderAt({
        fake: fakeRun(argv => {
          if (argv[0] === 'chown') throw thrown
        })
      })
      assert.deepEqual(
        await call('POST', SERVE_ROUTE, {
          api: 'current',
          config: { chatHistoryRecoveryEnabled: false }
        }),
        { status: 500, body: { error } }
      )
      assert.equal(said.at(-1), `POST ${SERVE_ROUTE} failed: ${error}`)
    }
  })

  it('puts back the drop-in that was there and restarts on it when a switched API fails its health or restart, saying what it runs', async () => {
    const dropIn = join(dir, 'dropin', DROP_IN)
    // The health check fails while the drop-in serves a sick build's API (or always, once `everything` is set).
    const sick = { dirs: [], everything: false }
    const serving = () =>
      existsSync(dropIn) ? readFileSync(dropIn, 'utf8') : ''
    const { call, settled, calls, healthCalls } = await builderAt({
      extra: {
        healthy: async () => {
          healthCalls.push(Date.now())
          if (sick.everything || sick.dirs.some(job => serving().includes(job)))
            throw new Error(
              'the API was not healthy within 90 s of its restart'
            )
        }
      }
    })
    await call('POST', BUILDS_ROUTE, { name: 'old', ref: PINNED, api: true })
    await settled('old')
    await call('POST', BUILDS_ROUTE, { name: 'new', api: true })
    await settled('new')
    sick.dirs.push(readdirJob('new'))
    assert.equal(
      (await call('POST', SERVE_ROUTE, { web: 'current' })).status,
      200
    )
    // From the app's own API: a build that fails its health leaves no drop-in, and the API is restarted on the app's.
    const restarts = healthCalls.length
    const failed = await call('POST', SERVE_ROUTE, { web: 'new', api: 'new' })
    assert.equal(failed.status, 502)
    assert.equal(
      failed.body.error,
      "the API was not healthy within 90 s of its restart; the stack went back to the app's own API"
    )
    assert.equal(existsSync(dropIn), false)
    assert.equal(healthCalls.length, restarts + 2)
    assert.equal(readlinkSync(join(root, 'web')), join(app, 'dist'))
    // Over another build's API: that build's drop-in goes back, and the API is restarted on it.
    assert.equal((await call('POST', SERVE_ROUTE, { api: 'old' })).status, 200)
    const served = serving()
    calls.length = 0
    assert.equal(
      (await call('POST', SERVE_ROUTE, { api: 'new' })).body.error,
      'the API was not healthy within 90 s of its restart; the stack went back to the API it served before'
    )
    assert.equal(serving(), served)
    assert.deepEqual(
      calls.filter(row => row.argv[0] === 'systemctl').map(row => row.argv[1]),
      ['daemon-reload', 'restart', 'daemon-reload', 'restart']
    )
    // Going back failing too is said beside the first failure.
    sick.everything = true
    const both = await call('POST', SERVE_ROUTE, { api: 'new' })
    assert.equal(
      both.body.error,
      'the API was not healthy within 90 s of its restart; going back to the API it served before failed too: the API was not healthy within 90 s of its restart'
    )
    assert.equal(serving(), served)
  })

  it('fails a build whose record or log cannot be written, and still runs the builds queued behind it', async () => {
    // The build's log and record turned into directories mid-build: appending and saving both throw.
    let broken = false
    const fake = fakeRun(argv => {
      if (argv.includes('build.web') && !broken) {
        broken = true
        for (const file of ['build.log', 'build.json']) {
          rmSync(join(root, 'builds', 'broken', file), { force: true })
          mkdirSync(join(root, 'builds', 'broken', file))
        }
      }
    })
    const { call, settled, said } = await builderAt({ fake })
    await call('POST', BUILDS_ROUTE, { name: 'broken' })
    await call('POST', BUILDS_ROUTE, { name: 'after' })
    assert.equal((await settled('broken')).body.state, 'failed')
    assert.equal((await settled('after')).body.state, 'ready')
    assert.ok(said.includes('build broken failed'), said.join('\n'))
    // A job that throws past its own handling (its log throws, and so does the queue's) keeps its state, and the next build still runs.
    const loud = await builderAt({
      extra: {
        log: line => {
          if (line.startsWith('build first')) throw new Error('log refused')
        }
      }
    })
    await loud.call('POST', BUILDS_ROUTE, { name: 'first' })
    await loud.call('POST', BUILDS_ROUTE, { name: 'second' })
    assert.equal((await loud.settled('second')).body.state, 'ready')
    assert.equal((await loud.settled('first')).body.state, 'ready')
  })

  it('reads the builds an earlier builder left: a ready one serves, one cut off while building is failed', async () => {
    const first = await builderAt()
    await first.call('POST', BUILDS_ROUTE, { name: 'kept' })
    assert.equal((await first.settled('kept')).body.state, 'ready')
    mkdirSync(join(root, 'builds', 'cut'), { recursive: true })
    writeFileSync(
      join(root, 'builds', 'cut', 'build.json'),
      JSON.stringify({ state: 'building', sha: null })
    )
    const second = await builderAt()
    const kept = await second.call('GET', `${BUILDS_ROUTE}/kept`)
    assert.deepEqual([kept.body.state, kept.body.log], ['ready', []])
    assert.equal(
      (await second.call('POST', SERVE_ROUTE, { web: 'kept' })).status,
      200
    )
    assert.equal(
      (await second.call('GET', `${BUILDS_ROUTE}/cut`)).body.state,
      'failed'
    )
  })

  it('writes down systemctl, chown and chmod under --dry-systemd instead of running them', async () => {
    const { call, settled, calls } = await builderAt({ extra: { dry: true } })
    await call('POST', BUILDS_ROUTE, { name: 'probe', api: true })
    await settled('probe')
    await call('POST', SERVE_ROUTE, { web: 'probe', api: 'probe' })
    await call('POST', SERVE_ROUTE, { web: 'current', api: 'current' })
    assert.equal(
      calls.some(row => ['systemctl', 'chown', 'chmod'].includes(row.argv[0])),
      false
    )
    const job = readdirJob('probe')
    assert.deepEqual(
      readFileSync(join(root, 'dry-systemd.log'), 'utf8').trim().split('\n'),
      [
        `chown -R teamstation:teamstation ${job}`,
        `chmod -R g+rX,o-rwx ${job}`,
        `chown teamstation:teamstation ${join(job, 'serverConfig.json')}`,
        'systemctl daemon-reload',
        'systemctl restart teamstation',
        'systemctl daemon-reload',
        'systemctl restart teamstation'
      ]
    )
  })

  it("waits for the API's health on its URL when no wait is given", async () => {
    const answers = [503, 200]
    const health = createServer((req, res) => {
      res.writeHead(answers.shift() ?? 200)
      res.end()
    })
    await new Promise(resolve => health.listen(0, '127.0.0.1', resolve))
    servers.push(health)
    const server = await start({
      host: '127.0.0.1',
      port: 0,
      token: TOKEN,
      root,
      app,
      repository: REPOSITORY,
      sha: STACK_SHA,
      dropInDir: join(dir, 'dropin'),
      run: fakeRun().run,
      health: `http://127.0.0.1:${health.address().port}/api/v1/health`
    })
    servers.push(server)
    const reply = await fetch(
      `http://127.0.0.1:${server.address().port}${SERVE_ROUTE}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ api: 'current' })
      }
    )
    assert.equal(reply.status, 200)
    assert.deepEqual(answers, [])
  })
})

describe('a command', () => {
  it('answers its code and output, and 127 when it cannot start', async () => {
    const got = await runCommand(
      [
        process.execPath,
        '-e',
        'process.stdout.write(process.env.MARK);process.stderr.write("e");process.exit(3)'
      ],
      { cwd: tmpdir(), env: { MARK: 'm' } }
    )
    assert.deepEqual(got, { code: 3, stdout: 'm', stderr: 'e' })
    const missing = await runCommand(['/nonexistent/e2e-builder-command'])
    assert.equal(missing.code, 127)
    assert.match(missing.stderr, /ENOENT/)
  })
})
