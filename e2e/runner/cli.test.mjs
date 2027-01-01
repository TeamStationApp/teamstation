import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  main,
  parseApps,
  parseFlags,
  parseMaxDevices,
  stackContextOptions
} from './cli.mjs'
import { objectKey, sha256Of, spaceClient } from './goldens.mjs'
import { TEAMSTATION_ROOT } from './load.mjs'
import { serveFakeMason, startFakeMason } from './mason/fakeMason.mjs'
import { masonMachines } from './mason/machines.mjs'
import { NO_SECRETS_FILE } from './secrets.mjs'
import { writePrivate } from './stacks/pool.mjs'
import {
  fakeInstalledMason,
  fakeMaestro,
  fakeReadyLocalDaemon,
  fakeSecrets,
  fakeSpace,
  keepMasonProcessEnv,
  masonVariants,
  meshDevice
} from './test/fakes.mjs'
import { TEST_SITE_IMPORT } from './test/useTestSite.mjs'
import { TESTING_SECRETS } from './testingSecrets.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLI = join(HERE, 'cli.mjs')
/** A spec in the runner's own checkout, which a child cli.mjs runs with a fake checkout's harness (--harness). */
const FIXTURE = join(HERE, 'test', 'fixtures', 'camera-role.e2e.ts')
const POOL = join(HERE, 'stacks', 'pool.mjs')
const SUITE = {
  directory: 'teamstation',
  parents: { develop: ['master'], '*': ['develop', 'master'] }
}

