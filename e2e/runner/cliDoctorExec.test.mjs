import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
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
  DOCTOR_HTML,
  DOCTOR_LEASE_SECONDS,
  DOCTOR_TIMERS,
  doctorSelection,
  main,
  manifestNeeds,
  runDepsOf,
  siteOnStdin
} from './cli.mjs'
import { loadConfig } from './config.mjs'
import { TEAMSTATION_ROOT } from './load.mjs'
import { NO_MASON, NO_TARGET } from './mason.mjs'
import { renewEvery } from './mesh.mjs'
import { BROWSER_GAP } from './meshBrowsers.mjs'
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
  /** The real commands the test's `deps` started. */
  let started
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-exec-'))
    said = []
    started = []
    // A stand-in for the installed mason, its drivers/ beside its bin/ (mason.mjs masonCliBin).
    const bin = fakeInstalledMason(join(dir, 'mason'))
    env = {
      HOME: dir,
      PATH: process.env.PATH,
      MASON_CLI_BIN: bin,
      MASON_CONFIG: join(dir, 'no-config.json')
    }
  })
  // A test that fails before its signal leaves its command running, and the command would hold this file's process open.
  afterEach(async () => {
    for (const child of started) {
      if (child.pid == null) continue
      const ended =
        child.exitCode != null || child.signalCode != null
          ? undefined
          : once(child, 'exit')
      try {
        // Its whole group: what the command started goes with it, though the command itself has ended.
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        // Nothing of the group is left; macOS says EPERM while its last process has ended but is not yet reaped.
        if (!['ESRCH', 'EPERM'].includes(error.code)) throw error
      }
      await ended
    }
    rmSync(dir, { recursive: true, force: true })
  })

  /** What a command wrote to `file`, once it holds something: a file exists before it is filled. */
  const written = async file => {
    for (let i = 0; i < 400; i++) {
      const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
      if (text !== '') return text
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    return assert.fail(`nothing was written to ${file}`)
  }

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
    spawn: (...args) => {
      const child = spawn(...args)
      started.push(child)
      return child
    },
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
        // The file exists, empty, for 60 ms before it is filled.
        `const fs = require('fs'); const ready = ${JSON.stringify(ready)}; fs.writeFileSync(ready, ''); setTimeout(() => fs.writeFileSync(ready, process.env.TS_E2E_HANDOVER), 60); setInterval(() => {}, 1000)`
      ],
      deps({ signals })
    )
    const file = await written(ready)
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
    await written(again)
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
    await written(ready)
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await waiting, 143)
    assert.equal(await written(stopped), 'SIGTERM')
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

  /** The doctor's script that writes DOCTOR_HTML into the blank tab and reads its title back. */
  const DRAW = `document.open(); document.write(${JSON.stringify(DOCTOR_HTML)}); document.close(); return document.title`

  /**
   * Every check answering well, faked; `extra` replaces any of it. `calls`
   * records the mesh browser check in order: the connect, the pool's need
   * and options, the lease, the attach, the script, the detach, the
   * release and the client's close. A local browser fails the test.
   */
  const deps = extra => {
    const state = join(dir, 'state')
    const bin = '/opt/mason/2.8.0/bin/mason'
    const secrets = fakeSecrets([
      { id: 1, name: 'TESTING_SPACE', value: 'a:b' },
      { id: 2, name: 'DEV_SPACE', value: 'dev-bucket-value/sfo3' }
    ])
    const calls = []
    const page = {
      evalBrowserScript: async ({ script }) => {
        calls.push({ script })
        return { data: 'teamstation-e2e doctor' }
      },
      screenshot: async () => Buffer.from('PNG-bytes'),
      detach: async () => calls.push('detached')
    }
    // The deps answered: the fake client reads its meshDevices when asked, so a test's change reaches it.
    const made = {
      env: { HOME: dir },
      config: {
        ...loadConfig({ env: { HOME: dir } }),
        stateDir: state,
        runsDir: join(state, 'runs')
      },
      print: line => said.push(line),
      newRunId: () => 'd1',
      hostname: 'runner-mac.example.test',
      platform: 'darwin',
      calls,
      page,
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
      readyLocalDaemon: async ({ scratch }) => ({
        home: join(scratch, 'mason', 'daemon'),
        bin,
        release: () => calls.push('homes released')
      }),
      // The doctor never opens a browser on its own machine.
      openLocalBrowser: async () => {
        calls.push('local browser')
        assert.fail('the doctor opened a local browser')
      },
      // The mesh's listing: one free generic browser.
      meshDevices: [
        {
          id: 'browser-generic-1@node-m',
          platform: 'web',
          kind: 'browser',
          model: 'Chrome/158.0.7000.1',
          features: []
        }
      ],
      connectTarget: async ({ target, home, ride }) => {
        calls.push({ connect: { origin: target.origin, home, ride } })
        return {
          devices: async () => made.meshDevices,
          attach: async options => {
            calls.push({ attach: options })
            return page
          },
          close: async () => calls.push('client closed')
        }
      },
      browserPool: (connected, need, options) => {
        calls.push({
          pool: {
            need,
            ttlSec: options.ttlSec,
            waitMinutes: options.waitMinutes,
            holder: options.holder,
            excluded: [...options.excluded],
            timers: options.timers
          }
        })
        return {
          open: async () => {
            calls.push('leased')
            return {
              id: 'browser-generic-1@node-m',
              version: 'Chrome/158.0.7000.1'
            }
          },
          close: async () => calls.push('released')
        }
      },
      ...extra
    }
    return made
  }

  /** The mesh browser check's calls, from the connect to the client's close, when it draws the page. */
  const drewCalls = (runDir, excluded = []) => [
    {
      connect: {
        origin: 'https://mason.test',
        home: join(runDir, 'mason', 'daemon'),
        ride: false
      }
    },
    {
      pool: {
        need: { needs: [] },
        ttlSec: 300,
        waitMinutes: 0,
        holder: 'e2e-run d1 doctor @runner-mac',
        excluded,
        timers: DOCTOR_TIMERS
      }
    },
    'leased',
    {
      attach: {
        device: 'browser-generic-1@node-m',
        platform: 'web',
        url: 'about:blank',
        appId: 'about:blank',
        extra: { windowSize: '1280x800' }
      }
    },
    { script: DRAW },
    'detached',
    'released',
    'client closed',
    'homes released'
  ]

  it('D6 says each line: the target and its status, the committed settings (a stray local.json read by none), the client, the binary and its drivers/, the daemon home, the tools, the mesh browser, the secrets and the shortfalls; exit 0', async () => {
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
      'setting browserSlots = 4 (committed)',
      `setting stateDir = ${d.config.stateDir} (from HOME)`,
      `no settings file is read: ${join(d.config.stateDir, 'local.json')} is ignored`,
      'client: @edge.app/mason 2.8.1 at /runner/mason',
      'binary: mason 2.8.0 at /opt/mason/2.8.0/bin/mason (the installed mason, from PATH)',
      'drivers: /opt/mason/2.8.0/drivers',
      `daemon home: ${join(runDir, 'mason', 'daemon')} (this run's; never ~/.mason)`,
      'leftovers: none',
      'tool ok      ffmpeg drawtext',
      'tool ok      tesseract a reading of 42',
      `mesh browser: drew the doctor's page on browser-generic-1@node-m (Chrome/158.0.7000.1); screenshot ${join(runDir, 'doctor-browser.png')} (9 bytes)`,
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
    assert.deepEqual(d.calls, drewCalls(runDir))
    assert.ok(!said.some(line => line.startsWith('local browser')))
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

  it('D1 leases one generic mesh browser the settings do not exclude, draws its page there, screenshots it, and releases it, in that order; never a local browser', async () => {
    const d = deps()
    d.config.excludeDevices = ['browser-held-9@node-x']
    const code = await main(['doctor'], { ...d, checkout: checkoutWith() })
    assert.equal(code, 0, said.join('\n'))
    const runDir = join(d.config.stateDir, 'runs', 'doctor-d1')
    assert.ok(
      said.includes(
        `mesh browser: drew the doctor's page on browser-generic-1@node-m (Chrome/158.0.7000.1); screenshot ${join(runDir, 'doctor-browser.png')} (9 bytes)`
      ),
      said.join('\n')
    )
    assert.deepEqual(d.calls, drewCalls(runDir, ['browser-held-9@node-x']))
    assert.ok(!d.calls.includes('local browser'))
    assert.equal(
      readFileSync(join(runDir, 'doctor-browser.png'), 'utf8'),
      'PNG-bytes'
    )
    assert.equal(DOCTOR_LEASE_SECONDS, 300)
    // The doctor's lease is never renewed: it ends DOCTOR_LEASE_SECONDS after it was taken, whatever the doctor is doing.
    assert.equal(
      DOCTOR_TIMERS.setInterval(() => assert.fail('renewed'), 1),
      undefined
    )
    renewEvery(
      { renew: async () => assert.fail('renewed') },
      DOCTOR_LEASE_SECONDS,
      DOCTOR_TIMERS
    ).stop()
    // A page with text the browser drew, written into about:blank: a mesh browser opens no data: URL.
    assert.match(
      DOCTOR_HTML,
      /^<!doctype html><title>teamstation-e2e doctor<\/title>/
    )
    assert.ok(DOCTOR_HTML.includes('A Mason mesh browser drew this page.'))
    assert.equal(said.at(-1), 'doctor: ready')
  })

  it('D2 says it skipped the mesh browser when none is free and one is held, attaches nothing, closes the client, and exits 0', async () => {
    const reason = `${BROWSER_GAP}:generic: no free Mason browser carries generic (the mesh lists browser-generic-1@node-m (held))`
    const d = deps()
    d.meshDevices[0].lease = { id: 'theirs' }
    const pool = d.browserPool
    d.browserPool = (...args) => ({
      ...pool(...args),
      open: async () => {
        throw new Blocked(reason)
      }
    })
    const code = await main(['doctor'], { ...d, checkout: checkoutWith() })
    assert.equal(code, 0, said.join('\n'))
    assert.ok(
      said.includes(`mesh browser: skipped: no free Mason browser (${reason})`),
      said.join('\n')
    )
    assert.ok(!said.some(line => line.startsWith('blocked:')))
    assert.deepEqual(
      d.calls.map(call =>
        typeof call === 'string' ? call : Object.keys(call)[0]
      ),
      ['connect', 'pool', 'client closed', 'homes released']
    )
    assert.equal(said.at(-1), 'doctor: ready')
  })

  it('D2 blocks when the mesh lists no generic browser it may lease (none, only GPU ones, only excluded ones, or only ones not ready or not available), leasing nothing', async () => {
    const gpu = {
      id: 'browser-gpu-1@node-g',
      platform: 'web',
      kind: 'browser',
      model: 'Chrome/158.0.7000.1',
      features: ['gpu']
    }
    const cases = [
      {
        what: 'no browser',
        change: d => {
          d.meshDevices = []
        },
        reason: `${BROWSER_GAP}:generic: no free Mason browser carries generic (the mesh lists no browser)`
      },
      {
        what: 'only a GPU browser',
        change: d => {
          d.meshDevices = [gpu]
        },
        reason: `${BROWSER_GAP}:generic: no free Mason browser carries generic (the mesh lists browser-gpu-1@node-g [gpu])`
      },
      {
        what: 'only an excluded browser',
        change: d => {
          d.config.excludeDevices = ['browser-generic-1@node-m']
        },
        reason: `${BROWSER_GAP}:generic: no free Mason browser carries generic (the mesh lists browser-generic-1@node-m; excluded: browser-generic-1@node-m)`
      },
      {
        what: 'only a browser listed not ready',
        change: d => {
          d.meshDevices[0].ready = false
        },
        reason: `${BROWSER_GAP}:generic: every Mason browser that carries generic is listed not ready or not available (browser-generic-1@node-m (not ready))`
      },
      {
        what: 'only a browser listed not available',
        change: d => {
          d.meshDevices[0].available = false
        },
        reason: `${BROWSER_GAP}:generic: every Mason browser that carries generic is listed not ready or not available (browser-generic-1@node-m (not available))`
      },
      {
        what: "only a browser listed not ready under another holder's lease",
        change: d => {
          d.meshDevices[0].lease = { id: 'theirs' }
          d.meshDevices[0].ready = false
        },
        reason: `${BROWSER_GAP}:generic: every Mason browser that carries generic is listed not ready or not available (browser-generic-1@node-m (not ready))`
      }
    ]
    for (const { what, change, reason } of cases) {
      said.length = 0
      const d = deps()
      change(d)
      assert.equal(
        await main(['doctor'], { ...d, checkout: checkoutWith() }),
        2,
        what
      )
      assert.ok(
        said.includes(`blocked: mesh browser: ${reason}`),
        `${what}\n${said.join('\n')}`
      )
      assert.ok(!said.some(line => line.includes('skipped')), what)
      assert.deepEqual(
        d.calls.map(call =>
          typeof call === 'string' ? call : Object.keys(call)[0]
        ),
        ['connect', 'client closed', 'homes released'],
        what
      )
    }
  })

  it('D2 blocks on any other refusal of the pool or the connect, and still closes what it opened', async () => {
    const d = deps()
    const pool = d.browserPool
    d.browserPool = (...args) => ({
      ...pool(...args),
      open: async () => {
        throw new Blocked('mason-gap:leases: the mesh refused the lease')
      }
    })
    assert.equal(await main(['doctor'], { ...d, checkout: checkoutWith() }), 2)
    assert.ok(
      said.includes(
        'blocked: mesh browser: mason-gap:leases: the mesh refused the lease'
      ),
      said.join('\n')
    )
    assert.ok(!said.some(line => line.includes('skipped')))
    assert.deepEqual(d.calls.slice(-2), ['client closed', 'homes released'])
    said.length = 0
    const unconnected = deps({
      connectTarget: async () => {
        throw new Blocked('mason-gap:js-client: the Mason client cannot reach')
      }
    })
    assert.equal(
      await main(['doctor'], { ...unconnected, checkout: checkoutWith() }),
      2
    )
    assert.ok(
      said.includes(
        'blocked: mesh browser: mason-gap:js-client: the Mason client cannot reach'
      ),
      said.join('\n')
    )
    assert.deepEqual(unconnected.calls, ['homes released'])
  })

  it('D3 blocks when the attach throws, the title reads back wrong or the screenshot throws, and releases the lease every time', async () => {
    const cases = [
      {
        what: 'the attach throws',
        change: d => {
          const connect = d.connectTarget
          d.connectTarget = async options => ({
            ...(await connect(options)),
            attach: async () => {
              throw new Error('attach refused: the browser is gone')
            }
          })
        },
        line: 'blocked: mesh browser: attach refused: the browser is gone',
        detached: false
      },
      {
        what: 'the title reads back wrong',
        change: d => {
          d.page.evalBrowserScript = async () => ({ data: 'about:blank' })
        },
        line: `blocked: mesh browser: the doctor's page did not draw on browser-generic-1@node-m: its title reads "about:blank"`,
        detached: true
      },
      {
        what: 'the script answers nothing',
        change: d => {
          d.page.evalBrowserScript = async () => undefined
        },
        line: `blocked: mesh browser: the doctor's page did not draw on browser-generic-1@node-m: its title reads null`,
        detached: true
      },
      {
        what: 'the screenshot throws, and the detach is refused',
        change: d => {
          d.page.screenshot = async () => {
            throw new Error('screenshot timed out')
          }
          d.page.detach = async () => {
            d.calls.push('detached')
            throw new Error('detach refused')
          }
        },
        line: 'blocked: mesh browser: screenshot timed out',
        detached: true
      }
    ]
    for (const { what, change, line, detached } of cases) {
      said.length = 0
      const d = deps()
      change(d)
      assert.equal(
        await main(['doctor'], { ...d, checkout: checkoutWith() }),
        2,
        what
      )
      assert.ok(said.includes(line), `${what}\n${said.join('\n')}`)
      assert.ok(!said.some(l => l.startsWith('mesh browser: drew')))
      assert.equal(d.calls.includes('detached'), detached, what)
      assert.deepEqual(
        d.calls.slice(-3),
        ['released', 'client closed', 'homes released'],
        what
      )
      assert.equal(said.at(-1), 'doctor: 1 check(s) blocked')
    }
  })

  it("D3 keeps the check's own error when the release or the client's close fails after it, naming that failure under it, and always lets go of the homes", async () => {
    const d = deps()
    const connect = d.connectTarget
    d.connectTarget = async options => ({
      ...(await connect(options)),
      attach: async () => {
        throw new Error('attach refused: the browser is gone')
      },
      close: async () => {
        d.calls.push('client closed')
        throw new Error('close refused')
      }
    })
    const pool = d.browserPool
    d.browserPool = (...args) => ({
      ...pool(...args),
      close: async () => {
        d.calls.push('released')
        throw new Error(
          'browser release failed: browser-generic-1@node-m: refused'
        )
      }
    })
    assert.equal(await main(['doctor'], { ...d, checkout: checkoutWith() }), 2)
    const at = said.indexOf(
      'blocked: mesh browser: attach refused: the browser is gone'
    )
    assert.ok(at >= 0, said.join('\n'))
    assert.deepEqual(said.slice(at + 1, at + 3), [
      '  and then: browser release failed: browser-generic-1@node-m: refused',
      '  and then: close refused'
    ])
    assert.deepEqual(d.calls.slice(-3), [
      'released',
      'client closed',
      'homes released'
    ])
    // A failed close with no error before it is the check's error, and the homes are still let go.
    said.length = 0
    const closed = deps()
    const plain = closed.connectTarget
    closed.connectTarget = async options => ({
      ...(await plain(options)),
      close: async () => {
        closed.calls.push('client closed')
        throw new Error('close refused')
      }
    })
    assert.equal(
      await main(['doctor'], { ...closed, checkout: checkoutWith() }),
      2
    )
    assert.ok(
      said.includes('blocked: mesh browser: close refused'),
      said.join('\n')
    )
    assert.deepEqual(closed.calls.slice(-2), [
      'client closed',
      'homes released'
    ])
  })

  it('D4 runs no mesh browser check without a daemon home, and the blocked line before it stands', async () => {
    const d = deps()
    // The runs directory in this HOME's ~/.mason, which no run's Mason home may be.
    d.config.runsDir = join(dir, '.mason', 'runs')
    assert.equal(await main(['doctor'], { ...d, checkout: checkoutWith() }), 2)
    assert.ok(
      said.some(line => line.startsWith('blocked: daemon home: ')),
      said.join('\n')
    )
    assert.ok(!said.some(line => line.startsWith('mesh browser')))
    assert.deepEqual(d.calls, [])
  })

  it('D5 never reads TS_E2E_H264_CHROME: with it set, the output never names it or its browser, and the check is unchanged', async () => {
    const d = deps({ env: { HOME: dir, TS_E2E_H264_CHROME: '/cft/Chrome' } })
    assert.equal(await main(['doctor'], { ...d, checkout: checkoutWith() }), 0)
    const text = said.join('\n')
    assert.ok(!text.includes('TS_E2E_H264_CHROME'), text)
    assert.ok(!text.includes('/cft/Chrome'), text)
    assert.deepEqual(
      d.calls,
      drewCalls(join(d.config.stateDir, 'runs', 'doctor-d1'))
    )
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
    // D4: a target whose status blocked is never connected, so no mesh browser is leased there.
    assert.ok(!said.some(line => line.startsWith('mesh browser')))
    assert.deepEqual(unreachable.calls, [])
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
        line =>
          line.startsWith('status:') ||
          line.startsWith('secret ') ||
          line.startsWith('mesh browser')
      )
    )
    assert.deepEqual(none.calls, [])
    said.length = 0
    // D4: a client that is not installed.
    const noClient = deps({
      loadMasonClient: () => {
        throw new Blocked(
          "no @edge.app/mason in the runner's node_modules: run npm run e2e.install"
        )
      }
    })
    assert.equal(await main(['doctor'], noClient), 2)
    assert.ok(!said.some(line => line.startsWith('mesh browser')))
    assert.deepEqual(noClient.calls, [])
    said.length = 0
    // No mason on the machine: the runner's own lookup, on a PATH without one.
    const noMason = deps({ installedMason: undefined, env: { HOME: dir } })
    assert.equal(await main(['doctor'], noMason), 2)
    assert.ok(said.includes(`blocked: binary: ${NO_MASON}`), said.join('\n'))
    assert.ok(!said.some(line => line.startsWith('mesh browser')))
    assert.deepEqual(noMason.calls, [])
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
