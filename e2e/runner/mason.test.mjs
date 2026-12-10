import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { loadMasonClient } from './load.mjs'
import {
  bundleName,
  connectTarget,
  daemonHome,
  DEFAULT_MASON_URL,
  devicesUrl,
  inProcessHome,
  jsClientGapOf,
  MASON,
  masonCliBin,
  masonCliEnv,
  masonHomesOf,
  masonLaunchEnv,
  masonTarget,
  NO_TARGET,
  nodeMasonDirs,
  originOf,
  pinnedMasonBin,
  readyLocalDaemon,
  realPathOf,
  refuseNodeMason,
  runMasonHomes
} from './mason.mjs'
import { redact } from './secrets.mjs'
import { hubAway, keepMasonProcessEnv, masonError } from './test/fakes.mjs'

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-mason-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const write = (file, value) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  return file
}

/** An environment whose PATH may not be read. */
const noPath = env =>
  new Proxy(env, {
    get(target, name) {
      if (name === 'PATH') throw new Error('PATH was read')
      return Reflect.get(target, name)
    }
  })

describe('the Mason target', () => {
  it('takes MASON_API_KEY, with MASON_URL or the default, and redacts the key from what is printed', () => {
    assert.deepEqual(
      masonTarget({ env: { HOME: dir, MASON_API_KEY: 'mason-key-value-1' } }),
      {
        origin: DEFAULT_MASON_URL,
        key: 'mason-key-value-1',
        source: 'MASON_API_KEY'
      }
    )
    assert.deepEqual(
      masonTarget({
        env: {
          HOME: dir,
          MASON_API_KEY: 'mason-key-value-1',
          MASON_URL: 'http://localhost:8080/some/path/'
        }
      }),
      {
        origin: 'http://localhost:8080',
        key: 'mason-key-value-1',
        source: 'MASON_API_KEY'
      }
    )
    assert.equal(redact('Bearer mason-key-value-1'), 'Bearer <hidden>')
    assert.throws(
      () =>
        masonTarget({
          env: { MASON_API_KEY: 'k-123456789', MASON_URL: 'ftp://x' }
        }),
      /MASON_URL is neither http:\/\/ nor https:\/\//
    )
    assert.throws(
      () => originOf('not a url', 'MASON_URL'),
      /MASON_URL is no URL: not a url/
    )
  })

  it("reads mason login's config: MASON_CONFIG's defaults.test target, then defaults.builds", () => {
    const targets = {
      teamstation: {
        url: 'https://mason.teamstation.app',
        key: 'config-key-test-1'
      },
      builds: { url: 'https://builds.example', key: 'config-key-builds-1' }
    }
    const file = write(join(dir, 'scratch', 'config.json'), {
      version: 1,
      defaults: { test: 'teamstation', builds: 'builds' },
      targets
    })
    assert.deepEqual(masonTarget({ env: { HOME: dir, MASON_CONFIG: file } }), {
      origin: 'https://mason.teamstation.app',
      key: 'config-key-test-1',
      source: `${file}#teamstation`
    })
    write(file, { version: 1, defaults: { builds: 'builds' }, targets })
    assert.deepEqual(masonTarget({ env: { HOME: dir, MASON_CONFIG: file } }), {
      origin: 'https://builds.example',
      key: 'config-key-builds-1',
      source: `${file}#builds`
    })
    assert.equal(redact('config-key-builds-1'), '<hidden>')
    // A default naming no target, or one without a key, is no target.
    write(file, { version: 1, defaults: { test: 'gone' }, targets })
    assert.throws(
      () => masonTarget({ env: { HOME: dir, MASON_CONFIG: file } }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          `${NO_TARGET} (${file} has no target gone with a url and a key)`
    )
    write(file, { version: 1, defaults: {}, targets })
    assert.throws(
      () => masonTarget({ env: { HOME: dir, MASON_CONFIG: file } }),
      /names no defaults.test or defaults.builds target/
    )
  })

  it('takes MASON_TARGET first, as the mason CLI does: the named target, before MASON_API_KEY and the defaults, and says so', () => {
    const targets = {
      teamstation: {
        url: 'https://mason.teamstation.app',
        key: 'config-key-test-2'
      },
      other: { url: 'https://other.example', key: 'config-key-other-2' }
    }
    const file = write(join(dir, 'named', 'config.json'), {
      version: 1,
      defaults: { test: 'teamstation' },
      targets
    })
    assert.deepEqual(
      masonTarget({
        env: { HOME: dir, MASON_CONFIG: file, MASON_TARGET: 'other' }
      }),
      {
        origin: 'https://other.example',
        key: 'config-key-other-2',
        source: `${file}#other (MASON_TARGET)`
      }
    )
    // A MASON_API_KEY beside it is not used, as the CLI does not use it, and the source says so.
    assert.deepEqual(
      masonTarget({
        env: {
          HOME: dir,
          MASON_CONFIG: file,
          MASON_TARGET: 'other',
          MASON_API_KEY: 'mason-key-env-2'
        }
      }),
      {
        origin: 'https://other.example',
        key: 'config-key-other-2',
        source: `${file}#other (MASON_TARGET; MASON_API_KEY not used, as the mason CLI does not)`
      }
    )
    // An empty MASON_TARGET is unset.
    assert.equal(
      masonTarget({ env: { HOME: dir, MASON_CONFIG: file, MASON_TARGET: '' } })
        .source,
      `${file}#teamstation`
    )
    // A name the config lacks, or no config at all, blocks: never another target in its place.
    assert.throws(
      () =>
        masonTarget({
          env: {
            HOME: dir,
            MASON_CONFIG: file,
            MASON_TARGET: 'gone',
            MASON_API_KEY: 'mason-key-env-2'
          }
        }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          `MASON_TARGET is gone, which ${file} has no target of (it has teamstation, other)`
    )
    write(file, { version: 1, defaults: {}, targets: {} })
    assert.throws(
      () =>
        masonTarget({
          env: { HOME: dir, MASON_CONFIG: file, MASON_TARGET: 'gone' }
        }),
      /has no target of \(it has none\)/
    )
    const none = join(dir, 'named', 'none.json')
    assert.throws(
      () =>
        masonTarget({
          env: { HOME: dir, MASON_CONFIG: none, MASON_TARGET: 'other' }
        }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          `MASON_TARGET is other, and ${none} is no client config mason login wrote: run mason login, or unset MASON_TARGET`
    )
  })

  it("reads ~/.mason/config.json under HOME, and counts a Mason node's own config.json as none", () => {
    const home = join(dir, 'home')
    const file = write(join(home, '.mason', 'config.json'), {
      version: 1,
      defaults: { test: 't' },
      targets: { t: { url: 'https://mason.test', key: 'home-key-value-1' } }
    })
    assert.equal(masonTarget({ env: { HOME: home } }).source, `${file}#t`)
    // On a Mason node ~/.mason is the node's data directory: its config.json has no targets.
    write(file, { version: 2, node: { name: 'node-m' }, hub: { port: 7433 } })
    assert.throws(
      () => masonTarget({ env: { HOME: home } }),
      error => error.name === 'Blocked' && error.message === NO_TARGET
    )
    write(file, 'not json')
    assert.throws(
      () => masonTarget({ env: { HOME: home } }),
      error => error.message === NO_TARGET
    )
    // None at all, and an empty MASON_CONFIG file.
    assert.throws(
      () => masonTarget({ env: { HOME: join(dir, 'nobody') } }),
      error => error.message === NO_TARGET
    )
    assert.throws(
      () =>
        masonTarget({
          env: { HOME: home, MASON_CONFIG: write(join(dir, 'empty.json'), '') }
        }),
      error => error.message === NO_TARGET
    )
    assert.equal(
      NO_TARGET,
      'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
    )
  })

  it('refuses a pinned target, never using it unpinned', () => {
    assert.throws(
      () =>
        masonTarget({
          env: { MASON_API_KEY: 'pinned-key-value', MASON_PIN: 'sha256/abc' }
        }),
      error =>
        error.name === 'Blocked' &&
        /^mason-gap:pinned-target: MASON_PIN is set/.test(error.message)
    )
    const file = write(join(dir, 'pinned.json'), {
      version: 1,
      defaults: { test: 'own' },
      targets: {
        own: {
          url: 'https://mason.lan:8443',
          pin: 'sha256/abc',
          key: 'pinned-config-key'
        }
      }
    })
    assert.throws(
      () => masonTarget({ env: { HOME: dir, MASON_CONFIG: file } }),
      error =>
        error.name === 'Blocked' &&
        error.message.startsWith(
          `mason-gap:pinned-target: ${file}#own is pinned`
        )
    )
    assert.equal(redact('pinned-config-key'), '<hidden>')
  })

  it("names the target's test devices", () => {
    assert.equal(
      devicesUrl('https://mason.teamstation.app'),
      'https://mason.teamstation.app/api/v2/test-devices'
    )
    assert.equal(
      devicesUrl('https://mason.test/'),
      'https://mason.test/api/v2/test-devices'
    )
  })
})

describe('the connection to the target', () => {
  const target = { origin: 'https://mason.test', key: 'connect-key-value' }
  // The in-process client's home: this process's MASON_DAEMON_HOME, the run's.
  const home = '/runs/run-1/mason/daemon'
  const env = {
    HOME: '/nobody',
    MASON_DAEMON_HOME: home,
    MASON_CONFIG: '/runs/run-1/mason/config.json'
  }
  const at = { home, env, homedir: () => '/nobody' }

  it("connects only under the run's home: none, another, or one in ~/.mason is refused before the client is asked", async () => {
    const Mason = { connect: async () => assert.fail('never connected') }
    await assert.rejects(
      connectTarget({ Mason, target, env, homedir: () => '/nobody' }),
      error =>
        error.name === 'HarnessFault' &&
        /the run's daemon home is not set/.test(error.message)
    )
    await assert.rejects(
      connectTarget({
        Mason,
        target,
        home,
        env: { HOME: '/nobody' },
        homedir: () => '/nobody'
      }),
      /MASON_DAEMON_HOME \(the in-process Mason client's\) is not set/
    )
    await assert.rejects(
      connectTarget({
        Mason,
        target,
        home: '/runs/run-2/mason/daemon',
        env,
        homedir: () => '/nobody'
      }),
      /not the run's daemon home/
    )
    await assert.rejects(
      connectTarget({
        Mason,
        target,
        home: '/nobody/.mason/daemon',
        env: { HOME: '/nobody', MASON_DAEMON_HOME: '/nobody/.mason/daemon' },
        homedir: () => '/nobody'
      }),
      /on a Mason node that is the node's own engine's/
    )
  })

  it('dials the devices URL with the key and no pin, riding out an outage', async () => {
    const asked = []
    let away = 2
    const Mason = {
      connect: async options => {
        asked.push(options)
        if (away-- > 0) throw hubAway()
        return { connected: true }
      }
    }
    const said = []
    const slept = []
    assert.deepEqual(
      await connectTarget({
        Mason,
        target,
        ...at,
        say: line => said.push(line),
        sleep: async ms => slept.push(ms)
      }),
      { connected: true }
    )
    assert.deepEqual(asked.at(-1), {
      url: 'https://mason.test/api/v2/test-devices',
      token: 'connect-key-value'
    })
    assert.equal(asked.length, 3)
    assert.deepEqual(slept, [2_000, 4_000])
    assert.match(
      said[0],
      /^connecting to https:\/\/mason.test\/api\/v2\/test-devices: the hub is away \(DAEMON_UNAVAILABLE/
    )
    // ride: false asks once, for a caller that rides it out itself.
    away = 1
    await assert.rejects(
      connectTarget({ Mason, target, ...at, ride: false }),
      error => error.code === 'DAEMON_UNAVAILABLE'
    )
  })

  it('is Blocked mason-gap:js-client-target for a redirect, a 404, a page that is no JSON, or USAGE; any other error goes as it is', async () => {
    const answers = [
      // What the live target answered a client from before Mason 377e1cef, which asked its /v1/status: a redirect to its sign-in page.
      masonError('INTERNAL', 'HTTP 303: HTTP 303', 500),
      masonError('DEVICE_NOT_FOUND', 'HTTP 404: 404 page not found', 404),
      new SyntaxError('Unexpected token < in JSON at position 0'),
      Object.assign(new Error('the hub answered a body that is not JSON'), {
        code: 'DAEMON_ERROR'
      }),
      masonError(
        'USAGE',
        'hub: expected host[:port], got "https://mason.test/api/v2/test-devices"',
        400
      )
    ]
    for (const answer of answers) {
      const Mason = { connect: async () => Promise.reject(answer) }
      await assert.rejects(
        connectTarget({
          Mason,
          target,
          ...at,
          sleep: async () => assert.fail('no retry')
        }),
        error =>
          error.name === 'Blocked' &&
          error.message.startsWith(
            'mason-gap:js-client-target: the Mason client cannot reach https://mason.test/api/v2/test-devices yet ('
          )
      )
    }
    const forbidden = masonError('FORBIDDEN', 'bad key', 403)
    await assert.rejects(
      connectTarget({
        Mason: { connect: async () => Promise.reject(forbidden) },
        target,
        ...at
      }),
      error => error === forbidden
    )
    assert.equal(jsClientGapOf(undefined), false)
    assert.equal(jsClientGapOf(masonError('DEVICE_IN_USE', 'held', 409)), false)
  })
})

describe('the pinned mason binary', () => {
  /** A release bundle of the archive's layout: mason-cli-<v>/bin/mason beside mason-cli-<v>/drivers/. */
  const bundle = (version = MASON.version) => {
    const root = join(dir, 'bundle-src')
    write(
      join(root, `mason-cli-${version}`, 'bin', 'mason'),
      '#!/bin/sh\necho mason\n'
    )
    chmodSync(join(root, `mason-cli-${version}`, 'bin', 'mason'), 0o755)
    write(
      join(root, `mason-cli-${version}`, 'drivers', 'ios', 'driver.txt'),
      'ios'
    )
    write(
      join(root, `mason-cli-${version}`, 'drivers', 'android', 'driver.txt'),
      'android'
    )
    const archive = join(dir, 'bundle.tar.gz')
    execFileSync('tar', ['-czf', archive, '-C', root, `mason-cli-${version}`])
    const bytes = readFileSync(archive)
    return { bytes, sha: createHash('sha256').update(bytes).digest('hex') }
  }
  const serving = bytes => {
    const fetched = []
    return {
      fetched,
      fetchFn: async url => {
        fetched.push(url)
        return new Response(bytes, { status: 200 })
      }
    }
  }

  it('pins the release: four platforms, each with its SHA-256', () => {
    assert.equal(MASON.version, '2.3.0')
    assert.deepEqual(
      Object.keys(MASON.sha256).sort(),
      ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'].map(target =>
        bundleName(...target.split('-'))
      )
    )
    for (const sha of Object.values(MASON.sha256))
      assert.match(sha, /^[0-9a-f]{64}$/)
  })

  it('fetches once, checks the SHA-256, unpacks the whole bundle and renames it into place, then reuses it; PATH is never read', async () => {
    const { bytes, sha } = bundle()
    const name = bundleName('darwin', 'arm64')
    const server = serving(bytes)
    const stateDir = join(dir, 'state')
    const said = []
    const bin = await masonCliBin({
      env: noPath({ HOME: dir }),
      stateDir,
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: server.fetchFn,
      sums: { [name]: sha },
      say: line => said.push(line)
    })
    assert.equal(
      bin,
      join(
        stateDir,
        'mason',
        '2.3.0',
        'darwin-arm64',
        'mason-cli-2.3.0',
        'bin',
        'mason'
      )
    )
    assert.ok(
      existsSync(
        join(
          stateDir,
          'mason',
          '2.3.0',
          'darwin-arm64',
          'mason-cli-2.3.0',
          'drivers',
          'ios',
          'driver.txt'
        )
      )
    )
    assert.deepEqual(server.fetched, [
      `https://github.com/EdgeApp/mason/releases/download/v2.3.0/${name}`
    ])
    // Only the bundle's own directory is left beside it: no archive, no unpacking directory.
    assert.deepEqual(readdirSync(join(stateDir, 'mason', '2.3.0')), [
      'darwin-arm64'
    ])
    assert.match(said.at(-1), /SHA-256 checked/)
    // Cached: not fetched again.
    assert.equal(
      await masonCliBin({
        env: noPath({}),
        stateDir,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: server.fetchFn,
        sums: { [name]: sha }
      }),
      bin
    )
    assert.equal(server.fetched.length, 1)
  })

  it('lets two runs fetch at once on a fresh machine: each unpacks in its own directory, the second finds the first bundle in place and leaves its copy, named', async () => {
    const { bytes, sha } = bundle()
    const name = bundleName('darwin', 'arm64')
    const server = serving(bytes)
    const stateDir = join(dir, 'state')
    const said = []
    const fetch = () =>
      masonCliBin({
        env: noPath({}),
        stateDir,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: server.fetchFn,
        sums: { [name]: sha },
        say: line => said.push(line)
      })
    const [one, two] = await Promise.all([fetch(), fetch()])
    assert.equal(one, two)
    assert.equal(server.fetched.length, 2)
    const lost = said.find(line =>
      / put in place by another run; this run's copy is left in /.test(line)
    )
    assert.ok(lost != null, said.join('\n'))
    // Nothing deleted: the bundle, and the copy of the run that lost the rename, which it named.
    const left = readdirSync(join(stateDir, 'mason', '2.3.0')).sort()
    assert.equal(left.length, 2)
    assert.equal(left[0], 'darwin-arm64')
    assert.ok(lost.endsWith(join(stateDir, 'mason', '2.3.0', left[1])), lost)
    // A rename that fails with no whole bundle in place is not swallowed.
    const other = join(dir, 'other')
    const dirOf = join(other, 'mason', '2.3.0', 'darwin-arm64')
    const halfMade = {
      fetchFn: async url => {
        write(join(dirOf, 'stray.txt'), 'x')
        return await server.fetchFn(url)
      }
    }
    await assert.rejects(
      masonCliBin({
        env: noPath({}),
        stateDir: other,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: halfMade.fetchFn,
        sums: { [name]: sha }
      }),
      error => ['ENOTEMPTY', 'EEXIST'].includes(error.code)
    )
  })

  it('is a HarnessFault on a SHA-256 mismatch, unpacking nothing and naming where the download was left', async () => {
    const { bytes } = bundle()
    const name = bundleName('linux', 'x64')
    const stateDir = join(dir, 'state')
    await assert.rejects(
      masonCliBin({
        env: {},
        stateDir,
        platform: 'linux',
        arch: 'x64',
        fetchFn: serving(bytes).fetchFn,
        sums: { [name]: '0'.repeat(64) }
      }),
      error =>
        error.name === 'HarnessFault' &&
        new RegExp(
          `^${name} has SHA-256 [0-9a-f]{64}, not the 0{64} mason.json pins; it is not unpacked, and is left in .*linux-x64\\.unpacking-[^/]+: remove that directory$`
        ).test(error.message)
    )
    const [left] = readdirSync(join(stateDir, 'mason', '2.3.0'))
    assert.match(left, /^linux-x64\.unpacking-/)
    // The download alone: nothing unpacked, and no bundle in place.
    assert.deepEqual(readdirSync(join(stateDir, 'mason', '2.3.0', left)), [
      name
    ])
  })

  it('refuses a bundle without drivers, a platform the release lacks, a failed fetch, and a half-made directory', async () => {
    const stateDir = join(dir, 'state')
    await assert.rejects(
      masonCliBin({
        env: {},
        stateDir,
        platform: 'win32',
        arch: 'x64',
        fetchFn: serving(Buffer.alloc(0)).fetchFn
      }),
      error =>
        error.name === 'Blocked' &&
        /no mason-cli 2.3.0 release for win32-x64/.test(error.message)
    )
    const name = bundleName('darwin', 'arm64')
    await assert.rejects(
      masonCliBin({
        env: {},
        stateDir,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: async () => new Response('', { status: 404 }),
        sums: { [name]: 'x' }
      }),
      /answered 404/
    )
    // A bundle of another layout: no drivers beside its bin.
    const root = join(dir, 'odd')
    write(join(root, 'mason-cli-2.3.0', 'bin', 'mason'), 'x')
    const archive = join(dir, 'odd.tar.gz')
    execFileSync('tar', ['-czf', archive, '-C', root, 'mason-cli-2.3.0'])
    const bytes = readFileSync(archive)
    await assert.rejects(
      masonCliBin({
        env: {},
        stateDir,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: serving(bytes).fetchFn,
        sums: { [name]: createHash('sha256').update(bytes).digest('hex') }
      }),
      error =>
        error.name === 'HarnessFault' &&
        /holds no mason-cli-2.3.0\/bin\/mason with drivers\/ beside it/.test(
          error.message
        )
    )
    // A tar that fails.
    await assert.rejects(
      masonCliBin({
        env: {},
        stateDir,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: serving(bytes).fetchFn,
        sums: { [name]: createHash('sha256').update(bytes).digest('hex') },
        exec: async () => ({ code: 2, stdout: '', stderr: 'tar: broken\n' })
      }),
      /tar -xzf mason-cli-2.3.0-darwin-arm64.tar.gz failed: tar: broken/
    )
    // A directory in place without a whole bundle is named, not overwritten.
    mkdirSync(join(stateDir, 'mason', '2.3.0', 'darwin-arm64'), {
      recursive: true
    })
    await assert.rejects(
      masonCliBin({
        env: {},
        stateDir,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: serving(bytes).fetchFn,
        sums: { [name]: 'x' }
      }),
      error =>
        error.name === 'HarnessFault' &&
        /holds no whole mason-cli 2.3.0 bundle .*remove that directory and run again$/.test(
          error.message
        )
    )
    await assert.rejects(
      masonCliBin({ env: {} }),
      /needs the runner state directory/
    )
  })

  it('takes MASON_CLI_BIN when set, and refuses one with no drivers/ beside its bin/, naming the path', async () => {
    const given = write(
      join(dir, 'given', 'mason-cli-2.3.0', 'bin', 'mason'),
      'x'
    )
    const fetchFn = async () => assert.fail('nothing is fetched')
    await assert.rejects(
      masonCliBin({
        env: noPath({ MASON_CLI_BIN: given }),
        stateDir: dir,
        fetchFn
      }),
      error =>
        error.name === 'HarnessFault' &&
        error.message ===
          `MASON_CLI_BIN ${given} has no drivers/ beside its bin/ (${join(dir, 'given', 'mason-cli-2.3.0', 'drivers')}): a local daemon could drive no simulator or emulator; use a whole mason-cli bundle`
    )
    mkdirSync(join(dir, 'given', 'mason-cli-2.3.0', 'drivers'))
    assert.equal(
      await masonCliBin({
        env: noPath({ MASON_CLI_BIN: given }),
        stateDir: dir,
        fetchFn
      }),
      given
    )
    await assert.rejects(
      masonCliBin({ env: { MASON_CLI_BIN: join(dir, 'none') }, fetchFn }),
      /MASON_CLI_BIN .*none is no file/
    )
  })

  it('pinnedMasonBin resolves the pinned binary once per state directory, and asks again after a failure', async () => {
    const given = write(
      join(dir, 'pinned', 'mason-cli-2.3.0', 'bin', 'mason'),
      'x'
    )
    const env = noPath({ MASON_CLI_BIN: given })
    // No drivers yet: refused, and not remembered.
    await assert.rejects(
      pinnedMasonBin({ env, stateDir: join(dir, 'state-p') }),
      /has no drivers/
    )
    mkdirSync(join(dir, 'pinned', 'mason-cli-2.3.0', 'drivers'))
    const first = pinnedMasonBin({ env, stateDir: join(dir, 'state-p') })
    assert.equal(await first, given)
    assert.equal(
      await pinnedMasonBin({ env, stateDir: join(dir, 'state-p') }),
      given
    )
    // The runner's own state directory when none is named.
    assert.equal(await pinnedMasonBin({ env: { ...env, HOME: dir } }), given)
  })
})

describe("a run's Mason homes", () => {
  // The account's home in these tests is the temporary one: nothing touches the real ~/.mason.
  const homedir = () => dir
  const runner = () => {
    const given = write(join(dir, 'b', 'mason-cli-2.3.0', 'bin', 'mason'), 'x')
    mkdirSync(join(dir, 'b', 'mason-cli-2.3.0', 'drivers'))
    return given
  }

  it("are under the run's scratch directory: daemon (0700), config.json and the CLI's HOME (0700)", () => {
    const scratch = join(dir, 'runs', 'run-1')
    const homes = runMasonHomes({ scratch, env: { HOME: dir }, homedir })
    assert.deepEqual(homes, masonHomesOf(scratch))
    assert.deepEqual(homes, {
      root: join(scratch, 'mason'),
      daemon: join(scratch, 'mason', 'daemon'),
      config: join(scratch, 'mason', 'config.json'),
      cli: join(scratch, 'mason', 'home')
    })
    for (const made of [homes.root, homes.daemon, homes.cli])
      assert.equal(statSync(made).mode & 0o777, 0o700)
    assert.equal(existsSync(homes.config), false)
    assert.deepEqual(masonLaunchEnv(homes), {
      MASON_DAEMON_HOME: homes.daemon,
      MASON_CONFIG: homes.config
    })
    assert.deepEqual(masonCliEnv(homes), {
      MASON_DAEMON_HOME: homes.daemon,
      MASON_CONFIG: homes.config,
      HOME: homes.cli
    })
    assert.equal(
      daemonHome({ scratch, env: { HOME: dir }, homedir }),
      homes.daemon
    )
  })

  it('links the engine build cache to a shared one, once, and keeps a link already there', () => {
    const scratch = join(dir, 'run-c')
    const cache = join(dir, 'state', 'mason', 'cache')
    const homes = runMasonHomes({ scratch, cache, env: { HOME: dir }, homedir })
    assert.equal(realpathSync(join(homes.daemon, 'cache')), realpathSync(cache))
    assert.equal(
      runMasonHomes({ scratch, cache, env: { HOME: dir }, homedir }).daemon,
      homes.daemon
    )
    assert.throws(
      () =>
        runMasonHomes({
          scratch: join(dir, 'run-d'),
          cache: join(dir, '.mason', 'cache'),
          env: { HOME: dir },
          homedir
        }),
      error =>
        error.name === 'HarnessFault' &&
        error.message.startsWith("the Mason engine's build cache is ")
    )
  })

  it('refuses a launch given no home: no scratch directory, or a path unset or relative', () => {
    for (const scratch of [undefined, ''])
      assert.throws(
        () => runMasonHomes({ scratch, env: { HOME: dir }, homedir }),
        error =>
          error.name === 'HarnessFault' &&
          error.message.startsWith(
            "no run directory was given for the run's Mason homes"
          )
      )
    for (const unset of [undefined, ''])
      assert.throws(
        () =>
          refuseNodeMason(unset, 'MASON_DAEMON_HOME', {
            env: { HOME: dir },
            homedir
          }),
        error =>
          error.name === 'HarnessFault' &&
          error.message.startsWith(
            'MASON_DAEMON_HOME is not set: a Mason launch runs only under'
          )
      )
    assert.throws(
      () =>
        refuseNodeMason('rel/home', 'MASON_CONFIG', {
          env: { HOME: dir },
          homedir
        }),
      /^HarnessFault: MASON_CONFIG is rel\/home, no absolute path|MASON_CONFIG is rel\/home, no absolute path/
    )
  })

  it('refuses any home inside ~/.mason, for HOME and the account, symbolic links followed', () => {
    const account = join(dir, 'account')
    mkdirSync(join(dir, '.mason', 'daemon'), { recursive: true })
    mkdirSync(join(account, '.mason'), { recursive: true })
    const opts = { env: { HOME: dir }, homedir: () => account }
    const inside = error =>
      error.name === 'HarnessFault' &&
      error.message.includes("on a Mason node that is the node's own engine's")
    for (const path of [
      join(dir, '.mason'),
      join(dir, '.mason', 'daemon'),
      join(dir, '.mason', 'config.json'),
      join(account, '.mason', 'ssh')
    ])
      assert.throws(
        () => refuseNodeMason(path, 'MASON_DAEMON_HOME', opts),
        inside
      )
    // The run's scratch is ~/.mason: every home under it is refused before anything is made.
    assert.throws(
      () => runMasonHomes({ scratch: join(dir, '.mason'), ...opts }),
      inside
    )
    // A link into ~/.mason is ~/.mason.
    symlinkSync(join(dir, '.mason'), join(dir, 'looks-elsewhere'))
    assert.throws(
      () =>
        refuseNodeMason(
          join(dir, 'looks-elsewhere', 'daemon'),
          'MASON_DAEMON_HOME',
          opts
        ),
      error =>
        inside(error) &&
        error.message.includes(`(${realPathOf(join(dir, '.mason', 'daemon'))})`)
    )
    assert.throws(
      () =>
        runMasonHomes({
          scratch: join(dir, 'looks-elsewhere', 'run-2'),
          ...opts
        }),
      inside
    )
    // ~/.mason-other and a path that only names .mason elsewhere are not it.
    assert.equal(
      refuseNodeMason(
        join(dir, '.mason-other', 'daemon'),
        'MASON_DAEMON_HOME',
        opts
      ),
      join(dir, '.mason-other', 'daemon')
    )
    assert.equal(
      refuseNodeMason(
        join(dir, 'runs', '.mason', 'daemon'),
        'MASON_DAEMON_HOME',
        opts
      ),
      join(dir, 'runs', '.mason', 'daemon')
    )
    assert.deepEqual(nodeMasonDirs({ env: {}, homedir: () => account }), [
      realPathOf(join(account, '.mason'))
    ])
  })

  it("readies this process for the in-process client: MASON_DAEMON_HOME (the run's) and MASON_CLI_BIN set before any connect", async () => {
    const given = runner()
    const setEnv = {}
    const scratch = join(dir, 'run-1')
    const readied = await readyLocalDaemon({
      env: { HOME: dir, MASON_CLI_BIN: given },
      setEnv,
      scratch,
      stateDir: join(dir, 'state'),
      homedir
    })
    const { release, ...answered } = readied
    assert.deepEqual(answered, {
      home: join(scratch, 'mason', 'daemon'),
      homes: masonHomesOf(scratch),
      bin: given
    })
    assert.equal(typeof release, 'function')
    const set = {
      MASON_DAEMON_HOME: join(scratch, 'mason', 'daemon'),
      MASON_CLI_BIN: given,
      MASON_CONFIG: join(scratch, 'mason', 'config.json')
    }
    assert.deepEqual(setEnv, set)
    assert.equal(
      realpathSync(join(readied.home, 'cache')),
      realpathSync(join(dir, 'state', 'mason', 'cache'))
    )
    // A second run of the process's (a sweep's) sets the same values; one that would set others is refused, not let overwrite them.
    await readyLocalDaemon({
      env: { HOME: dir, MASON_CLI_BIN: given },
      setEnv,
      scratch,
      homedir
    })
    await assert.rejects(
      readyLocalDaemon({
        env: { HOME: dir, MASON_CLI_BIN: given },
        setEnv,
        scratch: join(dir, 'elsewhere'),
        homedir
      }),
      error =>
        error.name === 'HarnessFault' &&
        error.message.startsWith(
          `MASON_DAEMON_HOME is ${join(scratch, 'mason', 'daemon')} in this process, and this run's is ${join(dir, 'elsewhere', 'mason', 'daemon')}`
        )
    )
    assert.deepEqual(setEnv, set)
    // No scratch, or one in ~/.mason: refused before the process's environment is touched.
    const untouched = {}
    await assert.rejects(
      readyLocalDaemon({
        env: { HOME: dir, MASON_CLI_BIN: given },
        setEnv: untouched,
        homedir
      }),
      /no run directory was given/
    )
    await assert.rejects(
      readyLocalDaemon({
        env: { HOME: dir, MASON_CLI_BIN: given },
        setEnv: untouched,
        scratch: join(dir, '.mason'),
        homedir
      }),
      /on a Mason node that is the node's own engine's/
    )
    assert.deepEqual(untouched, {})
  })

  it("takes the process's MASON_DAEMON_HOME relative or with a trailing slash as the same home, set resolved; a caller's other one is refused", async () => {
    const given = runner()
    const scratch = join(dir, 'run-r')
    const home = join(scratch, 'mason', 'daemon')
    const relativeHome = relative(process.cwd(), home)
    assert.ok(!isAbsolute(relativeHome))
    for (const spelled of [relativeHome, `./${relativeHome}`, `${home}/`]) {
      const env = {
        HOME: dir,
        MASON_CLI_BIN: given,
        MASON_DAEMON_HOME: spelled
      }
      const readied = await readyLocalDaemon({
        env,
        setEnv: env,
        scratch,
        homedir
      })
      assert.equal(readied.home, home)
      assert.equal(env.MASON_DAEMON_HOME, home)
      // Let go of, the caller's spelling is back.
      readied.release()
      assert.equal(env.MASON_DAEMON_HOME, spelled)
    }
    // A shell's own MASON_DAEMON_HOME (here the node's) is no run's: refused, never used or overwritten.
    const env = {
      HOME: dir,
      MASON_CLI_BIN: given,
      MASON_DAEMON_HOME: join(dir, '.mason', 'daemon')
    }
    await assert.rejects(
      readyLocalDaemon({ env, setEnv: env, scratch, homedir }),
      error =>
        error.name === 'HarnessFault' &&
        error.message.includes(
          'unset MASON_DAEMON_HOME; the runner gives each run its own'
        )
    )
    assert.equal(env.MASON_DAEMON_HOME, join(dir, '.mason', 'daemon'))
  })

  it("gives every daemon the in-process client starts the run's homes and no caller target, and puts the caller's values back once the last run lets go", async () => {
    // The client spawns `mason daemon serve` with this process's environment whole (mason-cli dist/esm/spawn.js), so this test
    // readies the process's own, with a temporary HOME standing in for the caller's: its ~/.mason/config.json holds the caller's target.
    const putBack = keepMasonProcessEnv()
    const homeBefore = process.env.HOME
    const seen = join(dir, 'daemon-env.json')
    const given = write(
      join(dir, 'b', 'mason-cli-2.3.0', 'bin', 'mason'),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.env))' ${JSON.stringify(seen)}\n`
    )
    chmodSync(given, 0o755)
    mkdirSync(join(dir, 'b', 'mason-cli-2.3.0', 'drivers'))
    const callerConfig = write(join(dir, '.mason', 'config.json'), {
      version: 1,
      targets: { callers: { url: 'https://callers.test', key: 'callers-key' } },
      defaults: { test: 'callers' }
    })
    try {
      Object.assign(process.env, {
        HOME: dir,
        MASON_CLI_BIN: given,
        MASON_CONFIG: callerConfig,
        MASON_TARGET: 'callers',
        MASON_PIN: ''
      })
      const scratch = join(dir, 'run-d')
      const homes = masonHomesOf(scratch)
      const first = await readyLocalDaemon({ scratch, homedir })
      // A sweep's second run shares the homes: one hold more.
      const second = await readyLocalDaemon({ scratch, homedir })
      assert.equal(process.env.MASON_CONFIG, homes.config)
      assert.equal('MASON_TARGET' in process.env, false)
      assert.equal('MASON_PIN' in process.env, false)
      assert.equal(inProcessHome(first.home, { homedir }), homes.daemon)
      // The target is still the caller's, from the caller's own client config.
      assert.deepEqual(masonTarget({ env: process.env }), {
        origin: 'https://callers.test',
        key: 'callers-key',
        source: `${callerConfig}#callers (MASON_TARGET)`
      })
      // A daemon the in-process client starts: the run's daemon home and client config, no caller target, the real HOME.
      const { Mason } = loadMasonClient()
      await assert.rejects(
        Mason.connect({ daemon: 'e2e-spawn-env', hub: false })
      )
      const env = JSON.parse(readFileSync(seen, 'utf8'))
      assert.equal(env.MASON_DAEMON_HOME, homes.daemon)
      assert.equal(env.MASON_CONFIG, homes.config)
      assert.equal(env.MASON_CLI_BIN, given)
      assert.equal(env.HOME, dir)
      assert.equal('MASON_TARGET' in env, false)
      assert.equal('MASON_PIN' in env, false)
      // The first run done, the second still holds the homes; the last done, the caller's values are back.
      first.release()
      first.release()
      assert.equal(process.env.MASON_CONFIG, homes.config)
      second.release()
      assert.equal(process.env.MASON_CONFIG, callerConfig)
      assert.equal(process.env.MASON_TARGET, 'callers')
      assert.equal(process.env.MASON_PIN, '')
      assert.equal(process.env.MASON_CLI_BIN, given)
      // So a second lone run of the process, in a scratch of its own, is readied, not refused.
      const next = await readyLocalDaemon({
        scratch: join(dir, 'run-e'),
        homedir
      })
      assert.equal(
        process.env.MASON_DAEMON_HOME,
        join(dir, 'run-e', 'mason', 'daemon')
      )
      next.release()
      assert.equal(process.env.MASON_DAEMON_HOME, undefined)
    } finally {
      putBack()
      process.env.HOME = homeBefore
    }
  })

  it("is the in-process client's only when this process's MASON_DAEMON_HOME is the run's", () => {
    const home = join(dir, 'run-i', 'mason', 'daemon')
    const config = join(dir, 'run-i', 'mason', 'config.json')
    assert.equal(
      inProcessHome(home, {
        env: {
          HOME: dir,
          MASON_DAEMON_HOME: `${home}/`,
          MASON_CONFIG: config,
          MASON_TARGET: '',
          MASON_PIN: ''
        },
        homedir
      }),
      home
    )
    // The process's MASON_CONFIG, which every daemon the client starts reads: unset (Mason's default ~/.mason/config.json), in ~/.mason, or not the run's, refused.
    assert.throws(
      () =>
        inProcessHome(home, {
          env: { HOME: dir, MASON_DAEMON_HOME: home },
          homedir
        }),
      /this process's MASON_CONFIG \(the one a daemon the in-process client starts reads\) is not set/
    )
    assert.throws(
      () =>
        inProcessHome(home, {
          env: {
            HOME: dir,
            MASON_DAEMON_HOME: home,
            MASON_CONFIG: join(dir, '.mason', 'config.json')
          },
          homedir
        }),
      /MASON_CONFIG .*in .*\.mason: on a Mason node/
    )
    assert.throws(
      () =>
        inProcessHome(home, {
          env: {
            HOME: dir,
            MASON_DAEMON_HOME: home,
            MASON_CONFIG: join(dir, 'other', 'config.json')
          },
          homedir
        }),
      /MASON_CONFIG is .*other\/config.json, not the run's .*run-i\/mason\/config.json/
    )
    // A caller's target or pin, which a daemon would inherit, refused.
    for (const name of ['MASON_TARGET', 'MASON_PIN'])
      assert.throws(
        () =>
          inProcessHome(home, {
            env: {
              HOME: dir,
              MASON_DAEMON_HOME: home,
              MASON_CONFIG: config,
              [name]: 'callers'
            },
            homedir
          }),
        new RegExp(
          `this process's ${name} is callers: a daemon the in-process Mason client starts would inherit`
        )
      )
    assert.throws(
      () => inProcessHome(home, { env: { HOME: dir }, homedir }),
      /this process's MASON_DAEMON_HOME \(the in-process Mason client's\) is not set/
    )
    assert.throws(
      () =>
        inProcessHome(home, {
          env: { HOME: dir, MASON_DAEMON_HOME: join(dir, 'other') },
          homedir
        }),
      /is not the run's daemon home|not the run's daemon home/
    )
    assert.throws(
      () =>
        inProcessHome(undefined, {
          env: { HOME: dir, MASON_DAEMON_HOME: home },
          homedir
        }),
      /the run's daemon home is not set/
    )
    assert.throws(
      () =>
        inProcessHome(join(dir, '.mason', 'daemon'), {
          env: { HOME: dir, MASON_DAEMON_HOME: join(dir, '.mason', 'daemon') },
          homedir
        }),
      /in .*\.mason: on a Mason node/
    )
  })
})