/** Runs a command to its end, without blocking this process's fake servers; `input`, when given, is its stdin. */
const run = (file, args, env, input) =>
  new Promise(resolve => {
    const child = execFile(
      file,
      // A node child runs against the test site, as this process does.
      file === process.execPath
        ? ['--import', TEST_SITE_IMPORT, ...args]
        : args,
      { env, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({ code: error == null ? 0 : (error.code ?? 1), stdout, stderr })
    )
    if (input != null) child.stdin.end(input)
  })

describe('npm run e2e', () => {
  let dir
  let said
  const print = line => said.push(line)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-cli-'))
    said = []
  })
  // The in-process client's home a command readied (fakeReadyLocalDaemon sets this process's) goes with its test.
  const putBack = keepMasonProcessEnv()
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    putBack()
  })

  const secretsFile = (secrets, name = 'secrets.json') => {
    const file = join(dir, name)
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 })
    chmodSync(file, 0o600)
    return file
  }

  /** A TeamStation checkout with a stand-in sucrase and harness, and one spec on ios-app with no devices. */
  const fakeCheckout = () => {
    const ts = join(dir, 'ts')
    mkdirSync(join(ts, 'node_modules', 'sucrase'), { recursive: true })
    mkdirSync(join(ts, 'e2e', 'core'), { recursive: true })
    mkdirSync(join(ts, 'e2e', 'tests', 'a', 'b'), { recursive: true })
    writeFileSync(join(ts, 'package.json'), '{}')
    writeFileSync(join(ts, 'e2e', 'goldens.json'), JSON.stringify(SUITE))
    writeFileSync(
      join(ts, 'node_modules', 'sucrase', 'package.json'),
      '{"name":"sucrase","exports":{"./register":"./register.js"}}'
    )
    writeFileSync(
      join(ts, 'node_modules', 'sucrase', 'register.js'),
      "require.extensions['.ts'] = (module, file) => module._compile(require('fs').readFileSync(file, 'utf8'), file)\n"
    )
    writeFileSync(
      join(ts, 'e2e', 'core', 'harness.ts'),
      `exports.normalizedNeeds = spec => ({ id: spec.id, stack: 'none', services: [], fixtures: [], apps: [], secrets: [], surfaces: { 'ios-app': { devices: [] } }, scenarios: ['one'], manual: false })
exports.handoffProblem = () => undefined
exports.runScenario = async (spec, scenario, handoff) => {
  const result = { scenario: spec.id + '#' + scenario, surface: handoff.surface, status: 'passed', checkpoints: [] }
  require('fs').writeFileSync(require('path').join(handoff.runDir, 'result.json'), JSON.stringify(result))
  return result
}
`
    )
    writeFileSync(
      join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'),
      "exports.default = { id: 'a/b/c', scenarios: { one: async () => {} } }\n"
    )
    return ts
  }

  /** A stand-in for `op-scotty` that records each call, and fails, so nothing reaches a real API. */
  const fakeOp = () => {
    const bin = join(dir, 'bin')
    mkdirSync(bin, { recursive: true })
    const log = join(dir, 'op.log')
    writeFileSync(
      join(bin, 'op-scotty'),
      `#!/bin/sh\necho "op $*" >>${log}\nexit 1\n`,
      { mode: 0o755 }
    )
    // A key that cannot be made, so `up` stops after its first API calls and comes down again.
    writeFileSync(
      join(bin, 'ssh-keygen'),
      '#!/bin/sh\necho "no keys here" >&2\nexit 1\n',
      { mode: 0o755 }
    )
    return {
      bin,
      calls: () =>
        existsSync(log)
          ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
          : []
    }
  }

  it('reads its flags: values, repeated --app, --accept-goldens lists and switches', () => {
    assert.deepEqual(
      parseFlags([
        'run',
        'f',
        '--app',
        'a=1',
        '--app',
        'b=2',
        '--accept-goldens',
        'x',
        'y',
        '--dry-run',
        '--secrets',
        '-'
      ]),
      {
        words: ['run', 'f'],
        flags: {
          '--app': ['a=1', 'b=2'],
          '--accept-goldens': ['x', 'y'],
          '--dry-run': true,
          '--secrets': '-'
        }
      }
    )
    assert.throws(() => parseFlags(['--scenario']), /--scenario needs a value/)
    assert.throws(
      () => parseFlags(['--stage', 'a', '--stage', 'b']),
      /given twice/
    )
    assert.throws(
      () => parseFlags(['--accept-goldens', '--x']),
      /names at least one value/
    )
    assert.deepEqual(parseApps(['teamstation-ios=app.teamstation.develop']), {
      'teamstation-ios': 'app.teamstation.develop'
    })
    assert.throws(() => parseApps(['nothing']), /--app takes <kind>=<app id>/)
    assert.deepEqual(parseMaxDevices('ios-phone=1,android-phone=1'), {
      'ios-phone': 1,
      'android-phone': 1
    })
    assert.throws(
      () => parseMaxDevices('iphone=1'),
      /--max-devices takes <class>=<count>/
    )
    assert.throws(
      () => parseMaxDevices('ios-phone=one'),
      /--max-devices takes <class>=<count>/
    )
  })

  it('answers usage, and refusals with exit 2', async () => {
    assert.equal(await main([], { print }), 2)
    assert.match(said.at(-1), /^usage: npm run e2e -- run/)
    assert.match(said.at(-1), /\(e2e\/runner\/README\.md\)$/)
    assert.equal(await main(['run', 'f', '--bogus', 'x'], { print }), 2)
    assert.match(said.at(-1), /^blocked: run takes .*not --bogus/)
    assert.equal(
      await main(['run', 'f', '--secrets-file', 'a', '--secrets', '-'], {
        print
      }),
      2
    )
    assert.equal(said.at(-1), `blocked: ${NO_SECRETS_FILE}`)
    assert.equal(
      await main(['stack', 'sideways'], {
        print,
        readStdin: () => '{"mason":"x"}'
      }),
      2
    )
    assert.equal(await main(['goldens', 'pins'], { print }), 2)
    assert.match(said.at(-1), /goldens pins needs --manifest/)
  })

  it('refuses --checkout on every command with the cd message, exit 2, before anything runs', async () => {
    const runSweep = async () => assert.fail('no sweep runs')
    const judgeEval = async () => assert.fail('no judge-eval runs')
    for (const argv of [
      ['run', 'e2e/tests/a.e2e.ts', '--checkout', '/elsewhere/ts'],
      ['sweep', '--checkout', '/elsewhere/ts'],
      ['stack', 'up', '--checkout', '/elsewhere/ts'],
      ['doctor', '--checkout', '/elsewhere/ts'],
      ['goldens', 'prune', '--checkout', '/elsewhere/ts'],
      ['judge-eval', '--checkout', '/elsewhere/ts'],
      ['exec', '--checkout', '/elsewhere/ts', '--', 'true']
    ]) {
      said = []
      assert.equal(
        await main(argv, { print, runSweep, judgeEval }),
        2,
        argv.join(' ')
      )
      assert.deepEqual(said, [
        'blocked: the runner runs the checkout it is in: cd to /elsewhere/ts and run npm run -s e2e there'
      ])
    }
  })

  it("checks the names handed over on stdin and Mason's testing secrets by name, printing no value", async () => {
    const env = {
      HOME: dir,
      MASON_API_KEY: 'mason-key-value-22',
      MASON_URL: 'https://mason.test'
    }
    const present = {
      anthropic: 'anthropic-key-value',
      jev: 'jev-key-value',
      speech: 'speech-key-value',
      googleMaps: 'maps-key-value',
      googlePlaces: 'places-key-value',
      testingSpace: 'AK:space-key-value',
      webcam: 'webcam-url-value',
      gogKeyring: 'keyring-value',
      apns: '{"keyId":"apns-key-value"}',
      devSpace: 'bucket-value/sfo3',
      testingSpaceSite: 'site-value',
      mailbox: 'mailbox-value'
    }
    const mason = fakeSecrets(masonVariants(present, TESTING_SECRETS))
    // Nothing handed over: Mason's rows alone, every one present, exit 0.
    assert.equal(
      await main(['secrets', 'check'], { print, env, fetchFn: mason.fetchFn }),
      0
    )
    assert.deepEqual(said, [
      'Mason https://mason.test (MASON_API_KEY), project teamstation-e2e:',
      ...Object.entries(TESTING_SECRETS).map(
        ([name, masonName]) => `present  ${name} (${masonName})`
      )
    ])
    // Names only: the list, never a variant's contents.
    assert.deepEqual(
      mason.calls.map(call => call.path),
      ['/api/v2/projects/teamstation-e2e/secrets']
    )
    for (const line of said) assert.doesNotMatch(line, /-value/)
    // A name Mason lacks, and one limited to build configs, are said so, and fail the check with exit 2.
    said.length = 0
    const partial = fakeSecrets([
      { id: 1, name: 'ANTHROPIC', value: 'a-value-1' },
      { id: 2, name: 'JEV', configs: ['release'], value: 'j-value-1' }
    ])
    assert.equal(
      await main(['secrets', 'check'], {
        print,
        env,
        fetchFn: partial.fetchFn
      }),
      2
    )
    assert.ok(said.includes('present  anthropic (ANTHROPIC)'))
    assert.ok(said.includes('no default variant: jev (JEV)'))
    assert.ok(said.includes('missing: speech (SPEECH)'))
    assert.equal(
      said.at(-1),
      // The test mailbox is optional: listed as missing above, never failing the check.
      `secrets check: missing ${Object.keys(TESTING_SECRETS)
        .filter(name => name !== 'anthropic' && name !== 'mailbox')
        .join(', ')}`
    )
    assert.ok(said.includes('missing: mailbox (MAILBOX)'))
    // The project unreachable: exit 2, naming the gap.
    said.length = 0
    assert.equal(
      await main(['secrets', 'check'], {
        print,
        env,
        fetchFn: fakeSecrets([], { status: 404 }).fetchFn
      }),
      2
    )
    assert.match(
      said.at(-1),
      /^blocked: mason-gap:testing-secrets: Mason answered 404/
    )
    // No Mason target: exit 2.
    assert.equal(
      await main(['secrets', 'check'], { print, env: { HOME: dir } }),
      2
    )
    assert.equal(
      said.at(-1),
      'blocked: no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
    )
    // A secrets file, even a private one, is refused before Mason is asked: there is none any more.
    said.length = 0
    const asked = mason.calls.length
    const file = secretsFile({ digitalocean: 'd' })
    assert.equal(
      await main(['secrets', 'check', '--secrets-file', file], {
        print,
        env,
        fetchFn: mason.fetchFn
      }),
      2
    )
    assert.equal(said.at(-1), `blocked: ${NO_SECRETS_FILE}`)
    assert.equal(mason.calls.length, asked)
    // Stdin hands names over: the retired ones on their own line, never read; the rest as handed over.
    said.length = 0
    assert.equal(
      await main(['secrets', 'check', '--secrets', '-'], {
        print,
        env,
        fetchFn: mason.fetchFn,
        readStdin: () =>
          JSON.stringify({
            digitalocean: 'd',
            mason: 'mason-handed-value',
            jev: 'jev-handed-value'
          })
      }),
      0
    )
    assert.equal(
      said[0],
      'also supplied, retired (no longer read, never handed out): digitalocean, mason'
    )
    assert.equal(said[1], 'also handed over: jev')
    for (const line of said) assert.doesNotMatch(line, /-value/)
  })

  it('writes pin files from a manifest with no secrets file', async () => {
    const ts = fakeCheckout()
    const manifest = join(dir, 'manifest.json')
    writeFileSync(
      manifest,
      JSON.stringify({
        goldens: { 'a/b/c#one/x/w': { sha256: 'a'.repeat(64) } }
      })
    )
    // Into the runner's checkout: here a fake one, as deps.checkout names it.
    assert.equal(
      await main(['goldens', 'pins', '--manifest', manifest], {
        print,
        checkout: ts
      }),
      0
    )
    assert.equal(
      readFileSync(
        join(
          ts,
          'e2e',
          'goldens',
          'teamstation',
          'a',
          'b',
          'c#one',
          'x',
          'w.sha256'
        ),
        'utf8'
      ),
      `${'a'.repeat(64)}\n`
    )
    assert.ok(existsSync(manifest))
  })

  it('imports, merges, drops and prunes goldens on the testing Space, and blocks without testingSpace before any Space call', async () => {
    const space = fakeSpace()
    const env = {
      HOME: dir,
      MASON_API_KEY: 'mason-key-value-22',
      MASON_URL: 'https://mason.test'
    }
    // The testing Space's key is a testing secret, from Mason; one Mason lacks blocks before any Space call.
    const mason = fakeSecrets([
      { id: 7, name: 'TESTING_SPACE', value: 'AK:SK' }
    ])
    const deps = {
      print,
      env,
      fetchFn: mason.fetchFn,
      spaceClient: options =>
        spaceClient({ ...options, fetchFn: space.fetchFn }),
      config: {
        testingSpace: {
          endpoint: 'https://space.test',
          region: 'sfo3',
          bucket: 'testing-bucket'
        }
      },
      now: () => new Date('2026-11-26T20:00:00Z')
    }
    for (const args of [
      ['import', '--from-store', dir, '--manifest', 'm', '--to', 'develop'],
      ['merge', '--from', 'a', '--to', 'b'],
      ['drop', '--stage', 'a'],
      ['prune']
    ]) {
      assert.equal(
        await main(['goldens', ...args], {
          ...deps,
          fetchFn: fakeSecrets([]).fetchFn
        }),
        2
      )
      assert.equal(
        said.at(-1),
        "blocked: secret testingSpace is not among Mason's teamstation-e2e secrets (TESTING_SPACE)"
      )
    }
    assert.deepEqual(space.calls, [])
    // import, from a checkout's manifest and the old store.
    const ts = fakeCheckout()
    const bytes = Buffer.from('PNG one')
    const sha = sha256Of(bytes)
    mkdirSync(join(dir, 'store', sha.slice(0, 2)), { recursive: true })
    writeFileSync(join(dir, 'store', sha.slice(0, 2), `${sha}.png`), bytes)
    mkdirSync(join(ts, 'e2e', 'goldens'), { recursive: true })
    writeFileSync(
      join(ts, 'e2e', 'goldens', 'manifest.json'),
      JSON.stringify({ goldens: { 'a/b/c#one/x/w': { sha256: sha } } })
    )
    assert.equal(
      await main(
        [
          'goldens',
          'import',
          '--from-store',
          join(dir, 'store'),
          '--manifest',
          join(ts, 'e2e', 'goldens', 'manifest.json'),
          '--to',
          'paul_x'
        ],
        { ...deps, storeReader: () => () => undefined }
      ),
      0
    )
    assert.ok(
      space.objects.has(
        objectKey('paul_x', 'teamstation', 'a/b/c#one/x/w', sha)
      )
    )
    assert.equal(
      await main(
        ['goldens', 'merge', '--from', 'paul_x', '--to', 'develop'],
        deps
      ),
      0
    )
    assert.ok(space.objects.has('promotions/paul_x.json'))
    assert.equal(await main(['goldens', 'drop', '--stage', 'paul_x'], deps), 0)
    assert.equal(await main(['goldens', 'drop', '--stage', 'develop'], deps), 2)
    // prune, with git standing in for the checkout's history: nothing pinned, so develop's object goes.
    const exec = async (_file, args) => ({
      code: 0,
      stdout: args.includes('cat-file') ? '' : '',
      stderr: ''
    })
    assert.equal(
      await main(['goldens', 'prune', '--dry-run'], {
        ...deps,
        exec,
        checkout: ts
      }),
      0
    )
    assert.ok(
      space.objects.has(
        objectKey('develop', 'teamstation', 'a/b/c#one/x/w', sha)
      )
    )
    assert.equal(
      await main(['goldens', 'prune'], { ...deps, exec, checkout: ts }),
      0
    )
    assert.equal(
      space.objects.has(
        objectKey('develop', 'teamstation', 'a/b/c#one/x/w', sha)
      ),
      false
    )
    assert.equal(await main(['goldens', 'sideways'], deps), 2)
    for (const line of said) assert.doesNotMatch(line, /\bSK\b/)
  })

  it("lists the Mason target's devices with each one's node, kind, free or held and TeamStation class", async () => {
    const maestro = fakeMaestro({
      devices: [
        meshDevice('P1', { features: ['camera'] }),
        meshDevice('P2', { trafficShaping: true }),
        { ...meshDevice('S1', { kind: 'simulator' }), capabilities: undefined },
        meshDevice('T1', {
          hub: 'node-b',
          cls: 'apple-tv',
          kind: 'tv',
          lease: { id: 'l' }
        })
      ]
    })
    const env = {
      HOME: dir,
      MASON_API_KEY: 'mason-key-value-22',
      MASON_URL: 'https://mason.test'
    }
    const ready = fakeReadyLocalDaemon()
    const deps = {
      print,
      env,
      readyLocalDaemon: ready,
      loadMasonClient: () => ({
        Mason: {
          connect: async options => {
            maestro.connected = options
            return maestro
          }
        },
        root: '/mason-cli'
      })
    }
    assert.equal(await main(['devices'], deps), 0)
    // The client connected under the command's own Mason homes, in a run directory of its own: never ~/.mason.
    assert.match(
      ready.calls[0].scratch,
      /\/\.config\/teamstation-e2e\/runs\/devices-[^/]+$/
    )
    assert.equal(
      process.env.MASON_DAEMON_HOME,
      join(ready.calls[0].scratch, 'mason', 'daemon')
    )
    assert.deepEqual(maestro.connected, {
      url: 'https://mason.test/api/v2/test-devices',
      token: 'mason-key-value-22'
    })
    // network-shaping is listed for the phone whose listing says trafficShaping: true, and for no other.
    assert.deepEqual(said, [
      'P1@node-m\tnode-m\tphysical\tfree\tios-phone camera\t',
      'P2@node-m\tnode-m\tphysical\tfree\tios-phone network-shaping\t',
      'S1@node-m\tnode-m\tsimulator\tfree\tno class\t',
      'T1@node-b\tnode-b\tphysical\theld\tapple-tv\t'
    ])
    assert.deepEqual(maestro.calls.at(-1), ['close'])
    // The recorded Mason listing: every id `<id>@<node>`.
    const { devices } = JSON.parse(
      readFileSync(new URL('./test/masonDevices.json', import.meta.url), 'utf8')
    )
    said.length = 0
    const recorded = fakeMaestro({ devices })
    assert.equal(
      await main(['devices'], {
        ...deps,
        loadMasonClient: () => ({
          Mason: { connect: async () => recorded },
          root: '/mason-cli'
        })
      }),
      0
    )
    assert.equal(said.length, devices.length)
    assert.ok(
      said.every(
        (line, i) =>
          line ===
          `${devices[i].id}\t${devices[i].id.split('@')[1]}\tphysical\tfree\tno class\t${devices[i].name}`
      )
    )
    // No flags, no secrets file: the target is the caller's environment's.
    said.length = 0
    assert.equal(await main(['devices', '--secrets', '-'], deps), 2)
    assert.equal(said.at(-1), 'blocked: devices takes no flags, not --secrets')
    // No target, and a client that cannot reach one yet: Blocked, exit 2.
    said.length = 0
    assert.equal(
      await main(['devices'], {
        ...deps,
        env: { HOME: dir, MASON_CONFIG: join(dir, 'none.json') }
      }),
      2
    )
    assert.equal(
      said.at(-1),
      'blocked: no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
    )
    const gap = Object.assign(
      new Error('HTTP 404: 404 page not found (DEVICE_NOT_FOUND)'),
      { name: 'MasonError', code: 'DEVICE_NOT_FOUND' }
    )
    assert.equal(
      await main(['devices'], {
        ...deps,
        loadMasonClient: () => ({
          Mason: { connect: async () => Promise.reject(gap) },
          root: '/mason-cli'
        })
      }),
      2
    )
    assert.match(
      said.at(-1),
      /^blocked: mason-gap:js-client-target: the Mason client cannot reach https:\/\/mason.test\/api\/v2\/test-devices yet \(DEVICE_NOT_FOUND: HTTP 404/
    )
    for (const line of said) assert.doesNotMatch(line, /mason-key-value-22/)
  })

  it('lists the devices once a target that is away for one try answers', async () => {
    const maestro = fakeMaestro({ devices: [meshDevice('P1')] })
    const env = {
      HOME: dir,
      MASON_API_KEY: 'mason-key-value-22',
      MASON_URL: 'https://mason.test'
    }
    const away = Object.assign(
      new Error('connect ECONNREFUSED (DAEMON_UNAVAILABLE)'),
      { name: 'MasonError', code: 'DAEMON_UNAVAILABLE' }
    )
    let tries = 0
    const slept = []
    const connect = async () => (++tries === 1 ? Promise.reject(away) : maestro)
    assert.equal(
      await main(['devices'], {
        print,
        env,
        readyLocalDaemon: fakeReadyLocalDaemon(),
        sleep: async ms => slept.push(ms),
        loadMasonClient: () => ({ Mason: { connect }, root: '/mason-cli' })
      }),
      0
    )
    assert.equal(tries, 2)
    assert.deepEqual(slept, [2_000])
    assert.match(
      said[0],
      /^connecting to https:\/\/mason.test\/api\/v2\/test-devices: the hub is away \(DAEMON_UNAVAILABLE/
    )
    assert.deepEqual(said.slice(1), [
      'P1@node-m\tnode-m\tphysical\tfree\tios-phone\t'
    ])
    assert.deepEqual(maestro.calls.at(-1), ['close'])
  })

  it("stack up deploys this checkout's HEAD commit, with or without --label, unless --ref names one", async () => {
    const HEAD = 'c0ffee0123456789c0ffee0123456789c0ffee01'
    const ups = []
    const gitCalls = []
    const deps = {
      print,
      readStdin: () => '{"mason":"m","devSpace":"example-bucket/sfo3"}',
      config: { runsDir: dir, file: 'x' },
      checkout: '/ts',
      exec: async (file, args) => {
        gitCalls.push(args.join(' '))
        return {
          code: 0,
          stdout: args.includes('--abbrev-ref')
            ? 'paul/someBranch\n'
            : `${HEAD}\n`,
          stderr: ''
        }
      },
      stackUp: async (ctx, options) => {
        ups.push(options)
        labels.push(ctx.addressLabel)
        return join(dir, 'handle.json')
      }
    }
    const labels = []
    const up = async (...flags) =>
      await main(['stack', 'up', ...flags, '--secrets', '-'], deps)
    assert.equal(await up(), 0)
    assert.deepEqual([ups[0].ref, ups[0].label], [HEAD, 'some-branch'])
    // The dev Space handed over as the devSpace testing secret, with no --dev-space.
    assert.deepEqual(ups[0].devSpace, {
      bucket: 'example-bucket',
      region: 'sfo3'
    })
    assert.ok(said.includes("dev Space: Mason's DEV_SPACE"))
    assert.equal(said.at(-1), `handle: ${join(dir, 'handle.json')}`)
    // --label keeps the checkout's commit (it once deployed develop) and asks git nothing about the branch.
    gitCalls.length = 0
    assert.equal(await up('--label', 'my-label'), 0)
    assert.deepEqual([ups[1].ref, ups[1].label], [HEAD, 'my-label'])
    assert.deepEqual(gitCalls, [
      '-C /ts rev-parse HEAD',
      '-C /ts ls-remote --heads origin'
    ])
    // --ref wins over the checkout's commit, and git is asked nothing.
    gitCalls.length = 0
    assert.equal(await up('--label', 'my-label', '--ref', 'b'.repeat(40)), 0)
    assert.equal(ups[2].ref, 'b'.repeat(40))
    assert.deepEqual(gitCalls, [])
    // --address-label: the lane label a stack without --name takes its pair with; none by default.
    assert.equal(await up('--address-label', 'lane-a'), 0)
    assert.deepEqual(labels, [undefined, undefined, undefined, 'lane-a'])
  })

  it('stack up refuses an unpushed HEAD before anything is made, naming the push', async () => {
    const HEAD = 'c0ffee0123456789c0ffee0123456789c0ffee01'
    const ups = []
    const deps = {
      print,
      readStdin: () => '{"mason":"m","devSpace":"example-bucket/sfo3"}',
      config: { runsDir: dir, file: 'x' },
      checkout: '/ts',
      exec: async (file, args) => ({
        code: 0,
        stdout: args.includes('ls-remote')
          ? `${'0'.repeat(40)}\trefs/heads/develop\n`
          : args.includes('--abbrev-ref')
            ? 'paul/someBranch\n'
            : `${HEAD}\n`,
        stderr: ''
      }),
      stackUp: async (ctx, options) => {
        ups.push(options)
        return join(dir, 'handle.json')
      }
    }
    assert.equal(await main(['stack', 'up', '--secrets', '-'], deps), 2)
    assert.ok(
      said.includes(
        'blocked: no branch on origin points at HEAD c0ffee0: a stack deploys only a pushed commit, so push it first or name one with --ref'
      ),
      said.join('\n')
    )
    assert.deepEqual(ups, [])
  })

  it('stack up says a failed listing of origin in git’s words, never as an unpushed HEAD', async () => {
    const ups = []
    const deps = {
      print,
      readStdin: () => '{"mason":"m","devSpace":"example-bucket/sfo3"}',
      config: { runsDir: dir, file: 'x' },
      checkout: '/ts',
      exec: async (file, args) =>
        args.includes('ls-remote')
          ? {
              code: 128,
              stdout: '',
              stderr: 'fatal: could not read from remote\n'
            }
          : { code: 0, stdout: `${'c'.repeat(40)}\n`, stderr: '' },
      stackUp: async (ctx, options) => {
        ups.push(options)
        return join(dir, 'handle.json')
      }
    }
    assert.equal(await main(['stack', 'up', '--secrets', '-'], deps), 2)
    assert.equal(
      said.at(-1),
      'blocked: git ls-remote --heads origin failed, so whether HEAD ccccccc is pushed is unknown: fatal: could not read from remote'
    )
    assert.deepEqual(ups, [])
  })

  it("stack's pool context gets a handed testing Space key, and none when nothing was handed", () => {
    const options = given =>
      stackContextOptions({
        given,
        config: { addressPairLabel: 'lane-a', runsDir: dir },
        deps: {
          env: {},
          masonTarget: () => ({ origin: 'https://mason.test', key: 'k' })
        },
        say: () => {}
      })
    assert.equal(options({ testingSpace: 'AK:SK' }).testingSpaceKey, 'AK:SK')
    assert.equal('testingSpaceKey' in options({}), false)
    assert.equal(options({}).addressLabel, 'lane-a')
  })

  it("stack up takes --dev-space over Mason's DEV_SPACE, and without either is Blocked naming DEV_SPACE, making nothing", async () => {
    const env = {
      HOME: dir,
      MASON_API_KEY: 'mason-key-value-22',
      MASON_URL: 'https://mason.test'
    }
    const ups = []
    const deps = fetchFn => ({
      print,
      env,
      fetchFn,
      config: { runsDir: dir, stateDir: join(dir, 'state') },
      checkout: '/ts',
      exec: async () => ({ code: 0, stdout: 'abc\n', stderr: '' }),
      stackUp: async (ctx, options) => {
        ups.push(options.devSpace)
        return join(dir, 'handle.json')
      }
    })
    const mason = fakeSecrets([
      { id: 3, name: 'DEV_SPACE', value: 'mason-bucket/sfo3' }
    ])
    assert.equal(
      await main(['stack', 'up', '--ref', 'develop'], deps(mason.fetchFn)),
      0
    )
    assert.deepEqual(ups, [{ bucket: 'mason-bucket', region: 'sfo3' }])
    for (const line of said) assert.doesNotMatch(line, /mason-bucket/)
    // --dev-space: Mason is not asked.
    const calls = mason.calls.length
    assert.equal(
      await main(
        ['stack', 'up', '--ref', 'develop', '--dev-space', 'given-bucket/nyc3'],
        deps(mason.fetchFn)
      ),
      0
    )
    assert.deepEqual(ups[1], { bucket: 'given-bucket', region: 'nyc3' })
    assert.equal(mason.calls.length, calls)
    // Neither: exit 2, naming the secret.
    said.length = 0
    assert.equal(
      await main(
        ['stack', 'up', '--ref', 'develop'],
        deps(fakeSecrets([]).fetchFn)
      ),
      2
    )
    assert.ok(
      said.some(line =>
        line.includes(
          "secret devSpace is not among Mason's teamstation-e2e secrets (DEV_SPACE)"
        )
      ),
      said.join('\n')
    )
    assert.equal(ups.length, 2)
  })

  it('stack certificates import uploads each <name>.tgz to the testing Space, names only, and refuses a name not in the pool', async () => {
    const from = join(dir, 'bundles')
    mkdirSync(from)
    writeFileSync(join(from, 'pool-01.tgz'), 'private-key-bytes')
    writeFileSync(join(from, 'pool-32.tgz'), 'private-key-bytes')
    const objects = new Map()
    const keys = []
    const deps = {
      print,
      env: { HOME: dir, TS_E2E_CERTIFICATES: join(dir, 'local') },
      readStdin: () => '{"testingSpace":"AK:space-secret"}',
      config: {
        runsDir: dir,
        stateDir: join(dir, 'state'),
        testingSpace: { endpoint: 'https://s', region: 'r', bucket: 'b' }
      },
      spaceClient: ({ key }) => {
        keys.push(key)
        return {
          put: async (name, bytes) => objects.set(name, String(bytes)),
          get: async name => objects.get(name)
        }
      }
    }
    assert.equal(
      await main(
        ['stack', 'certificates', 'import', from, '--secrets', '-'],
        deps
      ),
      0
    )
    // To the testing Space, though TS_E2E_CERTIFICATES names a local store.
    assert.deepEqual(
      [...objects.keys()],
      ['stack-certificates/pool-01.tgz', 'stack-certificates/pool-32.tgz']
    )
    assert.deepEqual(keys, [{ accessKey: 'AK', secretKey: 'space-secret' }])
    assert.equal(existsSync(join(dir, 'local')), false)
    assert.ok(
      said.includes(
        'imported pool-01 to the testing Space (stack-certificates/)'
      )
    )
    assert.equal(said.at(-1), 'imported 2 certificate archive(s)')
    for (const line of said)
      assert.doesNotMatch(line, /private-key|space-secret/)
    // A name not in the pool: exit 2, nothing uploaded.
    writeFileSync(join(from, 'pool-33.tgz'), 'private-key-bytes')
    objects.clear()
    said.length = 0
    assert.equal(
      await main(
        ['stack', 'certificates', 'import', from, '--secrets', '-'],
        deps
      ),
      2
    )
    assert.equal(objects.size, 0)
    assert.ok(
      said.some(line => line.includes('so nothing was imported: pool-33.tgz')),
      said.join('\n')
    )
    // Without a directory: the stack usage.
    said.length = 0
    assert.equal(await main(['stack', 'certificates', 'import'], deps), 2)
    assert.ok(
      said.some(line =>
        line.includes(
          'stack takes up, down <id>, status, prune or certificates import <dir>'
        )
      ),
      said.join('\n')
    )
  })

  it('runs a scenario through the runner', async () => {
    const ts = fakeCheckout()
    const maestro = fakeMaestro()
    const code = await main(
      [
        'run',
        join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'),
        '--surface',
        'ios-app',
        '--run-dir',
        join(dir, 'run')
      ],
      {
        print,
        run: {
          checkout: ts,
          env: {
            HOME: dir,
            MASON_API_KEY: 'mason-key-value-22',
            MASON_URL: 'https://mason.test'
          },
          fetchFn: fakeSecrets([
            { id: 7, name: 'TESTING_SPACE', value: 'a:b-space-key' }
          ]).fetchFn,
          config: {
            runsDir: dir,
            stateDir: join(dir, 'state'),
            ledger: join(dir, 'l'),
            testingSpace: { endpoint: 'https://s', region: 'r', bucket: 'b' },
            aiBudgetUsd: 1,
            mailbox: 'm@example.test',
            seats: {},
            seatCommand: '/seat.sh',
            seatManifest: '/seat.json',
            judgeBudgetUsd: 1
          },
          loadMasonClient: () => ({
            Mason: { connect: async () => maestro },
            root: '/mason-cli'
          }),
          readyLocalDaemon: fakeReadyLocalDaemon(),
          api: async () => ({})
        }
      }
    )
    assert.equal(code, 0)
    assert.equal(
      JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).status,
      'passed'
    )
  })

  describe("the caller's Mason key", () => {
    let mason
    let served
    beforeEach(async () => {
      // The teamstation-e2e project holds no testing secret: a service's key is not supplied.
      mason = startFakeMason({
        pairs: [
          { name: 'pool-01.stacks.example.test', ip: '203.0.113.1' },
          { name: 'pool-07.stacks.example.test', ip: '203.0.113.7' }
        ],
        machines: [{ id: 'tm-a', state: 'ready', labels: [] }],
        testingSecrets: []
      })
      served = await serveFakeMason(mason)
    })
    afterEach(async () => await served.close())

    /** What a child process gets: no Mason key in its environment, and the recording op first on PATH. */
    const childEnv = (op, extra = {}) => {
      const env = {
        ...process.env,
        HOME: dir,
        PATH: `${op.bin}:${process.env.PATH}`,
        TS_E2E_STACKS: join(dir, 'stacks'),
        TS_E2E_LEDGERS: join(dir, 'ledgers'),
        TS_E2E_CERTIFICATES: join(dir, 'certs'),
        MASON_CLI_BIN: fakeInstalledMason(join(dir, 'installed')),
        ...extra
      }
      for (const name of [
        'TS_DO_TOKEN',
        'TS_DO_API_URL',
        'OP_CLI',
        'MASON_API_KEY',
        'MASON_URL'
      ])
        delete env[name]
      return env
    }

    it("reaches Mason with the Mason target's key, never 1Password, on run and stack up; and makes no machine without a target", async () => {
      const op = fakeOp()
      const ts = fakeCheckout()
      // A stray settings file, which nothing reads: the dev Space is --dev-space's, the Mason target the environment's.
      mkdirSync(join(dir, '.config', 'teamstation-e2e'), { recursive: true })
      writeFileSync(
        join(dir, '.config', 'teamstation-e2e', 'local.json'),
        JSON.stringify({
          devSpace: { bucket: 'example-bucket', region: 'sfo3' },
          masonUrl: 'https://elsewhere.example.test'
        })
      )
      // A stack that is up on Mason, for --stack.
      const id = 'e2e-stack-a-20261126-100000'
      writePrivate(join(dir, 'ledgers', `${id}.json`), {
        version: 3,
        id,
        stamp: '20261126-100000',
        state: 'up',
        resources: { machine: { name: id, pool: 'pool-06', id: 'tm-a' } }
      })
      writePrivate(join(dir, 'stacks', `${id}.json`), {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-a',
        services: []
      })
      // No secrets file and nothing on stdin: the Mason key is the target's, MASON_API_KEY with MASON_URL.
      const env = {
        ...childEnv(op),
        MASON_URL: served.url,
        MASON_API_KEY: mason.key
      }

      // The testing Space's key handed over on stdin, as a sweep hands its runs theirs; a retired mason key with it is never read.
      const handed = JSON.stringify({
        testingSpace: 'a:b',
        mason: 'retired-mason-value'
      })
      const ran = await run(
        process.execPath,
        [
          CLI,
          'run',
          FIXTURE,
          '--harness',
          join(ts, 'e2e', 'core', 'harness.ts'),
          '--stack',
          'pool-06',
          '--run-dir',
          join(dir, 'run'),
          '--secrets',
          '-'
        ],
        env,
        handed
      )
      assert.equal(ran.code, 0, ran.stdout + ran.stderr)
      assert.ok(
        mason.calls.some(
          row =>
            row.method === 'GET' && row.path === '/api/v2/test-machines/tm-a'
        )
      )
      assert.doesNotMatch(
        ran.stdout + ran.stderr,
        new RegExp(`${mason.key}|retired-mason-value`)
      )

      // Mason refuses the image's builder: up stops there, after its first Mason calls, and comes down.
      mason.refuse(
        'POST',
        /test-machines$/,
        409,
        'The monthly cloud budget of $200 is spent'
      )
      const before = mason.calls.length
      const up = await run(
        process.execPath,
        [
          CLI,
          'stack',
          'up',
          '--ref',
          'a'.repeat(40),
          '--label',
          'cli-check',
          '--dev-space',
          'example-bucket/sfo3'
        ],
        env
      )
      assert.equal(up.code, 1, up.stdout + up.stderr)
      assert.match(up.stdout, /The monthly cloud budget of \$200 is spent/)
      assert.match(up.stdout, /e2e-stack-cli-check-\d{8}-\d{6}/)
      assert.ok(mason.calls.length > before)
      assert.deepEqual(op.calls(), [])

      // --services real-dictation with no speech key on Mason blocks before any machine call, naming it; google-maps the same.
      const unkeyed = mason.calls.length
      const realUp = await run(
        process.execPath,
        [
          CLI,
          'stack',
          'up',
          '--ref',
          'a'.repeat(40),
          '--services',
          'real-dictation',
          '--dev-space',
          'example-bucket/sfo3'
        ],
        env
      )
      assert.equal(realUp.code, 2, realUp.stdout + realUp.stderr)
      assert.match(
        realUp.stdout,
        /blocked: secret speech is not among Mason's teamstation-e2e secrets \(SPEECH\)/
      )
      const mapsUp = await run(
        process.execPath,
        [
          CLI,
          'stack',
          'up',
          '--ref',
          'a'.repeat(40),
          '--services',
          'google-maps',
          '--dev-space',
          'example-bucket/sfo3'
        ],
        env
      )
      assert.equal(mapsUp.code, 2, mapsUp.stdout + mapsUp.stderr)
      assert.match(
        mapsUp.stdout,
        /blocked: secret googleMaps is not among Mason's teamstation-e2e secrets/
      )
      // Mason was asked for its testing secrets alone: no machine and no Space.
      const machineCalls = () =>
        mason.calls
          .slice(unkeyed)
          .filter(row => !row.path.startsWith('/api/v2/projects/'))
      assert.deepEqual(machineCalls(), [])

      // A secrets file is refused before any Mason call, on run and stack up alike.
      const file = secretsFile({ mason: mason.key })
      const fileRun = await run(
        process.execPath,
        [
          CLI,
          'run',
          FIXTURE,
          '--harness',
          join(ts, 'e2e', 'core', 'harness.ts'),
          '--run-dir',
          join(dir, 'run2'),
          '--secrets-file',
          file
        ],
        env
      )
      assert.equal(fileRun.code, 2)
      assert.match(fileRun.stdout, /blocked: there is no secrets file/)
      const fileUp = await run(
        process.execPath,
        [
          CLI,
          'stack',
          'up',
          '--dev-space',
          'example-bucket/sfo3',
          '--secrets-file',
          file
        ],
        env
      )
      assert.equal(fileUp.code, 2)
      assert.match(fileUp.stdout, /blocked: there is no secrets file/)
      assert.deepEqual(machineCalls(), [])

      // Without a Mason target (no MASON_API_KEY, no mason login config under HOME), stack up makes no machine and says why.
      const untargeted = await run(
        process.execPath,
        [
          CLI,
          'stack',
          'up',
          '--ref',
          'a'.repeat(40),
          '--dev-space',
          'example-bucket/sfo3'
        ],
        childEnv(op)
      )
      assert.notEqual(untargeted.code, 0)
      assert.match(untargeted.stdout, /no Mason key was given: no Mason target/)
      assert.deepEqual(machineCalls(), [])
      assert.deepEqual(op.calls(), [])
    })

    it("lets pool.mjs's own entry, npm run e2e-stack, take its Mason from the environment alone, and never 1Password", async () => {
      const op = fakeOp()
      const env = childEnv(op)
      const keyless = await run(process.execPath, [POOL, 'status'], env)
      assert.equal(keyless.code, 1)
      assert.match(keyless.stdout, /no Mason key was given/)
      const status = await run(process.execPath, [POOL, 'status'], {
        ...env,
        MASON_URL: served.url,
        MASON_API_KEY: mason.key
      })
      assert.equal(status.code, 0, status.stdout + status.stderr)
      assert.match(status.stdout, /^pool-01: free \(203\.0\.113\.1, sfo3\)$/m)
      assert.doesNotMatch(status.stdout, new RegExp(mason.key))
      const usage = await run(process.execPath, [POOL], env)
      assert.equal(usage.code, 2)
      assert.match(
        usage.stdout,
        /^usage: npm run e2e-stack -- up \[--ref <ref>\]/
      )
      assert.deepEqual(op.calls(), [])
    })

    it("brings stacks down, lists them and prunes leftovers through the Mason target's key", async () => {
      const env = {
        HOME: dir,
        TS_E2E_STACKS: join(dir, 'stacks'),
        TS_E2E_LEDGERS: join(dir, 'ledgers'),
        TS_E2E_CERTIFICATES: join(dir, 'certs')
      }
      const machines = masonMachines({
        url: mason.url,
        key: mason.key,
        fetchFn: mason.fetchFn,
        sleep: async () => {},
        pollMs: 0
      })
      const deps = {
        print,
        env,
        masonTarget: () => ({
          origin: mason.url,
          key: mason.key,
          source: 'MASON_API_KEY'
        }),
        poolDeps: {
          machines,
          pollMs: 0,
          confirmTries: 1,
          alive: () => false,
          hostname: 'bench',
          pid: 1,
          exec: async () => ({ code: 0, stdout: '', stderr: '' })
        }
      }
      assert.equal(await main(['stack', 'status'], deps), 0)
      assert.ok(said.some(line => line.startsWith('pool-01: free')))
      assert.equal(await main(['stack', 'prune'], deps), 0)
      assert.equal(said.at(-1), 'nothing to prune')
      const id = 'e2e-stack-old-20261101-000000'
      writePrivate(join(dir, 'ledgers', `${id}.json`), {
        version: 3,
        id,
        stamp: '20261101-000000',
        state: 'removing',
        host: 'elsewhere',
        createdAt: '2026-11-01T00:00:00Z',
        resources: {}
      })
      assert.equal(await main(['stack', 'down', id], deps), 0)
      assert.equal(
        JSON.parse(readFileSync(join(dir, 'ledgers', `${id}.json`), 'utf8'))
          .state,
        'removed'
      )
      assert.equal(await main(['stack', 'down', 'not-a-stack'], deps), 1)
      assert.ok(readdirSync(join(dir, 'ledgers')).length >= 1)
    })
  })
  it('runs a sweep with its flags, K stacks and N browser droplets by default, and refuses a count that is not one', async () => {
    const asked = []
    const runSweep = async (options, deps) => {
      asked.push(options)
      deps.print('swept')
      return { code: 1 }
    }
    // A sweep runs this checkout's HEAD: --ref is refused before anything runs.
    assert.equal(
      await main(['sweep', '--ref', 'paul/x', '--secrets', '-'], {
        runSweep,
        print
      }),
      2
    )
    assert.equal(
      said.at(-1),
      "blocked: a sweep runs this checkout's HEAD, not --ref paul/x: check paul/x out and sweep there"
    )
    assert.deepEqual(asked, [])
    assert.equal(
      await main(
        [
          'sweep',
          '--only',
          'a/b/c#d',
          'a/b/e#f@ios-app',
          '--category',
          'account',
          '--stacks',
          '4',
          '--browser-droplets',
          '0',
          '--app',
          'teamstation-ios=app.x',
          '--secrets',
          '-'
        ],
        { runSweep, print }
      ),
      1
    )
    assert.deepEqual(asked[0], {
      category: 'account',
      only: ['a/b/c#d', 'a/b/e#f@ios-app'],
      stacks: 4,
      names: [],
      browserDroplets: 0,
      stage: undefined,
      acceptGoldens: [],
      label: undefined,
      apps: { 'teamstation-ios': 'app.x' },
      benchIp: undefined,
      size: undefined,
      browserSize: undefined,
      secretsFile: '-'
    })
    assert.ok(said.includes('swept'))
    await main(['sweep', '--secrets', '-'], {
      runSweep,
      print
    })
    await main(
      [
        'sweep',
        '--size',
        's-8vcpu-16gb',
        '--browser-size',
        's-2vcpu-4gb',
        '--secrets',
        '-'
      ],
      { runSweep, print }
    )
    assert.deepEqual(
      [asked.at(-1).size, asked.at(-1).browserSize],
      ['s-8vcpu-16gb', 's-2vcpu-4gb']
    )
    asked.pop()
    // The branch a build is requested on, for a ref that is a commit.
    await main(['sweep', '--build-ref', 'paul/b', '--secrets', '-'], {
      runSweep,
      print
    })
    assert.equal('appAtBuildRef' in asked.at(-1), false)
    assert.equal(asked.pop().buildRef, 'paul/b')
    await main(
      [
        'sweep',
        '--app-at-build-ref',
        '--build-ref',
        'beef000',
        '--secrets',
        '-'
      ],
      { runSweep, print }
    )
    assert.deepEqual(
      [asked.at(-1).buildRef, asked.pop().appAtBuildRef],
      ['beef000', true]
    )
    // A size is checked when it is read, before the sweep makes anything.
    said = []
    assert.equal(
      await main(['sweep', '--browser-size', 'c-8', '--secrets', '-'], {
        runSweep,
        print
      }),
      2
    )
    assert.ok(
      said.some(line =>
        line.startsWith(
          'blocked: --browser-size: c-8 is no size: give a DigitalOcean slug'
        )
      ),
      said.join('\n')
    )
    // A malformed --dev-space is the caller's mistake too: Blocked, exit 2, never a failure.
    assert.equal(
      await main(['sweep', '--dev-space', 'example-bucket', '--secrets', '-'], {
        runSweep,
        print
      }),
      2
    )
    assert.equal(
      said.at(-1),
      'blocked: --dev-space takes <bucket>/<region>, not example-bucket'
    )
    assert.equal(asked.length, 2)
    assert.deepEqual(
      [
        asked[1].stacks,
        asked[1].browserDroplets,
        asked[1].only,
        asked[1].secretsFile
      ],
      // One plain stack unless --stacks or --names asks for more, and no browser droplets unless asked: a browser row leases a Mason browser.
      [1, 0, [], '-']
    )
    // --names alone: the sweep's stacks, plain and with services, take its names.
    await main(['sweep', '--names', 'pool-06', 'pool-07'], {
      runSweep,
      print
    })
    assert.deepEqual(
      [asked[2].stacks, asked[2].names],
      [undefined, ['pool-06', 'pool-07']]
    )
    said = []
    assert.equal(await main(['sweep', '--stacks', '0'], { runSweep, print }), 2)
    assert.ok(
      said.includes('blocked: --stacks is a whole number of at least 1, not 0')
    )
    assert.equal(
      await main(['sweep', '--browser-droplets', 'two'], { runSweep, print }),
      2
    )
    // A browser droplet's runner holds no Mason key: any droplets are refused before the sweep starts.
    asked.length = 0
    assert.equal(
      await main(['sweep', '--browser-droplets', '2'], { runSweep, print }),
      2
    )
    assert.equal(
      said.at(-1),
      "blocked: --browser-droplets: a browser row leases its browser from the Mason mesh, and a browser droplet's runner holds no Mason key; run the sweep without it"
    )
    assert.deepEqual(asked, [])
    // --browser-slots: this sweep's browser rows at once; absent, the settings decide.
    asked.length = 0
    await main(['sweep', '--browser-slots', '1'], {
      runSweep,
      print
    })
    await main(['sweep'], { runSweep, print })
    assert.deepEqual(
      [asked[0].browserSlots, 'browserSlots' in asked[1]],
      [1, false]
    )
    assert.equal(
      await main(['sweep', '--browser-slots', '-1'], { runSweep, print }),
      2
    )
    // A secrets file is refused: there is none any more.
    assert.equal(
      await main(['sweep', '--secrets-file', '/s.json'], { runSweep, print }),
      2
    )
    assert.equal(said.at(-1), `blocked: ${NO_SECRETS_FILE}`)
    assert.equal(
      await main(['sweep', '--surface', 'x'], { runSweep, print }),
      2
    )
  })

  it("has no cloud-spend command: the cloud budget is Mason's", async () => {
    assert.equal(await main(['cloud-spend'], { print }), 2)
    assert.match(said.at(-1), /^usage: npm run e2e -- run <file>/)
    assert.doesNotMatch(said.at(-1), /cloud-spend/)
    // The sweep refuses the maestro-d ref it no longer builds.
    assert.equal(
      await main(['sweep', '--maestro-ref', 'master', '--secrets', '-'], {
        print,
        runSweep: async () => ({ code: 0 })
      }),
      2
    )
    assert.match(said.at(-1), /^blocked: sweep takes .*not --maestro-ref/)
  })

  it('hands --fault and --accept-goldens to the sweep, as run takes them', async () => {
    const asked = []
    const runSweep = async options => {
      asked.push(options)
      return { code: 0 }
    }
    assert.equal(
      await main(
        [
          'sweep',
          '--fault',
          'drop-socket',
          '--accept-goldens',
          'home',
          'menu',
          '--secrets',
          '-'
        ],
        { runSweep, print }
      ),
      0
    )
    assert.deepEqual(
      [asked[0].fault, asked[0].acceptGoldens],
      ['drop-socket', ['home', 'menu']]
    )
    await main(['sweep', '--secrets', '-'], {
      runSweep,
      print
    })
    assert.deepEqual(['fault' in asked[1], asked[1].acceptGoldens], [false, []])
    said = []
    assert.equal(
      await main(['sweep', '--accept-goldens', '--secrets', '-'], {
        runSweep,
        print
      }),
      2
    )
    assert.ok(
      said.includes('blocked: --accept-goldens names at least one value')
    )
  })

  it('hands --exclude-devices to the sweep, to add to the settings, and refuses an id without its hub on sweep and run', async () => {
    const asked = []
    const runSweep = async options => {
      asked.push(options)
      return { code: 0 }
    }
    assert.equal(
      await main(
        [
          'sweep',
          '--exclude-devices',
          'FAKE13PRO01@node-k,FAKEPIXEL801@node-k',
          '--secrets',
          '-'
        ],
        { runSweep, print }
      ),
      0
    )
    assert.deepEqual(asked[0].excludeDevices, [
      'FAKE13PRO01@node-k',
      'FAKEPIXEL801@node-k'
    ])
    await main(['sweep', '--secrets', '-'], {
      runSweep,
      print
    })
    assert.equal('excludeDevices' in asked[1], false)
    said = []
    assert.equal(
      await main(['sweep', '--exclude-devices', 'IPHONE1', '--secrets', '-'], {
        runSweep,
        print
      }),
      2
    )
    assert.ok(
      said.includes(
        'blocked: --exclude-devices takes <id>@<node>,…, not IPHONE1'
      )
    )
    assert.equal(
      await main(
        ['run', 'f', '--exclude-devices', 'A@node-k,B', '--secrets', '-'],
        { print }
      ),
      2
    )
    assert.equal(
      said.at(-1),
      'blocked: --exclude-devices takes <id>@<node>,…, not B'
    )
    assert.equal(asked.length, 2)
  })

  it('hands --app-at-build-ref to the run, and refuses it without --build-ref on run and sweep, and on any other command', async () => {
    const ts = fakeCheckout()
    const run = async flags =>
      await main(
        [
          'run',
          join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'),
          '--surface',
          'ios-app',
          '--run-dir',
          join(dir, 'run'),
          ...flags
        ],
        {
          print,
          run: {
            checkout: ts,
            env: { HOME: dir },
            secrets: {},
            config: {
              runsDir: dir,
              stateDir: join(dir, 'state'),
              ledger: join(dir, 'l')
            }
          }
        }
      )
    await run(['--build-ref', 'beef000', '--app-at-build-ref'])
    assert.ok(
      said.some(line =>
        line.endsWith(' --build-ref beef000 --app-at-build-ref')
      ),
      said.join('\n')
    )
    said.length = 0
    await run(['--build-ref', 'beef000'])
    assert.ok(said.some(line => line.endsWith(' --build-ref beef000')))
    const refused =
      'blocked: --app-at-build-ref needs --build-ref <commit>, the commit the app is built at'
    said.length = 0
    assert.equal(await run(['--app-at-build-ref']), 2)
    assert.equal(said.at(-1), refused)
    const runSweep = async () => assert.fail('swept')
    assert.equal(
      await main(['sweep', '--app-at-build-ref'], { runSweep, print }),
      2
    )
    assert.equal(said.at(-1), refused)
    assert.equal(await main(['devices', '--app-at-build-ref'], { print }), 2)
  })

  it('hands each --lease to the run by its role, refuses a malformed one with exit 2, and none is a flag of the sweep', async () => {
    const ts = fakeCheckout()
    const run = async leases =>
      await main(
        [
          'run',
          join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'),
          '--surface',
          'ios-app',
          '--run-dir',
          join(dir, 'run'),
          ...leases.flatMap(lease => ['--lease', lease])
        ],
        {
          print,
          run: {
            checkout: ts,
            env: { HOME: dir },
            secrets: {},
            config: {
              runsDir: dir,
              stateDir: join(dir, 'state'),
              ledger: join(dir, 'l')
            }
          }
        }
      )
    // The checkout's surface has no device role: the run is handed the leases, and refuses the first.
    assert.equal(
      await run(['a=L42:FAKEPHONE01@node-b', 'b=L43:FAKE13PRO01@node-k']),
      2
    )
    assert.ok(
      said.some(line =>
        line.endsWith(
          ' --lease a=L42:FAKEPHONE01@node-b --lease b=L43:FAKE13PRO01@node-k'
        )
      ),
      said.join('\n')
    )
    assert.ok(
      said.includes(
        'blocked: --lease a=L42:FAKEPHONE01@node-b: ios-app has no device role'
      ),
      said.join('\n')
    )
    said.length = 0
    assert.equal(await run(['L42:FAKEPHONE01']), 2)
    assert.deepEqual(said.slice(-1), [
      'blocked: --lease takes [<role>=]<lease id>:<device id>@<node>, not L42:FAKEPHONE01'
    ])
    assert.ok(!said.some(line => line.startsWith('import ')))
    assert.equal(
      await main(
        ['sweep', '--lease', 'L42:FAKEPHONE01@node-b', '--secrets', '-'],
        { print, runSweep: async () => assert.fail('no sweep') }
      ),
      2
    )
    assert.match(said.at(-1), /^blocked: sweep takes .*not --lease$/)
  })

  it('runs judge-eval with its flags, and refuses a budget that is not above 0', async () => {
    const asked = []
    const judgeEval = async options => {
      asked.push(options)
      return { code: 0 }
    }
    assert.equal(
      await main(
        [
          'judge-eval',
          '--import-from-store',
          '/store',
          '--budget-usd',
          '3',
          '--secrets',
          '-'
        ],
        { judgeEval, print, checkout: '/ts' }
      ),
      0
    )
    assert.deepEqual(asked[0], {
      checkout: '/ts',
      importFromStore: '/store',
      budgetUsd: 3,
      secretsFile: '-'
    })
    assert.equal(
      await main(['judge-eval', '--budget-usd', '0'], {
        judgeEval,
        print
      }),
      2
    )
    assert.equal(
      await main(['judge-eval', '--secrets-file', '/s'], {
        judgeEval,
        print
      }),
      2
    )
    assert.equal(said.at(-1), `blocked: ${NO_SECRETS_FILE}`)
    // Without deps.checkout, the checkout the runner is in.
    await main(['judge-eval'], { judgeEval, print })
    assert.equal(asked[1].budgetUsd, undefined)
    assert.equal(asked[1].checkout, TEAMSTATION_ROOT)
  })
})
