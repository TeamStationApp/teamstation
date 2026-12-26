import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  DOCTOR_PAGE,
  doctorSelection,
  main,
  manifestNeeds,
  runDepsOf,
  siteOnStdin
} from './cli.mjs'
import { loadConfig } from './config.mjs'
import { TEAMSTATION_ROOT } from './load.mjs'
import { NO_MASON, NO_TARGET } from './mason.mjs'
import { Blocked, HarnessFault } from './secrets.mjs'
import { handedSite, setSite } from './site.mjs'
import { fakeInstalledMason, fakeSecrets } from './test/fakes.mjs'
import { TEST_SITE } from './test/useTestSite.mjs'

const TOOLS = {
  ffmpeg: '/runner/ffmpeg',
  ffprobe: '/runner/ffprobe',
  tesseract: '/runner/tesseract.mjs'
}

describe('npm run e2e -- exec (U21)', () => {
  let dir
  let said
  let env
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-exec-'))
    said = []
    // A stand-in for the installed mason, its drivers/ beside its bin/ (mason.mjs masonCliBin).
    const bin = fakeInstalledMason(join(dir, 'mason'))
    env = {
      HOME: dir,
      PATH: process.env.PATH,
      MASON_CLI_BIN: bin,
      MASON_CONFIG: join(dir, 'no-config.json')
    }
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** A node command that writes what it sees (its environment's names of note and the handover) to `out`, then exits `code`. */
  const probe = (out, code = 0) => [
    process.execPath,
    '-e',
    `const fs=require('fs');const e=process.env;const pick=['TS_E2E_HANDOVER','MASON_CLI_ROOT','MASON_CLI_BIN','MASON_DAEMON_HOME','MASON_CONFIG','TS_E2E_MASON_HOME','MASON_DAEMON','TS_E2E_FFMPEG','TS_E2E_FFPROBE','TS_E2E_TESSERACT','MASON_URL','MASON_API_KEY','TS_FFMPEG','TS_FFPROBE','TS_TESSERACT','PATH','MASON_TARGET','MASON_PIN'];const seen={};for(const n of pick)if(n in e)seen[n]=e[n];fs.writeFileSync(${JSON.stringify(out)},JSON.stringify({env:seen,handover:JSON.parse(fs.readFileSync(e.TS_E2E_HANDOVER,'utf8'))}));process.exit(${code})`
  ]
  const deps = extra => ({
    env,
    print: line => said.push(line),
    newRunId: () => 'x1',
    toolPaths: () => TOOLS,
    loadMasonClient: () => ({
      root: '/runner/node_modules/@edge.app/mason',
      version: '2.8.0'
    }),
    ...extra
  })

  it("runs the command with the handover's environment and file, passes its exit code, and removes the file; a caller's TS_FFMPEG reaches it byte for byte", async () => {
    const out = join(dir, 'seen.json')
    env.MASON_API_KEY = 'mason-key-exec-33'
    env.MASON_URL = 'https://mason.test'
    env.TS_FFMPEG = '/tmp/pinned-ffmpeg-probe'
    const { fetchFn } = fakeSecrets([
      { id: 4, name: 'ANTHROPIC', value: 'anthropic-exec-value-44' }
    ])
    const code = await main(
      ['exec', '--secret-names', 'anthropic', '--', ...probe(out, 7)],
      deps({ fetchFn })
    )
    assert.equal(code, 7)
    const { env: seen, handover } = JSON.parse(readFileSync(out, 'utf8'))
    const runDir = join(dir, '.config', 'teamstation-e2e', 'runs', 'exec-x1')
    assert.deepEqual(seen, {
      TS_E2E_HANDOVER: join(runDir, 'handover.json'),
      MASON_CLI_ROOT: '/runner/node_modules/@edge.app/mason',
      MASON_CLI_BIN: env.MASON_CLI_BIN,
      // The run's own Mason homes, under its run directory: never ~/.mason.
      MASON_DAEMON_HOME: join(runDir, 'mason', 'daemon'),
      MASON_CONFIG: join(runDir, 'mason', 'config.json'),
      TS_E2E_MASON_HOME: join(runDir, 'mason', 'home'),
      MASON_DAEMON: 'e2e-exec-x1',
      TS_E2E_FFMPEG: TOOLS.ffmpeg,
      TS_E2E_FFPROBE: TOOLS.ffprobe,
      TS_E2E_TESSERACT: TOOLS.tesseract,
      MASON_URL: 'https://mason.test',
      MASON_API_KEY: 'mason-key-exec-33',
      TS_FFMPEG: '/tmp/pinned-ffmpeg-probe',
      PATH: process.env.PATH
    })
    assert.deepEqual(handover.secrets, { anthropic: 'anthropic-exec-value-44' })
    assert.equal(handover.target, 'https://mason.test')
    assert.deepEqual(handover.tools, TOOLS)
    assert.equal(existsSync(join(runDir, 'handover.json')), false)
    assert.ok(said.includes(`exec: run directory ${runDir}`))
    // The client and the binary, by version and path.
    for (const line of [
      'exec: Mason client @edge.app/mason 2.8.0 at /runner/node_modules/@edge.app/mason',
      `mason 2.8.0: ${env.MASON_CLI_BIN}`
    ])
      assert.ok(said.includes(line), `${line}\n---\n${said.join('\n')}`)
    assert.ok(
      said.some(line =>
        line.startsWith(`exec: removed ${join(runDir, 'handover.json')}`)
      )
    )
    assert.ok(
      !said.join('\n').includes('mason-key-exec-33') &&
        !said.join('\n').includes('anthropic-exec-value-44')
    )
  })

  it("removes the handover from a linked --run-dir, and keeps the command's exit code when a removal is refused, saying so", async () => {
    mkdirSync(join(dir, 'real-run'))
    symlinkSync(join(dir, 'real-run'), join(dir, 'linked-run'))
    const out = join(dir, 'seen.json')
    assert.equal(
      await main(
        [
          'exec',
          '--secrets',
          '-',
          '--run-dir',
          join(dir, 'linked-run'),
          '--',
          ...probe(out, 4)
        ],
        deps({ readStdin: () => '{}' })
      ),
      4,
      said.join('\n')
    )
    assert.equal(existsSync(join(dir, 'real-run', 'handover.json')), false)
    // The command swaps its handover for a link to another file: the removal is refused, said, and exit 6 stands.
    writeFileSync(join(dir, 'elsewhere.json'), 'kept')
    const swap = `const fs=require('fs');const f=process.env.TS_E2E_HANDOVER;fs.renameSync(f,f+'.moved');fs.symlinkSync(${JSON.stringify(join(dir, 'elsewhere.json'))},f);process.exit(6)`
    said = []
    assert.equal(
      await main(
        [
          'exec',
          '--secrets',
          '-',
          '--run-dir',
          join(dir, 'swapped'),
          '--',
          process.execPath,
          '-e',
          swap
        ],
        deps({ readStdin: () => '{}' })
      ),
      6,
      said.join('\n')
    )
    assert.ok(
      said.some(
        line =>
          line.startsWith('exec: refused to remove') &&
          line.includes('a symbolic link, never followed') &&
          line.endsWith('; remove it by hand')
      ),
      said.join('\n')
    )
    assert.equal(readFileSync(join(dir, 'elsewhere.json'), 'utf8'), 'kept')
  })

  it('sets no TS_FFMPEG, TS_FFPROBE or TS_TESSERACT of its own; with --secrets - and no target it runs with target "" and no MASON_URL or MASON_API_KEY', async () => {
    const out = join(dir, 'seen.json')
    // A MASON_URL with no key is no target; the command does not get it.
    env.MASON_URL = 'https://stray.test'
    const code = await main(
      [
        'exec',
        '--secrets',
        '-',
        '--run-dir',
        join(dir, 'mine'),
        '--',
        ...probe(out)
      ],
      deps({
        readStdin: () =>
          JSON.stringify({
            speech: 'speech-exec-value-55',
            digitalocean: 'do-never-handed-66'
          })
      })
    )
    assert.equal(code, 0, said.join('\n'))
    const { env: seen, handover } = JSON.parse(readFileSync(out, 'utf8'))
    for (const name of [
      'TS_FFMPEG',
      'TS_FFPROBE',
      'TS_TESSERACT',
      'MASON_URL',
      'MASON_API_KEY'
    ])
      assert.equal(Object.hasOwn(seen, name), false, name)
    assert.equal(seen.PATH, process.env.PATH)
    assert.equal(handover.target, '')
    assert.deepEqual(handover.secrets, { speech: 'speech-exec-value-55' })
    assert.equal(seen.TS_E2E_HANDOVER, join(dir, 'mine', 'handover.json'))
    assert.ok(
      said.includes(
        'exec: no Mason target (MASON_URL and MASON_API_KEY are not handed)'
      )
    )
  })

  it("hands the names it was given as secrets, never the runner's own keys nor those the handover's settings carry", async () => {
    const out = join(dir, 'seen.json')
    const stdin = {
      speech: 'speech-exec-value-57',
      testingSpace: 'space-never-handed-58',
      digitaloceanTest: 'do-test-never-handed-59',
      gogKeyring: 'keyring-exec-60',
      webcam: 'rtsps://cam.example.test/stream-61'
    }
    const code = await main(
      [
        'exec',
        '--secrets',
        '-',
        '--run-dir',
        join(dir, 'typed'),
        '--',
        ...probe(out)
      ],
      deps({ readStdin: () => JSON.stringify(stdin) })
    )
    assert.equal(code, 0, said.join('\n'))
    const { handover } = JSON.parse(readFileSync(out, 'utf8'))
    assert.deepEqual(handover.secrets, { speech: 'speech-exec-value-57' })
    assert.equal(handover.settings.soak, undefined)
    assert.deepEqual(handover.settings.webcam, {
      url: 'rtsps://cam.example.test/stream-61'
    })
    assert.equal(
      handover.settings.gogEnvFile,
      join(dir, 'typed', 'gog-keyring.env')
    )
  })

  it('is Blocked with --secret-names and no target, and refuses a command line it does not take', async () => {
    assert.equal(
      await main(['exec', '--secret-names', 'anthropic', '--', 'true'], deps()),
      2
    )
    assert.equal(said.at(-1), `blocked: ${NO_TARGET}`)
    assert.equal(await main(['exec', 'true'], deps()), 2)
    assert.match(said.at(-1), /^blocked: exec runs a command after --/)
    assert.equal(await main(['exec', 'stray', '--', 'true'], deps()), 2)
    assert.match(
      said.at(-1),
      /^blocked: exec takes its command after --, not stray/
    )
    assert.equal(await main(['exec', '--'], deps()), 2)
    assert.match(said.at(-1), /^blocked: exec runs a command:/)
    assert.equal(
      await main(['exec', '--secrets', 'file.json', '--', 'true'], deps()),
      2
    )
    assert.match(said.at(-1), /^blocked: --secrets takes -/)
    assert.equal(await main(['exec', '--label', 'x', '--', 'true'], deps()), 2)
    assert.match(
      said.at(-1),
      /^blocked: exec takes --secret-names, --secrets, --run-dir, not --label/
    )
    // A pinned target is refused, not taken as no target.
    env.MASON_API_KEY = 'mason-key-pinned-77'
    env.MASON_PIN = 'sha256/abc'
    assert.equal(await main(['exec', '--', 'true'], deps()), 2)
    assert.match(said.at(-1), /^blocked: mason-gap:pinned-target/)
  })

  it('forwards SIGINT and SIGTERM to the command, exits as it does, and removes the handover; a command that cannot start is 127', async () => {
    const signals = new EventEmitter()
    const ready = join(dir, 'ready')
    const waiting = main(
      [
        'exec',
        '--',
        process.execPath,
        '-e',
        `require('fs').writeFileSync(${JSON.stringify(ready)}, process.env.TS_E2E_HANDOVER); setInterval(() => {}, 1000)`
      ],
      deps({ signals })
    )
    for (let i = 0; i < 400 && !existsSync(ready); i++)
      await new Promise(resolve => setTimeout(resolve, 10))
    const file = readFileSync(ready, 'utf8')
    assert.ok(existsSync(file))
    assert.equal(signals.listenerCount('SIGTERM'), 1)
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await waiting, 143)
    assert.equal(existsSync(file), false)
    assert.equal(signals.listenerCount('SIGTERM'), 0)
    assert.ok(
      said.includes("exec: SIGTERM, passed on to the command's process group")
    )
    // The command runs in its own process group, so a terminal's Ctrl-C reaches it once, through exec.
    const spawned = []
    const fakeSpawn = (file, args, options) => {
      spawned.push(options)
      const child = new EventEmitter()
      Object.assign(child, {
        exitCode: null,
        signalCode: null,
        kill: signal => setImmediate(() => child.emit('exit', null, signal))
      })
      return child
    }
    const once = main(
      ['exec', '--run-dir', join(dir, 'group'), '--', 'tool'],
      deps({ signals, spawn: fakeSpawn, stdinIsTty: true })
    )
    for (let i = 0; i < 400 && spawned.length === 0; i++)
      await new Promise(resolve => setTimeout(resolve, 5))
    signals.emit('SIGINT', 'SIGINT')
    assert.equal(await once, 130)
    assert.equal(spawned[0].detached, true)
    assert.deepEqual(spawned[0].stdio, ['ignore', 'inherit', 'inherit'])
    assert.equal(
      said.filter(
        line =>
          line === "exec: SIGINT, passed on to the command's process group"
      ).length,
      1
    )
    // SIGINT likewise: 130.
    const again = join(dir, 'again')
    const interrupted = main(
      [
        'exec',
        '--run-dir',
        join(dir, 'int'),
        '--',
        process.execPath,
        '-e',
        `require('fs').writeFileSync(${JSON.stringify(again)}, '1'); setInterval(() => {}, 1000)`
      ],
      deps({ signals })
    )
    for (let i = 0; i < 400 && !existsSync(again); i++)
      await new Promise(resolve => setTimeout(resolve, 10))
    signals.emit('SIGINT', 'SIGINT')
    assert.equal(await interrupted, 130)
    // What stays in the run directory is its Mason homes, never the handover.
    assert.deepEqual(readdirSync(join(dir, 'int')), ['mason'])
    assert.equal(
      await main(
        [
          'exec',
          '--run-dir',
          join(dir, 'none'),
          '--',
          join(dir, 'no-such-command')
        ],
        deps()
      ),
      127
    )
    assert.match(
      said.find(line => line.includes('did not start')),
      /no-such-command did not start: spawn .*ENOENT/
    )
    assert.deepEqual(readdirSync(join(dir, 'none')), ['mason'])
  })

  it("takes MASON_TARGET's target as the mason CLI does, hands it on as MASON_URL and MASON_API_KEY, and clears MASON_TARGET for the command, saying so", async () => {
    const out = join(dir, 'named.json')
    const config = join(dir, 'client.json')
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        defaults: { test: 'teamstation' },
        targets: {
          teamstation: {
            url: 'https://mason.example.test',
            key: 'config-key-default-5'
          },
          other: { url: 'https://other.example', key: 'config-key-other-5' }
        }
      })
    )
    Object.assign(env, {
      MASON_CONFIG: config,
      MASON_TARGET: 'other',
      MASON_API_KEY: 'mason-key-env-5'
    })
    assert.equal(await main(['exec', '--', ...probe(out)], deps()), 0)
    const { env: seen } = JSON.parse(readFileSync(out, 'utf8'))
    assert.deepEqual(
      [seen.MASON_URL, seen.MASON_API_KEY, 'MASON_TARGET' in seen],
      ['https://other.example', 'config-key-other-5', false]
    )
    assert.ok(
      said.includes(
        `exec: target https://other.example (${config}#other (MASON_TARGET; MASON_API_KEY not used, as the mason CLI does not))`
      )
    )
    assert.ok(
      said.includes(
        'exec: MASON_TARGET other handed on as MASON_URL and MASON_API_KEY, and cleared for the command'
      )
    )
  })

  it('passes a stop to everything the command started: a grandchild in its process group gets the SIGTERM too', async () => {
    const signals = new EventEmitter()
    const ready = join(dir, 'grandchild-ready')
    const stopped = join(dir, 'grandchild-stopped')
    // The command starts a grandchild that notes the SIGTERM it gets, then waits; neither passes signals on itself.
    // Both programs are fixed text: the files they write come in as arguments, never as code.
    const grandchild =
      "const fs=require('fs');const [ready,stopped]=process.argv.slice(1);process.on('SIGTERM',()=>{fs.writeFileSync(stopped,'SIGTERM');process.exit(0)});fs.writeFileSync(ready,'1');setInterval(()=>{},1000)"
    const command = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grandchild)},...process.argv.slice(1)],{stdio:'ignore'});setInterval(()=>{},1000)`
    const waiting = main(
      [
        'exec',
        '--run-dir',
        join(dir, 'tree'),
        '--',
        process.execPath,
        '-e',
        command,
        ready,
        stopped
      ],
      deps({ signals })
    )
    for (let i = 0; i < 400 && !existsSync(ready); i++)
      await new Promise(resolve => setTimeout(resolve, 10))
    assert.ok(existsSync(ready))
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await waiting, 143)
    for (let i = 0; i < 400 && !existsSync(stopped); i++)
      await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(readFileSync(stopped, 'utf8'), 'SIGTERM')
    // A group already gone is nothing to stop; any other refusal is thrown.
    const sent = []
    let child
    const fakeSpawn = () =>
      (child = Object.assign(new EventEmitter(), {
        pid: 4242,
        exitCode: null,
        signalCode: null,
        kill: () => assert.fail('the group, not the leader')
      }))
    const killGroup = (pid, signal) => {
      sent.push([pid, signal])
      throw Object.assign(
        new Error(`kill ${sent.length === 1 ? 'ESRCH' : 'EPERM'}`),
        { code: sent.length === 1 ? 'ESRCH' : 'EPERM' }
      )
    }
    const gone = main(
      ['exec', '--run-dir', join(dir, 'gone'), '--', 'tool'],
      deps({ signals, spawn: fakeSpawn, killGroup })
    )
    const childNow = () => child
    for (let i = 0; i < 400 && childNow() == null; i++)
      await new Promise(resolve => setTimeout(resolve, 5))
    signals.emit('SIGINT', 'SIGINT')
    assert.throws(() => signals.emit('SIGTERM', 'SIGTERM'), /kill EPERM/)
    assert.deepEqual(sent, [
      [-4242, 'SIGINT'],
      [-4242, 'SIGTERM']
    ])
    child.emit('exit', 0, null)
    assert.equal(await gone, 0)
  })
})

describe('npm run e2e -- doctor (U25)', () => {
  let dir
  let said
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-doctor-'))
    said = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** A TeamStation checkout's manifest: a streaming scenario on a pool stack, one with a mail fixture, and one of another category. */
  const checkoutWith = () => {
    const ts = join(dir, 'ts')
    mkdirSync(join(ts, 'e2e', 'fixtures', 'dumps'), { recursive: true })
    writeFileSync(join(ts, 'e2e', 'fixtures', 'dumps', 'league.dump'), '')
    const scenarios = [
      {
        id: 'streaming/targeted/gap-seek#paused',
        file: 'e2e/tests/streaming/targeted/gap-seek.e2e.ts',
        stack: 'isolated',
        fixtures: [],
        surfaces: {
          'web-chromium': {
            devices: [{ role: 'iphone', needs: ['ios-phone'] }]
          }
        }
      },
      {
        id: 'streaming/targeted/owner-panel#unanswered-read',
        file: 'e2e/tests/streaming/targeted/owner-panel.e2e.ts',
        stack: 'isolated',
        fixtures: [],
        surfaces: { 'web-chromium': { devices: [] } }
      },
      {
        id: 'account/mail/reset#sent',
        file: 'e2e/tests/account/mail/reset.e2e.ts',
        stack: 'none',
        fixtures: ['mail', 'league'],
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['video'] }
          },
          'ios-app': {
            devices: [
              { role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }
            ]
          }
        }
      }
    ]
    writeFileSync(
      join(ts, 'e2e', 'manifest.json'),
      JSON.stringify({ scenarios })
    )
    return ts
  }

  /** Every check answering well, faked; `extra` replaces any of it. */
  const deps = extra => {
    const state = join(dir, 'state')
    const bin = '/opt/mason/2.8.0/bin/mason'
    const secrets = fakeSecrets([
      { id: 1, name: 'TESTING_SPACE', value: 'a:b' },
      { id: 2, name: 'DEV_SPACE', value: 'dev-bucket-value/sfo3' }
    ])
    const opened = []
    return {
      env: { HOME: dir },
      config: {
        ...loadConfig({ env: { HOME: dir } }),
        stateDir: state,
        runsDir: join(state, 'runs')
      },
      print: line => said.push(line),
      newRunId: () => 'd1',
      platform: 'darwin',
      opened,
      masonTarget: () => ({
        origin: 'https://mason.test',
        key: 'mason-key-doctor-88',
        source: 'MASON_API_KEY'
      }),
      fetchFn: async (url, init) =>
        String(url).endsWith('/api/v2/test-devices/status')
          ? { ok: true, status: 200 }
          : await secrets.fetchFn(url, init),
      loadMasonClient: () => ({
        Mason: {},
        root: '/runner/mason',
        version: '2.8.1'
      }),
      installedMason: async () => ({ bin, version: '2.8.0' }),
      checkTools: () => [
        'ok      ffmpeg drawtext',
        'ok      ffmpeg h264_videotoolbox',
        'ok      ffprobe -version',
        'ok      tesseract a reading of 42'
      ],
      readyLocalDaemon: async () => ({
        home: join(state, 'mason', 'daemon'),
        bin
      }),
      openLocalBrowser: async ({ name, profiles, logDir }) => {
        opened.push({ name, profiles, logDir })
        return {
          browser: { daemon: name, placement: 'mac' },
          client: {
            attach: async options => {
              opened.push(options)
              return {
                openLink: async ({ link }) => opened.push({ link }),
                screenshot: async () => Buffer.from('PNG-bytes'),
                detach: async () => opened.push('detached')
              }
            }
          },
          close: async () => opened.push('closed')
        }
      },
      ...extra
    }
  }

  it('says each line: the target and its status, the committed settings (a stray local.json read by none), the client, the binary and its drivers/, the daemon home, the tools, the local browser, the secrets and the shortfalls; exit 0', async () => {
    const d = deps()
    // A stray local.json in the state directory, which no setting comes from.
    mkdirSync(d.config.stateDir, { recursive: true })
    writeFileSync(
      join(d.config.stateDir, 'local.json'),
      JSON.stringify({ browserSlots: 9 })
    )
    // The runner's checkout: here a fake one, as deps.checkout names it.
    const code = await main(['doctor', '--category', 'streaming'], {
      ...d,
      checkout: checkoutWith()
    })
    assert.equal(code, 0, said.join('\n'))
    const runDir = join(d.config.stateDir, 'runs', 'doctor-d1')
    for (const line of [
      `doctor: ${runDir}`,
      'target: https://mason.test (MASON_API_KEY)',
      'build key: not set (MASON_BUILD_API_KEY): a device role that installs an app is Blocked',
      'status: GET https://mason.test/api/v2/test-devices/status answered 200',
      'setting browserSlots = 2 (committed)',
      `setting stateDir = ${d.config.stateDir} (from HOME)`,
      `no settings file is read: ${join(d.config.stateDir, 'local.json')} is ignored`,
      'client: @edge.app/mason 2.8.1 at /runner/mason',
      'binary: mason 2.8.0 at /opt/mason/2.8.0/bin/mason (the installed mason, from PATH)',
      'drivers: /opt/mason/2.8.0/drivers',
      `daemon home: ${join(runDir, 'mason', 'daemon')} (this run's; never ~/.mason)`,
      'leftovers: none',
      'tool ok      ffmpeg drawtext',
      'tool ok      tesseract a reading of 42',
      `local browser: opened the doctor's page on e2e-doctor-${process.pid} (chromium); screenshot ${join(runDir, 'doctor-browser.png')} (9 bytes)`,
      'secret present testingSpace (TESTING_SPACE)',
      'secret missing anthropic (ANTHROPIC)',
      'secret present devSpace (DEV_SPACE)',
      "dev Space: --dev-space when given, else Mason's DEV_SPACE testing secret (present)",
      'stack certificates: the testing Space testing-bucket/stack-certificates/, with the testingSpace key',
      'doctor: ready'
    ])
      assert.ok(said.includes(line), `${line}\n---\n${said.join('\n')}`)
    assert.equal(
      readFileSync(join(runDir, 'doctor-browser.png'), 'utf8'),
      'PNG-bytes'
    )
    assert.deepEqual(d.opened.slice(1), [
      {
        device: 'doctor',
        platform: 'web',
        url: 'about:blank',
        appId: 'about:blank',
        extra: { browser: 'chromium', headed: false, windowSize: '1280x800' }
      },
      { link: DOCTOR_PAGE },
      'detached',
      'closed'
    ])
    // A page with text the browser drew, so the screenshot shows it opened.
    assert.match(
      decodeURIComponent(DOCTOR_PAGE),
      /^data:text\/html,.*<h1>teamstation-e2e doctor<\/h1>/
    )
    // The streaming category's two scenarios: a streaming spec's rsync over OpenSSH (its HLS mirror); a pool stack adds nothing (mason ssh/scp, a Mason machine).
    const section = said.indexOf('Mason shortfalls:')
    assert.match(
      said[section - 1],
      /^shortfalls of 2 scenario\(s\) of .*ts \(category streaming\)/
    )
    const rows = said.slice(section + 1).filter(line => line.startsWith('  '))
    assert.deepEqual(rows.slice(0, 2), [
      '  rsync\t2 scenario(s)\t(issue: Mason copies a directory tree from a test machine)',
      '  ssh\t2 scenario(s)\t(issue: Mason copies a directory tree from a test machine)'
    ])
    assert.ok(
      !rows.some(line => /^ {2}(scp|the DigitalOcean API|soak )/.test(line)),
      rows.join('\n')
    )
    // No key printed, and no secret's value.
    assert.ok(!said.join('\n').includes('mason-key-doctor-88'))
    assert.ok(!said.join('\n').includes('dev-bucket-value'))
  })

  it('runs on without the site when no Mason target can hand it over, saying so', async () => {
    setSite(undefined)
    try {
      const code = await main(['doctor'], {
        ...deps({
          masonTarget: () => {
            throw new Blocked(NO_TARGET)
          }
        }),
        checkout: checkoutWith()
      })
      assert.ok(
        said.some(line => line.startsWith('site not loaded: ')),
        said.join('\n')
      )
      assert.ok(
        said.some(line =>
          line.startsWith(
            'stack certificates: the testing Space (TESTING_SPACE_SITE, not loaded)/'
          )
        ),
        said.join('\n')
      )
      assert.notEqual(said.at(-1), undefined)
      assert.equal(typeof code, 'number')
    } finally {
      setSite(TEST_SITE)
    }
  })

  it("takes a droplet run's site from its stdin, and reads no stdin for any other command", () => {
    const text = handedSite()
    const stdin = () => JSON.stringify({ site: text, testingSpace: 'a:b' })
    const droplet = ['x.e2e.ts', '--stack-handle', 'h.json', '--secrets', '-']
    assert.equal(siteOnStdin('run', droplet, stdin), text)
    const never = () => assert.fail('read stdin')
    assert.equal(
      siteOnStdin('run', ['x.e2e.ts', '--secrets', '-'], never),
      undefined
    )
    assert.equal(
      siteOnStdin('run', ['--stack-handle', 'h.json'], never),
      undefined
    )
    assert.equal(siteOnStdin('exec', droplet, never), undefined)
    assert.equal(
      siteOnStdin('run', droplet, () => '{}'),
      undefined
    )
  })

  it("hands a run main's stdin reader, which read it once, unless the caller hands its own", () => {
    let reads = 0
    const once = () => (reads++ === 0 ? 'the stdin' : '')
    let text
    const memo = () => (text ??= once())
    // siteOnStdin reads first; the run's secrets read must get the same text.
    memo()
    const run = runDepsOf({ readStdin: memo, run: { x: 1 } }, { y: 2 })
    assert.equal(run.readStdin(), 'the stdin')
    assert.equal(reads, 1)
    assert.deepEqual([run.x, run.y], [1, 2])
    const own = () => 'own'
    assert.equal(
      runDepsOf({ readStdin: memo, run: { readStdin: own } }, {}).readStdin,
      own
    )
  })

  it('reports a local certificate store, a DEV_SPACE Mason lacks, and no target to ask', async () => {
    const local = join(dir, 'certs')
    const lacking = fakeSecrets([
      { id: 1, name: 'TESTING_SPACE', value: 'a:b' }
    ])
    await main(['doctor'], {
      ...deps({
        env: { HOME: dir, TS_E2E_CERTIFICATES: local },
        fetchFn: async (url, init) =>
          String(url).endsWith('/api/v2/test-devices/status')
            ? { ok: true, status: 200 }
            : await lacking.fetchFn(url, init)
      }),
      checkout: checkoutWith()
    })
    assert.ok(
      said.includes(
        "dev Space: --dev-space when given, else Mason's DEV_SPACE testing secret (missing)"
      ),
      said.join('\n')
    )
    assert.ok(
      said.includes(
        `stack certificates: ${local} (TS_E2E_CERTIFICATES), not the testing Space`
      )
    )
    said.length = 0
    await main(['doctor'], {
      ...deps({
        masonTarget: () => {
          throw new Error('no Mason target')
        }
      }),
      checkout: checkoutWith()
    })
    assert.ok(
      said.includes(
        "dev Space: --dev-space when given, else Mason's DEV_SPACE testing secret (not read: no Mason target)"
      ),
      said.join('\n')
    )
  })

  it("names MASON_TARGET's target, and lists by path the partial downloads the runner left, deleting none", async () => {
    const config = join(dir, 'client.json')
    writeFileSync(
      config,
      JSON.stringify({
        version: 1,
        defaults: { test: 'teamstation' },
        targets: {
          teamstation: {
            url: 'https://mason.example.test',
            key: 'config-key-default-6'
          },
          other: { url: 'https://other.example', key: 'config-key-other-6' }
        }
      })
    )
    const d = deps({
      env: { HOME: dir, MASON_CONFIG: config, MASON_TARGET: 'other' },
      masonTarget: undefined,
      fetchFn: async () => ({ ok: true, status: 200, json: async () => [] })
    })
    const partial = join(
      d.config.stateDir,
      'fixtures',
      'director-take',
      '.partial',
      'take.mov-4242-0011aabbccdd'
    )
    mkdirSync(dirname(partial), { recursive: true })
    writeFileSync(partial, 'half')
    await main(['doctor'], d)
    assert.ok(
      said.includes(
        `target: https://other.example (${config}#other (MASON_TARGET))`
      ),
      said.join('\n')
    )
    const at = said.indexOf(
      'leftovers: 1, which the runner never deletes; once no run is using one, remove it by name:'
    )
    assert.equal(said[at + 1], `leftover ${partial}`)
    assert.ok(existsSync(partial))
  })

  it("says MASON_CLI_BIN's binary as given, and selects --only scenarios, streaming's or not", async () => {
    const d = deps({
      env: {
        HOME: dir,
        MASON_CLI_BIN: '/given/bin/mason',
        TS_E2E_H264_CHROME: '/cft/Chrome',
        MASON_BUILD_API_KEY: 'build-key-doctor-71'
      },
      installedMason: async () => ({
        bin: '/given/bin/mason',
        version: '2.8.0'
      })
    })
    assert.equal(
      await main(['doctor', '--only', 'account/mail/reset#sent@web-chromium'], {
        ...d,
        checkout: checkoutWith()
      }),
      0
    )
    // The build key is reported by its variable, never printed.
    assert.ok(said.includes('build key: MASON_BUILD_API_KEY'), said.join('\n'))
    assert.ok(!said.join('\n').includes('build-key-doctor-71'))
    assert.ok(
      said.includes('binary: mason 2.8.0 at /given/bin/mason (MASON_CLI_BIN)')
    )
    // TS_E2E_H264_CHROME's browser, as an H.264 attach asks for it.
    assert.equal(d.opened[1].extra.browser, '/cft/Chrome')
    assert.ok(
      said.some(
        line =>
          line.startsWith(
            "local browser: opened the doctor's page on e2e-doctor-"
          ) && line.includes('(/cft/Chrome)')
      )
    )
    const section = said.indexOf('Mason shortfalls:')
    assert.deepEqual(
      said
        .slice(section + 1)
        .filter(line => line.startsWith('  '))
        .map(line => line.trim().split('\t')[0]),
      ['gog', 'pg_dump', 'pg_restore', 'psql', 'swift']
    )
  })

  it('exits 2 for an unreachable target, a missing project and a failed tool check, each named, and goes on to the other checks', async () => {
    const unreachable = deps({
      fetchFn: async () => Promise.reject(new Error('connect ECONNREFUSED'))
    })
    assert.equal(await main(['doctor'], unreachable), 2)
    assert.ok(
      said.includes(
        'blocked: target status: GET https://mason.test/api/v2/test-devices/status did not answer: connect ECONNREFUSED'
      ),
      said.join('\n')
    )
    assert.ok(said.some(line => line.startsWith('local browser: opened')))
    // With no checkout named, the shortfalls are the runner's own checkout's.
    assert.ok(
      said.some(
        line =>
          line.startsWith('shortfalls of ') &&
          line.endsWith(` scenario(s) of ${TEAMSTATION_ROOT}:`)
      ),
      said.join('\n')
    )
    said.length = 0
    const refused = deps({
      fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) })
    })
    assert.equal(await main(['doctor'], refused), 2)
    assert.ok(
      said.includes(
        'blocked: target status: GET https://mason.test/api/v2/test-devices/status answered 404'
      )
    )
    assert.ok(
      said.some(line =>
        /^blocked: testing secrets: mason-gap:testing-secrets: Mason answered 404/.test(
          line
        )
      ),
      said.join('\n')
    )
    said.length = 0
    const fault = new HarnessFault(
      'tool check failed: ffprobe has no -version: Bad CPU type in executable'
    )
    fault.lines = [
      'ok      ffmpeg drawtext',
      'failed  ffprobe -version (Bad CPU type in executable)'
    ]
    const tools = deps({
      checkTools: () => {
        throw fault
      }
    })
    assert.equal(await main(['doctor'], tools), 2)
    assert.ok(
      said.includes(
        'blocked: tools: tool check failed: ffprobe has no -version: Bad CPU type in executable'
      )
    )
    assert.ok(
      said.includes('  failed  ffprobe -version (Bad CPU type in executable)')
    )
    assert.equal(said.at(-1), 'doctor: 1 check(s) blocked')
    said.length = 0
    // No target at all: the target line is Blocked, and neither its status nor the secrets are asked.
    const none = deps({
      masonTarget: () => {
        throw new Blocked(NO_TARGET)
      }
    })
    assert.equal(await main(['doctor'], none), 2)
    assert.ok(said.includes(`blocked: target: ${NO_TARGET}`))
    assert.ok(
      !said.some(
        line => line.startsWith('status:') || line.startsWith('secret ')
      )
    )
    said.length = 0
    // A browser that does not open, and a client that is not installed.
    const noBrowser = deps({
      openLocalBrowser: async () => {
        throw new Error('Chrome for Testing is not installed')
      }
    })
    assert.equal(await main(['doctor'], noBrowser), 2)
    assert.ok(
      said.includes(
        "blocked: local browser (the daemon's chromium): Chrome for Testing is not installed"
      )
    )
    said.length = 0
    const noClient = deps({
      loadMasonClient: () => {
        throw new Blocked(
          "no @edge.app/mason in the runner's node_modules: run npm run e2e.install"
        )
      }
    })
    assert.equal(await main(['doctor'], noClient), 2)
    assert.ok(!said.some(line => line.startsWith('local browser')))
    said.length = 0
    // No mason on the machine: the runner's own lookup, on a PATH without one.
    const noMason = deps({ installedMason: undefined, env: { HOME: dir } })
    assert.equal(await main(['doctor'], noMason), 2)
    assert.ok(said.includes(`blocked: binary: ${NO_MASON}`), said.join('\n'))
    assert.ok(!said.some(line => line.startsWith('local browser')))
    said.length = 0
    // A host that no longer accepts the installed mason's version, which the status request names.
    const asked = []
    const refusal =
      'This mason CLI (2.5.0) is older than the oldest host 2.8.0 accepts (2.7.0). Run `mason update`.'
    const old = deps({
      installedMason: async () => ({ bin: '/old/bin/mason', version: '2.5.0' })
    })
    const answer = old.fetchFn
    for (const [body, says] of [
      [{ error: refusal, oldest: '2.7.0', version: '2.8.0' }, refusal],
      [{}, 'run `mason update`']
    ]) {
      said.length = 0
      old.fetchFn = async (url, init) => {
        if (!String(url).endsWith('/status')) return await answer(url, init)
        asked.push(init.headers['x-mason-cli-version'])
        return Response.json(body, { status: 426 })
      }
      assert.equal(await main(['doctor'], old), 2)
      assert.ok(
        said.includes(
          `blocked: target status: the Mason host refuses /old/bin/mason: ${says}`
        ),
        said.join('\n')
      )
    }
    assert.deepEqual(asked, ['2.5.0', '2.5.0'])
    said.length = 0
    // An unknown flag, and both selections.
    assert.equal(await main(['doctor', '--label', 'x'], deps()), 2)
    assert.match(
      said.at(-1),
      /^blocked: doctor takes --category, --only, not --label/
    )
    assert.equal(
      await main(['doctor', '--category', 'a', '--only', 'b'], deps()),
      2
    )
    assert.equal(said.at(-1), 'blocked: give --category or --only, not both')
  })

  it("selects a manifest's scenarios by category or --only, and reads each one's needs as the shortfalls take them", () => {
    const scenarios = [
      {
        id: 'a/b#c',
        file: 'e2e/tests/a/b.e2e.ts',
        stack: 'isolated',
        surfaces: {
          'web-chromium': {},
          'ios-app': { devices: [{ role: 'p', needs: ['ios-phone'] }] }
        }
      },
      {
        id: 'd/e#f',
        file: 'e2e/tests/d/e.e2e.ts',
        stack: 'none',
        surfaces: { 'ios-app': null }
      }
    ]
    assert.deepEqual(
      doctorSelection(scenarios).map(row => row.key),
      ['a/b#c@web-chromium', 'a/b#c@ios-app', 'd/e#f@ios-app']
    )
    assert.deepEqual(
      doctorSelection(scenarios, { category: 'd' }).map(row => row.key),
      ['d/e#f@ios-app']
    )
    assert.deepEqual(
      doctorSelection(scenarios, { only: ['a/b#c@ios-app', 'd/e#f'] }).map(
        row => row.key
      ),
      ['a/b#c@ios-app', 'd/e#f@ios-app']
    )
    assert.throws(
      () => doctorSelection(scenarios, { only: ['x/y#z'] }),
      /^Blocked: --only names no scenario of the manifest: x\/y#z$/
    )
    const [web, ios] = doctorSelection(scenarios)
    assert.deepEqual(manifestNeeds(web), {
      file: 'e2e/tests/a/b.e2e.ts',
      stack: 'isolated',
      fixtures: [],
      roles: [],
      browser: { role: 'browser', needs: [] },
      dumps: 0
    })
    assert.deepEqual(manifestNeeds(ios).roles, [
      { role: 'p', needs: ['ios-phone'], simulator: 'never' }
    ])
    assert.equal(manifestNeeds(ios).browser, undefined)
  })
})
