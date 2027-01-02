import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { parseLeases } from './callerLeases.mjs'
import { stopOnSignals } from './cli.mjs'
import { DEFAULTS } from './config.mjs'
import { objectKey, pinFile, sha256Of, spaceClient } from './goldens.mjs'
import { ABANDONED, HeldReleases } from './held.mjs'
import { loadMasonClient, otherCheckout } from './load.mjs'
import { startFakeMason } from './mason/fakeMason.mjs'
import { masonMachines } from './mason/machines.mjs'
import { browserPool, GOLDEN_CHROMIUM_BUILD } from './meshBrowsers.mjs'
import {
  abandonable,
  ABANDONED_LATE,
  attachedElsewhere,
  cloudLabelled,
  cloudPlatformInfo,
  EXIT_CODES,
  findStack,
  handoffShapeProblems,
  installsOf,
  leaseHolder,
  meshGap,
  newRunId,
  runOne,
  stackOfHandle
} from './run.mjs'
import { Blocked } from './secrets.mjs'
import { testingSpace } from './site.mjs'
import { writePrivate } from './stacks/pool.mjs'
import {
  callerLease,
  deviceInUse,
  fakeInstalledMason,
  fakeMaestro,
  fakeMason,
  fakeReadyLocalDaemon,
  fakeSecrets,
  fakeSpace,
  hubAway,
  keepMasonProcessEnv,
  masonVariants,
  meshBrowser,
  meshDevice,
  startFakeTarget
} from './test/fakes.mjs'
import { TESTING_SECRETS } from './testingSecrets.mjs'

const TESTING_SPACE = testingSpace()

/** The Mason target's key, from the caller's environment (mason.mjs), not the secrets. */
const MASON_KEY = 'mason-key-value-22'
/** The build key (project teamstation's), which alone finds, requests and downloads builds. */
const BUILD_KEY = 'build-key-value-24'
const SECRETS = {
  mason: 'mason-machines-value-23',
  testingSpace: 'SPACEACCESS44:space-secret-value-44',
  jev: 'jev-key-value-55',
  anthropic: 'anthropic-key-value-66',
  // Mason's DEV_SPACE: the dev Space a pool stack the run brings up reads its fixtures from.
  devSpace: 'example-bucket/sfo3'
}
const SUITE = {
  directory: 'teamstation',
  parents: { develop: ['master'], '*': ['develop', 'master'] }
}
const COMMIT = 'c0ffee0123456789c0ffee0123456789c0ffee01'
const IOS_BUILD = {
  id: 41,
  app: 'app.teamstation.develop',
  branch: 'paul/newFeature',
  platform: 'ios',
  version: '1.2',
  buildNumber: '7',
  commit: COMMIT,
  download: '/api/v2/builds/41/download'
}
const ANDROID_BUILD = {
  ...IOS_BUILD,
  id: 42,
  platform: 'android',
  download: '/api/v2/builds/42/download'
}

/** A spec's needs as normalizedNeeds answers them. */
const needsOf = (overrides = {}) => ({
  id: 'app-shell/splash/phone-launch',
  stack: 'none',
  services: [],
  fixtures: [],
  apps: ['teamstation-ios'],
  secrets: [],
  surfaces: {
    'ios-app': {
      devices: [{ role: 'app', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  scenarios: ['frames'],
  manual: false,
  ...overrides
})

/** A Chromium build other than the pinned one, and a model of the pinned one, as the mesh lists them. */
const OTHER = String(Number(GOLDEN_CHROMIUM_BUILD) + 1)
const PINNED_MODEL = `Chrome/${GOLDEN_CHROMIUM_BUILD}.0.8127.0`

describe('the runner', () => {
  let dir
  let checkout
  let config
  let env
  let runs
  let space
  let said

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-run-'))
    checkout = join(dir, 'ts')
    mkdirSync(join(checkout, 'e2e'), { recursive: true })
    writeFileSync(join(checkout, 'e2e', 'goldens.json'), JSON.stringify(SUITE))
    env = {
      HOME: dir,
      MASON_API_KEY: MASON_KEY,
      MASON_BUILD_API_KEY: BUILD_KEY,
      MASON_URL: 'https://mason.test',
      TS_E2E_STACKS: join(dir, 'stacks'),
      TS_E2E_LEDGERS: join(dir, 'ledgers'),
      TS_E2E_CERTIFICATES: join(dir, 'certs')
    }
    config = {
      ...DEFAULTS,
      stateDir: join(dir, 'state'),
      ledger: join(dir, 'ledger.jsonl'),
      runsDir: join(dir, 'runs'),
      testingSpace: TESTING_SPACE,
      aiBudgetUsd: 0.75,
      deviceWaitMinutes: 1,
      file: join(dir, 'local.json'),
      seatCommand: join(dir, 'testerSeat.sh'),
      seatManifest: join(dir, 'state', 'seat-manifest.json')
    }
    runs = []
    space = fakeSpace()
    said = []
  })
  // The run's Mason homes the fake readies set this process's MASON_DAEMON_HOME, as the real one does: put back after each test.
  const putBack = keepMasonProcessEnv()
  const ready = fakeReadyLocalDaemon({ bin: '/state/mason/bin/mason' })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    putBack()
  })

  /** The harness entry, recording each call, answering `status`. */
  const harnessOf = ({ status = 'passed', detect, goldens, problem } = {}) => ({
    normalizedNeeds: spec => spec.needs,
    handoffProblem: () => problem,
    runScenario: async (spec, scenario, handoff, live) => {
      runs.push({ spec, scenario, handoff, live })
      const result = {
        scenario: `${spec.id}#${scenario}`,
        surface: handoff.surface,
        status,
        checkpoints: [],
        ...(detect == null ? {} : { detect }),
        ...(goldens == null ? {} : { goldens })
      }
      writeFileSync(join(handoff.runDir, 'result.json'), JSON.stringify(result))
      return result
    }
  })

  /** Everything the runner reaches, faked; `extra` replaces any of it. */
  const depsOf = ({
    needs = needsOf(),
    harness = harnessOf(),
    maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1'), meshBrowser('browser-generic-1')]
    }),
    mason = fakeMason([IOS_BUILD, ANDROID_BUILD]),
    secrets = SECRETS,
    ...extra
  } = {}) => {
    const execCalls = []
    const exec = async (file, args) => {
      execCalls.push([file, ...args])
      if (args.includes('--abbrev-ref'))
        return { code: 0, stdout: 'paul/newFeature\n', stderr: '' }
      return { code: 0, stdout: `${COMMIT}\n`, stderr: '' }
    }
    // The stacks' Mason: the handles' machines, ready.
    const stackMason = startFakeMason({
      machines: ['tm-77', 'tm-78', 'tm-79', 'tm-80'].map(id => ({
        id,
        state: 'ready'
      }))
    })
    const deps = {
      env,
      stackMason,
      machines: masonMachines({
        url: stackMason.url,
        key: stackMason.key,
        fetchFn: stackMason.fetchFn,
        sleep: async () => {},
        pollMs: 0
      }),
      config,
      secrets,
      exec,
      execCalls,
      now: () => new Date('2026-11-26T20:00:00Z'),
      sleep: async () => {},
      print: line => said.push(line),
      stackImageReady: async () => true,
      loadCheckout: () => ({
        checkout,
        spec: {
          id: needs.id,
          needs,
          scenarios: Object.fromEntries(
            needs.scenarios.map(name => [name, async () => {}])
          )
        },
        harness
      }),
      loadMasonClient: () => ({
        Mason: {
          connect: async options => {
            maestro.connected = options
            return maestro
          }
        },
        root: '/mason-cli',
        version: '2.8.0'
      }),
      readied: [],
      readyLocalDaemon: async options => {
        deps.readied.push(options.scratch)
        return await ready({ ...options, scratch: options.scratch })
      },
      spaceClient: options =>
        spaceClient({ ...options, fetchFn: space.fetchFn }),
      fetchFn: mason.fetchFn,
      api: async (method, path) => {
        execCalls.push(['api', method, path])
        return {}
      },
      maestro,
      mason,
      ...extra
    }
    return deps
  }
  const options = extra => ({
    file: join(checkout, 'e2e', 'tests', 'x.e2e.ts'),
    apps: { 'teamstation-ios': 'app.teamstation.develop' },
    runDir: join(dir, 'run'),
    ...extra
  })
  /** Every file the run left in its directory, as one text. */
  const runDirText = () => {
    const walk = folder =>
      readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory()
          ? walk(join(folder, entry.name))
          : [readFileSync(join(folder, entry.name), 'utf8')]
      )
    return walk(join(dir, 'run')).join('\n')
  }

  it("readies the run's own Mason homes before the client connects, and connects under them; none, or one in ~/.mason, connects nothing", async () => {
    const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    const deps = depsOf({ maestro })
    const order = []
    const readied = deps.readyLocalDaemon
    deps.readyLocalDaemon = async ready => {
      order.push(['ready', ready.scratch])
      return await readied(ready)
    }
    deps.loadMasonClient = () => ({
      Mason: {
        connect: async connected => {
          order.push(['connect', process.env.MASON_DAEMON_HOME])
          maestro.connected = connected
          return maestro
        }
      },
      root: '/mason-cli'
    })
    const { code } = await runOne(options({ runId: 'm1' }), deps)
    assert.equal(code, 0, said.join('\n'))
    assert.deepEqual(order.slice(0, 2), [
      ['ready', join(dir, 'run')],
      ['connect', join(dir, 'run', 'mason', 'daemon')]
    ])
    assert.ok(
      said.some(
        line =>
          line ===
          `Mason homes: ${join(dir, 'run', 'mason')} (MASON_DAEMON_HOME ${join(dir, 'run', 'mason', 'daemon')})`
      )
    )
    // The real readying, its scratch in ~/.mason (HOME the test's): refused before anything connects.
    const { readyLocalDaemon } = await import('./mason.mjs')
    for (const scratch of [join(dir, '.mason'), undefined]) {
      const refused = depsOf({
        maestro: fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      })
      refused.readyLocalDaemon = async ready =>
        await readyLocalDaemon({
          ...ready,
          scratch,
          setEnv: {},
          env: { HOME: dir },
          homedir: () => dir
        })
      const { code: failed, result } = await runOne(
        options({ runId: 'm2', runDir: join(dir, 'run-m2') }),
        refused
      )
      assert.equal(failed, 3)
      assert.match(
        result.reason,
        scratch == null
          ? /no run directory was given for the run's Mason homes/
          : /on a Mason node that is the node's own engine's/
      )
      assert.equal(refused.maestro.connected, undefined)
    }
  })

  it('leases a physical device first, installs the Mason build, points it at the stack, runs the scenario with its own client, and releases', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshDevice('SIM1', { kind: 'simulator' }),
        meshDevice('IPHONE1', { hub: 'node-k' })
      ]
    })
    const deps = depsOf({ maestro })
    // A pool stack, up, named by its pool name.
    const id = 'e2e-stack-new-feature-20261126-195000'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195000',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-06' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-06',
      origin: 'https://pool-06.stacks.example.test',
      machine: 'tm-77',
      faults: {
        url: 'https://pool-06.stacks.example.test/__e2e/',
        token: 'fault-token-77'
      },
      services: [],
      pagesOrigin: 'https://pages.pool-06.stacks.example.test'
    })
    const { code, result } = await runOne(options({ stack: 'pool-06' }), deps)
    assert.equal(code, 0)
    assert.equal(result.status, 'passed')
    const [{ handoff, live }] = runs
    // The client the runner connected is the one the harness attaches through.
    // The hub client, watched for an outage: the same client underneath.
    assert.notEqual(live.maestro, maestro)
    assert.equal(live.maestro.calls, maestro.calls)
    assert.deepEqual(maestro.connected, {
      url: 'https://mason.test/api/v2/test-devices',
      token: MASON_KEY
    })
    assert.deepEqual(handoff.devices, {
      app: { id: 'IPHONE1@node-k', deviceClass: 'ios-phone', real: true }
    })
    assert.deepEqual(handoff.apps, {
      'teamstation-ios': 'app.teamstation.develop'
    })
    assert.equal(Object.hasOwn(handoff, 'version'), false)
    assert.equal(handoff.target, 'https://mason.test')
    assert.equal(handoff.aiBudgetUsd, 0.75)
    assert.deepEqual(handoff.stack, {
      kind: 'isolated',
      origin: 'https://pool-06.stacks.example.test',
      control: {
        url: 'https://pool-06.stacks.example.test/__e2e/',
        token: 'fault-token-77'
      },
      services: [],
      pagesOrigin: 'https://pages.pool-06.stacks.example.test',
      handle: join(
        env.TS_E2E_STACKS,
        'e2e-stack-new-feature-20261126-195000.json'
      )
    })
    assert.deepEqual(handoffShapeProblems(handoff), [])
    // The stack's machine was asked after, on the caller's Mason.
    assert.ok(
      deps.stackMason.calls.some(
        call =>
          call.method === 'GET' && call.path === '/api/v2/test-machines/tm-77'
      )
    )
    const steps = maestro.calls
      .map(call => call[0])
      .filter(name => name !== 'devices')
    assert.deepEqual(steps, [
      'lease',
      'attach',
      'installApp',
      'clearState',
      'openLink',
      'killApp',
      'launchApp',
      'release',
      'close'
    ])
    const install = maestro.calls.find(call => call[0] === 'installApp')[2]
    assert.deepEqual(install, {
      url: 'https://mason.test/api/v2/builds/41/download',
      headers: { Authorization: `Bearer ${BUILD_KEY}` },
      appId: 'app.teamstation.develop'
    })
    // The build at the checkout's commit (the handle names none), on the checkout's branch alone: never develop.
    assert.deepEqual(
      deps.mason.calls.map(call =>
        new URL(call.url).searchParams.get('branch')
      ),
      ['paul/newFeature']
    )
    const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
    for (const line of [
      'import ',
      'Mason client @edge.app/mason 2.8.0 from /mason-cli, connected to https://mason.test/api/v2/test-devices (MASON_API_KEY)',
      'app: physical ios-phone IPHONE1@node-k leased',
      'installApp app.teamstation.develop: installed build 41',
      'clearState app.teamstation.develop',
      'openLink teamstation-develop://server?origin=https%3A%2F%2Fpool-06.stacks.example.test',
      'killApp app.teamstation.develop',
      'launchApp app.teamstation.develop',
      'runScenario app-shell/splash/phone-launch#frames',
      'released IPHONE1@node-k'
    ]) {
      assert.ok(log.includes(line), line)
    }
  })

  /** `deps` with git answering `heads` (origin's, name to tip), the tracking branches `holding` the commit asked for, `named` the commit a shortened one names here, and, when `detached`, no branch. */
  const withGit = (
    deps,
    { heads, holding = heads, named, detached = false }
  ) => {
    const exec = deps.exec
    const answer = lines => ({
      code: 0,
      stdout: lines.map(line => `${line}\n`).join(''),
      stderr: ''
    })
    deps.exec = async (file, args) => {
      const ran = await exec(file, args)
      if (args.includes('--verify') && named != null) return answer([named])
      if (detached && args.includes('--abbrev-ref')) return answer(['HEAD'])
      if (args.includes('ls-remote'))
        return answer(
          Object.entries(heads).map(
            ([name, tip]) => `${tip}\trefs/heads/${name}`
          )
        )
      if (args.includes('for-each-ref'))
        return answer(
          Object.entries(holding).map(
            ([name, tip]) => `refs/remotes/origin/${name}\t${tip}\t`
          )
        )
      return ran
    }
    return deps
  }

  describe("the build at the stack's commit", () => {
    const STACK_COMMIT = 'beef000123456789beef000123456789beef0001'
    const OTHER_COMMIT = 'd00d000123456789d00d000123456789d00d0001'
    /** A sweep's stack handle at `commit`. */
    const handleAt = commit => {
      const file = join(dir, 'pool-04.json')
      writeFileSync(
        file,
        JSON.stringify({
          id: 'e2e-stack-x-4',
          name: 'pool-04',
          origin: 'https://pool-04.stacks.example.test',
          services: [],
          ...(commit == null ? {} : { commit })
        })
      )
      return file
    }
    const stackNeeds = () => needsOf({ stack: 'isolated' })

    it("installs the build made at the stack's commit, not the checkout's, and logs both commits", async () => {
      const mason = fakeMason([
        {
          ...IOS_BUILD,
          id: 43,
          commit: STACK_COMMIT,
          download: '/api/v2/builds/43/download'
        },
        IOS_BUILD
      ])
      const deps = depsOf({ needs: stackNeeds(), mason })
      const { code } = await runOne(
        options({ stackHandle: handleAt(STACK_COMMIT) }),
        deps
      )
      assert.equal(code, 0, said.join('\n'))
      assert.equal(
        deps.maestro.calls.find(call => call[0] === 'installApp')[2].url,
        'https://mason.test/api/v2/builds/43/download'
      )
      const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
      assert.ok(
        log.includes(
          'builds: the server at beef000, the app at beef000, the checkout at c0ffee0, looked up on paul/newFeature'
        ),
        log
      )
      assert.ok(
        log.includes(
          'Mason build 43 of app.teamstation.develop (ios, paul/newFeature): 1.2 (7) at beef000, the run needs beef000'
        ),
        log
      )
    })

    it("requests a build with the build key when the ref's build is at another commit, follows the run and installs its build, never asking for develop", async () => {
      const mason = fakeMason(
        [{ ...IOS_BUILD, branch: 'develop', commit: STACK_COMMIT }, IOS_BUILD],
        {
          runs: {
            publishes: [
              {
                ...IOS_BUILD,
                id: 44,
                commit: undefined,
                download: '/api/v2/builds/44/download'
              }
            ]
          }
        }
      )
      const deps = depsOf({ needs: stackNeeds(), mason })
      const { code } = await runOne(
        options({ stackHandle: handleAt(STACK_COMMIT) }),
        deps
      )
      assert.equal(code, 0, said.join('\n'))
      const post = mason.calls.find(call => call.method === 'POST')
      assert.deepEqual(post.body, {
        project: 'teamstation',
        workflow: 'build',
        branch: 'paul/newFeature',
        commit: STACK_COMMIT,
        params: { seat: 'production' }
      })
      // Every builds and runs call with the build key alone; never develop's builds.
      assert.ok(
        mason.calls.every(call => call.authorization === `Bearer ${BUILD_KEY}`)
      )
      assert.ok(
        !mason.calls.some(
          call => new URL(call.url).searchParams.get('branch') === 'develop'
        )
      )
      assert.equal(
        deps.maestro.calls.find(call => call[0] === 'installApp')[2].url,
        'https://mason.test/api/v2/builds/44/download'
      )
      const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
      for (const line of [
        'the Mason build of app.teamstation.develop (ios, paul/newFeature) is at c0ffee0, the run needs beef000: a build is requested',
        'requested Mason run #401 (run-1) of teamstation on paul/newFeature at beef000 (seat production) with MASON_BUILD_API_KEY',
        'Mason run #401 (run-1) of teamstation on paul/newFeature at beef000: succeeded',
        'Mason build 44 of app.teamstation.develop (ios) from Mason run #401 (run-1) of teamstation on paul/newFeature at beef000: 1.2 (7)'
      ])
        assert.ok(log.includes(line), `${line}\n${log}`)
    })

    it('requests a build when Mason has none on the ref; a 403 is Blocked build-trigger-key with no other key tried, and a failed run Blocked with its reason', async () => {
      const published = [
        {
          ...IOS_BUILD,
          id: 45,
          commit: undefined,
          download: '/api/v2/builds/45/download'
        }
      ]
      const made = fakeMason([], { runs: { publishes: published } })
      const deps = depsOf({ needs: stackNeeds(), mason: made })
      assert.equal(
        (await runOne(options({ stackHandle: handleAt(STACK_COMMIT) }), deps))
          .code,
        0,
        said.join('\n')
      )
      assert.equal(
        deps.maestro.calls.find(call => call[0] === 'installApp')[2].url,
        'https://mason.test/api/v2/builds/45/download'
      )

      const refused = fakeMason([], {
        runs: { request: 403, error: 'This key may not request runs' }
      })
      const blocked = depsOf({ needs: stackNeeds(), mason: refused })
      const { code, result } = await runOne(
        options({ stackHandle: handleAt(STACK_COMMIT) }),
        blocked
      )
      assert.equal(code, 2)
      assert.equal(
        result.reason,
        'mason-gap:build-trigger-key: Mason refused the build key (MASON_BUILD_API_KEY) the request of a teamstation build at beef000 (403 This key may not request runs); the key needs the run-request permission on project teamstation, and no other key is used'
      )
      assert.equal(
        refused.calls.filter(call => call.method === 'POST').length,
        1
      )
      assert.ok(
        refused.calls.every(
          call => call.authorization === `Bearer ${BUILD_KEY}`
        )
      )
      // Obtained before any lease: a build Mason will not make never holds a device.
      assert.ok(
        !blocked.maestro.calls.some(call =>
          [
            'lease',
            'lease cloud',
            'attach',
            'createDevice',
            'installApp'
          ].includes(call[0])
        ),
        JSON.stringify(blocked.maestro.calls)
      )

      const failed = fakeMason([], {
        runs: {
          ends: 'failed',
          reason: 'stage archive failed',
          stages: [
            {
              name: 'archive',
              status: 'failed',
              reason: 'the Apple ID session lapsed'
            }
          ]
        }
      })
      const ended = await runOne(
        options({ stackHandle: handleAt(STACK_COMMIT) }),
        depsOf({ needs: stackNeeds(), mason: failed })
      )
      assert.equal(ended.code, 2)
      assert.equal(
        ended.result.reason,
        'Mason run #401 (run-1) of teamstation on paul/newFeature at beef000 ended failed: stage archive failed; stage archive failed: the Apple ID session lapsed'
      )
    })

    it('obtains a build Mason lacks before it leases any device, requesting it on the branch', async () => {
      const mason = fakeMason([], {
        runs: {
          publishes: [
            {
              ...IOS_BUILD,
              id: 46,
              commit: undefined,
              download: '/api/v2/builds/46/download'
            }
          ]
        }
      })
      const deps = depsOf({ needs: stackNeeds(), mason })
      const order = []
      const fetchFn = deps.fetchFn
      deps.fetchFn = async (url, init = {}) => {
        order.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
        return await fetchFn(url, init)
      }
      const lease = deps.maestro.lease
      deps.maestro.lease = async (...args) => {
        order.push('lease')
        return await lease(...args)
      }
      // --build-ref a commit: the checkout's branch is the run's.
      assert.equal(
        (
          await runOne(
            options({
              stackHandle: handleAt(STACK_COMMIT),
              buildRef: STACK_COMMIT
            }),
            deps
          )
        ).code,
        0,
        said.join('\n')
      )
      assert.equal(
        mason.calls.find(call => call.method === 'POST').body.branch,
        'paul/newFeature'
      )
      const lastBuildCall = order.findLastIndex(
        call =>
          call.startsWith('GET /api/v2/builds') || call.includes('/api/v2/runs')
      )
      assert.ok(
        lastBuildCall >= 0 && lastBuildCall < order.indexOf('lease'),
        order.join('\n')
      )
    })

    const PUBLISHES = [
      {
        ...IOS_BUILD,
        id: 48,
        commit: undefined,
        download: '/api/v2/builds/48/download'
      }
    ]

    it("requests the server's commit under its branch's name, in full and once, for a shortened --build-ref and for a detached checkout", async () => {
      const heads = { 'paul/newFeature': STACK_COMMIT, 'paul/b': OTHER_COMMIT }
      for (const [n, { detached, buildRef }] of [
        { detached: false, buildRef: STACK_COMMIT.slice(0, 10) },
        { detached: true, buildRef: undefined }
      ].entries()) {
        const mason = fakeMason([], { runs: { publishes: PUBLISHES } })
        const deps = withGit(depsOf({ needs: stackNeeds(), mason }), {
          heads,
          holding: { 'paul/newFeature': STACK_COMMIT },
          detached
        })
        const { code } = await runOne(
          options({
            stackHandle: handleAt(STACK_COMMIT),
            runDir: join(dir, `named-${n}`),
            buildRef
          }),
          deps
        )
        assert.equal(code, 0, said.join('\n'))
        assert.deepEqual(
          mason.calls
            .filter(call => call.method === 'POST')
            .map(call => [call.body.branch, call.body.commit]),
          [['paul/newFeature', STACK_COMMIT]]
        )
        const git = command =>
          deps.execCalls.filter(call => call.includes(command)).length
        assert.deepEqual([git('ls-remote'), git('for-each-ref')], [1, 1])
      }
    })

    it('blocks a shortened --build-ref that names nothing before it asks Mason for a build, leases or makes a stack', async () => {
      const mason = fakeMason([])
      const deps = withGit(depsOf({ needs: stackNeeds(), mason }), {
        heads: {}
      })
      const { code, result } = await runOne(
        options({
          stackHandle: handleAt(STACK_COMMIT),
          buildRef: 'feed000123'
        }),
        deps
      )
      assert.equal(code, 2)
      assert.match(
        result.reason,
        /^--build-ref feed000123 names no branch on origin/
      )
      assert.deepEqual(mason.calls, [])
      assert.ok(!deps.maestro.calls.some(call => call[0] === 'lease'))
    })

    it("requests a bench kind's run on develop too, when the checkout's own branch has one under way", async () => {
      const mason = fakeMason([], {
        runs: {
          publishes: PUBLISHES,
          underWay: [
            {
              id: 'run-9',
              number: 9,
              workflow: 'build',
              branch: 'paul/newFeature',
              status: 'running',
              commit_sha: OTHER_COMMIT,
              params: {}
            }
          ]
        }
      })
      const deps = withGit(
        depsOf({
          needs: needsOf({
            stack: 'isolated',
            apps: ['teamstation-bench-ios']
          }),
          mason
        }),
        { heads: { 'paul/newFeature': STACK_COMMIT, develop: STACK_COMMIT } }
      )
      const { code } = await runOne(
        options({
          stackHandle: handleAt(STACK_COMMIT),
          buildRef: STACK_COMMIT.slice(0, 10)
        }),
        deps
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(
        mason.calls
          .filter(call => call.method === 'POST')
          .map(call => [call.body.branch, call.body.commit, call.body.params]),
        [['develop', STACK_COMMIT, { chatBench: 'true' }]]
      )
    })

    it('blocks naming --build-ref, leasing nothing and requesting nothing, when a missing build has no branch to be requested on', async () => {
      const mason = fakeMason([], {
        runs: { publishes: [{ ...IOS_BUILD, id: 47, commit: undefined }] }
      })
      const deps = depsOf({ needs: stackNeeds(), mason })
      const exec = deps.exec
      deps.exec = async (file, args) =>
        args.includes('--abbrev-ref')
          ? { code: 0, stdout: 'HEAD\n', stderr: '' }
          : await exec(file, args)
      const { code, result } = await runOne(
        options({ stackHandle: handleAt(STACK_COMMIT) }),
        deps
      )
      assert.equal(code, 2, said.join('\n'))
      assert.match(
        result.reason,
        /a build run is requested only on a branch: no branch on origin it may be requested on holds the commit, and the checkout is detached or on master; push the commit to a branch or check one out \(never master\), or, without --app-at-build-ref, name one with --build-ref <branch>$/
      )
      assert.equal(mason.calls.filter(call => call.method === 'POST').length, 0)
      assert.ok(
        !deps.maestro.calls.some(call => ['lease', 'attach'].includes(call[0])),
        JSON.stringify(deps.maestro.calls)
      )
    })

    it("uses a build at a commit the checkout lacks, and blocks an ordinary and a bench kind's request saying to fetch it, leasing nothing", async () => {
      for (const [apps, builds, code] of [
        [undefined, [{ ...IOS_BUILD, commit: STACK_COMMIT }], 0],
        [undefined, [], 2],
        [['teamstation-bench-ios'], [], 2]
      ]) {
        const mason = fakeMason(builds, { runs: { publishes: PUBLISHES } })
        const deps = withGit(
          depsOf({
            needs:
              apps == null
                ? stackNeeds()
                : needsOf({ stack: 'isolated', apps }),
            mason
          }),
          { heads: { develop: OTHER_COMMIT } }
        )
        const exec = deps.exec
        deps.exec = async (file, args) =>
          args.includes('for-each-ref')
            ? { code: 129, stdout: '', stderr: 'error: no such commit\n' }
            : await exec(file, args)
        said.length = 0
        const ran = await runOne(
          options({
            stackHandle: handleAt(STACK_COMMIT),
            buildRef: STACK_COMMIT
          }),
          deps
        )
        assert.equal(ran.code, code, said.join('\n'))
        assert.ok(
          said.some(line =>
            line.includes('this checkout lacks commit beef000, so which branch')
          ),
          said.join('\n')
        )
        assert.deepEqual(
          mason.calls.filter(call => call.method === 'POST'),
          []
        )
        if (code === 0) continue
        assert.match(
          ran.result.reason,
          /requested (only )?on a branch: this checkout lacks commit beef000, so which branch on origin holds it is not known: fetch the commit and run again$/
        )
        assert.ok(
          !deps.maestro.calls.some(call =>
            ['lease', 'attach'].includes(call[0])
          )
        )
      }
    })

    it('installs the build a sweep handed it, asking Mason for none, and blocks on one the sweep could not obtain before it leases', async () => {
      const mason = fakeMason([])
      const slot = `${STACK_COMMIT}|app.teamstation.develop|ios`
      const handed = depsOf({
        needs: stackNeeds(),
        mason,
        builds: new Map([
          [
            slot,
            Promise.resolve({
              ...IOS_BUILD,
              id: 98,
              commit: STACK_COMMIT,
              url: 'https://mason.test/api/v2/builds/98/download'
            })
          ]
        ])
      })
      assert.equal(
        (await runOne(options({ stackHandle: handleAt(STACK_COMMIT) }), handed))
          .code,
        0,
        said.join('\n')
      )
      assert.equal(
        handed.maestro.calls.find(call => call[0] === 'installApp')[2].url,
        'https://mason.test/api/v2/builds/98/download'
      )
      assert.deepEqual(mason.calls, [])
      const failed = Promise.reject(
        Object.assign(new Error('Mason run #9 ended failed: no'), {
          name: 'Blocked'
        })
      )
      failed.catch(() => undefined)
      const blocked = depsOf({
        needs: stackNeeds(),
        mason,
        builds: new Map([[slot, failed]])
      })
      const { code, result } = await runOne(
        options({
          stackHandle: handleAt(STACK_COMMIT),
          runDir: join(dir, 'r3')
        }),
        blocked
      )
      assert.deepEqual(
        [code, result.reason],
        [2, 'Mason run #9 ended failed: no']
      )
      assert.ok(!blocked.maestro.calls.some(call => call[0] === 'lease'))
    })

    it("looks the build up on --build-ref, and on a detached checkout on its commit, at the checkout's commit when the handle names none", async () => {
      const mason = fakeMason([{ ...IOS_BUILD, branch: 'paul/sweepRef' }])
      const deps = depsOf({ needs: stackNeeds(), mason })
      assert.equal(
        (
          await runOne(
            options({
              stackHandle: handleAt(undefined),
              buildRef: 'paul/sweepRef'
            }),
            deps
          )
        ).code,
        0,
        said.join('\n')
      )
      assert.deepEqual(
        mason.calls.map(call => new URL(call.url).searchParams.get('branch')),
        ['paul/sweepRef']
      )
      // A detached checkout (rev-parse --abbrev-ref answers HEAD): the commit itself, listed on every branch.
      const detached = depsOf({
        needs: stackNeeds(),
        mason: fakeMason([{ ...IOS_BUILD, branch: 'paul/other' }])
      })
      const exec = detached.exec
      detached.exec = async (file, args) =>
        args.includes('--abbrev-ref')
          ? { code: 0, stdout: 'HEAD\n', stderr: '' }
          : await exec(file, args)
      assert.equal(
        (
          await runOne(
            options({
              stackHandle: handleAt(undefined),
              runDir: join(dir, 'r2')
            }),
            detached
          )
        ).code,
        0,
        said.join('\n')
      )
      const query = new URL(detached.mason.calls[0].url).searchParams
      assert.deepEqual([query.get('branch'), query.get('limit')], [null, '500'])
    })

    describe("an app of another commit than the server's", () => {
      const AT = OTHER_COMMIT
      const builtAt = (commit, id, branch = 'develop') => ({
        ...IOS_BUILD,
        id,
        branch,
        commit,
        download: `/api/v2/builds/${id}/download`
      })
      const gitAt = deps =>
        withGit(deps, {
          heads: { develop: AT, 'paul/newFeature': COMMIT },
          holding: { develop: AT },
          named: AT
        })

      it("refuses it, full or short, against a stack's handle or the run's own stack, before a build, a lease or a stack is asked for", async () => {
        let n = 0
        for (const stackHandle of [handleAt(STACK_COMMIT), undefined])
          for (const buildRef of [AT, AT.slice(0, 10)]) {
            const mason = fakeMason([builtAt(AT, 70)], {
              runs: { publishes: PUBLISHES }
            })
            const ups = []
            const deps = gitAt(
              depsOf({
                needs: stackNeeds(),
                mason,
                stackUp: async () => ups.push('up')
              })
            )
            const { code, result } = await runOne(
              options({
                stackHandle,
                buildRef,
                runDir: join(dir, `no-${n++}`)
              }),
              deps
            )
            assert.equal(code, 2, said.join('\n'))
            const server = stackHandle == null ? 'c0ffee0' : 'beef000'
            assert.ok(
              result.reason.startsWith(
                `--build-ref ${buildRef} is at commit d00d000 and the server runs ${server}: `
              ) && result.reason.endsWith('add --app-at-build-ref'),
              result.reason
            )
            assert.deepEqual(mason.calls, [])
            assert.deepEqual(ups, [])
            assert.ok(!deps.maestro.calls.some(call => call[0] === 'lease'))
          }
      })

      it("refuses --accept-goldens and --fault for an app of another commit than the server's, before a build, a lease or a stack is asked for", async () => {
        for (const [given, why] of [
          [
            { acceptGoldens: ['first'] },
            '--accept-goldens pins the screens of the app run'
          ],
          [
            { fault: 'api-hang' },
            '--fault records whether the app run catches it'
          ]
        ])
          for (const stackHandle of [handleAt(STACK_COMMIT), undefined]) {
            const mason = fakeMason([builtAt(AT, 70)])
            const ups = []
            const deps = gitAt(
              depsOf({
                needs: stackNeeds(),
                mason,
                stackUp: async () => ups.push('up')
              })
            )
            const { code, result } = await runOne(
              options({
                stackHandle,
                buildRef: AT,
                appAtBuildRef: true,
                ...given,
                runDir: join(
                  dir,
                  `${Object.keys(given)[0]}-${stackHandle == null}`
                )
              }),
              deps
            )
            assert.equal(code, 2, said.join('\n'))
            assert.equal(
              result.reason,
              `${why}, and --app-at-build-ref runs the app of d00d000 where the server runs ${stackHandle == null ? 'c0ffee0' : 'beef000'}: leave one of them out`
            )
            assert.deepEqual([mason.calls, ups], [[], []])
            assert.ok(!deps.maestro.calls.some(call => call[0] === 'lease'))
          }
      })

      it('lets a run that installs no app name any commit', async () => {
        const { code } = await runOne(
          options({
            apps: {},
            stackHandle: handleAt(STACK_COMMIT),
            buildRef: AT
          }),
          depsOf({
            needs: needsOf({
              stack: 'isolated',
              apps: [],
              surfaces: {
                'web-chromium': {
                  devices: [],
                  browser: { role: 'browser', needs: [] }
                }
              }
            })
          })
        )
        assert.equal(code, 0, said.join('\n'))
      })

      it("installs with --app-at-build-ref the finished build at exactly the commit named, passing over the server's", async () => {
        const mason = fakeMason([
          builtAt(STACK_COMMIT, 71),
          builtAt(AT, 72, 'paul/b')
        ])
        const deps = gitAt(depsOf({ needs: stackNeeds(), mason }))
        const { code } = await runOne(
          options({
            stackHandle: handleAt(STACK_COMMIT),
            buildRef: AT.slice(0, 10),
            appAtBuildRef: true
          }),
          deps
        )
        assert.equal(code, 0, said.join('\n'))
        assert.equal(
          deps.maestro.calls.find(call => call[0] === 'installApp')[2].url,
          'https://mason.test/api/v2/builds/72/download'
        )
        assert.ok(mason.calls.every(call => call.method !== 'POST'))
        assert.deepEqual(
          JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8'))
            .runner.app,
          { commit: AT, serverCommit: STACK_COMMIT }
        )
        const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
        for (const line of [
          ' --build-ref d00d000123 --app-at-build-ref',
          'builds: the server at beef000, the app at d00d000, the checkout at c0ffee0, looked up on d00d000, then develop'
        ])
          assert.ok(log.includes(line), `${line}\n${log}`)
      })

      it('blocks a commit no branch but master holds, on a detached checkout, naming what the flag allows, and requests it once a branch is checked out', async () => {
        for (const [name, detached, kind] of [
          ['none', true, 'teamstation-ios'],
          ['none-bench', true, 'teamstation-bench-ios'],
          ['own', false, 'teamstation-ios']
        ]) {
          const mason = fakeMason([], { runs: { publishes: PUBLISHES } })
          const deps = withGit(
            depsOf({
              needs: needsOf({ stack: 'isolated', apps: [kind] }),
              mason
            }),
            { heads: { master: AT }, detached }
          )
          const { code, result } = await runOne(
            options({
              stackHandle: handleAt(STACK_COMMIT),
              buildRef: AT,
              appAtBuildRef: true,
              runDir: join(dir, name)
            }),
            deps
          )
          const branches = mason.calls
            .filter(call => call.method === 'POST')
            .map(call => call.body.branch)
          assert.equal(code, detached ? 2 : 0, said.join('\n'))
          assert.deepEqual(branches, detached ? [] : ['paul/newFeature'])
          if (detached)
            assert.match(
              result.reason,
              /push the commit to a branch or check one out \(never master\), or, without --app-at-build-ref, name one/
            )
        }
      })

      it('requests the commit named when Mason has no build of it, takes the one a sweep obtained there, and is a harness fault for a build published elsewhere', async () => {
        const runAt = async (name, mason, extra = {}) => {
          const deps = gitAt(depsOf({ needs: stackNeeds(), mason, ...extra }))
          const ran = await runOne(
            options({
              stackHandle: handleAt(STACK_COMMIT),
              buildRef: AT,
              appAtBuildRef: true,
              runDir: join(dir, name)
            }),
            deps
          )
          const posts = mason.calls
            .filter(call => call.method === 'POST')
            .map(call => [call.body.branch, call.body.commit])
          return { ...ran, posts }
        }
        const made = await runAt(
          'made',
          fakeMason([builtAt(STACK_COMMIT, 71)], {
            runs: { publishes: PUBLISHES }
          })
        )
        assert.equal(made.code, 0, said.join('\n'))
        assert.deepEqual(made.posts, [['develop', AT]])
        const wrong = await runAt(
          'wrong',
          fakeMason([], {
            runs: { publishes: [{ ...PUBLISHES[0], commit: STACK_COMMIT }] }
          })
        )
        assert.equal(wrong.code, 3)
        assert.match(
          wrong.result.reason,
          /at beef000, and the run needs d00d000$/
        )
        const handed = fakeMason([])
        const taken = await runAt('handed', handed, {
          builds: new Map([
            [
              `${AT}|app.teamstation.develop|ios`,
              Promise.resolve({
                ...builtAt(AT, 73),
                url: 'https://mason.test/b'
              })
            ]
          ])
        })
        assert.equal(taken.code, 0, said.join('\n'))
        assert.deepEqual(handed.calls, [])
      })
    })
  })

  describe('app variants and two installs', () => {
    const BASELINE = '036a132501ff821fc5fcfe4cf53ec92a48b965bf'
    /** The checkout's baselines.json, pinning the native baseline. */
    const pinBaseline = () =>
      writeFileSync(
        join(checkout, 'e2e', 'baselines.json'),
        JSON.stringify({
          'native-upgrade-baseline': { sha: BASELINE, reason: 'r' }
        })
      )
    /** A harness whose scenario asks the runner's installer for `asks` ([role, kind]) and records what it answered. */
    const installingHarness = asks => ({
      ...harnessOf(),
      runScenario: async (spec, scenario, handoff, live) => {
        runs.push({ spec, scenario, handoff, live })
        const answers = []
        for (const [role, kind] of asks)
          answers.push(await live.installer(role, kind))
        const result = {
          scenario: `${spec.id}#${scenario}`,
          surface: handoff.surface,
          status: 'passed',
          checkpoints: [],
          answers
        }
        writeFileSync(
          join(handoff.runDir, 'result.json'),
          JSON.stringify(result)
        )
        return result
      }
    })
    /** depsOf, with the spec carrying `installs`. */
    const withInstalls = (installs, extra) => {
      const deps = depsOf(extra)
      const loaded = deps.loadCheckout()
      deps.loadCheckout = () => ({
        ...loaded,
        spec: { ...loaded.spec, installs }
      })
      return deps
    }
    const posts = mason =>
      mason.calls.filter(call => call.method === 'POST').map(call => call.body)
    const installs = maestro =>
      maestro.calls
        .filter(call => call[0] === 'installApp')
        .map(call => call[2].url)

    it("needs ids only for the surface's kinds and the unsuffixed ones, and takes a variant kind's id from the table", async () => {
      const needs = needsOf({
        apps: ['button-icons-fixture-ios', 'button-icons-fixture-android']
      })
      const mason = fakeMason([], {
        runs: {
          publishes: [
            {
              id: 61,
              app: 'app.teamstation.app.icons',
              platform: 'ios',
              variant: '',
              version: '1',
              buildNumber: '26120801',
              download: '/api/v2/builds/61/download'
            }
          ]
        }
      })
      const deps = depsOf({ needs, mason })
      const { code } = await runOne(options({ apps: {} }), deps)
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(runs[0].handoff.apps, {
        'button-icons-fixture-ios': 'app.teamstation.app.icons'
      })
      assert.deepEqual(posts(mason), [
        {
          project: 'teamstation',
          branch: 'paul/newFeature',
          workflow: 'icon-fixture',
          params: {},
          commit: COMMIT
        }
      ])
      assert.deepEqual(installs(deps.maestro), [
        'https://mason.test/api/v2/builds/61/download'
      ])
      // A kind with no suffix is still needed on every surface.
      runs.length = 0
      const unsuffixed = await runOne(
        options({ apps: {}, runDir: join(dir, 'r2') }),
        depsOf({
          needs: needsOf({ apps: ['teamstation-ios', 'teamstation-web'] })
        })
      )
      assert.equal(unsuffixed.result.reason, 'no app id for teamstation-ios')
      const web = await runOne(
        options({ runDir: join(dir, 'r3') }),
        depsOf({
          needs: needsOf({ apps: ['teamstation-ios', 'teamstation-web'] })
        })
      )
      assert.equal(web.result.reason, 'no app id for teamstation-web')
    })

    it("installs a spec's bench kind through its own run, never findBuild, and an ordinary kind through findBuild", async () => {
      const needs = needsOf({ apps: ['teamstation-bench-ios'] })
      const mason = fakeMason([IOS_BUILD], {
        runs: {
          publishes: [
            {
              ...IOS_BUILD,
              id: 62,
              commit: undefined,
              buildNumber: '26120802',
              download: '/api/v2/builds/62/download'
            }
          ]
        }
      })
      const deps = depsOf({ needs, mason })
      const { code } = await runOne(options({ apps: {} }), deps)
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(posts(mason), [
        {
          project: 'teamstation',
          branch: 'paul/newFeature',
          workflow: 'build',
          params: { chatBench: 'true' },
          commit: COMMIT
        }
      ])
      // Every builds call is by run: the bench build is never looked up by app and commit.
      assert.ok(
        mason.calls
          .filter(call => new URL(call.url).pathname === '/api/v2/builds')
          .every(call => new URL(call.url).searchParams.get('run') === 'run-1')
      )
      assert.deepEqual(installs(deps.maestro), [
        'https://mason.test/api/v2/builds/62/download'
      ])
      assert.ok(existsSync(join(config.stateDir, 'variant-runs.json')))
      // The ordinary kind: findBuild's lookup by branch, no run requested.
      runs.length = 0
      const plain = fakeMason([IOS_BUILD])
      const ordinary = depsOf({ mason: plain })
      assert.equal(
        (await runOne(options({ runDir: join(dir, 'r2') }), ordinary)).code,
        0
      )
      assert.deepEqual(posts(plain), [])
      assert.equal(
        new URL(plain.calls[0].url).searchParams.get('branch'),
        'paul/newFeature'
      )
      // A simulator takes the run's simulator build.
      runs.length = 0
      const simMason = fakeMason([], {
        runs: {
          publishes: [
            {
              ...IOS_BUILD,
              id: 63,
              commit: undefined,
              variant: 'simulator',
              download: '/api/v2/builds/63/download'
            },
            {
              ...IOS_BUILD,
              id: 64,
              commit: undefined,
              variant: '',
              download: '/api/v2/builds/64/download'
            }
          ]
        }
      })
      const sim = depsOf({
        needs: needsOf({
          apps: ['teamstation-bench-ios'],
          surfaces: {
            'ios-app': {
              devices: [
                { role: 'app', needs: ['ios-phone'], simulator: 'allowed' }
              ]
            }
          }
        }),
        mason: simMason,
        maestro: fakeMaestro({
          devices: [meshDevice('HELD', { lease: { id: 'x' } })],
          catalog: {
            'node-m': {
              ios: {
                runtimes: [{ available: true }],
                deviceTypes: [{ name: 'iPhone 17', productFamily: 'iPhone' }]
              }
            }
          }
        })
      })
      config.stateDir = join(dir, 'state-sim')
      assert.equal(
        (await runOne(options({ apps: {}, runDir: join(dir, 'r3') }), sim))
          .code,
        0,
        said.join('\n')
      )
      assert.deepEqual(installs(sim.maestro), [
        'https://mason.test/api/v2/builds/63/download'
      ])
    })

    it("installs the installs' first kind, finds a newer second build, and hands the harness an installer that puts it over the first, keeping its data", async () => {
      pinBaseline()
      // The baseline run's build is numbered after the branch's ordinary one (made earlier): a fresh run of the branch is requested.
      const published = run => [
        {
          ...IOS_BUILD,
          id:
            run.params.chatBench == null && run.commit_sha === BASELINE
              ? 71
              : 72,
          commit: undefined,
          buildNumber: run.commit_sha === BASELINE ? '26120810' : '26120811',
          download: `/api/v2/builds/${run.commit_sha === BASELINE ? 71 : 72}/download`
        }
      ]
      const mason = fakeMason([IOS_BUILD], { runs: { publishes: published } })
      const deps = withInstalls(
        { frames: { app: ['teamstation-baseline', 'teamstation'] } },
        { mason, harness: installingHarness([['app', 'teamstation']]) }
      )
      const { code, result } = await runOne(options(), deps)
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(posts(mason), [
        {
          project: 'teamstation',
          branch: 'develop',
          workflow: 'build',
          params: { seat: 'production' },
          commit: BASELINE
        },
        {
          project: 'teamstation',
          branch: 'paul/newFeature',
          workflow: 'build',
          params: { seat: 'production' },
          commit: COMMIT
        }
      ])
      assert.deepEqual(installs(deps.maestro), [
        'https://mason.test/api/v2/builds/71/download',
        'https://mason.test/api/v2/builds/72/download'
      ])
      assert.deepEqual(result.answers, [
        {
          appId: 'app.teamstation.develop',
          build: { id: 72, version: '1.2', buildNumber: '26120811' }
        }
      ])
      assert.deepEqual(runs[0].handoff.apps, {
        'teamstation-ios': 'app.teamstation.develop',
        'teamstation-baseline-ios': 'app.teamstation.develop'
      })
      const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
      assert.ok(
        log.includes(
          "teamstation-ios: build 41 (7) is not newer than the first install's 71 (26120810); requesting a fresh run"
        ),
        log
      )
      // The fresh run is requested and followed to its end before the device is leased: no device is held idle while Mason builds.
      const leasedAt = log.indexOf('app: physical ios-phone')
      assert.ok(leasedAt > 0, log)
      const freshEnded = log.search(
        /Mason run #402 \(run-2\) of teamstation on paul\/newFeature at \w+: succeeded/
      )
      assert.ok(freshEnded > 0 && freshEnded < leasedAt, log)
      // A found second build that is newer is reused: one run only, the baseline's.
      runs.length = 0
      const newer = fakeMason([{ ...IOS_BUILD, buildNumber: '26129999' }], {
        runs: { publishes: published }
      })
      const reused = withInstalls(
        { frames: { app: ['teamstation-baseline', 'teamstation'] } },
        { mason: newer, harness: installingHarness([]) }
      )
      config.stateDir = join(dir, 'state-2')
      assert.equal(
        (await runOne(options({ runDir: join(dir, 'r2') }), reused)).code,
        0,
        said.join('\n')
      )
      assert.equal(posts(newer).length, 1)
      assert.equal(typeof runs[0].live.installer, 'function')
    })

    it("requests the fresh second run on the branch of the first install's build, though that branch is busy and develop is free", async () => {
      const underWay = []
      let number = 26120810
      const mason = fakeMason([IOS_BUILD], {
        runs: {
          underWay,
          publishes: run => {
            underWay.push({
              id: 'run-busy',
              number: 9,
              workflow: 'build',
              branch: 'paul/newFeature',
              status: 'running',
              commit_sha: BASELINE,
              params: {}
            })
            return [
              {
                ...IOS_BUILD,
                id: 91,
                commit: undefined,
                buildNumber: String(number++)
              }
            ]
          }
        }
      })
      const deps = withGit(
        withInstalls(
          { frames: { app: ['teamstation-bench', 'teamstation'] } },
          { mason }
        ),
        { heads: { 'paul/newFeature': COMMIT, develop: COMMIT } }
      )
      const { code } = await runOne(options({ buildRef: COMMIT }), deps)
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(
        posts(mason).map(body => [body.branch, body.params]),
        [
          ['paul/newFeature', { chatBench: 'true' }],
          ['paul/newFeature', { seat: 'production' }]
        ]
      )
    })

    it('with --app-at-build-ref requests each variant and the fresh second run at the commit named, and the baseline at its pin', async () => {
      pinBaseline()
      const AT = 'd00d000123456789d00d000123456789d00d0001'
      const handle = join(dir, 'pool-04.json')
      writeFileSync(
        handle,
        JSON.stringify({
          id: 'e2e-stack-x-4',
          name: 'pool-04',
          origin: 'https://pool-04.stacks.example.test',
          services: [],
          commit: COMMIT
        })
      )
      const requested = async (name, first, second) => {
        config.stateDir = join(dir, `state-${name}`)
        let number = 26120810
        const built = id => ({ ...IOS_BUILD, id, commit: undefined })
        const mason = fakeMason(
          [{ ...IOS_BUILD, id: 90, branch: 'develop', commit: AT }],
          {
            runs: {
              publishes: run => [
                {
                  ...built(91),
                  app:
                    run.workflow === 'icon-fixture'
                      ? 'app.teamstation.app.icons'
                      : IOS_BUILD.app,
                  buildNumber: String(number++)
                }
              ]
            }
          }
        )
        const deps = withGit(
          withInstalls(
            { frames: { app: [first, ...(second == null ? [] : [second])] } },
            { needs: needsOf({ stack: 'isolated' }), mason }
          ),
          { heads: { develop: AT }, named: AT }
        )
        const { code } = await runOne(
          options({
            stackHandle: handle,
            buildRef: AT,
            appAtBuildRef: true,
            runDir: join(dir, name)
          }),
          deps
        )
        assert.equal(code, 0, said.join('\n'))
        return posts(mason).map(body => [
          body.workflow,
          body.branch,
          body.commit,
          body.params
        ])
      }
      assert.deepEqual(await requested('bench', 'teamstation-bench'), [
        ['build', 'develop', AT, { chatBench: 'true' }]
      ])
      assert.deepEqual(await requested('icons', 'button-icons-fixture'), [
        ['icon-fixture', 'develop', AT, {}]
      ])
      assert.deepEqual(await requested('stack', 'teamstation-stack'), [
        ['build', 'develop', AT, { seat: 'pool-04.stacks.example.test' }]
      ])
      // The ordinary build found at the commit is no newer than the baseline's: a fresh run, at the commit too.
      assert.deepEqual(
        await requested('fresh', 'teamstation-baseline', 'teamstation'),
        [
          ['build', 'develop', BASELINE, { seat: 'production' }],
          ['build', 'develop', AT, { seat: 'production' }]
        ]
      )
    })

    it('fails before any install when even a fresh second build is not newer, and refuses an installer call for another role or kind', async () => {
      pinBaseline()
      const mason = fakeMason([IOS_BUILD], {
        runs: {
          publishes: run => [
            {
              ...IOS_BUILD,
              id: run.commit_sha === BASELINE ? 81 : 82,
              commit: undefined,
              buildNumber: '26120820'
            }
          ]
        }
      })
      const deps = withInstalls(
        { frames: { app: ['teamstation-baseline', 'teamstation'] } },
        { mason }
      )
      const { code, result } = await runOne(options(), deps)
      assert.equal(code, 3)
      assert.equal(
        result.reason,
        "the second install's build 82 of teamstation-ios (26120820) is not newer than the first's, 81 (26120820): it would install as a downgrade, so nothing was installed"
      )
      assert.deepEqual(installs(deps.maestro), [])
      // On master the fresh run of the ordinary kind is refused, as any variant run is: master's build runs release.
      runs.length = 0
      config.stateDir = join(dir, 'state-master')
      const onMaster = fakeMason([{ ...IOS_BUILD, branch: 'master' }], {
        runs: {
          publishes: [
            { ...IOS_BUILD, id: 81, commit: undefined, buildNumber: '26120820' }
          ]
        }
      })
      const masterRun = await runOne(
        options({ runDir: join(dir, 'r-master'), buildRef: 'master' }),
        withInstalls(
          { frames: { app: ['teamstation-baseline', 'teamstation'] } },
          { mason: onMaster }
        )
      )
      assert.equal(masterRun.code, 2, said.join('\n'))
      assert.match(
        masterRun.result.reason,
        /the run's branch is master, whose build runs release/
      )
      assert.deepEqual(
        posts(onMaster).map(body => body.branch),
        ['develop']
      )
      // The installer refuses a role or kind it holds none for.
      for (const ask of [
        ['phone', 'teamstation'],
        ['app', 'teamstation-bench']
      ]) {
        runs.length = 0
        config.stateDir = join(dir, `state-${ask[0]}-${ask[1]}`)
        const fine = fakeMason([{ ...IOS_BUILD, buildNumber: '26129999' }], {
          runs: {
            publishes: [
              {
                ...IOS_BUILD,
                id: 83,
                commit: undefined,
                buildNumber: '26120830'
              }
            ]
          }
        })
        const asked = withInstalls(
          { frames: { app: ['teamstation-baseline', 'teamstation'] } },
          { mason: fine, harness: installingHarness([ask]) }
        )
        const refused = await runOne(
          options({ runDir: join(dir, `r-${ask.join('-')}`) }),
          asked
        )
        assert.equal(refused.code, 3)
        assert.match(
          refused.result.reason,
          ask[0] === 'phone'
            ? /holds no second install for the phone role \(installs names app\)/
            : /the app role's second install is teamstation, not teamstation-bench/
        )
      }
    })

    it("takes appKindFor's kind for a scenario installs does not name, and points a per-stack kind's run at the stack's host", async () => {
      const deps = withInstalls(
        { other: { app: ['teamstation-baseline', 'teamstation'] } },
        {}
      )
      assert.equal((await runOne(options(), deps)).code, 0, said.join('\n'))
      assert.equal(runs[0].live.installer, undefined)
      assert.deepEqual(installs(deps.maestro), [
        'https://mason.test/api/v2/builds/41/download'
      ])
      runs.length = 0
      const handle = join(dir, 'pool-28.json')
      writeFileSync(
        handle,
        JSON.stringify({
          id: 'e2e-stack-x-28',
          name: 'pool-28',
          origin: 'https://pool-28.stacks.example.test',
          services: [],
          commit: COMMIT
        })
      )
      const mason = fakeMason([], {
        runs: {
          publishes: [
            {
              ...IOS_BUILD,
              id: 91,
              commit: undefined,
              download: '/api/v2/builds/91/download'
            }
          ]
        }
      })
      const stacked = depsOf({
        needs: needsOf({ stack: 'isolated', apps: ['teamstation-stack-ios'] }),
        mason
      })
      assert.equal(
        (
          await runOne(
            options({ apps: {}, stackHandle: handle, runDir: join(dir, 'r2') }),
            stacked
          )
        ).code,
        0,
        said.join('\n')
      )
      assert.deepEqual(posts(mason)[0].params, {
        seat: 'pool-28.stacks.example.test'
      })
      // No stack: the per-stack kind blocks.
      const none = await runOne(
        options({ apps: {}, runDir: join(dir, 'r3') }),
        depsOf({ needs: needsOf({ apps: ['teamstation-stack-ios'] }) })
      )
      assert.match(
        none.result.reason,
        /teamstation-stack-ios is built for the run's stack .* and the run has no stack/
      )
    })

    it("reads the spec's installs: none, a scenario's roles, and a malformed one refused", () => {
      assert.deepEqual(installsOf(undefined, 's'), {})
      assert.deepEqual(installsOf({ other: {} }, 's'), {})
      assert.deepEqual(
        installsOf(
          { s: { phone: ['teamstation-baseline', 'teamstation'] } },
          's'
        ),
        { phone: ['teamstation-baseline', 'teamstation'] }
      )
      assert.throws(
        () => installsOf({ s: ['x'] }, 's'),
        /installs for s is not an object of roles/
      )
      assert.deepEqual(
        installsOf({ s: { phone: ['teamstation-baseline'] } }, 's'),
        { phone: ['teamstation-baseline'] }
      )
      for (const kinds of [
        [],
        ['a', 'b', 'c'],
        ['a-ios', 'b'],
        ['one-android'],
        'a',
        ['a', '']
      ])
        assert.throws(
          () => installsOf({ s: { phone: kinds } }, 's'),
          /one or two kinds, without the platform suffix/,
          JSON.stringify(kinds)
        )
    })
  })

  describe('when the hub is away for a while (DAEMON_UNAVAILABLE, PEER_UNAVAILABLE)', () => {
    /** The Mason client whose `name` calls answer the hub's outage `times` times first. */
    const away = (maestro, name, times, code = 'DAEMON_UNAVAILABLE') => {
      const real = maestro[name]
      let left = times
      maestro[name] = async (...args) => {
        if (left-- > 0) {
          maestro.calls.push([`${name} (away)`])
          throw hubAway(code)
        }
        return await real(...args)
      }
    }
    /** A harness whose scenario attaches its device and runs a step, as TeamStation's does, failing as the harness would on a crash. */
    const stepping = () => ({
      ...harnessOf(),
      runScenario: async (spec, scenario, handoff, live) => {
        runs.push({ spec, scenario, handoff, live })
        let result
        try {
          const device = await live.maestro.attach({
            device: handoff.devices.app.id
          })
          await device.run([{ tapOn: 'Sign in' }])
          result = {
            scenario: `${spec.id}#${scenario}`,
            surface: handoff.surface,
            status: 'passed'
          }
        } catch (error) {
          result = {
            scenario: `${spec.id}#${scenario}`,
            surface: handoff.surface,
            status: 'failed',
            reason: error.message,
            failureKind: 'crash'
          }
        }
        writeFileSync(
          join(handoff.runDir, 'result.json'),
          JSON.stringify(result)
        )
        return result
      }
    })

    it('rides out the connect, the listing and the lease, saying one line for each, and runs the scenario', async () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      away(maestro, 'devices', 2)
      away(maestro, 'lease', 1, 'PEER_UNAVAILABLE')
      let connects = 0
      const slept = []
      const deps = depsOf({
        maestro,
        sleep: async ms => slept.push(ms),
        loadMasonClient: () => ({
          Mason: {
            connect: async () => {
              if (++connects <= 2) throw hubAway()
              return maestro
            }
          },
          root: '/mason-cli'
        })
      })
      const { code, result } = await runOne(options(), deps)
      assert.deepEqual([code, result.status], [0, 'passed'])
      assert.equal(connects, 3)
      assert.deepEqual(
        maestro.calls.filter(call => call[0] === 'lease').map(call => call[1]),
        ['IPHONE1@node-m']
      )
      assert.equal(
        maestro.calls.filter(call => call[0] === 'lease (away)').length,
        1
      )
      assert.deepEqual(slept, [2_000, 4_000, 2_000, 4_000, 2_000])
      const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
      assert.equal(log.match(/the hub is away/g).length, 3)
      assert.ok(
        log.includes(
          'connecting to https://mason.test/api/v2/test-devices: the hub is away (DAEMON_UNAVAILABLE: '
        )
      )
      assert.ok(
        log.includes('the hub lease: the hub is away (PEER_UNAVAILABLE: ')
      )
    })

    it("notes each outage it rode out, and how long it took, on the sweep's registry for the run, for a row past its ceiling", async () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      away(maestro, 'lease', 1, 'PEER_UNAVAILABLE')
      away(maestro, 'devices', 1)
      const held = new HeldReleases()
      const { code } = await runOne(options(), depsOf({ maestro, held }))
      assert.equal(code, 0)
      assert.deepEqual(
        held.outages.map(outage => [
          outage.code,
          outage.call,
          outage.ms >= 2_000
        ]),
        [
          ['DAEMON_UNAVAILABLE', 'the hub devices', true],
          ['PEER_UNAVAILABLE', 'the hub lease', true]
        ]
      )
      assert.equal(held.phase, 'scenario')
      // Two blips of seconds do not explain a ceiling of minutes; they would one of seconds, named in the phase the run was in.
      assert.equal(held.outageAt(30 * 60_000), undefined)
      assert.deepEqual(held.outageAt(20_000), {
        code: 'DAEMON_UNAVAILABLE',
        call: 'the hub devices',
        during: 'scenario'
      })
    })

    it('is a harness-error naming the hub, not a failure of the scenario, when a step meets the outage mid-way; the step is not sent again', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        failures: { run: [hubAway()] }
      })
      const { code, result } = await runOne(
        options(),
        depsOf({
          maestro,
          harness: stepping(),
          sleep: async () => assert.fail('a step is not retried')
        })
      )
      assert.equal(code, 3)
      assert.equal(result.status, 'harness-error')
      assert.match(
        result.reason,
        /^the hub was away \(DAEMON_UNAVAILABLE\) during the hub device IPHONE1@node-m run, away mid-step, which is not sent again: daemon http:\/\/localhost:7433: connect ECONNREFUSED \(DAEMON_UNAVAILABLE\)$/
      )
      assert.deepEqual(result.runner.hubOutage, {
        code: 'DAEMON_UNAVAILABLE',
        call: 'the hub device IPHONE1@node-m run',
        during: 'scenario'
      })
      assert.equal(maestro.calls.filter(call => call[0] === 'run').length, 1)
      const written = JSON.parse(
        readFileSync(join(dir, 'run', 'result.json'), 'utf8')
      )
      assert.equal(written.status, 'harness-error')
      assert.equal(written.failureKind, 'crash')
      assert.deepEqual(written.runner.hubOutage, result.runner.hubOutage)
      // Released all the same.
      assert.ok(maestro.calls.some(call => call[0] === 'release'))
    })

    it('names a step the outage stopped during the setup, before the scenario began', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        failures: { installApp: [hubAway('PEER_UNAVAILABLE')] }
      })
      const { result } = await runOne(options(), depsOf({ maestro }))
      assert.equal(result.status, 'harness-error')
      assert.match(result.reason, /PEER_UNAVAILABLE/)
      assert.deepEqual(result.runner.hubOutage, {
        code: 'PEER_UNAVAILABLE',
        call: 'the hub device IPHONE1@node-m installApp',
        during: 'setup'
      })
      assert.equal(runs.length, 0)
    })

    it('fails as before when the hub stays away for five minutes, naming no mid-step outage', async () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      away(maestro, 'devices', Infinity)
      let now = 0
      const { code, result } = await runOne(
        options(),
        depsOf({ maestro, clock: () => now, sleep: async ms => (now += ms) })
      )
      assert.deepEqual([code, result.status], [3, 'harness-error'])
      assert.match(result.reason, /ECONNREFUSED \(DAEMON_UNAVAILABLE\)$/)
      assert.equal(result.runner.hubOutage, undefined)
      assert.equal(now, 300_000)
    })
  })

  it('re-attaches the iPhone when WebDriverAgent fails a killApp while the app is pointed, and tries it once more', async () => {
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1', { hub: 'node-k' })],
      failures: {
        killApp: [
          'killApp: Failed to kill app: app.teamstation.develop (cause: Post "http://localhost:8226/session/S1/wda/apps/terminate": EOF) (COMMAND_FAILED)'
        ]
      }
    })
    const deps = depsOf({ maestro })
    const id = 'e2e-stack-new-feature-20261126-195000'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195000',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-06' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-06',
      origin: 'https://pool-06.stacks.example.test',
      machine: 'tm-77',
      services: []
    })
    const { code } = await runOne(options({ stack: 'pool-06' }), deps)
    assert.equal(code, 0)
    const steps = maestro.calls
      .map(call => call[0])
      .filter(name => name !== 'devices')
    assert.deepEqual(steps, [
      'lease',
      'attach',
      'installApp',
      'clearState',
      'openLink',
      'killApp',
      'detach',
      'attach',
      'killApp',
      'launchApp',
      'release',
      'close'
    ])
    // The second attach asks for the same device, platform and app as the first.
    const attaches = maestro.calls
      .filter(call => call[0] === 'attach')
      .map(call => call[2])
    assert.deepEqual(attaches[1], attaches[0])
    const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
    assert.ok(
      log.includes(
        'killApp app.teamstation.develop failed on IPHONE1@node-k (killApp: Failed to kill app: app.teamstation.develop (cause: Post "http://localhost:8226/session/S1/wda/apps/terminate": EOF) (COMMAND_FAILED)); re-attaching and trying once more'
      )
    )
  })

  it('ends as a harness-error naming the step when the killApp fails again after the re-attach', async () => {
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1', { hub: 'node-k' })],
      failures: { killApp: ['WDA error: EOF', 'WDA error: EOF'] }
    })
    const deps = depsOf({ maestro })
    const id = 'e2e-stack-new-feature-20261126-195000'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195000',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-06' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-06',
      origin: 'https://pool-06.stacks.example.test',
      machine: 'tm-77',
      services: []
    })
    const { code, result } = await runOne(options({ stack: 'pool-06' }), deps)
    assert.equal(code, 3)
    assert.equal(result.status, 'harness-error')
    assert.equal(
      result.reason,
      'killApp app.teamstation.develop failed twice on IPHONE1@node-k while pointing the app at the stack, re-attached between: WDA error: EOF; then WDA error: EOF'
    )
    const steps = maestro.calls
      .map(call => call[0])
      .filter(name => name !== 'devices')
    assert.deepEqual(steps, [
      'lease',
      'attach',
      'installApp',
      'clearState',
      'openLink',
      'killApp',
      'detach',
      'attach',
      'killApp',
      'release',
      'close'
    ])
    assert.equal(runs.length, 0)
  })

  it('uninstalls the app id on the leased Android phone and installs again when it holds a newer build', async () => {
    let refused = false
    const installAnswer = () => {
      if (!refused) {
        refused = true
        throw new Error(
          'DEVICE_ERROR: failed to install app.apk: Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected]'
        )
      }
      return { cached: false, etag: '"e9"' }
    }
    const maestro = fakeMaestro({
      devices: [meshDevice('PIXEL1', { hub: 'node-b', cls: 'android-phone' })],
      installAnswer
    })
    const needs = needsOf({
      apps: ['teamstation-android'],
      surfaces: {
        'android-app': {
          devices: [
            { role: 'app', needs: ['android-phone'], simulator: 'never' }
          ]
        }
      }
    })
    const deps = depsOf({
      maestro,
      needs,
      mason: fakeMason([{ ...IOS_BUILD, id: 52, platform: 'android' }])
    })
    const id = 'e2e-stack-new-feature-20261126-195000'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195000',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-06' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-06',
      origin: 'https://pool-06.stacks.example.test',
      machine: 'tm-77',
      services: []
    })
    const { code } = await runOne(
      options({
        stack: 'pool-06',
        apps: { 'teamstation-android': 'app.teamstation.develop' }
      }),
      deps
    )
    assert.equal(code, 0)
    const steps = maestro.calls
      .map(call => call[0])
      .filter(name => name !== 'devices')
    assert.deepEqual(steps, [
      'lease',
      'attach',
      'installApp',
      'uninstallApp',
      'installApp',
      'clearState',
      'openLink',
      'killApp',
      'launchApp',
      'release',
      'close'
    ])
    assert.equal(
      maestro.calls.find(call => call[0] === 'uninstallApp')[2],
      'app.teamstation.develop'
    )
    const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
    assert.ok(
      log.includes(
        'installApp app.teamstation.develop: PIXEL1@node-b holds a newer build (INSTALL_FAILED_VERSION_DOWNGRADE); uninstalling app.teamstation.develop and installing build 52 again'
      )
    )
  })

  it('asks the caller for no mason key, and blocks on a testingSpace neither handed over nor on Mason before anything else, naming it', async () => {
    // The Mason key comes with the Mason target: a run handed none goes on.
    runs = []
    const keyless = { ...SECRETS }
    delete keyless.mason
    assert.equal(
      (await runOne(options(), depsOf({ secrets: keyless }))).code,
      0
    )
    runs = []
    const secrets = { ...SECRETS }
    delete secrets.testingSpace
    const deps = depsOf({ secrets })
    const { code, result } = await runOne(options(), deps)
    assert.equal(code, 2)
    assert.equal(
      result.reason,
      "secret testingSpace is not among Mason's teamstation-e2e secrets (TESTING_SPACE)"
    )
    assert.deepEqual(deps.maestro.calls, [])
    assert.deepEqual(space.calls, [])
    assert.deepEqual(runs, [])
    const { result: bare } = await runOne(options(), depsOf({ secrets: {} }))
    assert.equal(
      bare.reason,
      "secret testingSpace is not among Mason's teamstation-e2e secrets (TESTING_SPACE)"
    )
  })

  it('fetches every testing secret the caller did not hand over from Mason by name, before any Space call or procurement', async () => {
    const needs = needsOf({ secrets: ['anthropic'] })
    const mason = fakeMason([IOS_BUILD], {
      secrets: masonVariants(
        {
          testingSpace: SECRETS.testingSpace,
          anthropic: SECRETS.anthropic,
          jev: SECRETS.jev
        },
        TESTING_SECRETS
      )
    })
    const deps = depsOf({
      needs,
      mason,
      secrets: { digitalocean: SECRETS.digitalocean }
    })
    assert.equal((await runOne(options(), deps)).code, 0)
    // The list, then each needed name by its id, with the target's key; jev is no browser's here, so it is not fetched.
    assert.deepEqual(
      mason.calls
        .filter(call => call.url.includes('/projects/'))
        .map(call => [new URL(call.url).pathname, call.authorization]),
      [
        ['/api/v2/projects/teamstation-e2e/secrets', `Bearer ${MASON_KEY}`],
        ['/api/v2/projects/teamstation-e2e/secrets/100', `Bearer ${MASON_KEY}`],
        ['/api/v2/projects/teamstation-e2e/secrets/101', `Bearer ${MASON_KEY}`]
      ]
    )
    assert.deepEqual(runs[0].handoff.secrets, { anthropic: SECRETS.anthropic })
    // Never a value in what the run wrote.
    for (const value of [SECRETS.anthropic, 'space-secret-value-44'])
      assert.equal(runDirText().includes(value), false)
  })

  it('finds and downloads builds with MASON_BUILD_API_KEY alone, and never sends it to the secrets or the devices', async () => {
    const needs = needsOf({ secrets: ['anthropic'] })
    const mason = fakeMason([IOS_BUILD], {
      secrets: masonVariants(
        { testingSpace: SECRETS.testingSpace, anthropic: SECRETS.anthropic },
        TESTING_SECRETS
      )
    })
    const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    const deps = depsOf({ needs, mason, maestro, secrets: {} })
    assert.equal((await runOne(options(), deps)).code, 0, said.join('\n'))
    const builds = mason.calls.filter(call =>
      new URL(call.url).pathname.startsWith('/api/v2/builds')
    )
    assert.ok(builds.length > 0)
    assert.ok(
      builds.every(call => call.authorization === `Bearer ${BUILD_KEY}`)
    )
    // A build that exists is downloaded only: no run is requested.
    assert.ok(!mason.calls.some(call => call.method === 'POST'))
    assert.ok(
      mason.calls
        .filter(call => call.url.includes('/projects/'))
        .every(call => call.authorization === `Bearer ${MASON_KEY}`)
    )
    assert.equal(maestro.connected.token, MASON_KEY)
    assert.deepEqual(
      maestro.calls.find(call => call[0] === 'installApp')[2].headers,
      { Authorization: `Bearer ${BUILD_KEY}` }
    )
    // Redacted as the others are: never in what the run wrote.
    assert.equal(runDirText().includes(BUILD_KEY), false)
  })

  it('reads the build key from MASON_BUILDS_API_KEY, its old name, and without either blocks before any lease, never using the target key', async () => {
    delete env.MASON_BUILD_API_KEY
    env.MASON_BUILDS_API_KEY = 'old-build-key-value-62'
    const mason = fakeMason([IOS_BUILD])
    assert.equal(
      (await runOne(options(), depsOf({ mason }))).code,
      0,
      said.join('\n')
    )
    assert.ok(
      mason.calls.every(
        call => call.authorization === 'Bearer old-build-key-value-62'
      )
    )
    delete env.MASON_BUILDS_API_KEY
    const none = fakeMason([IOS_BUILD])
    const deps = depsOf({ mason: none })
    const { code, result } = await runOne(options(), deps)
    assert.equal(code, 2)
    assert.equal(
      result.reason,
      "no Mason build key: set MASON_BUILD_API_KEY to project teamstation's key, which finds, requests and downloads the app builds (MASON_API_KEY never touches builds)"
    )
    assert.deepEqual(none.calls, [])
    assert.ok(!deps.maestro.calls.some(call => call[0] === 'lease'))
  })

  it('blocks before any Space call or procurement when Mason has no testingSpace, naming it, and on a project Mason does not have', async () => {
    const secrets = { ...SECRETS }
    delete secrets.testingSpace
    const deps = depsOf({ secrets })
    const { code, result } = await runOne(options(), deps)
    assert.equal(code, 2)
    assert.equal(
      result.reason,
      "secret testingSpace is not among Mason's teamstation-e2e secrets (TESTING_SPACE)"
    )
    assert.deepEqual([space.calls, deps.maestro.calls], [[], []])
    const gone = depsOf({
      secrets,
      fetchFn: fakeSecrets([], { status: 404 }).fetchFn
    })
    const missing = await runOne(options({ runDir: join(dir, 'run2') }), gone)
    assert.equal(missing.code, 2)
    assert.match(
      missing.result.reason,
      /^mason-gap:testing-secrets: Mason answered 404/
    )
    // Without a Mason target, nothing can be fetched.
    const bare = depsOf({ secrets, env: { HOME: dir } })
    const untargeted = await runOne(
      options({ runDir: join(dir, 'run3') }),
      bare
    )
    assert.deepEqual(
      [untargeted.code, untargeted.result.reason],
      [
        2,
        'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
      ]
    )
  })

  it('blocks naming an app kind with no --app, and a declared secret not supplied', async () => {
    const deps = depsOf()
    const { code, result } = await runOne(options({ apps: {} }), deps)
    assert.deepEqual(
      [code, result.reason],
      [2, 'no app id for teamstation-ios']
    )
    const secrets = { ...SECRETS }
    delete secrets.anthropic
    const declared = await runOne(
      options(),
      depsOf({ secrets, needs: needsOf({ secrets: ['anthropic'] }) })
    )
    assert.deepEqual(
      [declared.code, declared.result.reason],
      [
        2,
        "secret anthropic is not among Mason's teamstation-e2e secrets (ANTHROPIC)"
      ]
    )
    assert.deepEqual(deps.maestro.calls, [])
  })

  it('blocks a spec whose app kinds name a build variant mason-gap:test-build-variant, with or without --app, before any Mason call', async () => {
    const needs = needsOf({
      apps: ['teamstation-hold-ios', 'teamstation-hold-android'],
      surfaces: {
        'ios-app': {
          devices: [
            { role: 'watcher', needs: ['ios-phone'], simulator: 'never' }
          ]
        },
        'android-app': {
          devices: [
            { role: 'watcher', needs: ['android-phone'], simulator: 'never' }
          ]
        }
      },
      scenarios: ['release']
    })
    const reason =
      'mason-gap:test-build-variant: teamstation-hold-ios and teamstation-hold-android name a Mason build made with holdInputStrip, which is not an app variant the runner requests a Mason run of (appVariants.mjs)'
    for (const [n, apps] of [
      {},
      { 'teamstation-hold-ios': 'app.teamstation.develop' }
    ].entries()) {
      const deps = depsOf({
        needs,
        fetchFn: async () => assert.fail('no Mason call')
      })
      const { code, result } = await runOne(
        options({ apps, surface: 'ios-app', runDir: join(dir, `variant${n}`) }),
        deps
      )
      assert.deepEqual([code, result.reason], [2, reason])
      assert.ok(
        result.runner.shortfalls.some(
          row =>
            row.capability === 'mason-gap:test-build-variant' &&
            row.step === 'build'
        ),
        JSON.stringify(result.runner.shortfalls)
      )
      assert.deepEqual(deps.maestro.calls, [])
    }
  })

  it("U4 prefer: hands the sweep's preferBrowser to the browser pool and reports the browser pool.open() leased through onBrowser, once", async () => {
    const needs = needsOf({
      apps: [],
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: [], placement: 'mesh' }
        }
      },
      scenarios: ['one']
    })
    const devices = [
      meshBrowser('browser-generic-1'),
      meshBrowser('browser-generic-2')
    ]
    let others
    const spied = deps => {
      const prefers = []
      deps.browserPool = (maestro, need, poolOptions) => {
        prefers.push('prefer' in poolOptions ? poolOptions.prefer : 'no prefer')
        others = poolOptions.claimedElsewhere?.()
        return browserPool(maestro, need, poolOptions)
      }
      return prefers
    }
    // With a preference the pool leases it, and the run reports it once.
    const maestro = fakeMaestro({ devices })
    const deps = depsOf({ needs, maestro })
    const prefers = spied(deps)
    const reported = []
    const { code, result } = await runOne(
      options({
        apps: {},
        preferBrowser: 'browser-generic-2@node-m',
        onBrowser: id => reported.push(id),
        claimedElsewhere: () => ['browser-generic-1@node-m']
      }),
      deps
    )
    assert.equal(code, 0, said.join('\n'))
    assert.deepEqual(prefers, ['browser-generic-2@node-m'])
    // The sweep's other claims reach the pool.
    assert.deepEqual(others, ['browser-generic-1@node-m'])
    assert.deepEqual(reported, ['browser-generic-2@node-m'])
    assert.equal(result.runner.browser.device, 'browser-generic-2@node-m')
    // Without them, the pool gets no preference and nothing is called.
    runs = []
    const plain = depsOf({ needs, maestro: fakeMaestro({ devices }) })
    const plainPrefers = spied(plain)
    const second = await runOne(
      options({ apps: {}, runDir: join(dir, 'run2') }),
      plain
    )
    assert.equal(second.code, 0, said.join('\n'))
    assert.deepEqual(plainPrefers, ['no prefer'])
    assert.equal(
      second.result.runner.browser.device,
      'browser-generic-1@node-m'
    )
  })

  it('G1 golden build: a row with a mesh pin, or a run that accepts goldens, leases only the pinned Chromium build; a row with none, or with pins of other classes only, takes the usual ranking', async () => {
    const needs = needsOf({
      apps: [],
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: [], placement: 'mesh' }
        }
      },
      scenarios: ['one']
    })
    // The other build sorts first by id: only the build the row's need carries keeps it off.
    const devices = () => [
      meshBrowser('browser-generic-1', { model: `Chrome/${OTHER}.0.8200.0` }),
      meshBrowser('browser-generic-2', { model: PINNED_MODEL })
    ]
    const needsSeen = []
    const spied = deps => {
      deps.browserPool = (maestro, need, poolOptions) => {
        needsSeen.push(need)
        return browserPool(maestro, need, poolOptions)
      }
      return deps
    }
    // No pin: the usual ranking, either build.
    const plain = await runOne(
      options({ apps: {} }),
      spied(depsOf({ needs, maestro: fakeMaestro({ devices: devices() }) }))
    )
    assert.equal(plain.code, 0, said.join('\n'))
    assert.equal(plain.result.runner.browser.device, 'browser-generic-1@node-m')
    assert.equal(needsSeen[0].build, undefined)
    const pinned = (goldenKey, text) => {
      const bytes = Buffer.from(text)
      const file = pinFile(checkout, SUITE, goldenKey)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${sha256Of(bytes)}\n`)
      space.objects.set(
        objectKey('develop', 'teamstation', goldenKey, sha256Of(bytes)),
        { bytes, at: 1 }
      )
    }
    // A pin of another class only (a Mac's): no mesh browser matches it, so no golden row; either build, and the run says why.
    pinned(
      `${needs.id}#one/first/web-chromium@chromium-1280x800-153-mac`,
      'PNG mac row'
    )
    runs = []
    said.length = 0
    const macOnly = await runOne(
      options({ apps: {}, runDir: join(dir, 'run-mac') }),
      spied(depsOf({ needs, maestro: fakeMaestro({ devices: devices() }) }))
    )
    assert.equal(macOnly.code, 0, said.join('\n'))
    assert.equal(
      macOnly.result.runner.browser.device,
      'browser-generic-1@node-m'
    )
    assert.equal(needsSeen[1].build, undefined)
    assert.ok(
      said.some(line =>
        line.includes(
          `goldens: ${needs.id}#one has no -mesh pin (only chromium-1280x800-153-mac)`
        )
      ),
      said.join('\n')
    )
    // A run that accepts goldens is a golden row whatever its pins: the pinned build only, and no note.
    runs = []
    said.length = 0
    const accepting = await runOne(
      options({
        apps: {},
        acceptGoldens: ['first'],
        runDir: join(dir, 'run-accept')
      }),
      spied(depsOf({ needs, maestro: fakeMaestro({ devices: devices() }) }))
    )
    assert.equal(
      accepting.result.runner.browser.device,
      'browser-generic-2@node-m',
      said.join('\n')
    )
    assert.equal(needsSeen[2].build, GOLDEN_CHROMIUM_BUILD)
    assert.ok(!said.some(line => line.includes('has no -mesh pin')))
    // A Mac pin whose object was never imported: a mesh row fetches only its own class's pins, so it blocks nothing.
    const unimported = `${needs.id}#one/second/web-chromium@chromium-1280x900-${GOLDEN_CHROMIUM_BUILD}-mac`
    const unimportedFile = pinFile(checkout, SUITE, unimported)
    mkdirSync(dirname(unimportedFile), { recursive: true })
    writeFileSync(
      unimportedFile,
      `${sha256Of(Buffer.from('PNG never imported'))}\n`
    )
    // A -mesh-gpu pin never imported: a generic row never leases a GPU browser, so it neither fetches nor blocks on that class.
    const unimportedGpu = `${needs.id}#one/second/web-chromium@chromium-1280x900-${GOLDEN_CHROMIUM_BUILD}-mesh-gpu`
    const unimportedGpuFile = pinFile(checkout, SUITE, unimportedGpu)
    mkdirSync(dirname(unimportedGpuFile), { recursive: true })
    writeFileSync(
      unimportedGpuFile,
      `${sha256Of(Buffer.from('PNG gpu never imported'))}\n`
    )
    // A mesh pin under the scenario: a golden row, on the pinned build only.
    pinned(
      `${needs.id}#one/first/web-chromium@chromium-1280x900-${GOLDEN_CHROMIUM_BUILD}-mesh`,
      'PNG golden row'
    )
    // Pins of the build before: fetched for a screen with none of the pinned build, not for one that has it.
    const OLDER = String(Number(GOLDEN_CHROMIUM_BUILD) - 1)
    for (const checkpoint of ['first', 'third'])
      pinned(
        `${needs.id}#one/${checkpoint}/web-chromium@chromium-1280x900-${OLDER}-mesh`,
        `PNG older ${checkpoint}`
      )
    runs = []
    const golden = await runOne(
      options({ apps: {}, runDir: join(dir, 'run2') }),
      spied(depsOf({ needs, maestro: fakeMaestro({ devices: devices() }) }))
    )
    assert.equal(golden.code, 0, said.join('\n'))
    assert.equal(
      golden.result.runner.browser.device,
      'browser-generic-2@node-m'
    )
    assert.equal(needsSeen[3].build, GOLDEN_CHROMIUM_BUILD)
    const fetchedIn = join(dir, 'run2', 'goldens-in')
    assert.ok(
      existsSync(
        join(
          fetchedIn,
          `${needs.id}#one/first/web-chromium@chromium-1280x900-${GOLDEN_CHROMIUM_BUILD}-mesh.png`
        )
      )
    )
    assert.deepEqual(
      ['first', 'third'].map(checkpoint =>
        existsSync(
          join(
            fetchedIn,
            `${needs.id}#one/${checkpoint}/web-chromium@chromium-1280x900-${OLDER}-mesh.png`
          )
        )
      ),
      [false, true]
    )
    assert.ok(!existsSync(join(fetchedIn, `${unimported}.png`)))
    assert.ok(!existsSync(join(fetchedIn, `${unimportedGpu}.missing`)))
    assert.ok(
      !existsSync(
        join(
          fetchedIn,
          `${needs.id}#one/first/web-chromium@chromium-1280x800-153-mac.png`
        )
      )
    )
    // Only the other build in the mesh: Blocked before any stack or lease, never leased on it.
    runs = []
    const only = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1', { model: `Chrome/${OTHER}.0.8200.0` })
      ]
    })
    const blocked = await runOne(
      options({ apps: {}, runDir: join(dir, 'run3') }),
      depsOf({ needs, maestro: only })
    )
    assert.equal(blocked.code, 2)
    assert.equal(
      blocked.result.reason,
      `runner:needs-mason-browser:generic@chromium-${GOLDEN_CHROMIUM_BUILD}: no free Mason browser carries generic on Chromium ${GOLDEN_CHROMIUM_BUILD} (a golden row runs only on GOLDEN_CHROMIUM_BUILD) (the mesh lists browser-generic-1@node-m chromium-${OTHER})`
    )
    assert.ok(!only.calls.some(call => call[0] === 'lease'))
    assert.equal(runs.length, 0)
    // A -mesh pin of the row's own class never imported: Blocked with the marker's reason before any stack or lease.
    const unimportedMesh = `${needs.id}#one/second/web-chromium@chromium-1280x900-${GOLDEN_CHROMIUM_BUILD}-mesh`
    const unimportedMeshSha = sha256Of(Buffer.from('PNG mesh never imported'))
    const unimportedMeshFile = pinFile(checkout, SUITE, unimportedMesh)
    mkdirSync(dirname(unimportedMeshFile), { recursive: true })
    writeFileSync(unimportedMeshFile, `${unimportedMeshSha}\n`)
    runs = []
    const free = fakeMaestro({ devices: devices() })
    const missingMesh = await runOne(
      options({ apps: {}, runDir: join(dir, 'run4') }),
      depsOf({ needs, maestro: free })
    )
    assert.equal(missingMesh.code, 2, said.join('\n'))
    assert.equal(missingMesh.result.status, 'blocked')
    assert.equal(
      missingMesh.result.reason,
      `setup-gap:goldens-imported: golden ${unimportedMesh} is pinned at ${unimportedMeshSha}, which no stage of paul_newFeature > develop > master holds; import the pinned goldens into the testing Space`
    )
    assert.ok(
      missingMesh.result.runner.shortfalls.some(
        row =>
          row.capability === 'setup-gap:goldens-imported' &&
          row.step === 'goldens'
      ),
      JSON.stringify(missingMesh.result.runner.shortfalls)
    )
    assert.ok(!free.calls.some(call => call[0] === 'lease'))
    assert.equal(runs.length, 0)
    // A row with features takes a GPU browser: the missing plain -mesh pin is not its class, so it leases and runs.
    const gpuNeeds = needsOf({
      apps: [],
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: ['gpu'], placement: 'mesh' }
        }
      },
      scenarios: ['one']
    })
    const gpuDevices = () => [
      meshBrowser('browser-gpu-1', { features: ['gpu'], model: PINNED_MODEL })
    ]
    pinned(unimportedGpu, 'PNG gpu golden row')
    runs = []
    const gpuRow = await runOne(
      options({ apps: {}, runDir: join(dir, 'run5') }),
      depsOf({
        needs: gpuNeeds,
        maestro: fakeMaestro({ devices: gpuDevices() })
      })
    )
    assert.equal(gpuRow.code, 0, said.join('\n'))
    assert.equal(gpuRow.result.runner.browser.device, 'browser-gpu-1@node-m')
    const gpuIn = join(dir, 'run5', 'goldens-in')
    assert.ok(existsSync(join(gpuIn, `${unimportedGpu}.png`)))
    assert.ok(!existsSync(join(gpuIn, `${unimportedMesh}.missing`)))
    // Its own class's pin never imported: Blocked before any stack or lease.
    const gpuSha = sha256Of(Buffer.from('PNG gpu never imported again'))
    writeFileSync(unimportedGpuFile, `${gpuSha}\n`)
    runs = []
    const gpuFree = fakeMaestro({ devices: gpuDevices() })
    const missingGpu = await runOne(
      options({ apps: {}, runDir: join(dir, 'run6') }),
      depsOf({ needs: gpuNeeds, maestro: gpuFree })
    )
    assert.equal(missingGpu.code, 2, said.join('\n'))
    assert.equal(
      missingGpu.result.reason,
      `setup-gap:goldens-imported: golden ${unimportedGpu} is pinned at ${gpuSha}, which no stage of paul_newFeature > develop > master holds; import the pinned goldens into the testing Space`
    )
    assert.ok(!gpuFree.calls.some(call => call[0] === 'lease'))
    assert.equal(runs.length, 0)
  })

  it("hands the test only the secrets its spec declares, and leases the row's browser from the mesh by its features", async () => {
    const needs = needsOf({
      apps: [],
      secrets: ['anthropic'],
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: [], placement: 'mesh' }
        }
      },
      scenarios: ['one']
    })
    // A generic row takes the browser with the fewest features, leaving the GPU one free.
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-gpu-1', { features: ['gpu'] }),
        meshBrowser('browser-generic-1')
      ]
    })
    const deps = depsOf({ needs, maestro })
    const { code, result } = await runOne(options({ apps: {} }), deps)
    assert.equal(code, 0, said.join('\n'))
    const [{ handoff, live }] = runs
    assert.deepEqual(handoff.secrets, { anthropic: SECRETS.anthropic })
    assert.deepEqual(handoff.browser, {
      placement: 'mesh',
      device: 'browser-generic-1@node-m',
      features: [],
      version: 'Chrome/158.0.8127.0'
    })
    assert.equal(handoff.target, 'https://mason.test')
    assert.deepEqual(result.runner.browser, {
      device: 'browser-generic-1@node-m',
      features: []
    })
    assert.equal(result.runner.placement, 'mesh')
    // The harness's first lease is the one step 8 took; the next is another browser.
    const first = await live.browser.lease()
    assert.equal(first.id, 'browser-generic-1@node-m')
    assert.ok(said.includes('browser: generic browser-generic-1@node-m leased'))
    // Every browser lease went when the run ended.
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'release'),
      [['release', 'browser-generic-1@node-m']]
    )
    assert.ok(said.includes('released browser-generic-1@node-m'))
    // A GPU row takes the GPU browser; with none free it is Blocked before the scenario.
    runs = []
    const gpu = {
      ...needs,
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: ['gpu'], placement: 'mesh' }
        }
      }
    }
    const gpuDeps = depsOf({
      needs: gpu,
      maestro: fakeMaestro({
        devices: [
          meshBrowser('browser-generic-1'),
          meshBrowser('browser-gpu-1', { features: ['gpu'] })
        ]
      })
    })
    assert.equal(
      (
        await runOne(
          options({ apps: {}, runDir: join(dir, 'run2'), keepScreens: true }),
          gpuDeps
        )
      ).code,
      0
    )
    // A mesh browser keeps no screens, and the run says so rather than ignoring the flag.
    assert.ok(
      said.includes(
        '--keep-screens keeps nothing for a Mason mesh browser: Mason keeps no assertVisible screens for a remote caller'
      )
    )
    assert.equal(runs[0].handoff.browser.device, 'browser-gpu-1@node-m')
    assert.deepEqual(runs[0].handoff.browser.features, ['gpu'])
    runs = []
    // Asked before the stack: a row the mesh cannot serve brings no stack up.
    const stacksAsked = []
    const none = depsOf({
      needs: { ...gpu, stack: 'isolated' },
      maestro: fakeMaestro({ devices: [meshBrowser('browser-generic-1')] }),
      stackUp: async () => {
        stacksAsked.push('up')
        throw new Error('no stack is brought up for a row no browser serves')
      }
    })
    const blocked = await runOne(
      options({ apps: {}, runDir: join(dir, 'run3') }),
      none
    )
    assert.equal(blocked.code, 2)
    assert.equal(
      blocked.result.reason,
      'runner:needs-mason-browser:gpu: no free Mason browser carries gpu (the mesh lists browser-generic-1@node-m)'
    )
    assert.equal(runs.length, 0)
    assert.deepEqual(stacksAsked, [])
    assert.ok(!none.maestro.calls.some(call => call[0] === 'lease'))
  })

  it("hands the harness a stack fetch that a sweep's abandonment refuses, and cuts a call in flight", async () => {
    const held = new HeldReleases()
    const sent = []
    let inFlight
    const stackFetch = async (url, init) => {
      sent.push(url)
      if (url.endsWith('seed'))
        return await new Promise((resolve, reject) =>
          init.signal.addEventListener('abort', () =>
            reject(init.signal.reason)
          )
        )
      return new Response('{}')
    }
    const harness = harnessOf()
    const late = {
      ...harness,
      runScenario: async (spec, scenario, handoff, live, harnessDeps) => {
        await harnessDeps.fetchFn(
          'https://pool-01.stacks.example.test/__e2e/fault',
          { method: 'PUT' }
        )
        inFlight = harnessDeps.fetchFn(
          'https://pool-01.stacks.example.test/__e2e/seed',
          { method: 'POST', signal: AbortSignal.timeout(60_000) }
        )
        // The sweep abandons the run at its ceiling: the seed in flight is cut, and a later fault is refused before it is sent.
        held.abandon()
        await assert.rejects(inFlight, new Error(ABANDONED))
        await assert.rejects(
          harnessDeps.fetchFn(
            'https://pool-01.stacks.example.test/__e2e/fault',
            {
              method: 'PUT'
            }
          ),
          new Error(ABANDONED)
        )
        return await harness.runScenario(spec, scenario, handoff, live)
      }
    }
    await runOne(options(), depsOf({ harness: late, held, stackFetch }))
    assert.deepEqual(sent, [
      'https://pool-01.stacks.example.test/__e2e/fault',
      'https://pool-01.stacks.example.test/__e2e/seed'
    ])
    // With no sweep registry, the plain fetch goes through as it is.
    const plain = async () => 'plain'
    assert.equal(abandonable(plain, undefined), plain)
  })

  it('touches the stack no more once the sweep stopped while it set up', async () => {
    const held = new HeldReleases()
    const id = 'e2e-stack-20261126-195001'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195001',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-07' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-07',
      origin: 'https://pool-07.stacks.example.test',
      machine: 'tm-78',
      services: []
    })
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const restored = []
    const deps = depsOf({
      needs,
      held,
      restoreWorlds: async () => restored.push('restore')
    })
    const get = deps.machines.get
    // The sweep stops while the run checks its stack's machine.
    deps.machines = {
      ...deps.machines,
      get: async machine => {
        await held.releaseAll()
        return await get(machine)
      }
    }
    const { result } = await runOne(options({ stack: id, apps: {} }), deps)
    assert.deepEqual(
      [result.status, result.reason],
      [
        'blocked',
        'the sweep was stopped before the run restored its worlds on the stack'
      ]
    )
    assert.deepEqual(restored, [])
    assert.deepEqual(runs, [])
  })

  it('accepts no goldens, writes no ledger row and ends a harness-error when it settles after the sweep abandoned it', async () => {
    const held = new HeldReleases()
    const goldenKey = 'app-shell/splash/phone-launch#frames/first/ios-app@x'
    const row = {
      scenario: 'a#b',
      fault: 'api-hang',
      caught: true,
      caughtBy: 'invariant'
    }
    const harness = harnessOf({
      status: 'unbaselined',
      detect: row,
      goldens: { differs: [], missing: [goldenKey] }
    })
    const late = {
      ...harness,
      runScenario: async (spec, scenario, handoff, live) => {
        const out = join(handoff.runDir, 'goldens-out', `${goldenKey}.png`)
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, 'PNG candidate')
        // The sweep reaches the run's ceiling, abandons it, and the scenario settles after.
        held.abandon()
        return await harness.runScenario(spec, scenario, handoff, live)
      }
    }
    const { code, result } = await runOne(
      options({ fault: 'api-hang', acceptGoldens: ['first'] }),
      depsOf({ harness: late, held })
    )
    assert.deepEqual(
      [code, result.status, result.reason],
      [3, 'harness-error', ABANDONED_LATE]
    )
    assert.equal(
      existsSync(config.ledger),
      false,
      'no caught or not-caught row for a run the sweep recorded as a harness error'
    )
    assert.equal(
      existsSync(pinFile(checkout, SUITE, goldenKey)),
      false,
      'no golden pinned'
    )
    assert.equal(
      space.objects.has(
        objectKey(
          'paul_newFeature',
          'teamstation',
          goldenKey,
          sha256Of(Buffer.from('PNG candidate'))
        )
      ),
      false
    )
    const written = JSON.parse(
      readFileSync(join(dir, 'run', 'result.json'), 'utf8')
    )
    assert.deepEqual(
      [written.status, written.reason, written.runner.accepted],
      ['harness-error', ABANDONED_LATE, undefined]
    )
  })

  it('ends a harness-error naming its abandonment, not blocked, when the sweep abandoned it during its setup', async () => {
    const held = new HeldReleases()
    const id = 'e2e-stack-20261126-195002'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195002',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-07' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-07',
      origin: 'https://pool-07.stacks.example.test',
      machine: 'tm-78',
      services: []
    })
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const phases = []
    const restore = async (handle, worlds, { signal }) => {
      phases.push(held.phase)
      // The sweep abandons the run while it restores: the restore is told, and the run ends.
      held.abandon()
      await held.releaseAll()
      assert.equal(signal.aborted, true)
    }
    const { result } = await runOne(
      options({ stack: id, apps: {} }),
      depsOf({ needs, held, restoreWorlds: restore })
    )
    assert.deepEqual(phases, ['restore'])
    assert.deepEqual(
      [result.status, result.reason, result.runner.setupFailed],
      ['harness-error', ABANDONED_LATE, undefined]
    )
    assert.deepEqual(runs, [])
  })

  it('writes no secret value to the run log, the run directory or result.json', async () => {
    const needs = needsOf({ secrets: ['anthropic'] })
    const harness = harnessOf()
    // A harness that, carelessly, writes the secret it was handed: the runner takes it out.
    const leaky = {
      ...harness,
      runScenario: async (spec, scenario, handoff, live) => {
        const result = await harness.runScenario(spec, scenario, handoff, live)
        writeFileSync(
          join(handoff.runDir, 'result.json'),
          JSON.stringify({
            ...result,
            reason: `saw ${handoff.secrets.anthropic}`
          })
        )
        return result
      }
    }
    const deps = depsOf({ needs, harness: leaky })
    await runOne(options(), deps)
    const text = [runDirText(), said.join('\n')].join('\n')
    for (const value of [
      SECRETS.mason,
      MASON_KEY,
      'space-secret-value-44',
      'SPACEACCESS44',
      SECRETS.jev,
      SECRETS.anthropic
    ]) {
      assert.ok(!text.includes(value), value)
    }
    assert.match(
      readFileSync(join(dir, 'run', 'result.json'), 'utf8'),
      /saw <hidden>/
    )
  })

  it("blocks, not fails, when a rig's mason is refused by the Mason host for its version, in the answer and in result.json", async () => {
    const refusal =
      'This mason CLI (2.5.0) is older than the oldest host 2.8.0 accepts (2.7.0). Run `mason update`.'
    for (const [at, status] of [
      'failed',
      'harness-error',
      'quarantined'
    ].entries()) {
      const runDir = join(dir, `refused-${at}`)
      const harness = {
        ...harnessOf(),
        runScenario: async (spec, scenario, handoff) => {
          const answered = {
            scenario: `${spec.id}#${scenario}`,
            surface: handoff.surface,
            status,
            reason: `mason ssh tm-abcdefgh23: ${refusal}`
          }
          writeFileSync(
            join(handoff.runDir, 'result.json'),
            JSON.stringify(answered)
          )
          return answered
        }
      }
      const { code, result } = await runOne(
        options({ runDir }),
        depsOf({ harness })
      )
      assert.deepEqual([code, result.status], [2, 'blocked'])
      const written = JSON.parse(
        readFileSync(join(runDir, 'result.json'), 'utf8')
      )
      assert.equal(written.status, 'blocked')
      assert.equal(written.reason, `mason ssh tm-abcdefgh23: ${refusal}`)
      assert.equal(written.runner.mason.binary.path, '/state/mason/bin/mason')
    }
  })

  it('blocks before any lease when the Mason client is not installed', async () => {
    const deps = depsOf({
      loadMasonClient: () => {
        throw new Blocked(
          "no @edge.app/mason in the runner's node_modules: run npm run e2e.install"
        )
      }
    })
    const { code, result } = await runOne(options(), deps)
    assert.deepEqual(
      [code, result.reason],
      [
        2,
        "no @edge.app/mason in the runner's node_modules: run npm run e2e.install"
      ]
    )
    assert.deepEqual(deps.maestro.calls, [])
  })

  it('blocks before any lease with no Mason target, and as mason-gap:js-client-target when the client cannot reach it', async () => {
    delete env.MASON_API_KEY
    env.MASON_CONFIG = join(dir, 'no-config.json')
    const none = depsOf()
    const blocked = await runOne(options(), none)
    assert.deepEqual(
      [blocked.code, blocked.result.reason],
      [
        2,
        'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
      ]
    )
    assert.equal(none.maestro.connected, undefined)
    env.MASON_API_KEY = MASON_KEY
    const refusing = Object.assign(
      new Error('HTTP 404: 404 page not found (DEVICE_NOT_FOUND)'),
      { name: 'MasonError', code: 'DEVICE_NOT_FOUND' }
    )
    const gap = depsOf({
      loadMasonClient: () => ({
        Mason: {
          connect: async () => {
            throw refusing
          }
        },
        root: '/mason-cli'
      })
    })
    const { code, result } = await runOne(
      options({ runDir: join(dir, 'r2') }),
      gap
    )
    assert.equal(code, 2)
    assert.match(
      result.reason,
      /^mason-gap:js-client-target: the Mason client cannot reach https:\/\/mason.test\/api\/v2\/test-devices yet/
    )
    assert.deepEqual(gap.maestro.calls, [])
  })

  it('is a harness error for a harness that cannot be loaded, and blocks a spec in another checkout', async () => {
    const deps = depsOf({
      loadCheckout: () => {
        const error = new Error('e2e/core/harness.ts exports no runScenario')
        error.name = 'HarnessFault'
        throw error
      }
    })
    const { code, result } = await runOne(options(), deps)
    assert.deepEqual(
      [code, result.status, result.reason],
      [3, 'harness-error', 'e2e/core/harness.ts exports no runScenario']
    )
    const elsewhere = depsOf({
      loadCheckout: () => {
        throw new Blocked(otherCheckout('/elsewhere/ts'))
      }
    })
    const refused = await runOne(
      options({ runDir: join(dir, 'r2') }),
      elsewhere
    )
    assert.deepEqual(
      [refused.code, refused.result.status, refused.result.reason],
      [
        2,
        'blocked',
        'the runner runs the checkout it is in: cd to /elsewhere/ts and run npm run -s e2e there'
      ]
    )
  })

  it('uses a simulator only where allowed, and with never waits and then blocks naming the needs and the hubs', async () => {
    const maestro = fakeMaestro({
      devices: [
        meshDevice('HELD', { lease: { id: 'x' } }),
        meshDevice('SIM', { kind: 'simulator' })
      ],
      catalog: {
        'node-m': {
          ios: {
            runtimes: [{ available: true }],
            deviceTypes: [{ name: 'iPhone 17', productFamily: 'iPhone' }]
          }
        }
      }
    })
    let now = 0
    const never = await runOne(
      options(),
      depsOf({ maestro, clock: () => now, sleep: async ms => (now += ms) })
    )
    assert.deepEqual(
      [never.code, never.result.reason],
      [2, 'no free physical ios-phone (asked: node-m, node-k)']
    )
    assert.equal(
      maestro.calls.some(call => call[0] === 'createDevice'),
      false
    )
    // Allowed: one is made, used as not real, and deleted at release.
    runs = []
    const allowed = await runOne(
      options({ runDir: join(dir, 'run2') }),
      depsOf({
        maestro,
        needs: needsOf({
          surfaces: {
            'ios-app': {
              devices: [
                { role: 'app', needs: ['ios-phone'], simulator: 'allowed' }
              ]
            }
          }
        })
      })
    )
    assert.equal(allowed.code, 0)
    assert.deepEqual(runs[0].handoff.devices.app, {
      id: 'SIM-1@node-m',
      deviceClass: 'ios-phone',
      real: false
    })
    assert.deepEqual(
      maestro.calls
        .filter(call => ['createDevice', 'deleteDevice'].includes(call[0]))
        .map(call => call[0]),
      ['createDevice', 'deleteDevice']
    )
  })

  it('restores a dump world and migrates it before runScenario, and blocks when the restore fails', async () => {
    const id = 'e2e-stack-20261126-195000'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195000',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-07' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-07',
      origin: 'https://pool-07.stacks.example.test',
      machine: 'tm-78',
      databaseUrl: 'postgres://e2e_r:pw@x:5432/teamstation',
      services: []
    })
    mkdirSync(join(checkout, 'e2e', 'fixtures', 'dumps'), { recursive: true })
    writeFileSync(
      join(checkout, 'e2e', 'fixtures', 'dumps', 'coach-season-dump.dump'),
      'PGDMP'
    )
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      fixtures: ['coach-season-dump'],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['coach-sees-team']
    })
    const order = []
    const restore = async (handle, worlds) => {
      order.push(
        `restore ${worlds.map(row => row.world).join(',')} on ${handle.id}`
      )
      return worlds.map(row => row.world)
    }
    const harness = harnessOf()
    const watched = {
      ...harness,
      runScenario: async (...args) => {
        order.push('runScenario')
        return harness.runScenario(...args)
      }
    }
    assert.equal(
      (
        await runOne(
          options({ stack: id, apps: {} }),
          depsOf({ needs, harness: watched, restoreWorlds: restore })
        )
      ).code,
      0
    )
    assert.deepEqual(order, [
      `restore coach-season-dump on ${id}`,
      'runScenario'
    ])
    runs = []
    const failing = async () => {
      const error = new Error(
        'could not restore coach-season-dump: pg_restore failed'
      )
      error.name = 'Blocked'
      throw error
    }
    const blocked = await runOne(
      options({ stack: id, apps: {}, runDir: join(dir, 'run2') }),
      depsOf({ needs, restoreWorlds: failing })
    )
    assert.deepEqual(
      [blocked.code, blocked.result.reason, runs.length],
      [2, 'could not restore coach-season-dump: pg_restore failed', 0]
    )
  })

  it('blocks naming a service the stack does not supply, and a stack that is not up', async () => {
    const id = 'e2e-stack-20261126-195001'
    writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
      id,
      stamp: '20261126-195001',
      state: 'up',
      version: 3,
      resources: { machine: { pool: 'pool-08' } }
    })
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-08',
      origin: 'https://pool-08.stacks.example.test',
      machine: 'tm-79',
      services: ['push-capture']
    })
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      services: ['mail-capture'],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const deps = depsOf({ needs })
    const { code, result } = await runOne(
      options({ stack: 'pool-08', apps: {} }),
      deps
    )
    assert.deepEqual(
      [code, result.reason],
      [2, 'the stack does not supply mail-capture']
    )
    assert.equal(
      deps.maestro.calls.some(call => call[0] === 'lease'),
      false
    )
    const gone = await runOne(
      options({ stack: 'pool-05', apps: {}, runDir: join(dir, 'run2') }),
      depsOf({ needs })
    )
    assert.deepEqual(
      [gone.code, gone.result.reason],
      [2, 'no stack pool-05 is up on this machine']
    )
    // Its machine destroyed, or another key's: the stack is no more.
    const ended = depsOf({ needs: { ...needs, services: [] } })
    ended.stackMason.state.machines.get('tm-79').state = 'destroyed'
    const vanished = await runOne(
      options({ stack: id, apps: {}, runDir: join(dir, 'run3') }),
      ended
    )
    assert.equal(
      vanished.result.reason,
      `stack ${id}'s machine tm-79 is destroyed`
    )
    const unseen = depsOf({ needs: { ...needs, services: [] } })
    unseen.stackMason.state.machines.delete('tm-79')
    assert.equal(
      (
        await runOne(
          options({ stack: id, apps: {}, runDir: join(dir, 'run4') }),
          unseen
        )
      ).result.reason,
      `stack ${id}'s machine tm-79 is not this key's, or gone`
    )
    // A DigitalOcean stack's handle names no machine.
    writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
      id,
      name: 'pool-08',
      origin: 'https://pool-08.stacks.example.test',
      droplet: { id: 79 },
      services: []
    })
    const old = await runOne(
      options({ stack: id, apps: {}, runDir: join(dir, 'run5') }),
      depsOf({ needs: { ...needs, services: [] } })
    )
    assert.equal(
      old.result.reason,
      `stack ${id} is a DigitalOcean stack's handle; bring a stack up on Mason`
    )
  })

  it('refuses before anything is made when it would bring a stack up for an unpushed HEAD, and says a failed listing in git’s words', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const ups = []
    const depsWith = lsRemote => {
      const deps = depsOf({
        needs,
        stackUp: async () => {
          ups.push('up')
          throw new Error('no stack should come up')
        },
        stackDown: async () => {}
      })
      const exec = deps.exec
      deps.exec = async (file, args) =>
        args.includes('ls-remote') ? lsRemote : await exec(file, args)
      return deps
    }
    const unpushed = await runOne(
      options({ apps: {}, runDir: join(dir, 'unpushed') }),
      depsWith({
        code: 0,
        stdout: `${'0'.repeat(40)}\trefs/heads/develop\n`,
        stderr: ''
      })
    )
    assert.equal(unpushed.code, 2)
    assert.match(
      unpushed.result.reason,
      /^no branch on origin points at HEAD [0-9a-f]{7}: a stack deploys only a pushed commit/
    )
    const offline = await runOne(
      options({ apps: {}, runDir: join(dir, 'offline') }),
      depsWith({ code: 128, stdout: '', stderr: 'fatal: no network\n' })
    )
    assert.equal(offline.code, 2)
    assert.match(
      offline.result.reason,
      /^git ls-remote --heads origin failed, .*: fatal: no network$/
    )
    assert.deepEqual(ups, [])
  })

  it("reads its pool stack's dev Space from --dev-space, else Mason's DEV_SPACE, and blocks naming DEV_SPACE with neither", async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const { devSpace: _devSpace, ...withoutDevSpace } = SECRETS
    const spaces = []
    const asked = []
    const fakeUp = async (ctx, upOptions) => {
      spaces.push(upOptions.devSpace)
      // The certificate store's key is the run's own testingSpace, so the pool asks Mason for none.
      assert.equal(typeof ctx.certificates.load, 'function')
      const id = `e2e-stack-${upOptions.label}-20261126-200000`
      const file = join(env.TS_E2E_STACKS, `${id}.json`)
      writePrivate(file, {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-80',
        services: []
      })
      return file
    }
    const depsWith = testingSecretsFor =>
      depsOf({
        needs,
        secrets: withoutDevSpace,
        poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
        stackUp: fakeUp,
        stackDown: async () => {},
        testingSecretsFor: async request => {
          asked.push(request.names)
          return await testingSecretsFor(request)
        }
      })
    // --dev-space: Mason is not asked for DEV_SPACE.
    const given = { bucket: 'given-bucket', region: 'nyc3' }
    const flagged = await runOne(
      options({ apps: {}, devSpace: given, runDir: join(dir, 'flag') }),
      depsWith(async request => ({ ...request.given }))
    )
    assert.equal(flagged.code, 0)
    assert.deepEqual(spaces, [given])
    assert.ok(asked.every(names => !names.includes('devSpace')))
    // Without it, Mason's DEV_SPACE.
    asked.length = 0
    const fromMason = await runOne(
      options({ apps: {}, runDir: join(dir, 'mason') }),
      depsWith(async request => ({
        ...request.given,
        devSpace: 'mason-bucket/sfo3'
      }))
    )
    assert.equal(fromMason.code, 0)
    assert.deepEqual(spaces[1], { bucket: 'mason-bucket', region: 'sfo3' })
    assert.ok(asked.some(names => names.includes('devSpace')))
    assert.ok(said.includes("dev Space: Mason's DEV_SPACE"))
    // Neither: Blocked, naming the secret, and nothing brought up.
    const missing =
      "secret devSpace is not among Mason's teamstation-e2e secrets (DEV_SPACE)"
    const neither = await runOne(
      options({ apps: {}, runDir: join(dir, 'neither') }),
      depsWith(async () => {
        throw new Blocked(missing)
      })
    )
    assert.equal(neither.code, 2)
    assert.equal(neither.result.reason, missing)
    assert.equal(spaces.length, 2)
  })

  it('brings a pool stack up for an isolated spec with no --stack, labelled with the branch, and takes it down after', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const brought = []
    const poolDeps = { exec: async () => ({ code: 0, stdout: '', stderr: '' }) }
    // The pool's own up and down are tested in stacks/pool.test.mjs; here, only that the run calls them.
    const fakeUp = async (ctx, upOptions) => {
      brought.push(['up', upOptions.ref, upOptions.label])
      assert.deepEqual(upOptions.devSpace, {
        bucket: 'example-bucket',
        region: 'sfo3'
      })
      const id = `e2e-stack-${upOptions.label}-20261126-200000`
      const file = join(env.TS_E2E_STACKS, `${id}.json`)
      writePrivate(file, {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-80',
        services: []
      })
      return file
    }
    const deps = depsOf({
      needs,
      poolDeps,
      stackUp: fakeUp,
      stackDown: async (ctx, id) => brought.push(['down', id])
    })
    assert.equal((await runOne(options({ apps: {} }), deps)).code, 0)
    assert.deepEqual(brought, [
      ['up', COMMIT, 'new-feature'],
      ['down', 'e2e-stack-new-feature-20261126-200000']
    ])
    assert.equal(
      runs[0].handoff.stack.origin,
      'https://pool-06.stacks.example.test'
    )
  })

  describe("the stack's handle in the handoff", () => {
    const web = () =>
      needsOf({
        stack: 'isolated',
        apps: [],
        surfaces: { 'web-chromium': { devices: [] } },
        scenarios: ['s']
      })
    /** A stack handle as up writes it: its database password and fault token among its contents. */
    const handleBody = (id, name) => ({
      version: 4,
      id,
      name,
      origin: `https://${name}.teamstation.app`,
      machine: 'tm-80',
      databaseUrl:
        'postgres://e2e_x:db-password-value-31@127.0.0.1:5432/teamstation',
      faults: {
        url: `https://${name}.teamstation.app/__e2e/`,
        token: 'fault-token-value-32'
      },
      publisher: {
        machine: 'tm-81',
        ip: '203.0.113.9',
        url: `https://${name}.teamstation.app/__e2e/publishers`,
        token: 'fault-token-value-32'
      },
      services: ['stream-publisher']
    })

    it("hands the harness the handle file's path (--stack-handle, --stack, or the stack it brought up), never the handle's contents, in a handoff with no version", async () => {
      const handleFile = join(dir, 'pool-03.json')
      writeFileSync(
        handleFile,
        JSON.stringify(handleBody('e2e-stack-x-1', 'pool-03'))
      )
      assert.equal(
        (
          await runOne(
            options({ apps: {}, stackHandle: handleFile }),
            depsOf({ needs: web() })
          )
        ).code,
        0,
        said.join('\n')
      )
      const [{ handoff }] = runs
      assert.equal(Object.hasOwn(handoff, 'version'), false)
      assert.equal(handoff.stack.handle, handleFile)
      assert.deepEqual(handoffShapeProblems(handoff), [])
      // The handle's own fields stay in its file: no database URL, machine or publisher in the handoff.
      const text = JSON.stringify(handoff)
      for (const value of [
        'db-password-value-31',
        'databaseUrl',
        'tm-80',
        '"publisher":',
        '203.0.113.9'
      ])
        assert.ok(!text.includes(value), value)
      // --stack: the handle the pool keeps for that stack.
      const id = 'e2e-stack-new-feature-20261126-195000'
      writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
        id,
        stamp: '20261126-195000',
        state: 'up',
        version: 3,
        resources: { machine: { pool: 'pool-06' } }
      })
      writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
        ...handleBody(id, 'pool-06'),
        machine: 'tm-77'
      })
      assert.equal(
        (
          await runOne(
            options({ apps: {}, stack: 'pool-06', runDir: join(dir, 'r2') }),
            depsOf({ needs: web() })
          )
        ).code,
        0,
        said.join('\n')
      )
      assert.equal(
        runs[1].handoff.stack.handle,
        join(env.TS_E2E_STACKS, `${id}.json`)
      )
      // The stack it brought up: the file up answered.
      let upFile
      const fakeUp = async (ctx, upOptions) => {
        const upId = `e2e-stack-${upOptions.label}-20261126-200000`
        upFile = join(env.TS_E2E_STACKS, `${upId}.json`)
        writePrivate(upFile, handleBody(upId, 'pool-07'))
        return upFile
      }
      const deps = depsOf({
        needs: web(),
        poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
        stackUp: fakeUp,
        stackDown: async () => {}
      })
      assert.equal(
        (await runOne(options({ apps: {}, runDir: join(dir, 'r3') }), deps))
          .code,
        0,
        said.join('\n')
      )
      assert.equal(runs[2].handoff.stack.handle, upFile)
    })

    it('names no handle for a run with no stack', async () => {
      const none = needsOf({
        apps: [],
        surfaces: { 'web-chromium': { devices: [] } },
        scenarios: ['s']
      })
      assert.equal(
        (
          await runOne(
            options({ apps: {}, runDir: join(dir, 'r2') }),
            depsOf({ needs: none })
          )
        ).code,
        0,
        said.join('\n')
      )
      assert.deepEqual(runs[0].handoff.stack, {
        kind: 'none',
        origin: '',
        services: []
      })
    })
  })

  it("installs a TV's app by its build platform: teamstation-tvos", async () => {
    const TV_BUILD = {
      ...IOS_BUILD,
      id: 52,
      app: 'app.teamstation.tv',
      platform: 'tvos',
      download: '/api/v2/builds/52/download'
    }
    const tvNeeds = apps =>
      needsOf({
        apps,
        surfaces: {
          'tv-app': {
            devices: [{ role: 'tv', needs: ['apple-tv'], simulator: 'never' }]
          }
        },
        scenarios: ['s']
      })
    const tv = () =>
      fakeMaestro({ devices: [meshDevice('TV1', { cls: 'apple-tv' })] })
    const at3 = depsOf({
      needs: tvNeeds(['teamstation-ios', 'teamstation-tvos']),
      maestro: tv(),
      mason: fakeMason([TV_BUILD])
    })
    const { code } = await runOne(
      options({
        apps: {
          'teamstation-ios': 'app.teamstation.develop',
          'teamstation-tvos': 'app.teamstation.tv'
        }
      }),
      at3
    )
    assert.equal(code, 0, said.join('\n'))
    assert.equal(
      at3.maestro.calls.find(call => call[0] === 'installApp')[2].appId,
      'app.teamstation.tv'
    )
    // Looked up as Mason's tvos build.
    assert.equal(
      new URL(at3.mason.calls[0].url).searchParams.get('platform'),
      'tvos'
    )
  })

  it('on SIGINT while its stack is still coming up, stops the up, takes down what its ledger names and exits 130', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const signals = new EventEmitter()
    const exits = []
    const held = new HeldReleases()
    // The stop's grace never runs out here: it goes on only once the run has let go.
    const stop = stopOnSignals({
      held,
      signals,
      exit: code => exits.push(code),
      say: line => said.push(line),
      sleep: () => new Promise(() => {})
    })
    const id = 'e2e-stack-new-feature-20261126-200000'
    const steps = []
    // Its ledger written, the up is signalled mid-way, and stops at its next step as the pool's does (stacks/pool.mjs up).
    const slowUp = async (ctx, upOptions) => {
      steps.push('up')
      upOptions.onLedger(id)
      signals.emit('SIGINT', 'SIGINT')
      if (!upOptions.signal.aborted)
        await new Promise(resolve =>
          upOptions.signal.addEventListener('abort', resolve, { once: true })
        )
      steps.push('up stopped')
      upOptions.signal.throwIfAborted()
    }
    const deps = depsOf({
      needs,
      poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
      stackUp: slowUp,
      stackDown: async (ctx, stackId) => steps.push(['down', stackId]),
      held,
      onRun: stop.onRun,
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      stackStopWaitMs: 5_000
    })
    const { result } = await runOne(options({ apps: {} }), deps)
    assert.equal(await stop.done(), 130)
    assert.deepEqual(exits, [130])
    assert.deepEqual(steps, ['up', 'up stopped', ['down', id]])
    assert.ok(
      said.includes(
        `${id} is still being made: stopping it, and taking it down`
      ),
      said.join('\n')
    )
    assert.equal(result.status, 'blocked')
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).reason,
      'stopped by SIGINT'
    )
    assert.deepEqual(runs, [])
    stop.off()
  })

  describe('a lone run that needs a device and makes its own stack', () => {
    const ID = 'e2e-stack-new-feature-20261126-200000'
    const LINES = {
      build: /^Mason build /,
      requested: /^requested Mason run /,
      leased: /: physical ios-phone \S+ leased$/,
      up: /^UP$/,
      installed: /^installApp \S+: installed build /,
      released: /^released /,
      down: /^DOWN$/
    }
    const leases = maestro => maestro.calls.filter(call => call[0] === 'lease')
    /** What the run's log says happened, in order. */
    const order = () =>
      said.flatMap(line => {
        const what = Object.keys(LINES).find(name => LINES[name].test(line))
        return what == null ? [] : [what]
      })
    const appNeeds = extra =>
      needsOf({ stack: 'isolated', scenarios: ['s'], ...extra })
    const stackDeps = extra => ({
      poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
      stackUp: async (ctx, upOptions) => {
        said.push('UP')
        upOptions.onLedger(ID)
        const file = join(env.TS_E2E_STACKS, `${ID}.json`)
        writePrivate(file, {
          id: ID,
          name: 'pool-28',
          origin: 'https://pool-28.stacks.example.test',
          machine: 'tm-80',
          commit: COMMIT,
          services: []
        })
        return file
      },
      stackDown: async () => said.push('DOWN'),
      ...extra
    })

    /** One free phone whose release the hub leaves unanswered until `answer()`. */
    const silentRelease = () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      let answer
      const answered = new Promise(resolve => (answer = resolve))
      maestro.lease = (lease => async leaseOptions => {
        const handle = await lease(leaseOptions)
        const release = handle.release
        handle.release = async (...args) => {
          await answered
          return await release(...args)
        }
        return handle
      })(maestro.lease)
      return { maestro, answer }
    }

    it('obtains its build, leases its device, then makes the stack, and lets the device go before the stack', async () => {
      const { code } = await runOne(
        options(),
        depsOf({ needs: appNeeds(), ...stackDeps() })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(order(), [
        'build',
        'leased',
        'up',
        'installed',
        'released',
        'down'
      ])
      assert.equal(
        runs[0].handoff.stack.origin,
        'https://pool-28.stacks.example.test'
      )
    })

    it('leases every role before it makes the stack', async () => {
      const { code } = await runOne(
        options(),
        depsOf({
          needs: appNeeds({
            surfaces: {
              'ios-app': {
                devices: ['a', 'b'].map(role => ({
                  role,
                  needs: ['ios-phone']
                }))
              }
            }
          }),
          maestro: fakeMaestro({
            devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')]
          }),
          ...stackDeps()
        })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(
        order().filter(what => what !== 'build'),
        [
          'leased',
          'leased',
          'up',
          'installed',
          'installed',
          'released',
          'released',
          'down'
        ]
      )
    })

    it('makes no stack when no device comes free', async () => {
      let now = 0
      const { code, result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          maestro: fakeMaestro({
            devices: [meshDevice('IPHONE1')],
            raced: ['IPHONE1@node-m']
          }),
          clock: () => now,
          sleep: async ms => (now += ms),
          ...stackDeps()
        })
      )
      assert.deepEqual(
        [code, result.reason],
        [2, 'no free physical ios-phone (asked: node-m, node-k)']
      )
      assert.deepEqual(order(), ['build'])
    })

    it('leases nothing and makes no stack when its build cannot be had', async () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      const { code } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          maestro,
          mason: fakeMason([]),
          ...stackDeps()
        })
      )
      assert.notEqual(code, 0)
      assert.deepEqual(leases(maestro), [])
      assert.deepEqual(order(), [])
    })

    it('lets the device go, and first, when the stack does not come up', async () => {
      const { code, result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          ...stackDeps({
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              await upOptions.onFailed()
              said.push('DOWN')
              throw new Blocked('no machine')
            }
          })
        })
      )
      assert.deepEqual([code, result.reason], [2, 'no machine'])
      assert.deepEqual(order().slice(0, 5), [
        'build',
        'leased',
        'up',
        'released',
        'down'
      ])
      assert.equal(runs.length, 0)
    })

    it('names the preparation, not the lease, when the stack breaks', async () => {
      const { result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          ...stackDeps({
            stackUp: async () => {
              throw new Error('the deploy broke')
            }
          })
        })
      )
      assert.equal(result.status, 'harness-error')
      assert.deepEqual(result.runner.setupFailed, { phase: 'prepare' })
    })

    it('reports the failure of a stack whose teardown outlasts the limit, not the limit, and takes it down once', async () => {
      const { result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          ...stackDeps({
            stackUpHeldMs: 20,
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              await upOptions.onFailed()
              await new Promise(resolve => setTimeout(resolve, 60))
              assert.equal(upOptions.signal.aborted, false)
              said.push('DOWN')
              throw new Error('the deploy broke')
            }
          })
        })
      )
      assert.equal(result.status, 'harness-error', result.reason)
      assert.deepEqual(result.runner.setupFailed, { phase: 'prepare' })
      assert.deepEqual(order(), ['build', 'leased', 'up', 'released', 'down'])
    })

    it("holds its caller's device alone for as long as the stack takes, and asks for a place that has the image", async () => {
      const held = 'IPHONE1@node-m'
      const stack = stackDeps()
      const { code } = await runOne(
        options({ leases: parseLeases([`L42:${held}`]) }),
        depsOf({
          needs: appNeeds(),
          maestro: fakeMaestro({
            devices: [meshDevice('IPHONE1', { lease: { id: 'L42' } })],
            leases: [callerLease('L42', held)]
          }),
          ...stack,
          stackUpHeldMs: 20,
          stackUp: async (ctx, upOptions) => {
            assert.equal(upOptions.imageFirst, true)
            await new Promise(resolve => setTimeout(resolve, 60))
            assert.equal(upOptions.signal.aborted, false)
            return await stack.stackUp(ctx, upOptions)
          }
        })
      )
      assert.equal(code, 0, said.join('\n'))
    })

    it('blocks on a dev Space it cannot read before it obtains a build or leases a device', async () => {
      const { code, result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          secrets: { ...SECRETS, devSpace: 'no-region' },
          ...stackDeps()
        })
      )
      assert.equal(code, 2)
      assert.match(result.reason, /DEV_SPACE testing secret is not/)
      assert.deepEqual(order(), [])
    })

    it('makes the stack before it leases a device when its image is still to be made', async () => {
      const { code } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          ...stackDeps({ stackImageReady: async () => false })
        })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(order(), [
        'build',
        'up',
        'leased',
        'installed',
        'released',
        'down'
      ])
    })

    it("sends its caller's device nothing when the lease ended while the stack came up", async () => {
      const held = 'IPHONE1@node-m'
      const held42 = [callerLease('L42', held)]
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1', { lease: { id: 'L42' } })],
        leases: held42
      })
      const stack = stackDeps()
      const { code, result } = await runOne(
        options({ leases: parseLeases([`L42:${held}`]) }),
        depsOf({
          needs: appNeeds(),
          maestro,
          ...stack,
          stackUp: async (ctx, upOptions) => {
            held42.length = 0
            return await stack.stackUp(ctx, upOptions)
          }
        })
      )
      assert.equal(code, 2, said.join('\n'))
      assert.match(result.reason, /the lease is no longer live/)
      assert.ok(
        !maestro.calls.some(call => ['attach', 'installApp'].includes(call[0]))
      )
    })

    it('lets its devices go, stops the up and blocks when the stack is not up in time', async () => {
      const { code, result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          ...stackDeps({
            stackUpHeldMs: 20,
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              return await new Promise((resolve, reject) => {
                upOptions.signal.addEventListener('abort', () =>
                  reject(upOptions.signal.reason)
                )
              })
            }
          })
        })
      )
      assert.equal(code, 2)
      assert.match(
        result.reason,
        /^the stack was not up .* name it with --stack$/
      )
      assert.deepEqual(order(), ['build', 'leased', 'up', 'released', 'down'])
      assert.equal(runs.length, 0)
    })

    it('on SIGINT while the stack comes up, lets its device go before it stops the up and takes the stack down', async () => {
      const signals = new EventEmitter()
      const held = new HeldReleases()
      const stop = stopOnSignals({
        held,
        signals,
        exit: () => {},
        say: line => said.push(line),
        sleep: () => new Promise(() => {})
      })
      const { result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          held,
          onRun: stop.onRun,
          sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
          stackStopWaitMs: 5_000,
          ...stackDeps({
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              return await new Promise((resolve, reject) => {
                upOptions.signal.addEventListener('abort', () =>
                  reject(upOptions.signal.reason)
                )
                signals.emit('SIGINT', 'SIGINT')
              })
            }
          })
        })
      )
      assert.equal(await stop.done(), 130)
      stop.off()
      assert.equal(result.status, 'blocked')
      assert.deepEqual(order(), ['build', 'leased', 'up', 'released', 'down'])
      const at = words => said.findIndex(text => text.includes(words))
      assert.ok(
        at('released IPHONE1') < at('is still being made: stopping it'),
        said.join('\n')
      )
    })

    it('on SIGINT with a device whose release is not answered, stops the up at once and notes the teardown, so the stop waits for it', async () => {
      const signals = new EventEmitter()
      const held = new HeldReleases()
      const stop = stopOnSignals({
        held,
        signals,
        exit: () => {},
        say: line => said.push(line),
        sleep: () => new Promise(() => {})
      })
      const { maestro, answer } = silentRelease()
      let noted
      await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          maestro,
          held,
          onRun: stop.onRun,
          sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
          stackStopWaitMs: 5_000,
          ...stackDeps({
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              return await new Promise((resolve, reject) => {
                upOptions.signal.addEventListener('abort', () => {
                  // The hub has answered nothing yet.
                  setImmediate(() => {
                    noted = [held.teardowns.size, order().includes('released')]
                    answer()
                  })
                  reject(upOptions.signal.reason)
                })
                signals.emit('SIGINT', 'SIGINT')
              })
            }
          })
        })
      )
      assert.equal(await stop.done(), 130)
      stop.off()
      assert.deepEqual(noted, [1, false])
      assert.deepEqual(order(), ['build', 'leased', 'up', 'released', 'down'])
    })

    it('takes the stack down though the hub never answers the release of its device, when the stack fails and when the run is stopped', async () => {
      const failed = silentRelease()
      const { result } = await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          maestro: failed.maestro,
          deviceReleaseWaitMs: 5,
          ...stackDeps({
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              await upOptions.onFailed()
              said.push('DOWN')
              failed.answer()
              throw new Error('the deploy broke')
            }
          })
        })
      )
      assert.equal(result.status, 'harness-error')
      assert.deepEqual(order(), ['build', 'leased', 'up', 'down', 'released'])
      assert.ok(
        said.some(line => /did not answer a device's release/.test(line)),
        said.join('\n')
      )

      said.length = 0
      const signals = new EventEmitter()
      const held = new HeldReleases()
      const stop = stopOnSignals({
        held,
        signals,
        exit: () => {},
        say: line => said.push(line),
        sleep: () => new Promise(() => {})
      })
      const stoppedRun = silentRelease()
      await runOne(
        options({ runDir: join(dir, 'stopped-silent') }),
        depsOf({
          needs: appNeeds(),
          maestro: stoppedRun.maestro,
          deviceReleaseWaitMs: 5,
          held,
          onRun: stop.onRun,
          sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
          stackStopWaitMs: 5_000,
          ...stackDeps({
            stackUp: async (ctx, upOptions) => {
              said.push('UP')
              upOptions.onLedger(ID)
              return await new Promise((resolve, reject) => {
                upOptions.signal.addEventListener('abort', () =>
                  reject(upOptions.signal.reason)
                )
                signals.emit('SIGINT', 'SIGINT')
              })
            },
            stackDown: async () => {
              said.push('DOWN')
              stoppedRun.answer()
            }
          })
        })
      )
      assert.equal(await stop.done(), 130)
      stop.off()
      assert.deepEqual(order(), ['build', 'leased', 'up', 'down', 'released'])
    })

    it("checks its caller's lease again after it waited for another role's device, though the stack came first", async () => {
      const held = 'IPHONE1@node-m'
      const live = [callerLease('L42', held)]
      const maestro = fakeMaestro({
        devices: [
          meshDevice('IPHONE1', { lease: { id: 'L42' } }),
          meshDevice('IPHONE2')
        ],
        leases: live
      })
      maestro.lease = (lease => async leaseOptions => {
        live.length = 0
        return await lease(leaseOptions)
      })(maestro.lease)
      const { code, result } = await runOne(
        options({ leases: parseLeases([`a=L42:${held}`]) }),
        depsOf({
          needs: appNeeds({
            surfaces: {
              'ios-app': {
                devices: ['a', 'b'].map(role => ({
                  role,
                  needs: ['ios-phone']
                }))
              }
            }
          }),
          maestro,
          ...stackDeps({ stackImageReady: async () => false })
        })
      )
      assert.equal(code, 2, said.join('\n'))
      assert.match(result.reason, /the lease is no longer live/)
      assert.ok(
        !maestro.calls.some(call => ['attach', 'installApp'].includes(call[0]))
      )
    })

    it("waits no longer than usual when its caller's lease already holds a device for a later role", async () => {
      const held = 'IPHONE2@node-m'
      let now = 0
      const { code } = await runOne(
        options({ leases: parseLeases([`b=L42:${held}`]) }),
        depsOf({
          needs: appNeeds({
            surfaces: {
              'ios-app': {
                devices: ['a', 'b'].map(role => ({
                  role,
                  needs: ['ios-phone']
                }))
              }
            }
          }),
          config: {
            ...config,
            deviceWaitMinutes: 1,
            deviceWaitBeforeStackMinutes: 3
          },
          maestro: fakeMaestro({
            devices: [
              meshDevice('IPHONE1'),
              meshDevice('IPHONE2', { lease: { id: 'L42' } })
            ],
            leases: [callerLease('L42', held)],
            raced: ['IPHONE1@node-m']
          }),
          clock: () => now,
          sleep: async ms => (now += ms),
          ...stackDeps()
        })
      )
      assert.equal(code, 2, said.join('\n'))
      assert.equal(Math.round(now / 60_000), 1)
      assert.ok(!order().includes('up'))
    })

    it('waits longer for its first device than for a later one, which a device it holds waits with', async () => {
      const waited = async (roles, free) => {
        let now = 0
        said.length = 0
        const { code } = await runOne(
          options({ runDir: join(dir, `waits-${roles.length}-${free}`) }),
          depsOf({
            needs: appNeeds({
              surfaces: {
                'ios-app': {
                  devices: roles.map(role => ({ role, needs: ['ios-phone'] }))
                }
              }
            }),
            config: {
              ...config,
              deviceWaitMinutes: 1,
              deviceWaitBeforeStackMinutes: 3
            },
            maestro: fakeMaestro({
              devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')],
              raced: ['IPHONE1@node-m', 'IPHONE2@node-m'].slice(free)
            }),
            clock: () => now,
            sleep: async ms => (now += ms),
            ...stackDeps()
          })
        )
        assert.equal(code, 2, said.join('\n'))
        return Math.round(now / 60_000)
      }
      assert.equal(await waited(['a'], 0), 3)
      assert.ok(!order().includes('up'))
      assert.equal(await waited(['a', 'b'], 1), 1)
      assert.deepEqual(
        order().filter(what => what !== 'build'),
        ['leased', 'released']
      )
    })

    it('makes the stack first where a role may take a cloud phone, which bills from its lease', async () => {
      await runOne(
        options(),
        depsOf({
          needs: appNeeds(),
          config: { ...config, allowCloud: true },
          ...stackDeps()
        })
      )
      assert.deepEqual(order().slice(0, 3), ['up', 'build', 'leased'])
    })

    it("makes the stack first for an app built for the stack, whose seat is the stack's host", async () => {
      const mason = fakeMason([], {
        runs: {
          publishes: run => [{ ...IOS_BUILD, id: 'bld_seat', runId: run.id }]
        }
      })
      await runOne(
        options({ apps: {} }),
        depsOf({
          needs: appNeeds({ apps: ['teamstation-stack-ios'] }),
          mason,
          ...stackDeps()
        })
      )
      assert.deepEqual(order().slice(0, 2), ['up', 'requested'])
      assert.equal(
        mason.calls.find(
          call => call.method === 'POST' && call.url.endsWith('/api/v2/runs')
        ).body.params.seat,
        'pool-28.stacks.example.test'
      )
    })
  })

  it('on SIGINT before its stack has written a ledger, still stops the up and takes down the ledger it writes next', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const signals = new EventEmitter()
    const exits = []
    const held = new HeldReleases()
    const stop = stopOnSignals({
      held,
      signals,
      exit: code => exits.push(code),
      say: line => said.push(line),
      sleep: () => new Promise(() => {})
    })
    const id = 'e2e-stack-new-feature-20261126-200001'
    const steps = []
    // Signalled while it still reaps and resolves the ref: no ledger yet. It writes one at its next step, then sees the stop.
    const earlyUp = async (ctx, upOptions) => {
      steps.push('up')
      signals.emit('SIGINT', 'SIGINT')
      await new Promise(resolve => setImmediate(resolve))
      upOptions.onLedger(id)
      steps.push(upOptions.signal.aborted ? 'up saw the stop' : 'up went on')
      upOptions.signal.throwIfAborted()
    }
    const deps = depsOf({
      needs,
      poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
      stackUp: earlyUp,
      stackDown: async (ctx, stackId) => steps.push(['down', stackId]),
      held,
      onRun: stop.onRun,
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      stackStopWaitMs: 5_000
    })
    const { result } = await runOne(
      options({ apps: {}, runDir: join(dir, 'run-early') }),
      deps
    )
    assert.equal(await stop.done(), 130)
    assert.deepEqual(steps, ['up', 'up saw the stop', ['down', id]])
    assert.ok(
      said.includes(
        'the stack is still being made: stopping it, and taking it down'
      ),
      said.join('\n')
    )
    assert.equal(result.status, 'blocked')
    stop.off()
  })

  it('takes down a stack whose up finished as the signal came, and one that did not stop in time, by its ledger', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const id = 'e2e-stack-new-feature-20261126-200000'
    const file = join(env.TS_E2E_STACKS, `${id}.json`)
    for (const [late, runDir] of [
      [false, 'run-done'],
      [true, 'run-late']
    ]) {
      const held = new HeldReleases()
      const steps = []
      let finishUp
      // The up ignores the abort: it answers its handle once let go (or, late, only after the wait).
      const deafUp = async (ctx, upOptions) => {
        upOptions.onLedger(id)
        await new Promise(resolve => (finishUp = resolve))
        writePrivate(file, {
          id,
          name: 'pool-06',
          origin: 'https://pool-06.stacks.example.test',
          droplet: { id: 80 },
          services: []
        })
        return file
      }
      const deps = depsOf({
        needs,
        poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
        stackUp: deafUp,
        stackDown: async (ctx, stackId) => steps.push(['down', stackId]),
        held,
        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
        stackStopWaitMs: late ? 5 : 5_000
      })
      const running = runOne(
        options({ apps: {}, runDir: join(dir, runDir) }),
        deps
      )
      const finishUpNow = () => finishUp
      while (finishUpNow() == null)
        await new Promise(resolve => setImmediate(resolve))
      const letGo = held.releaseAll()
      if (late) await letGo
      finishUp()
      await letGo
      const { result } = await running
      assert.deepEqual(
        [result.status, result.reason],
        ['blocked', 'stopped by a signal while its stack came up']
      )
      // Taken down once by the stop; late, from its ledger after each wait (pool.mjs stopStackComingUp, as a sweep's), and an up that answered after that, again in the run's finally.
      assert.deepEqual(
        steps,
        late
          ? [
              ['down', id],
              ['down', id],
              ['down', id]
            ]
          : [['down', id]]
      )
      if (late)
        assert.ok(
          said.includes(
            `${id} did not stop within 0.005 s: taking down what its ledger names, then again once it stops`
          ),
          said.join('\n')
        )
    }
    assert.deepEqual(runs, [])
  })

  it("brings its stack up with real-dictation and the caller's speech and anthropic keys alone when the spec declares it, and keeps the keys out of the run's files", async () => {
    const speech = 'xai-speech-key-value-77'
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      services: ['mail-capture', 'real-dictation'],
      secrets: ['speech'],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const asked = []
    const fakeUp = async (ctx, upOptions) => {
      asked.push(upOptions)
      ctx.say(
        `brought up with ${upOptions.services.join(', ')}; the keys ${upOptions.secrets.speech} and ${upOptions.secrets.anthropic} are the droplet's`
      )
      const id = `e2e-stack-${upOptions.label}-20261126-200000`
      const file = join(env.TS_E2E_STACKS, `${id}.json`)
      writePrivate(file, {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-80',
        services: ['mail-capture', 'real-dictation']
      })
      return file
    }
    const deps = depsOf({
      needs,
      secrets: { ...SECRETS, speech },
      poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
      stackUp: fakeUp,
      stackDown: async () => {}
    })
    assert.equal((await runOne(options({ apps: {} }), deps)).code, 0)
    // Only what a stack is brought up with, and only its secrets: never the infrastructure keys.
    assert.deepEqual(
      asked.map(row => [row.services, row.secrets]),
      [[['real-dictation'], { speech, anthropic: SECRETS.anthropic }]]
    )
    assert.deepEqual(runs[0].handoff.stack.services, [
      'mail-capture',
      'real-dictation'
    ])
    assert.deepEqual(runs[0].handoff.secrets, { speech })
    assert.ok(said.some(line => line.includes('with real-dictation')))
    for (const key of [speech, SECRETS.anthropic]) {
      assert.equal(
        said.some(line => line.includes(key)),
        false
      )
      assert.equal(runDirText().includes(key), false)
    }
  })

  it('blocks naming the anthropic secret, bringing no stack up, when a real-dictation spec has the speech key alone', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      services: ['real-dictation'],
      secrets: ['speech'],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const secrets = { ...SECRETS, speech: 'xai-speech-key-value-77' }
    delete secrets.anthropic
    const ups = []
    const { code, result } = await runOne(
      options({ apps: {} }),
      depsOf({ needs, secrets, stackUp: async () => ups.push('up') })
    )
    assert.deepEqual(
      [code, result.status, result.reason],
      [
        2,
        'blocked',
        "secret anthropic is not among Mason's teamstation-e2e secrets (ANTHROPIC)"
      ]
    )
    assert.deepEqual([ups, runs], [[], []])
  })

  it('blocks naming the speech secret, bringing no stack up, when a real-dictation spec has none, and a stack without real-dictation blocks it', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      services: ['real-dictation'],
      secrets: ['speech'],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const ups = []
    const { code, result } = await runOne(
      options({ apps: {} }),
      depsOf({ needs, stackUp: async () => ups.push('up') })
    )
    assert.deepEqual(
      [code, result.status, result.reason],
      [
        2,
        'blocked',
        "secret speech is not among Mason's teamstation-e2e secrets (SPEECH)"
      ]
    )
    assert.deepEqual([ups, runs], [[], []])
    // A sweep's stack without it, though the caller has the key: the stand-ins' stack never serves it.
    const handle = join(dir, 'handle.json')
    writeFileSync(
      handle,
      JSON.stringify({
        id: 'e2e-stack-x-1',
        name: 'pool-03',
        origin: 'https://pool-03.stacks.example.test',
        services: ['dictation-model']
      })
    )
    const standIns = await runOne(
      options({ apps: {}, stackHandle: handle, runDir: join(dir, 'run2') }),
      depsOf({
        needs,
        secrets: { ...SECRETS, speech: 'xai-speech-key-value-77' }
      })
    )
    assert.deepEqual(
      [standIns.code, standIns.result.reason],
      [2, 'the stack does not supply real-dictation']
    )
  })

  it("brings its stack up with google-maps and real-dictation on both the caller's keys, and blocks naming googleMaps when it has none", async () => {
    const speech = 'xai-speech-key-value-77'
    const googleMaps = 'maps-web-key-value-88'
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      services: ['real-dictation', 'google-maps'],
      secrets: ['speech', 'googleMaps'],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    const asked = []
    const fakeUp = async (ctx, upOptions) => {
      asked.push(upOptions)
      const id = `e2e-stack-${upOptions.label}-20261126-200000`
      const file = join(env.TS_E2E_STACKS, `${id}.json`)
      writePrivate(file, {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-80',
        services: ['real-dictation', 'google-maps']
      })
      return file
    }
    // Without googleMaps: blocked naming it, and no stack is asked for.
    const lacking = await runOne(
      options({ apps: {}, runDir: join(dir, 'run-lacking') }),
      depsOf({ needs, secrets: { ...SECRETS, speech }, stackUp: fakeUp })
    )
    assert.deepEqual(
      [lacking.code, lacking.result.status, lacking.result.reason],
      [
        2,
        'blocked',
        "secret googleMaps is not among Mason's teamstation-e2e secrets (GOOGLE_MAPS)"
      ]
    )
    assert.deepEqual(asked, [])
    const deps = depsOf({
      needs,
      secrets: { ...SECRETS, speech, googleMaps },
      poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
      stackUp: fakeUp,
      stackDown: async () => {}
    })
    assert.equal((await runOne(options({ apps: {} }), deps)).code, 0)
    assert.deepEqual(
      asked.map(row => [row.services, row.secrets]),
      [
        [
          ['real-dictation', 'google-maps'],
          { speech, anthropic: SECRETS.anthropic, googleMaps }
        ]
      ]
    )
    assert.ok(
      said.some(line => line.includes('with real-dictation, google-maps'))
    )
    assert.equal(
      said.some(line => line.includes(googleMaps)),
      false
    )
    assert.equal(runDirText().includes(googleMaps), false)
  })

  it('is blocked, running no scenario, when the stack it brings up fails its baseline seed', async () => {
    const needs = needsOf({
      stack: 'isolated',
      apps: [],
      surfaces: { 'web-chromium': { devices: [] } },
      scenarios: ['s']
    })
    // The pool's up seeds baseline, and takes the stack down, before it answers (stacks/pool.test.mjs).
    const failing = async () =>
      Promise.reject(
        new Blocked(
          'baseline seed failed: POST https://pool-06.stacks.example.test/__e2e/seed answered 500'
        )
      )
    const downs = []
    const { code, result } = await runOne(
      options({ apps: {} }),
      depsOf({
        needs,
        poolDeps: { exec: async () => ({ code: 0, stdout: '', stderr: '' }) },
        stackUp: failing,
        stackDown: async (ctx, id) => downs.push(id)
      })
    )
    assert.deepEqual(
      [code, result.status, result.reason],
      [
        2,
        'blocked',
        'baseline seed failed: POST https://pool-06.stacks.example.test/__e2e/seed answered 500'
      ]
    )
    assert.deepEqual(runs, [])
    assert.deepEqual(downs, [])
  })

  it('puts --fault in the handoff, appends the detect row to the ledger, and exits 0 when caught and 1 when not', async () => {
    const row = {
      scenario: 'a#b',
      fault: 'api-hang',
      caught: true,
      caughtBy: 'invariant'
    }
    const caught = await runOne(
      options({ fault: 'api-hang' }),
      depsOf({ harness: harnessOf({ status: 'failed', detect: row }) })
    )
    assert.equal(caught.code, 0)
    assert.equal(runs[0].handoff.fault, 'api-hang')
    assert.deepEqual(
      readFileSync(config.ledger, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line)),
      [row]
    )
    const missed = await runOne(
      options({ fault: 'api-hang', runDir: join(dir, 'run2') }),
      depsOf({
        harness: harnessOf({
          status: 'passed',
          detect: { ...row, caught: false }
        })
      })
    )
    assert.equal(missed.code, 1)
    assert.equal(
      readFileSync(config.ledger, 'utf8').trim().split('\n').length,
      2
    )
    // A blocked run appends nothing, and keeps its own code.
    const blocked = await runOne(
      options({ fault: 'api-hang', runDir: join(dir, 'run3') }),
      depsOf({ harness: harnessOf({ status: 'blocked', detect: row }) })
    )
    assert.equal(blocked.code, 2)
    assert.equal(
      readFileSync(config.ledger, 'utf8').trim().split('\n').length,
      2
    )
  })

  it('ends a harness error, exit 3, naming the file, when the scenario settles without writing result.json, whatever it answered, and writes one in its place', async () => {
    const harness = harnessOf({ status: 'passed' })
    const unwritten = {
      ...harness,
      runScenario: async (spec, scenario, handoff, live) => {
        const result = await harness.runScenario(spec, scenario, handoff, live)
        rmSync(join(handoff.runDir, 'result.json'))
        return result
      }
    }
    const runDir = join(dir, 'unwritten')
    const { code, result } = await runOne(
      options({ runDir }),
      depsOf({ harness: unwritten })
    )
    assert.equal(code, 3, said.join('\n'))
    // A sweep's row goes by the status runOne answers.
    assert.equal(result.status, 'harness-error')
    assert.ok(
      said.includes(
        `harness-error: the scenario ended without writing ${join(runDir, 'result.json')} (exit 3)`
      ),
      said.join('\n')
    )
    const written = JSON.parse(
      readFileSync(join(runDir, 'result.json'), 'utf8')
    )
    assert.deepEqual(
      [written.status, written.reason, written.runner.runDir],
      [
        'harness-error',
        'the scenario ended without writing result.json; the runner wrote this one',
        runDir
      ]
    )
    assert.ok(said.includes(`result: ${join(runDir, 'result.json')} (exit 3)`))
  })

  it('marks a pinned golden no stage holds, and the row is Blocked, exit 2, with a setup-gap shortfall row only when its compare reads that key', async () => {
    const goldenKey = 'app-shell/splash/phone-launch#frames/first/ios-app@x'
    const file = pinFile(checkout, SUITE, goldenKey)
    mkdirSync(dirname(file), { recursive: true })
    const sha = sha256Of(Buffer.from('PNG never imported'))
    writeFileSync(file, `${sha}\n`)
    const reason = `setup-gap:goldens-imported: golden ${goldenKey} is pinned at ${sha}, which no stage of paul_newFeature > develop > master holds; import the pinned goldens into the testing Space`
    // A row that never compares that key (the pin is of a class its device is not) is not stopped by it.
    const unused = await runOne(options(), depsOf())
    assert.equal(unused.code, 0, said.join('\n'))
    const marker = join(dir, 'run', 'goldens-in', `${goldenKey}.missing`)
    assert.equal(readFileSync(marker, 'utf8'), `${reason}\n`)
    assert.ok(
      said.includes(
        `goldens: ${goldenKey} has no stored object in any stage; a compare against it is Blocked setup-gap:goldens-imported`
      ),
      said.join('\n')
    )
    // A row whose compare reads it ends as core/visual.ts compareGoldenInDir ends it: Blocked with the marker's reason.
    const comparing = {
      ...harnessOf(),
      runScenario: async (spec, scenario, handoff) => {
        runs.push({ spec, scenario, handoff })
        const result = {
          scenario: `${spec.id}#${scenario}`,
          surface: handoff.surface,
          status: 'blocked',
          reason: readFileSync(
            join(handoff.goldensDir, `${goldenKey}.missing`),
            'utf8'
          ).trim(),
          checkpoints: []
        }
        writeFileSync(
          join(handoff.runDir, 'result.json'),
          JSON.stringify(result)
        )
        return result
      }
    }
    const { code, result } = await runOne(
      options({ runDir: join(dir, 'run-compare') }),
      depsOf({ harness: comparing })
    )
    assert.equal(code, 2)
    assert.equal(result.status, 'blocked')
    assert.equal(result.reason, reason)
    assert.ok(
      result.runner.shortfalls.some(
        row =>
          row.capability === 'setup-gap:goldens-imported' &&
          row.step === 'goldens'
      ),
      JSON.stringify(result.runner.shortfalls)
    )
  })

  it("fetches the scenario's pins into goldensDir, lets --stage override the checkout's stage, and refuses --accept-goldens into develop", async () => {
    const goldenKey = 'app-shell/splash/phone-launch#frames/first/ios-app@x'
    const bytes = Buffer.from('PNG golden')
    const file = pinFile(checkout, SUITE, goldenKey)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${sha256Of(bytes)}\n`)
    space.objects.set(
      objectKey('develop', 'teamstation', goldenKey, sha256Of(bytes)),
      { bytes, at: 1 }
    )
    assert.equal((await runOne(options(), depsOf())).code, 0)
    const { handoff } = runs[0]
    assert.equal(handoff.goldensDir, join(dir, 'run', 'goldens-in'))
    assert.deepEqual(
      readFileSync(join(handoff.goldensDir, `${goldenKey}.png`)),
      bytes
    )
    // The checkout's stage, then its parents: paul_newFeature was asked first.
    assert.ok(
      space.calls[0].path.includes('goldens/paul_newFeature/teamstation/')
    )
    space.calls.length = 0
    await runOne(
      options({ stage: 'develop', runDir: join(dir, 'run2') }),
      depsOf()
    )
    assert.ok(space.calls[0].path.includes('goldens/develop/teamstation/'))
    const refused = await runOne(
      options({
        stage: 'develop',
        acceptGoldens: ['first'],
        runDir: join(dir, 'run3')
      }),
      depsOf()
    )
    assert.deepEqual(
      [refused.code, refused.result.reason],
      [2, "--accept-goldens writes the run's own stage only, never develop"]
    )
  })

  it("accepts a candidate into the run's stage after an unbaselined run, rewriting the pin", async () => {
    const goldenKey = 'app-shell/splash/phone-launch#frames/first/ios-app@x'
    const harness = harnessOf({
      status: 'unbaselined',
      goldens: { differs: [], missing: [goldenKey] }
    })
    const writing = {
      ...harness,
      runScenario: async (spec, scenario, handoff, live) => {
        const out = join(handoff.runDir, 'goldens-out', `${goldenKey}.png`)
        mkdirSync(dirname(out), { recursive: true })
        writeFileSync(out, 'PNG candidate')
        return await harness.runScenario(spec, scenario, handoff, live)
      }
    }
    const { code } = await runOne(
      options({ acceptGoldens: ['first'], artifacts: join(dir, 'artifacts') }),
      depsOf({ harness: writing })
    )
    assert.equal(code, 4)
    const sha = sha256Of(Buffer.from('PNG candidate'))
    assert.ok(
      space.objects.has(
        objectKey('paul_newFeature', 'teamstation', goldenKey, sha)
      )
    )
    assert.equal(
      readFileSync(pinFile(checkout, SUITE, goldenKey), 'utf8'),
      `${sha}\n`
    )
    assert.ok(existsSync(join(dir, 'artifacts')))
    // What it accepted, in result.json, for a sweep to pin a browser droplet's run in its own checkout.
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).runner
        .accepted,
      [{ goldenKey, sha }]
    )
  })

  it('blocks on a problem the harness finds in the handoff, and checks its shape', async () => {
    const { code, result } = await runOne(
      options(),
      depsOf({ harness: harnessOf({ problem: 'no device for role "app"' }) })
    )
    assert.deepEqual([code, result.reason], [2, 'no device for role "app"'])
    assert.deepEqual(
      handoffShapeProblems({
        target: 7,
        surface: 'x',
        runDir: 'r',
        devices: {
          a: {
            id: 'i',
            deviceClass: 'c',
            real: 'yes',
            cloud: 'no',
            webcamCrop: [1]
          }
        },
        apps: { k: '' },
        browser: { device: 'd', placement: 'mac', features: 'gpu' },
        stack: { kind: 'seat', services: 'x', control: { url: 'u' } },
        secrets: { s: 1 },
        aiBudgetUsd: -1,
        fault: 3,
        goldensDir: 4,
        tools: { ffmpeg: '/f', ffprobe: '' },
        settings: {
          mailbox: 7,
          seats: [],
          seatCommand: 3,
          judgeBudgetUsd: -1,
          gogEnvFile: 4,
          webcam: {}
        }
      }),
      [
        'target is not a string',
        'devices.a.real is not a boolean',
        'devices.a.cloud is not a boolean',
        'devices.a.webcamCrop is not an object',
        'tools.ffprobe is not a string',
        'tools.tesseract is not a string',
        'settings.mailbox is not a string',
        'settings.seatCommand is not a string',
        'settings.seatManifest is not a string',
        'settings.seats is not an object',
        'settings.judgeBudgetUsd is not a number of dollars',
        'settings.gogEnvFile is not a string',
        'settings.webcam.url is not a string',
        'apps.k is not a string',
        'browser.placement is not mesh',
        'browser.features is not a list',
        'stack.kind is neither isolated nor none',
        'stack.services is not a list',
        'stack.control.token is not a string',
        'secrets.s is not a string',
        'aiBudgetUsd is not a number of dollars',
        'fault is not a string',
        'goldensDir is not a string'
      ]
    )
    // stack.handle: a path. The handoff has no version: the runner and the harness are one checkout.
    const shaped = {
      target: '',
      surface: 'web-chromium',
      runDir: '/r',
      devices: {},
      apps: {},
      stack: {
        kind: 'isolated',
        origin: 'https://o',
        services: [],
        handle: '/stacks/s.json'
      },
      secrets: {},
      aiBudgetUsd: 1,
      tools: { ffmpeg: '/f', ffprobe: '/p', tesseract: '/t' },
      settings: {
        mailbox: 'm',
        seats: {},
        seatCommand: 's',
        seatManifest: 'm',
        judgeBudgetUsd: 1
      }
    }
    assert.deepEqual(handoffShapeProblems(shaped), [])
    assert.deepEqual(
      handoffShapeProblems({
        ...shaped,
        stack: { ...shaped.stack, handle: 7 }
      }),
      ['stack.handle is not a string']
    )
    assert.ok(
      handoffShapeProblems({
        target: '',
        surface: 'x',
        runDir: 'r',
        settings: []
      }).includes('settings is not an object')
    )
    assert.deepEqual(stackOfHandle({ origin: 'o' }), {
      kind: 'isolated',
      origin: 'o',
      services: []
    })
  })

  it('names the surface and the scenario when the spec has more than one, and blocks a manual spec', async () => {
    const two = needsOf({ scenarios: ['a', 'b'] })
    assert.match(
      (await runOne(options(), depsOf({ needs: two }))).result.reason,
      /has the scenarios a, b; name one with --scenario/
    )
    const surfaces = needsOf({
      surfaces: { 'ios-app': { devices: [] }, 'android-app': { devices: [] } }
    })
    assert.match(
      (
        await runOne(
          options({ runDir: join(dir, 'r2') }),
          depsOf({ needs: surfaces })
        )
      ).result.reason,
      /runs on ios-app, android-app; name one with --surface/
    )
    assert.equal(
      (
        await runOne(
          options({ runDir: join(dir, 'r3') }),
          depsOf({ needs: needsOf({ manual: true }) })
        )
      ).result.reason,
      'manual: a person must act'
    )
    const kept = needsOf({
      scenarios: ['a', 'b'],
      surfaces: { 'ios-app': { devices: [] }, 'android-app': { devices: [] } }
    })
    const keptTo = await runOne(
      options({ runDir: join(dir, 'r5'), scenario: 'b', surface: 'ios-app' }),
      depsOf({
        needs: kept,
        harness: {
          ...harnessOf(),
          normalizedNeeds: (spec, scenario) =>
            scenario === 'b'
              ? {
                  ...spec.needs,
                  surfaces: {
                    'android-app': spec.needs.surfaces['android-app']
                  }
                }
              : spec.needs
        }
      })
    )
    assert.deepEqual(
      [keptTo.code, keptTo.result.status, keptTo.result.reason],
      [
        3,
        'harness-error',
        'app-shell/splash/phone-launch#b runs on android-app, not ios-app; name one of those with --surface'
      ]
    )
    const crash = await runOne(
      options({ runDir: join(dir, 'r4') }),
      depsOf({
        loadCheckout: () => {
          throw new TypeError('boom')
        }
      })
    )
    assert.deepEqual([crash.code, crash.result.status], [3, 'harness-error'])
    assert.match(
      readFileSync(join(dir, 'r4', 'run.log'), 'utf8'),
      /TypeError: boom/
    )
  })

  it('finds a stack by id or pool name among those up here, the newest first', () => {
    const dirs = { ledgers: join(dir, 'l'), stacks: join(dir, 's') }
    for (const [id, state] of [
      ['e2e-stack-20261101-000000', 'up'],
      ['e2e-stack-a-20261102-000000', 'up'],
      ['e2e-stack-20261103-000000', 'removed']
    ]) {
      writePrivate(join(dirs.ledgers, `${id}.json`), {
        id,
        stamp: id.slice(-15),
        state,
        version: 3,
        resources: { machine: { pool: 'pool-06' } }
      })
      writePrivate(join(dirs.stacks, `${id}.json`), { id })
    }
    assert.equal(findStack(dirs, 'pool-06').id, 'e2e-stack-a-20261102-000000')
    assert.equal(
      findStack(dirs, 'e2e-stack-20261101-000000').id,
      'e2e-stack-20261101-000000'
    )
    assert.throws(
      () => findStack(dirs, 'e2e-stack-20261103-000000'),
      /no stack e2e-stack-20261103-000000 is up/
    )
    rmSync(join(dirs.stacks, 'e2e-stack-20261101-000000.json'))
    assert.throws(
      () => findStack(dirs, 'e2e-stack-20261101-000000'),
      /has no handle at/
    )
    assert.equal(EXIT_CODES.unbaselined, 4)
    assert.equal(
      statSync(join(dirs.ledgers, 'e2e-stack-20261101-000000.json')).mode &
        0o777,
      0o600
    )
  })
  it("runs on a stack from its handle with only the Space's key on a machine with no hub, and writes where the browser ran", async () => {
    const web = needsOf({
      stack: 'isolated',
      apps: [],
      secrets: ['jev'],
      surfaces: {
        'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
      },
      scenarios: ['real-ranking']
    })
    const handleFile = join(dir, 'pool-03.json')
    writeFileSync(
      handleFile,
      JSON.stringify({
        id: 'e2e-stack-x-1',
        name: 'pool-03',
        origin: 'https://pool-03.stacks.example.test',
        faults: {
          url: 'https://pool-03.stacks.example.test/__e2e/',
          token: 'fault-token-3'
        },
        services: []
      })
    )
    // A browser row's browser is the mesh's: with no Mason target it is Blocked before anything is leased.
    delete env.MASON_API_KEY
    env.MASON_CONFIG = join(dir, 'no-config.json')
    const secrets = { testingSpace: SECRETS.testingSpace, jev: SECRETS.jev }
    const noTarget = depsOf({ needs: web, secrets })
    const refused = await runOne(
      options({
        stackHandle: handleFile,
        runId: 'b6',
        runDir: join(dir, 'run-b6')
      }),
      noTarget
    )
    assert.deepEqual(
      [refused.code, refused.result.reason],
      [
        2,
        'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
      ]
    )
    assert.equal(noTarget.maestro.connected, undefined)
    assert.equal(runs.length, 0)
    env.MASON_API_KEY = 'mason-key-stack-31'
    const deps = depsOf({ needs: web, secrets })
    const { code, result } = await runOne(
      options({ stackHandle: handleFile, runId: 'b7' }),
      deps
    )
    assert.equal(code, 0, said.join('\n'))
    // A pool stack is a Mason machine reached by mason ssh/scp: no shortfall.
    const shortfalls = []
    assert.deepEqual(
      {
        ...result.runner,
        shortfalls: result.runner.shortfalls.map(
          ({ scenario, step, tool }) => ({ scenario, step, tool })
        )
      },
      {
        runDir: join(dir, 'run'),
        placement: 'mesh',
        browser: { device: 'browser-generic-1@node-m', features: [] },
        // The client and the binary the run used, by version and path.
        mason: {
          client: {
            name: '@edge.app/mason',
            version: '2.8.0',
            path: '/mason-cli'
          },
          binary: { version: '2.8.0', path: '/state/mason/bin/mason' }
        },
        shortfalls
      }
    )
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).runner,
      result.runner
    )
    const [{ handoff, live }] = runs
    // The browser's target is in the handoff, and its lease is the harness's first.
    assert.equal(handoff.target, 'https://mason.test')
    assert.equal(handoff.browser.device, 'browser-generic-1@node-m')
    assert.equal(handoff.stack.origin, 'https://pool-03.stacks.example.test')
    assert.equal(live.env.MASON_API_KEY, 'mason-key-stack-31')
    assert.equal((await live.browser.lease()).id, 'browser-generic-1@node-m')
    assert.ok(
      !deps.execCalls.some(call => call[0] === 'api'),
      'the sweep checks its own stacks'
    )
    // The run's own Mason homes (under its run directory) and the installed binary, readied before the client connects.
    assert.deepEqual(deps.readied, [join(dir, 'run')])
    // The same spec on a stack whose handle is gone, and on one given twice.
    assert.equal(
      (
        await runOne(
          options({
            stackHandle: join(dir, 'none.json'),
            runDir: join(dir, 'r2')
          }),
          depsOf({ needs: web, secrets })
        )
      ).result.reason,
      `no stack handle at ${join(dir, 'none.json')}`
    )
    assert.equal(
      (
        await runOne(
          options({
            stackHandle: handleFile,
            stack: 'pool-03',
            runDir: join(dir, 'r3')
          }),
          depsOf({ needs: web, secrets })
        )
      ).result.reason,
      'give --stack or --stack-handle, not both'
    )
  })

  it('needs the Mason target on a stack from its handle only for a device role, and blocks a dump world it cannot restore', async () => {
    const handleFile = join(dir, 'pool-03.json')
    writeFileSync(
      handleFile,
      JSON.stringify({
        id: 'e2e-stack-x-1',
        name: 'pool-03',
        origin: 'https://pool-03.stacks.example.test',
        services: []
      })
    )
    const phone = needsOf({ stack: 'isolated' })
    delete env.MASON_API_KEY
    env.MASON_CONFIG = join(dir, 'no-config.json')
    const { result } = await runOne(
      options({ stackHandle: handleFile }),
      depsOf({ needs: phone, secrets: { testingSpace: SECRETS.testingSpace } })
    )
    assert.equal(
      result.reason,
      'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'
    )
    mkdirSync(join(checkout, 'e2e', 'fixtures', 'dumps'), { recursive: true })
    writeFileSync(
      join(checkout, 'e2e', 'fixtures', 'dumps', 'coach-season-dump.dump'),
      'dump'
    )
    const dump = needsOf({
      stack: 'isolated',
      apps: [],
      fixtures: ['coach-season-dump'],
      surfaces: {
        'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
      }
    })
    // A browser row reaches the mesh, so it has the target.
    env.MASON_API_KEY = MASON_KEY
    const blocked = await runOne(
      options({ stackHandle: handleFile, runDir: join(dir, 'r2') }),
      depsOf({ needs: dump, secrets: { testingSpace: SECRETS.testingSpace } })
    )
    assert.equal(
      blocked.result.reason,
      "a dump world (coach-season-dump) is restored over the stack machine's ssh, and the handle names no machine"
    )
  })

  describe('device caps and simulator slots', () => {
    const iosCatalog = {
      'node-m': {
        ios: {
          runtimes: [{ available: true }],
          deviceTypes: [{ name: 'iPhone 17', productFamily: 'iPhone' }]
        }
      }
    }
    const allowedPhone = needsOf({
      surfaces: {
        'ios-app': {
          devices: [{ role: 'app', needs: ['ios-phone'], simulator: 'allowed' }]
        }
      }
    })
    const creates = maestro =>
      maestro.calls.filter(call => call[0] === 'createDevice').length
    const leases = maestro =>
      maestro.calls.filter(call => call[0] === 'lease').length

    it('blocks a role capped at 0 that may not use a simulator, without a lease or a create', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        catalog: iosCatalog
      })
      const { code, result } = await runOne(
        options({ maxDevices: { 'ios-phone': 0 } }),
        depsOf({ maestro })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [
          2,
          'blocked',
          'device cap ios-phone=0, and the spec allows no simulator'
        ]
      )
      assert.deepEqual([creates(maestro), leases(maestro)], [0, 0])
    })

    it('blocks a role capped at 0 under simulatorSlots 0 though its spec allows a simulator', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        catalog: iosCatalog
      })
      const { code, result } = await runOne(
        options({ maxDevices: { 'ios-phone': 0 } }),
        depsOf({
          maestro,
          needs: allowedPhone,
          config: { ...config, simulatorSlots: 0 }
        })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [
          2,
          'blocked',
          'device cap ios-phone=0, and no simulator slots (simulatorSlots 0)'
        ]
      )
      assert.deepEqual([creates(maestro), leases(maestro)], [0, 0])
      // The settings' maxDevices caps a lone run too.
      const lone = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        catalog: iosCatalog
      })
      const again = await runOne(
        options({ runDir: join(dir, 'r2') }),
        depsOf({
          maestro: lone,
          needs: allowedPhone,
          config: {
            ...config,
            simulatorSlots: 0,
            maxDevices: { 'ios-phone': 0 }
          }
        })
      )
      assert.equal(again.result.status, 'blocked')
      assert.equal(creates(lone), 0)
    })

    it('makes no simulator under simulatorSlots 0: with no free iPhone it waits and blocks naming the slots', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('HELD', { lease: { id: 'x' } })],
        catalog: iosCatalog
      })
      let now = 0
      const { code, result } = await runOne(
        options(),
        depsOf({
          maestro,
          needs: allowedPhone,
          config: { ...config, simulatorSlots: 0 },
          clock: () => now,
          sleep: async ms => (now += ms)
        })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [
          2,
          'blocked',
          'no free physical ios-phone (asked: node-m, node-k), and no simulator slots (simulatorSlots 0)'
        ]
      )
      assert.equal(creates(maestro), 0)
    })

    it('blocks, not a harness error, when the hub answers the create that it shares only config.json devices', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('HELD', { lease: { id: 'x' } })],
        peers: [],
        catalog: iosCatalog
      })
      maestro.createDevice = async options => {
        maestro.calls.push(['createDevice', options])
        throw new Error('this hub shares only config.json <devices>')
      }
      const { code, result } = await runOne(
        options(),
        depsOf({ maestro, needs: allowedPhone })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [
          2,
          'blocked',
          'no free physical ios-phone, and no hub can make a simulator for it (asked: node-m; node-m refused to make one (it shares only config.json devices, or none))'
        ]
      )
    })

    it('blocks (exit 2), not a harness error, when a hub that shares nothing answers the create FORBIDDEN (R2)', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('HELD', { lease: { id: 'x' } })],
        peers: [],
        catalog: iosCatalog
      })
      maestro.createDevice = async options => {
        maestro.calls.push(['createDevice', options])
        throw Object.assign(
          new Error(
            `this hub shares only nothing; a remote caller cannot create "${options.name}" (FORBIDDEN)`
          ),
          { name: 'MasonError', code: 'FORBIDDEN' }
        )
      }
      const { code, result } = await runOne(
        options(),
        depsOf({ maestro, needs: allowedPhone })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [
          2,
          'blocked',
          'no free physical ios-phone, and no hub can make a simulator for it (asked: node-m; node-m refused to make one (it shares only config.json devices, or none))'
        ]
      )
    })

    it('still leases a free device under a cap above 0, and takes a simulator once its own run reaches the cap', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        catalog: iosCatalog
      })
      const { code } = await runOne(
        options({ maxDevices: { 'ios-phone': 1 } }),
        depsOf({ maestro, config: { ...config, simulatorSlots: 0 } })
      )
      assert.equal(code, 0)
      assert.deepEqual(
        maestro.calls.find(call => call[0] === 'lease').slice(0, 2),
        ['lease', 'IPHONE1@node-m']
      )
      assert.equal(creates(maestro), 0)
      // Two iPhone roles under a cap of 1: the first leases the iPhone, the second gets a simulator, not the second iPhone.
      const two = needsOf({
        surfaces: {
          'ios-app': {
            devices: [
              { role: 'coach', needs: ['ios-phone'] },
              { role: 'parent', needs: ['ios-phone'], simulator: 'allowed' }
            ]
          }
        }
      })
      const pair = fakeMaestro({
        devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')],
        catalog: iosCatalog
      })
      await runOne(
        options({ maxDevices: { 'ios-phone': 1 }, runDir: join(dir, 'r2') }),
        depsOf({ maestro: pair, needs: two })
      )
      assert.deepEqual(
        pair.calls.filter(call => call[0] === 'lease').map(call => call[1]),
        ['IPHONE1@node-m', 'SIM-1@node-m']
      )
      assert.equal(creates(pair), 1)
    })
  })

  describe('excluded devices', () => {
    const leases = maestro =>
      maestro.calls.filter(call => call[0] === 'lease').map(call => call[1])

    it('never leases a device the settings or the command line exclude, the two lists merged, even one the sweep set aside', async () => {
      const maestro = fakeMaestro({
        devices: [
          meshDevice('A', { hub: 'node-k' }),
          meshDevice('B', { hub: 'node-k' }),
          meshDevice('C')
        ]
      })
      const { code } = await runOne(
        options({
          excludeDevices: ['B@node-k'],
          assigned: { app: 'A@node-k' }
        }),
        depsOf({ maestro, config: { ...config, excludeDevices: ['A@node-k'] } })
      )
      assert.equal(code, 0)
      assert.deepEqual(leases(maestro), ['C@node-m'])
      assert.ok(
        said.includes('excluded devices (never leased): A@node-k, B@node-k')
      )
      assert.ok(
        said.includes(
          'app: A@node-k, set aside by the sweep, is no longer free (it is excluded); looking again'
        )
      )
    })

    it('blocks at once, naming them, a role whose every matching device is excluded, without a lease or a wait', async () => {
      const maestro = fakeMaestro({
        devices: [
          meshDevice('FAKE13PRO01', { hub: 'node-k' }),
          meshDevice('FAKEPHONE01', { hub: 'node-b', lease: { id: 'x' } }),
          meshDevice('PIXEL1', { cls: 'android-phone' })
        ]
      })
      let slept = 0
      const { code, result } = await runOne(
        options({ excludeDevices: ['FAKEPHONE01@node-b'] }),
        depsOf({
          maestro,
          config: { ...config, excludeDevices: ['FAKE13PRO01@node-k'] },
          sleep: async () => slept++
        })
      )
      assert.deepEqual([code, result.status], [2, 'blocked'])
      assert.equal(
        result.reason,
        "no physical ios-phone that is not excluded: the mesh's matching ios-phone devices are excluded: FAKE13PRO01@node-k, FAKEPHONE01@node-b (excludeDevices; asked: node-m, node-k)"
      )
      assert.deepEqual([leases(maestro), slept], [[], 0])
    })

    it('waits for a held device that is not excluded, naming the exclusions when it blocks', async () => {
      const maestro = fakeMaestro({
        devices: [
          meshDevice('A', { hub: 'node-k' }),
          meshDevice('HELD', { lease: { id: 'x' } })
        ]
      })
      let now = 0
      const { result } = await runOne(
        options(),
        depsOf({
          maestro,
          config: { ...config, excludeDevices: ['A@node-k'] },
          clock: () => now,
          sleep: async ms => (now += ms)
        })
      )
      assert.equal(
        result.reason,
        'no free physical ios-phone (asked: node-m, node-k) (excluded: A@node-k)'
      )
      assert.deepEqual(leases(maestro), [])
    })
  })

  it("reads the chosen scenario's needs, and blocks a mason-gap before stackUp and before any lease", async () => {
    // Two phones each needing ios-phone gpu, with network-shaping in the scenario `shaped` alone.
    const rolesOf = scenario =>
      ['a', 'b'].map(role => ({
        role,
        needs: [
          'ios-phone',
          'gpu',
          ...(scenario === 'shaped' ? ['network-shaping'] : [])
        ],
        simulator: 'never'
      }))
    const asked = []
    const harness = {
      ...harnessOf(),
      normalizedNeeds: (spec, scenario) => {
        asked.push(scenario)
        return scenario == null
          ? spec.needs
          : {
              ...spec.needs,
              surfaces: { 'ios-app': { devices: rolesOf(scenario) } }
            }
      }
    }
    const mesh = () => [
      meshDevice('G1', { features: ['gpu'], trafficShaping: true }),
      meshDevice('G2', { features: ['gpu'] })
    ]
    const brought = []
    const stackUp = async () => {
      brought.push('up')
      throw new Error('no stack is brought up in this test')
    }
    const maestro = fakeMaestro({ devices: mesh() })
    const needs = needsOf({
      stack: 'isolated',
      scenarios: ['shaped', 'plain'],
      surfaces: { 'ios-app': { devices: rolesOf() } }
    })
    const blocked = await runOne(
      options({ scenario: 'shaped' }),
      depsOf({ needs, harness, maestro, stackUp })
    )
    assert.deepEqual(
      [blocked.code, blocked.result.status, blocked.result.reason],
      [
        2,
        'blocked',
        'mason-gap:network-shaping: needs 2 physical ios-phone gpu at once; the mesh has 1 with network-shaping (asked: node-m, node-k)'
      ]
    )
    assert.deepEqual(asked, [undefined, 'shaped'])
    assert.deepEqual(brought, [])
    assert.equal(
      maestro.calls.some(call => call[0] === 'lease'),
      false
    )
    assert.equal(runs.length, 0)
    // The spec's other scenario declares no shaping: it leases both unshaped-or-not gpu phones and runs.
    const plain = fakeMaestro({ devices: mesh() })
    const ran = await runOne(
      options({ scenario: 'plain', runDir: join(dir, 'plain') }),
      depsOf({ needs: { ...needs, stack: 'none' }, harness, maestro: plain })
    )
    assert.equal(ran.code, 0)
    assert.deepEqual(
      plain.calls
        .filter(call => call[0] === 'lease')
        .map(call => call[1])
        .sort(),
      ['G1@node-m', 'G2@node-m']
    )
    assert.deepEqual(runs[0].handoff.devices.a.deviceClass, 'ios-phone')
  })

  it('blocks an appearance role mason-gap:appearance with no simulator slots, and checks one role again before its device wait', async () => {
    const dark = needsOf({
      surfaces: {
        'ios-app': {
          devices: [
            {
              role: 'app',
              needs: ['ios-phone', 'appearance'],
              simulator: 'allowed'
            }
          ]
        }
      }
    })
    config = { ...config, simulatorSlots: 0 }
    const noSlots = await runOne(
      options(),
      depsOf({
        needs: dark,
        maestro: fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      })
    )
    assert.deepEqual(
      [noSlots.code, noSlots.result.reason],
      [
        2,
        'mason-gap:appearance: no physical ios-phone on the mesh has appearance (asked: node-m, node-k), and no simulator slots (simulatorSlots 0)'
      ]
    )
    // The run's first listing has a held shapeable phone; it is gone from the next: the role blocks naming the gap, without waiting.
    const shaped = needsOf({
      surfaces: {
        'ios-app': {
          devices: [
            {
              role: 'app',
              needs: ['ios-phone', 'network-shaping'],
              simulator: 'never'
            }
          ]
        }
      }
    })
    const maestro = fakeMaestro({
      devices: [
        meshDevice('IPHONE1'),
        meshDevice('SHAPED', { trafficShaping: true, lease: { id: 'x' } })
      ]
    })
    const listing = maestro.devices
    let listed = 0
    maestro.devices = async () =>
      listed++ === 0 ? await listing() : (await listing()).slice(0, 1)
    const slept = []
    const gone = await runOne(
      options({ runDir: join(dir, 'gone') }),
      depsOf({ needs: shaped, maestro, sleep: async ms => slept.push(ms) })
    )
    assert.deepEqual(
      [gone.code, gone.result.reason],
      [
        2,
        'mason-gap:network-shaping: no physical ios-phone on the mesh has network-shaping (asked: node-m, node-k)'
      ]
    )
    assert.deepEqual(slept, [])
  })

  it("goes straight to a simulator when the sweep gave the role one, and leaves alone the devices the sweep's other runs hold", async () => {
    const sim = needsOf({
      surfaces: {
        'ios-app': {
          devices: [{ role: 'app', needs: ['ios-phone'], simulator: 'allowed' }]
        }
      }
    })
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1')],
      catalog: {
        'node-m': {
          ios: {
            runtimes: [{ available: true }],
            deviceTypes: [{ name: 'iPhone 17', productFamily: 'iPhone' }]
          }
        }
      }
    })
    await runOne(
      options({ assigned: { app: 'simulator' }, runId: 'm2' }),
      depsOf({ needs: sim, maestro })
    )
    assert.ok(
      maestro.calls.some(call => call[0] === 'createDevice'),
      'a simulator was made'
    )
    assert.ok(
      !maestro.calls.some(
        call => call[0] === 'lease' && call[1] === 'IPHONE1@node-m'
      ),
      'the free iPhone was left for the run it was set aside for'
    )
    const avoided = fakeMaestro({
      devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')]
    })
    await runOne(
      options({ avoid: ['IPHONE1@node-m'], runDir: join(dir, 'r2') }),
      depsOf({ maestro: avoided })
    )
    assert.deepEqual(
      avoided.calls.find(call => call[0] === 'lease').slice(0, 2),
      ['lease', 'IPHONE2@node-m']
    )
  })

  it("records the principal Mason holds a granted lease under, for a stopped run's release by label", async () => {
    const held = new HeldReleases()
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1')],
      principal: 'key:k-77'
    })
    const { code } = await runOne(
      options({ runId: 'r9' }),
      depsOf({ maestro, held, hostname: 'node-m' })
    )
    assert.equal(code, 0)
    assert.equal(held.principal, 'key:k-77')
    // Released by its recorded id, through its handle.
    assert.ok(
      maestro.calls.some(
        call => call[0] === 'release' && call[1] === 'IPHONE1@node-m'
      )
    )
  })

  describe('under a lease its caller holds (--lease)', () => {
    const HELD = 'IPHONE1@node-m'
    const FREE = 'IPHONE2@node-m'
    const names = maestro => maestro.calls.map(call => call[0])
    const of = (maestro, ...wanted) =>
      maestro.calls
        .filter(call => wanted.includes(call[0]))
        .map(call => call.slice(0, 2))
    /** Two iPhones, the first under the caller's lease L42. */
    const heldMesh = (extra = {}) => {
      const lease = callerLease('L42', HELD)
      return fakeMaestro({
        devices: [
          meshDevice('IPHONE1', { lease: { id: 'L42' } }),
          meshDevice('IPHONE2')
        ],
        leases: [lease],
        ...extra
      })
    }
    const twoRoles = overrides =>
      needsOf({
        apps: [],
        surfaces: {
          'ios-app': {
            devices: ['a', 'b'].map(role => ({
              role,
              needs: ['ios-phone'],
              simulator: 'never'
            }))
          }
        },
        ...overrides
      })
    const runLog = () => readFileSync(join(dir, 'run', 'run.log'), 'utf8')

    it("drives the device under the caller's lease, installs the build there, and detaches it, taking, renewing and releasing no lease", async () => {
      const held = new HeldReleases()
      const maestro = heldMesh()
      let view
      const { code, result } = await runOne(
        options({ leases: parseLeases([`app=L42:${HELD}`]) }),
        depsOf({ maestro, held, onRun: run => (view = run) })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.equal(result.status, 'passed')
      assert.equal(runs[0].handoff.devices.app.id, HELD)
      assert.deepEqual(of(maestro, 'installApp', 'lease', 'renew', 'release'), [
        ['installApp', HELD]
      ])
      // One session closed at the check, the run's own at its end.
      assert.deepEqual(names(maestro), [
        'devices',
        'claim',
        'detach',
        'claim',
        'attach',
        'installApp',
        'claim',
        'detach',
        'close'
      ])
      const log = runLog()
      assert.ok(log.includes(` --lease app=L42:${HELD}\n`), log)
      assert.ok(
        log.includes(
          `app: physical ios-phone ${HELD} under the caller's lease L42, which ends 2099-01-01T00:00:00Z\n`
        ),
        log
      )
      assert.ok(
        log.includes(
          `detached ${HELD}; the caller's lease L42 is left as it is\n`
        ),
        log
      )
      assert.doesNotMatch(log, /IPHONE1@node-m leased|released IPHONE1@node-m/)
      // Its principal is not one the run was granted a lease under; a stop is told to keep the lease.
      assert.equal(held.principal, undefined)
      assert.deepEqual([...view.callerLeases], ['L42'])
    })

    it('uninstalls a newer build under the lease, as on a phone it leased', async () => {
      const maestro = heldMesh({
        failures: {
          installApp: ['INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected']
        }
      })
      const { code } = await runOne(
        options({ leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({ maestro })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(of(maestro, 'installApp', 'uninstallApp'), [
        ['installApp', HELD],
        ['uninstallApp', HELD],
        ['installApp', HELD]
      ])
    })

    it('leases a free device for the role not named, never the held one, and releases it alone', async () => {
      // The free role comes first, and the held phone is listed first.
      const maestro = heldMesh()
      maestro.lease = (lease => async leaseOptions => {
        assert.equal(leaseOptions.device, FREE)
        return await lease(leaseOptions)
      })(maestro.lease)
      const devices = await maestro.devices()
      // Mason may list the phone as free to its own holder.
      delete devices[0].lease
      devices[0].available = true
      const { code } = await runOne(
        options({ apps: {}, leases: parseLeases([`b=L42:${HELD}`]) }),
        depsOf({ maestro, needs: twoRoles() })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(of(maestro, 'lease', 'release'), [
        ['lease', FREE],
        ['release', FREE]
      ])
      assert.deepEqual(
        Object.values(runs[0].handoff.devices).map(device => device.id),
        [FREE, HELD]
      )
      const log = runLog()
      assert.ok(log.includes(`a: physical ios-phone ${FREE} leased\n`), log)
      assert.ok(log.includes(`released ${FREE}\n`), log)
    })

    it('lists the mesh once, before any claim, with every role held, a role that needs a Mason feature and a browser asked for included', async () => {
      const maestro = heldMesh({
        devices: [
          meshDevice('IPHONE1', { features: ['appearance'] }),
          meshDevice('IPHONE2')
        ],
        leases: [callerLease('L42', HELD), callerLease('L43', FREE)]
      })
      const { code } = await runOne(
        options({
          apps: {},
          leases: parseLeases([`a=L42:${HELD}`, `b=L43:${FREE}`])
        }),
        depsOf({ maestro, needs: twoRoles() })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(of(maestro, 'lease', 'renew', 'release'), [])
      assert.equal(names(maestro).filter(name => name === 'devices').length, 1)
      assert.equal(names(maestro)[0], 'devices')
      // A free role that needs a Mason feature, and a browser, are checked against that same listing.
      const gap = heldMesh()
      const blocked = await runOne(
        options({
          apps: {},
          runDir: join(dir, 'gap'),
          leases: parseLeases([`a=L42:${HELD}`])
        }),
        depsOf({
          maestro: gap,
          needs: twoRoles({
            surfaces: {
              'ios-app': {
                devices: [
                  { role: 'a', needs: ['ios-phone'], simulator: 'never' },
                  {
                    role: 'b',
                    needs: ['ios-phone', 'appearance'],
                    simulator: 'never'
                  }
                ]
              }
            }
          })
        })
      )
      assert.equal(blocked.code, 2)
      assert.match(blocked.result.reason, /^mason-gap:appearance: /)
      assert.equal(names(gap).filter(name => name === 'devices').length, 1)
      const noBrowser = heldMesh()
      const browserless = await runOne(
        options({
          apps: {},
          runDir: join(dir, 'browser'),
          leases: parseLeases([`L42:${HELD}`])
        }),
        depsOf({
          maestro: noBrowser,
          needs: needsOf({
            apps: [],
            surfaces: {
              'ios-app': {
                devices: [
                  { role: 'app', needs: ['ios-phone'], simulator: 'never' }
                ],
                browser: { role: 'browser', needs: [] }
              }
            }
          })
        })
      )
      assert.equal(browserless.code, 2)
      assert.match(browserless.result.reason, /^runner:needs-mason-browser/)
      assert.equal(
        names(noBrowser).filter(name => name === 'devices').length,
        1
      )
    })

    it("counts the caller's phone for its own role alone when the mesh lacks a feature, before a stack and at procurement, and when the rest is excluded", async () => {
      const shaped = {
        surfaces: {
          'ios-app': {
            devices: ['a', 'b'].map(role => ({
              role,
              needs: ['ios-phone', 'appearance'],
              simulator: 'never'
            }))
          }
        }
      }
      const held = meshDevice('IPHONE1', { features: ['appearance'] })
      const other = meshDevice('IPHONE2', { features: ['appearance'] })
      const run = async (maestro, name, extra = {}, needs = shaped) =>
        await runOne(
          options({
            apps: {},
            runDir: join(dir, name),
            leases: parseLeases([`a=L42:${HELD}`]),
            ...extra
          }),
          depsOf({
            maestro,
            needs: twoRoles(needs),
            sleep: async () => assert.fail('no device is waited for')
          })
        )
      // One such phone, the held one: the other role can never be met.
      const early = heldMesh({ devices: [held, meshDevice('IPHONE2')] })
      const first = await run(early, 'early')
      assert.deepEqual([first.code, first.result.status], [2, 'blocked'])
      assert.match(
        first.result.reason,
        /^mason-gap:appearance: no physical ios-phone on the mesh has appearance /
      )
      assert.ok(!names(early).includes('attach'))
      // The mesh's other one is gone from the feature by the time the role is procured.
      const later = heldMesh({ devices: [held, other] })
      const list = later.devices
      later.devices = async () =>
        names(later).includes('devices')
          ? (await list()).map(row =>
              row.id === FREE ? meshDevice('IPHONE2') : row
            )
          : await list()
      const second = await run(later, 'later')
      assert.match(second.result.reason, /^mason-gap:appearance: /)
      // Every other match excluded: said at once, as without the flag.
      const third = await run(
        heldMesh(),
        'excluded',
        { excludeDevices: [FREE] },
        {}
      )
      assert.match(
        third.result.reason,
        /^no physical ios-phone that is not excluded: /
      )
    })

    it('asks a real target for its devices once with two roles held, and ends neither lease', async () => {
      const target = await startFakeTarget({
        attach: true,
        devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')]
      })
      try {
        const leases = [HELD, FREE].map(device =>
          target.grant({ device, label: 'lane-a' })
        )
        const before = leases.map(lease => ({ ...lease }))
        process.env.MASON_CLI_BIN = fakeInstalledMason(join(dir, 'installed'))
        const deps = depsOf({
          needs: twoRoles(),
          loadMasonClient: () => loadMasonClient()
        })
        deps.env = { ...env, MASON_URL: target.url }
        const { code } = await runOne(
          options({
            apps: {},
            leases: parseLeases([
              `a=${leases[0].id}:${HELD}`,
              `b=${leases[1].id}:${FREE}`
            ])
          }),
          deps
        )
        assert.equal(code, 0, said.join('\n'))
        const asked = target.calls.map(({ method, path }) =>
          `${method} ${path}`.replace('/api/v2/test-devices', '')
        )
        assert.equal(asked.filter(line => line === 'GET /devices').length, 1)
        assert.ok(
          asked.indexOf('GET /devices') < asked.indexOf('GET /leases/L1'),
          asked.join('\n')
        )
        assert.ok(
          !asked.some(line => /^DELETE|^POST \/leases/.test(line)),
          asked.join('\n')
        )
        assert.deepEqual(target.leases, before)
      } finally {
        await target.close()
      }
    })

    describe('stopped while its stack is still to come down', () => {
      let phone
      let target
      let hook
      let held
      let stackIsDown

      beforeEach(async () => {
        hook = undefined
        stackIsDown = undefined
        held = new HeldReleases()
        phone = meshDevice('IPHONE1')
        target = await startFakeTarget({
          attach: true,
          stall: false,
          devices: [phone],
          onRequest: async call => await hook?.(call)
        })
        process.env.MASON_CLI_BIN = fakeInstalledMason(join(dir, 'installed'))
      })
      afterEach(async () => await target.close())

      /** What the run has asked of the phone since call `from`, but for reads of its record. */
      const asked = (from = 0) =>
        target.calls
          .slice(from)
          .filter(call => call.path.includes(`/devices/${HELD}/`))
          .map(call => call.path.split('/').at(-1))
      const until = async ready => {
        const end = Date.now() + 10_000
        while (!ready()) {
          assert.ok(Date.now() < end, `never so: ${ready}\n${said.join('\n')}`)
          await new Promise(resolve => setTimeout(resolve, 5))
        }
      }
      /** Holds the answer to the phone's next `step` request until the function it resolves to is called. */
      const holding = step =>
        new Promise(resolve => {
          hook = async call => {
            if (!call.path.endsWith(`/${step}`)) return
            hook = undefined
            await new Promise(_resolve => resolve(_resolve))
          }
        })
      /** The run under the caller's lease, on a stack whose teardown lasts until `stackIsDown()`: the process outlives the detach. */
      const run = async (runNeeds, runOptions, runScenario) => {
        const lease = target.grant({ device: HELD, label: 'lane-a' })
        const deps = depsOf({
          held,
          needs: needsOf({ stack: 'isolated', ...runNeeds }),
          harness: { ...harnessOf(), runScenario },
          loadMasonClient: () => loadMasonClient(),
          poolDeps: {
            exec: async () => ({ code: 0, stdout: '', stderr: '' })
          },
          stackUp: async () => {
            const file = join(env.TS_E2E_STACKS, 'e2e-stack-x-1.json')
            writePrivate(file, {
              id: 'e2e-stack-x-1',
              name: 'pool-06',
              origin: 'https://pool-06.stacks.example.test',
              machine: 'tm-80',
              services: []
            })
            return file
          },
          stackDown: async () =>
            await new Promise(resolve => (stackIsDown = resolve))
        })
        deps.env = { ...env, MASON_URL: target.url }
        return await runOne(
          options({
            leases: parseLeases([`${lease.id}:${HELD}`]),
            ...runOptions
          }),
          deps
        )
      }

      it('lets nothing the scenario calls after the detach reach the phone, or attach it again', async () => {
        const errors = []
        let after
        await run(
          { apps: [] },
          { apps: {} },
          async (spec, scenario, handoff, live) => {
            const attach = { device: HELD, platform: 'ios' }
            const device = await live.maestro.attach(attach)
            // A read under way as the stop lands, which Mason answers once the session is closed.
            const read = holding('hierarchy')
            const reading = device
              .hierarchy()
              .catch(error => errors.push(error))
            const answer = await read
            const stopping = target.calls.length
            held.releaseAll()
            await until(() => asked(stopping).includes('detach'))
            after = target.calls.length
            answer()
            await reading
            for (const again of [
              async () => await device.screenshot(),
              async () => await device.tapOn('Login'),
              async () => await live.maestro.attach(attach),
              async () => await live.maestro.detach(HELD)
            ])
              await again().catch(error => errors.push(error))
            await until(() => stackIsDown != null)
            stackIsDown()
            throw new Error('the tap missed')
          }
        )
        assert.deepEqual(asked(after), [])
        assert.equal(errors.length, 5)
        assert.equal(phone.attached, false)
        assert.equal(target.leases.length, 1)
      })

      it("detaches the phone once the runner's own attach, under way as the stop lands, is answered, and sets nothing up on it", async () => {
        const attaching = holding('attach')
        const running = run({}, {}, async () => assert.fail('no scenario runs'))
        await until(() => asked().includes('attach'))
        const answer = await attaching
        held.releaseAll()
        // The stop has let go of the phone, and is at the stack's teardown.
        await until(() => stackIsDown != null)
        const answered = target.calls.length
        answer()
        await until(() =>
          said.some(line => /^(blocked|harness-error): /.test(line))
        )
        stackIsDown()
        const { code, result } = await running
        assert.deepEqual(asked(answered), ['detach'])
        assert.equal(phone.attached, false)
        assert.deepEqual([code, result.status], [2, 'blocked'])
        assert.match(result.reason, /^stopped by a signal/)
        assert.equal(target.leases.length, 1)
      })
    })

    it('is blocked, before any stack, by an ended lease, a lease on another device and an excluded device', async () => {
      for (const [given, extra, reason] of [
        [
          `L41:${HELD}`,
          {},
          /^--lease app=L41:IPHONE1@node-m: the lease is no longer live/
        ],
        [
          `L42:${FREE}`,
          {},
          /^--lease app=L42:IPHONE2@node-m: the lease is on IPHONE1@node-m, not on IPHONE2@node-m$/
        ],
        [
          `L42:${HELD}`,
          { excludeDevices: [HELD] },
          /^--lease app=L42:IPHONE1@node-m: IPHONE1@node-m is excluded/
        ],
        [
          `tv=L42:${HELD}`,
          {},
          /^--lease tv=L42:IPHONE1@node-m: no role tv; ios-app has the device role app$/
        ]
      ]) {
        const { code, result } = await runOne(
          options({ leases: parseLeases([given]), ...extra }),
          depsOf({
            maestro: heldMesh(),
            needs: needsOf({ stack: 'isolated' }),
            stackUp: async () => assert.fail('no stack is made')
          })
        )
        assert.deepEqual([code, result.status], [2, 'blocked'])
        assert.match(result.reason, reason)
      }
      assert.equal(runs.length, 0)
    })

    for (const [what, change, reason] of [
      [
        'the lease ends',
        ({ leases }) => {
          leases.length = 0
        },
        /^--lease app=L42:IPHONE1@node-m: the lease is no longer live/
      ],
      [
        'the device stops being ready',
        ({ devices }) => {
          devices[0].ready = false
        },
        /^--lease app=L42:IPHONE1@node-m: IPHONE1@node-m is not ready, so it cannot be attached$/
      ]
    ])
      it(`is blocked at procurement, installing nothing, when ${what} while the stack comes up`, async () => {
        const leases = [callerLease('L42', HELD)]
        const devices = [
          meshDevice('IPHONE1', { lease: { id: 'L42' } }),
          meshDevice('IPHONE2')
        ]
        const maestro = heldMesh({ devices, leases })
        const down = []
        const { code, result } = await runOne(
          options({ leases: parseLeases([`L42:${HELD}`]) }),
          depsOf({
            maestro,
            needs: needsOf({ stack: 'isolated' }),
            poolDeps: {
              exec: async () => ({ code: 0, stdout: '', stderr: '' })
            },
            stackUp: async () => {
              change({ devices, leases })
              const file = join(env.TS_E2E_STACKS, 'e2e-stack-x-1.json')
              writePrivate(file, {
                id: 'e2e-stack-x-1',
                name: 'pool-06',
                origin: 'https://pool-06.stacks.example.test',
                machine: 'tm-80',
                services: []
              })
              return file
            },
            stackDown: async (ctx, id) => down.push(id)
          })
        )
        assert.deepEqual([code, result.status], [2, 'blocked'])
        assert.match(result.reason, reason)
        assert.deepEqual(of(maestro, 'attach', 'installApp', 'release'), [])
        assert.deepEqual(down, ['e2e-stack-x-1'])
        assert.equal(runs.length, 0)
      })

    it('leaves the lease and detaches the device when the scenario fails or throws', async () => {
      const throwing = harnessOf()
      throwing.runScenario = async () => {
        throw new Error('the tap missed')
      }
      for (const [harness, status] of [
        [harnessOf({ status: 'failed' }), 'failed'],
        [throwing, 'harness-error']
      ]) {
        const held = new HeldReleases()
        const maestro = heldMesh()
        const { result } = await runOne(
          options({ leases: parseLeases([`L42:${HELD}`]) }),
          depsOf({ maestro, harness, held })
        )
        assert.equal(result.status, status)
        assert.deepEqual(of(maestro, 'lease', 'renew', 'release'), [])
        assert.deepEqual(names(maestro).slice(-3), ['claim', 'detach', 'close'])
        assert.equal(held.principal, undefined)
      }
    })

    it('stopped while the device is made ready, detaches nothing it did not attach, keeps the lease and blocks', async () => {
      const held = new HeldReleases()
      const maestro = heldMesh()
      const claim = maestro.claim
      let claims = 0
      maestro.claim = async (...args) => {
        const handle = await claim(...args)
        // The second claim is procurement's.
        if (++claims === 2) held.stopped = true
        return handle
      }
      const { code, result } = await runOne(
        options({ leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({ maestro, held })
      )
      assert.deepEqual(
        [code, result.reason],
        [2, `stopped by a signal while ${HELD} was being made ready`]
      )
      assert.deepEqual(of(maestro, 'attach', 'release'), [])
      assert.ok(
        said.includes(
          `${HELD} is not attached; the caller's lease L42 is left as it is`
        ),
        said.join('\n')
      )
    })

    it('stopped at an attach Mason never answers, waits for it to its own limit, naming it and no stack teardown', async () => {
      const held = new HeldReleases()
      const maestro = heldMesh()
      let asked
      const attaching = new Promise(resolve => (asked = resolve))
      maestro.attach = async () => {
        asked()
        return await new Promise(() => {})
      }
      const signals = new EventEmitter()
      const stop = stopOnSignals({
        held,
        signals,
        exit: () => {},
        say: line => said.push(line),
        graceMs: 100,
        teardownGraceMs: 3000,
        release: async () => ({ released: [], refused: [] })
      })
      // It never settles, as its attach never does: a real stop exits.
      runOne(
        options({ leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({ maestro, held, openingLimitMs: 600, onRun: stop.onRun })
      )
      await attaching
      signals.emit('SIGTERM', 'SIGTERM')
      assert.equal(await stop.done(), 143)
      stop.off()
      const log = said.join('\n')
      assert.doesNotMatch(log, /stack teardown/)
      assert.ok(
        said.includes(
          `an attach to ${HELD} is not answered yet: waiting for it, up to 0.01 min from when the run let go of the device (a second signal exits now)`
        ),
        log
      )
      assert.equal(
        said.filter(
          line =>
            line ===
            `an attach to ${HELD} was not answered in time: its session may be left open`
        ).length,
        1,
        log
      )
    })

    it("asks the node whose only listed device is the caller's phone for another role's simulator, when the nodes do not answer", async () => {
      const maestro = heldMesh({
        devices: [meshDevice('IPHONE1', { lease: { id: 'L42' } })],
        catalog: {
          'node-m': {
            ios: {
              deviceTypes: [{ name: 'iPhone 17 Pro', productFamily: 'iPhone' }],
              runtimes: [{ available: true }]
            }
          }
        }
      })
      maestro.hubStatus = async () => {
        throw new Error('the node does not answer')
      }
      const { code } = await runOne(
        options({ apps: {}, leases: parseLeases([`a=L42:${HELD}`]) }),
        depsOf({
          maestro,
          needs: twoRoles({
            surfaces: {
              'ios-app': {
                devices: [
                  { role: 'a', needs: ['ios-phone'], simulator: 'never' },
                  { role: 'b', needs: ['ios-phone'], simulator: 'allowed' }
                ]
              }
            }
          })
        })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(
        maestro.calls
          .filter(([name]) => name === 'createDevice')
          .map(([, { hub }]) => hub),
        ['node-m']
      )
    })

    it("needs the bench webcam's crop of a held device as of a leased one, before any stack", async () => {
      const maestro = heldMesh({
        devices: [meshDevice('IPHONE1', { features: ['bench-webcam'] })]
      })
      const { code, result } = await runOne(
        options({ apps: {}, leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({
          maestro,
          secrets: { ...SECRETS, webcam: 'rtsps://camera.example.test/x' },
          stackUp: async () => assert.fail('no stack is made'),
          needs: needsOf({
            stack: 'isolated',
            apps: [],
            surfaces: {
              'ios-app': {
                devices: [
                  {
                    role: 'app',
                    needs: ['ios-phone', 'bench-webcam'],
                    simulator: 'never'
                  }
                ]
              }
            }
          })
        })
      )
      assert.equal(code, 2)
      assert.match(result.reason, /^mason-gap:webcam-crops: /)
      assert.deepEqual(of(maestro, 'detach', 'attach'), [])
    })

    /** Why a run whose lease L42 ended under it is blocked: `own` is what stopped `what`. */
    const endedBecause = (own, what = 'the scenario') =>
      `the caller's lease L42 on ${HELD} (role app) is no longer live (when the run took it, it was to end at 2099-01-01T00:00:00Z); ${what}: ${own}`
    const written = (name = 'run') =>
      JSON.parse(readFileSync(join(dir, name, 'result.json'), 'utf8'))
    /** The calls made once the lease had ended: `end` marks the place among them. */
    const afterEnd = maestro =>
      names(maestro).slice(names(maestro).indexOf('lease ended') + 1)
    /** A mesh whose lease `end` ends. */
    const endingMesh = (extra = {}) => {
      const leases = [callerLease('L42', HELD)]
      const maestro = heldMesh({ leases, ...extra })
      const end = () => {
        leases.length = 0
        maestro.calls.push(['lease ended'])
      }
      return { maestro, end }
    }
    /** `harness`, its scenario calling `first(live)` before it answers, with `reason` in what it answers and writes. */
    const scenarioThat = (first, harness = harnessOf(), reason) => ({
      ...harness,
      runScenario: async (spec, scenario, handoff, live) => {
        await first(live, handoff)
        const result = await harness.runScenario(spec, scenario, handoff, live)
        if (reason == null) return result
        const told = { ...result, reason }
        writeFileSync(join(handoff.runDir, 'result.json'), JSON.stringify(told))
        return told
      }
    })

    it('is blocked naming the lease, not the scenario, when it ended under a scenario that did not pass, accepting no golden and writing no fault row', async () => {
      const goldenKey = 'app-shell/splash/phone-launch#frames/first/ios-app@x'
      for (const status of ['failed', 'quarantined', 'harness-error']) {
        const { maestro, end } = endingMesh()
        const harness = scenarioThat(
          (live, handoff) => {
            const out = join(handoff.runDir, 'goldens-out', `${goldenKey}.png`)
            mkdirSync(dirname(out), { recursive: true })
            writeFileSync(out, 'PNG candidate')
            end()
          },
          harnessOf({
            status,
            detect: { caught: true },
            goldens: { differs: [], missing: [goldenKey] }
          }),
          'the tap missed'
        )
        const { code, result } = await runOne(
          options({
            leases: parseLeases([`L42:${HELD}`]),
            runDir: join(dir, status),
            fault: 'api-hang',
            acceptGoldens: ['first']
          }),
          depsOf({ maestro, harness })
        )
        const reason = endedBecause('the tap missed')
        assert.deepEqual(
          [code, result.status, result.reason],
          [2, 'blocked', reason]
        )
        assert.deepEqual(
          [written(status).status, written(status).reason],
          ['blocked', reason]
        )
        assert.equal(result.runner.setupFailed, undefined)
        assert.equal(existsSync(pinFile(checkout, SUITE, goldenKey)), false)
        assert.equal(existsSync(config.ledger), false)
        // The check, then the end of the run: each reads the lease, and nothing is sent to the device.
        assert.deepEqual(afterEnd(maestro), ['claim', 'claim', 'close'])
      }
    })

    it('is blocked naming the lease when it ended under a scenario that threw', async () => {
      const { maestro, end } = endingMesh()
      const { code, result } = await runOne(
        options({ leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({
          maestro,
          harness: scenarioThat(() => {
            end()
            throw new Error('the tap missed')
          })
        })
      )
      const reason = endedBecause('the tap missed')
      assert.deepEqual(
        [code, result.status, result.reason],
        [2, 'blocked', reason]
      )
      assert.deepEqual(
        [written().status, written().reason],
        ['blocked', reason]
      )
      assert.deepEqual(afterEnd(maestro), ['claim', 'claim', 'close'])
    })

    /** The pool stack `--stack pool-06` names, up. */
    const standingStack = () => {
      const id = 'e2e-stack-new-feature-20261126-195000'
      writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
        id,
        stamp: '20261126-195000',
        state: 'up',
        version: 3,
        resources: { machine: { pool: 'pool-06' } }
      })
      writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-77',
        services: []
      })
    }

    it('is blocked naming the lease and the setup step, with no setupFailed, when it ended under an install or a launch that failed', async () => {
      standingStack()
      for (const [step, phase] of [
        ['installApp', 'installApp'],
        ['launchApp', 'launch']
      ]) {
        let ended = false
        const { maestro, end } = endingMesh({
          failures: {
            // Every try fails, the first as the lease ends.
            [step]: {
              shift: () => {
                if (!ended) end()
                ended = true
                return `${step}: the lease has ended`
              }
            }
          }
        })
        const { code, result } = await runOne(
          options({
            stack: 'pool-06',
            runDir: join(dir, step),
            leases: parseLeases([`L42:${HELD}`])
          }),
          depsOf({ maestro })
        )
        assert.deepEqual([code, result.status], [2, 'blocked'], step)
        assert.ok(
          result.reason.startsWith(
            endedBecause('', `the setup step ${phase}`)
          ) && result.reason.includes(`${step}: the lease has ended`),
          result.reason
        )
        assert.equal(result.runner.setupFailed, undefined)
        assert.deepEqual(
          [
            written(step).status,
            written(step).reason,
            written(step).runner.setupFailed
          ],
          ['blocked', result.reason, undefined]
        )
        // A launch is tried again only on a device still under the lease.
        assert.deepEqual(
          afterEnd(maestro).filter(name => ['attach', 'detach'].includes(name)),
          []
        )
      }
      assert.equal(runs.length, 0)
    })

    it('tries a failed launch once more on the device re-attached under a lease still live', async () => {
      standingStack()
      const maestro = heldMesh({ failures: { launchApp: ['no session'] } })
      const { code } = await runOne(
        options({ stack: 'pool-06', leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({ maestro })
      )
      assert.equal(code, 0, said.join('\n'))
      const calls = names(maestro)
      const failed = calls.indexOf('launchApp')
      assert.deepEqual(calls.slice(failed, failed + 5), [
        'launchApp',
        'claim',
        'detach',
        'attach',
        'launchApp'
      ])
    })

    it('keeps a failure under a live lease as it is, with its fault row', async () => {
      const { code, result } = await runOne(
        options({ leases: parseLeases([`L42:${HELD}`]), fault: 'api-hang' }),
        depsOf({
          maestro: heldMesh(),
          harness: scenarioThat(
            () => {},
            harnessOf({ status: 'failed', detect: { caught: true } }),
            'the tap missed'
          )
        })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [0, 'failed', 'the tap missed']
      )
      assert.deepEqual(
        [written().status, written().reason],
        ['failed', 'the tap missed']
      )
      assert.equal(existsSync(config.ledger), true)
    })

    it('keeps a pass whose lease has since ended, sending the device nothing', async () => {
      const { maestro, end } = endingMesh()
      const { code, result } = await runOne(
        options({ leases: parseLeases([`L42:${HELD}`]) }),
        depsOf({ maestro, harness: scenarioThat(end) })
      )
      assert.deepEqual([code, result.status], [0, 'passed'])
      assert.equal(written().status, 'passed')
      // Only the end of the run reads the lease.
      assert.deepEqual(afterEnd(maestro), ['claim', 'close'])
      const log = runLog()
      assert.ok(
        log.includes(
          `the caller's lease L42 is no longer live; ${HELD} is left as it is
`
        ),
        log
      )
      assert.doesNotMatch(log, /release failed/)
    })

    it("keeps a hub outage's own reason though the lease has ended too, in setup and in the scenario", async () => {
      const inScenario = endingMesh({ failures: { run: [hubAway()] } })
      const during = await runOne(
        options({
          leases: parseLeases([`L42:${HELD}`]),
          runDir: join(dir, 'scenario')
        }),
        depsOf({
          maestro: inScenario.maestro,
          harness: scenarioThat(async live => {
            const device = await live.maestro.attach({ device: HELD })
            inScenario.end()
            await device.run([])
          })
        })
      )
      const inSetup = endingMesh({
        failures: {
          installApp: {
            shift: () => {
              inSetup.end()
              return hubAway()
            }
          }
        }
      })
      const before = await runOne(
        options({
          leases: parseLeases([`L42:${HELD}`]),
          runDir: join(dir, 'setup')
        }),
        depsOf({ maestro: inSetup.maestro })
      )
      for (const [{ code, result }, phase] of [
        [during, 'scenario'],
        [before, 'setup']
      ]) {
        assert.deepEqual([code, result.status], [3, 'harness-error'], phase)
        assert.match(result.reason, /DAEMON_UNAVAILABLE/)
        assert.doesNotMatch(result.reason, /caller's lease/)
        assert.equal(result.runner.hubOutage.during, phase)
      }
    })

    it('asks for no lease in a run without --lease that fails', async () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      const { result } = await runOne(
        options(),
        depsOf({ maestro, harness: harnessOf({ status: 'failed' }) })
      )
      assert.equal(result.status, 'failed')
      assert.ok(!names(maestro).includes('claim'))
    })
  })

  it('names the run, what it is for and the machine in the lease it takes', async () => {
    const holders = []
    const recording = () => {
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      const lease = maestro.lease
      maestro.lease = async options => {
        holders.push(options.holder)
        return await lease(options)
      }
      return maestro
    }
    await runOne(
      options({ runId: '20261130-160225-m3', label: 'e2e-lane-a-full6' }),
      depsOf({ maestro: recording(), hostname: 'node-m.local' })
    )
    assert.deepEqual(holders, [
      'e2e-run 20261130-160225-m3 e2e-lane-a-full6 @node-m'
    ])
    // A run of its own takes its branch's label (the checkout is on paul/newFeature).
    holders.length = 0
    await runOne(
      options({ runId: 'r1', runDir: join(dir, 'r1') }),
      depsOf({ maestro: recording(), hostname: 'node-b' })
    )
    assert.match(holders[0], /^e2e-run r1 \S+ @node-b$/)
    assert.equal(leaseHolder({ runId: 'x-m1' }), 'e2e-run x-m1')
  })

  it('leases the device a sweep set aside for a role, and looks again when it is no longer free', async () => {
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2', { hub: 'node-k' })]
    })
    const { code } = await runOne(
      options({ assigned: { app: 'IPHONE2@node-k' }, runId: 'm1' }),
      depsOf({ maestro })
    )
    assert.equal(code, 0)
    assert.deepEqual(
      maestro.calls.find(call => call[0] === 'lease').slice(0, 2),
      ['lease', 'IPHONE2@node-k']
    )
    const again = fakeMaestro({
      devices: [
        meshDevice('IPHONE1'),
        meshDevice('IPHONE2', { hub: 'node-k', lease: { id: 'someone' } })
      ]
    })
    said = []
    await runOne(
      options({ assigned: { app: 'IPHONE2@node-k' }, runDir: join(dir, 'r2') }),
      depsOf({ maestro: again })
    )
    assert.deepEqual(
      again.calls.find(call => call[0] === 'lease').slice(0, 2),
      ['lease', 'IPHONE1@node-m']
    )
    assert.ok(
      said.includes(
        'app: IPHONE2@node-k, set aside by the sweep, is no longer free; looking again'
      )
    )
  })

  describe('which setup step a harness-error stopped (runner.setupFailed)', () => {
    it('names the step and the physical device it was on when an install, the server link or the launch fails', async () => {
      const cases = [
        [
          {
            installApp: [
              'failed to install app: your app is not properly signed for this device'
            ]
          },
          'installApp'
        ],
        [{ clearState: ['clearState: the device went away'] }, 'clearState'],
        [{ openLink: ['openLink: the link would not open'] }, 'serverLink'],
        [{ launchApp: ['launchApp: no', 'launchApp: no again'] }, 'launch']
      ]
      const id = 'e2e-stack-new-feature-20261126-195000'
      writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
        id,
        stamp: '20261126-195000',
        state: 'up',
        version: 3,
        resources: { machine: { pool: 'pool-06' } }
      })
      writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
        id,
        name: 'pool-06',
        origin: 'https://pool-06.stacks.example.test',
        machine: 'tm-77',
        services: []
      })
      for (const [failures, phase] of cases) {
        const maestro = fakeMaestro({
          devices: [meshDevice('IPHONE1')],
          failures
        })
        const { code, result } = await runOne(
          options({ stack: 'pool-06', runDir: join(dir, `run-${phase}`) }),
          depsOf({ maestro })
        )
        assert.deepEqual([code, result.status], [3, 'harness-error'], phase)
        assert.deepEqual(result.runner.setupFailed, {
          phase,
          role: 'app',
          device: 'IPHONE1@node-m'
        })
        assert.deepEqual(
          JSON.parse(
            readFileSync(join(dir, `run-${phase}`, 'result.json'), 'utf8')
          ).runner.setupFailed,
          result.runner.setupFailed
        )
      }
      assert.equal(runs.length, 0)
    })

    it('names no step for a scenario that fails on its own, a blocked run, or a hub outage during setup', async () => {
      const failed = await runOne(
        options({ runDir: join(dir, 'failed') }),
        depsOf({ harness: harnessOf({ status: 'failed' }) })
      )
      assert.equal(failed.result.status, 'failed')
      assert.equal(failed.result.runner?.setupFailed, undefined)
      const blocked = await runOne(
        options({ runDir: join(dir, 'blocked') }),
        depsOf({
          maestro: fakeMaestro({
            devices: [meshDevice('PIXEL1', { cls: 'android-phone' })]
          }),
          config: { ...config, deviceWaitMinutes: 0 },
          sleep: async () => {}
        })
      )
      assert.equal(blocked.result.status, 'blocked')
      assert.equal(blocked.result.runner.setupFailed, undefined)
      const away = await runOne(
        options({ runDir: join(dir, 'away') }),
        depsOf({
          maestro: fakeMaestro({
            devices: [meshDevice('IPHONE1')],
            failures: { installApp: [hubAway('PEER_UNAVAILABLE')] }
          })
        })
      )
      assert.equal(away.result.status, 'harness-error')
      assert.equal(away.result.runner.hubOutage.during, 'setup')
      assert.equal(away.result.runner.setupFailed, undefined)
    })
  })

  describe('when another holder leases the chosen device between the listing and the lease (DEVICE_IN_USE)', () => {
    const leases = maestro =>
      maestro.calls.filter(call => call[0] === 'lease').map(call => call[1])

    it("leases the next free match of the same class, the sweep's set-aside device included, and runs", async () => {
      // A free Pixel is never a stand-in for an iPhone, so the run holds no more of a class than the sweep counted (maxDevices).
      const maestro = fakeMaestro({
        devices: [
          meshDevice('IPHONE1'),
          meshDevice('IPHONE2', { hub: 'node-k' }),
          meshDevice('PIXEL1', { cls: 'android-phone' })
        ],
        raced: ['IPHONE1@node-m']
      })
      const { code, result } = await runOne(options(), depsOf({ maestro }))
      assert.deepEqual([code, result.status], [0, 'passed'])
      assert.deepEqual(leases(maestro), ['IPHONE1@node-m', 'IPHONE2@node-k'])
      assert.deepEqual(runs[0].handoff.devices.app, {
        id: 'IPHONE2@node-k',
        deviceClass: 'ios-phone',
        real: true
      })
      assert.ok(
        said.includes(
          'app: IPHONE1@node-m was leased by another holder after the listing (DEVICE_IN_USE); trying the next free match'
        )
      )
      assert.ok(said.includes('released IPHONE2@node-k'))
      const set = fakeMaestro({
        devices: [
          meshDevice('IPHONE1'),
          meshDevice('IPHONE2', { hub: 'node-k' })
        ],
        raced: ['IPHONE2@node-k']
      })
      said = []
      runs = []
      const assigned = await runOne(
        options({
          assigned: { app: 'IPHONE2@node-k' },
          runDir: join(dir, 'r2')
        }),
        depsOf({ maestro: set })
      )
      assert.equal(assigned.code, 0)
      assert.deepEqual(leases(set), ['IPHONE2@node-k', 'IPHONE1@node-m'])
      assert.ok(
        said.includes(
          'app: IPHONE2@node-k, set aside by the sweep, is no longer free; looking again'
        )
      )
    })

    it('waits, as with none free at the listing, and leases the device once its holder lets it go', async () => {
      const iphone = meshDevice('IPHONE1')
      const maestro = fakeMaestro({
        devices: [iphone],
        raced: ['IPHONE1@node-m']
      })
      let now = 0
      const sleep = async ms => {
        now += ms
        // The other lane releases it after a minute.
        if (now >= 60_000)
          Object.assign(iphone, { lease: undefined, available: true })
      }
      const { code, result } = await runOne(
        options(),
        depsOf({
          maestro,
          clock: () => now,
          sleep,
          config: { ...config, deviceWaitMinutes: 5 }
        })
      )
      assert.deepEqual([code, result.status], [0, 'passed'])
      assert.deepEqual(leases(maestro), ['IPHONE1@node-m', 'IPHONE1@node-m'])
      assert.ok(
        said.includes('no free physical ios-phone yet; waiting up to 5 min')
      )
      assert.ok(said.includes('app: physical ios-phone IPHONE1@node-m leased'))
    })

    it('blocks at the deadline with the no-device reason, not a harness-error, and a simulator where allowed', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        raced: ['IPHONE1@node-m']
      })
      let now = 0
      const { code, result } = await runOne(
        options(),
        depsOf({ maestro, clock: () => now, sleep: async ms => (now += ms) })
      )
      assert.deepEqual(
        [code, result.status, result.reason],
        [2, 'blocked', 'no free physical ios-phone (asked: node-m, node-k)']
      )
      assert.equal(runs.length, 0)
      const sim = needsOf({
        surfaces: {
          'ios-app': {
            devices: [
              { role: 'app', needs: ['ios-phone'], simulator: 'allowed' }
            ]
          }
        }
      })
      const allowed = fakeMaestro({
        devices: [meshDevice('IPHONE1')],
        raced: ['IPHONE1@node-m'],
        catalog: {
          'node-m': {
            ios: {
              runtimes: [{ available: true }],
              deviceTypes: [{ name: 'iPhone 17', productFamily: 'iPhone' }]
            }
          }
        }
      })
      const made = await runOne(
        options({ runDir: join(dir, 'r2') }),
        depsOf({ maestro: allowed, needs: sim })
      )
      assert.equal(made.code, 0)
      assert.deepEqual(runs[0].handoff.devices.app, {
        id: 'SIM-1@node-m',
        deviceClass: 'ios-phone',
        real: false
      })
    })

    it('stays a harness-error for any other lease failure', async () => {
      const maestro = fakeMaestro({
        devices: [meshDevice('IPHONE1'), meshDevice('IPHONE2')]
      })
      maestro.lease = async options => {
        maestro.calls.push(['lease', options.device])
        throw Object.assign(new Error('the token may not lease (FORBIDDEN)'), {
          code: 'FORBIDDEN'
        })
      }
      const { result } = await runOne(options(), depsOf({ maestro }))
      assert.equal(result.status, 'harness-error')
      assert.deepEqual(leases(maestro), ['IPHONE1@node-m'])
      assert.equal(deviceInUse('X').code, 'DEVICE_IN_USE')
    })
  })

  it('blocks, releasing its lease and detaching nothing, when another session has the leased device attached', async () => {
    const maestro = fakeMaestro({
      devices: [meshDevice('PIXEL1', { cls: 'android-phone' })]
    })
    maestro.attach = async options => {
      maestro.calls.push(['attach', options.device])
      throw new Error(
        `device PIXEL1 is already in use\nAnother maestro-runner instance may be using this device. (DEVICE_ERROR)`
      )
    }
    const needs = needsOf({
      apps: ['teamstation-android'],
      surfaces: {
        'android-app': {
          devices: [
            { role: 'app', needs: ['android-phone'], simulator: 'never' }
          ]
        }
      }
    })
    const { code, result } = await runOne(
      options({ apps: { 'teamstation-android': 'app.teamstation.develop' } }),
      depsOf({ maestro, needs })
    )
    assert.equal(code, 2)
    assert.equal(result.status, 'blocked')
    assert.equal(
      result.reason,
      'device PIXEL1@node-m is attached by another session'
    )
    assert.deepEqual(
      maestro.calls
        .filter(call => ['release', 'detach'].includes(call[0]))
        .map(call => call[0]),
      ['release']
    )
    assert.equal(runs.length, 0)
    // Any other attach failure is the run's own error.
    const broken = fakeMaestro({
      devices: [meshDevice('PIXEL1', { cls: 'android-phone' })]
    })
    broken.attach = async () => {
      throw new Error('the driver did not start')
    }
    const other = await runOne(
      options({
        apps: { 'teamstation-android': 'app.teamstation.develop' },
        runDir: join(dir, 'r2')
      }),
      depsOf({ maestro: broken, needs })
    )
    assert.equal(other.result.status, 'harness-error')
    assert.equal(attachedElsewhere('device X already attached'), true)
    assert.equal(attachedElsewhere(undefined), false)
  })

  it("leases the harness's further browsers from the same pool, never an excluded one, and releases each when the run ends, even when the scenario throws", async () => {
    const needs = needsOf({
      apps: [],
      surfaces: {
        'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
      }
    })
    const maestro = fakeMaestro({
      devices: [
        meshBrowser('browser-generic-1'),
        meshBrowser('browser-generic-2'),
        meshBrowser('browser-generic-3')
      ]
    })
    const harness = harnessOf()
    const runScenario = harness.runScenario
    harness.runScenario = async (spec, scenario, handoff, live, extra) => {
      // The first is step 8's; the next passes over the excluded one; none is left after that.
      const first = await live.browser.lease()
      const second = await live.browser.lease()
      assert.deepEqual(
        [first.id, second.id],
        ['browser-generic-1@node-m', 'browser-generic-3@node-m']
      )
      await assert.rejects(
        live.browser.lease(),
        error =>
          error.name === 'Blocked' &&
          error.message.startsWith(
            'runner:needs-mason-browser:generic: no free Mason browser carries generic'
          ) &&
          error.message.endsWith('; excluded: browser-generic-2@node-m)')
      )
      // Closing a session releases its own lease at once, and only once.
      await second.release()
      await second.release()
      await runScenario(spec, scenario, handoff, live, extra)
      throw new Error(`the scenario broke holding ${first.id}`)
    }
    const deps = depsOf({ needs, maestro, harness })
    const { result } = await runOne(
      options({
        runDir: join(dir, 'run'),
        excludeDevices: ['browser-generic-2@node-m']
      }),
      deps
    )
    assert.notEqual(result.status, 'passed', said.join('\n'))
    assert.match(
      result.reason,
      /the scenario broke holding browser-generic-1@node-m/
    )
    assert.deepEqual(
      maestro.calls.filter(call => call[0] === 'release').map(call => call[1]),
      ['browser-generic-3@node-m', 'browser-generic-1@node-m']
    )
  })

  describe('the handoff and the handover (U19, U20)', () => {
    /** A harness that records the handover file and the environment while its scenario runs, answering `status` (or throwing `fails`). */
    const watching = ({ status = 'passed', fails, shortfalls } = {}) => {
      const seen = {}
      const harness = harnessOf({ status })
      const runScenario = harness.runScenario
      harness.runScenario = async (spec, scenario, handoff, live) => {
        seen.handoff = handoff
        seen.env = { ...live.env }
        seen.file = live.env.TS_E2E_HANDOVER
        // Nothing of the run's reaches this process's own environment.
        seen.processHas = [
          'TS_E2E_HANDOVER',
          'MASON_DAEMON',
          'MASON_CLI_ROOT',
          'TS_E2E_FFPROBE'
        ].filter(name => process.env[name] === live.env[name])
        seen.mode = statSync(seen.file).mode & 0o777
        seen.handover = JSON.parse(readFileSync(seen.file, 'utf8'))
        seen.keyring =
          seen.handover.settings.gogEnvFile == null
            ? undefined
            : {
                mode: statSync(seen.handover.settings.gogEnvFile).mode & 0o777,
                text: readFileSync(seen.handover.settings.gogEnvFile, 'utf8')
              }
        if (fails != null) throw new Error(fails)
        const result = await runScenario(spec, scenario, handoff, live)
        if (shortfalls == null) return result
        const noted = { ...result, shortfalls }
        writeFileSync(
          join(handoff.runDir, 'result.json'),
          JSON.stringify(noted)
        )
        return noted
      }
      return { harness, seen }
    }
    let deps
    const toolsHere = {
      ffmpeg: '/runner/node_modules/ffmpeg-static/ffmpeg',
      ffprobe: '/runner/node_modules/ffprobe-static/bin/ffprobe',
      tesseract: '/runner/tools/tesseract.mjs'
    }

    it("hands the handoff with the target, the tools and the settings; the handover file is 0600 with only the named secrets; the run's environment goes in live.env, never this process's", async () => {
      const needs = needsOf({ secrets: ['jev'], fixtures: ['mail'] })
      const { harness, seen } = watching()
      // A soak block a caller still hands over is neither handed nor a setting.
      const secrets = {
        ...SECRETS,
        speech: 'speech-key-value-77',
        googlePlaces: 'places-key-value-88',
        gogKeyring: 'GOG_KEYRING_PASSWORD=keyring-value-99\n',
        webcam: 'rtsps://bench-cam.test/stream-1',
        soak: {
          tvRemote: { command: ['/opt/bench/bin/tv-remote', 'press'] },
          ndiCapture: { command: ['ndi-grab'] }
        }
      }
      deps = depsOf({ needs, harness, secrets, toolPaths: () => toolsHere })
      const { code } = await runOne(options({ runId: 'h2' }), deps)
      assert.equal(code, 0, said.join('\n'))
      // U19: the handoff is well formed, and has no version.
      assert.equal(Object.hasOwn(seen.handoff, 'version'), false)
      assert.deepEqual(handoffShapeProblems(seen.handoff), [])
      assert.equal(seen.handoff.target, 'https://mason.test')
      assert.deepEqual(seen.handoff.tools, toolsHere)
      assert.deepEqual(seen.handoff.secrets, { jev: SECRETS.jev })
      const gog = join(dir, 'run', 'gog-keyring.env')
      assert.deepEqual(seen.handoff.settings, {
        mailbox: 'tester@example.test',
        seats: {},
        seatCommand: config.seatCommand,
        seatManifest: config.seatManifest,
        judgeBudgetUsd: DEFAULTS.judgeBudgetUsd,
        gogEnvFile: gog,
        webcam: { url: 'rtsps://bench-cam.test/stream-1' }
      })
      // U20: the file, 0600, with the target, the tools, the settings and only the named secrets.
      assert.equal(seen.file, join(dir, 'run', 'handover.json'))
      assert.equal(seen.mode, 0o600)
      assert.deepEqual(Object.keys(seen.handover), [
        'target',
        'tools',
        'toolSources',
        'settings',
        'secrets'
      ])
      // Which ffprobe it handed: the pinned package's.
      assert.deepEqual(seen.handover.toolSources, { ffprobe: 'ffprobe-static' })
      // Only what the spec declares: no AI key, speech or Places key it did not declare.
      assert.deepEqual(seen.handover.secrets, { jev: SECRETS.jev })
      assert.deepEqual(seen.keyring, { mode: 0o600, text: secrets.gogKeyring })
      // The run's environment, handed in live.env: the runner's, with the target's; no TS_FFMPEG or PATH of its own.
      assert.deepEqual(seen.env, {
        MASON_DAEMON: 'e2e-run-h2',
        TS_E2E_HANDOVER: seen.file,
        MASON_CLI_ROOT: '/mason-cli',
        MASON_CLI_BIN: '/state/mason/bin/mason',
        // The run's own Mason homes, under its run directory: never ~/.mason.
        MASON_DAEMON_HOME: join(dir, 'run', 'mason', 'daemon'),
        MASON_CONFIG: join(dir, 'run', 'mason', 'config.json'),
        TS_E2E_MASON_HOME: join(dir, 'run', 'mason', 'home'),
        TS_E2E_FFMPEG: toolsHere.ffmpeg,
        TS_E2E_FFPROBE: toolsHere.ffprobe,
        TS_E2E_TESSERACT: toolsHere.tesseract,
        MASON_URL: 'https://mason.test',
        MASON_API_KEY: MASON_KEY,
        // The target goes as MASON_URL and MASON_API_KEY alone: a caller's MASON_TARGET or MASON_PIN is unset for the run, whose MASON_CONFIG names no target.
        MASON_TARGET: null,
        MASON_PIN: null
      })
      assert.deepEqual(seen.processHas, [])
      // After: both files gone.
      assert.equal(existsSync(seen.file), false)
      assert.equal(existsSync(gog), false)
      // No secret value in the run's log or files (the handover's are gone with it).
      for (const value of [
        SECRETS.jev,
        SECRETS.anthropic,
        'speech-key-value-77',
        'places-key-value-88',
        'keyring-value-99',
        MASON_KEY
      ])
        assert.ok(!runDirText().includes(value), value)
      // No soak command is a shortfall of any spec.
      assert.ok(
        !readFileSync(join(dir, 'run', 'run.log'), 'utf8').includes(
          'soak tvRemote'
        )
      )
    })

    it("sets no TS_FFMPEG, TS_FFPROBE, TS_TESSERACT or PATH of its own, and hands a browser row the Mason target its browser is leased from, the process's left alone", async () => {
      const web = needsOf({
        apps: [],
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: [] }
          }
        },
        scenarios: ['plain']
      })
      const { harness, seen } = watching()
      deps = depsOf({ needs: web, harness, toolPaths: () => toolsHere })
      const { code } = await runOne(options({ runId: 'n1' }), deps)
      assert.equal(code, 0, said.join('\n'))
      assert.equal(seen.handoff.target, 'https://mason.test')
      for (const name of ['TS_FFMPEG', 'TS_FFPROBE', 'TS_TESSERACT', 'PATH'])
        assert.equal(Object.hasOwn(seen.env, name), false, name)
      // This run's scenario alone (the harness's runEnv()), whatever this process holds.
      assert.equal(seen.env.MASON_URL, 'https://mason.test')
      assert.equal(seen.env.MASON_API_KEY, MASON_KEY)
      assert.equal(seen.env.MASON_DAEMON, 'e2e-run-n1')
      assert.equal(
        seen.env.MASON_DAEMON_HOME,
        join(dir, 'run', 'mason', 'daemon')
      )
    })

    it("keeps two runs at once in one process apart, as a sweep's Mac pass runs them: each scenario sees its own handover, secrets, client, environment and shortfalls", async () => {
      // Both scenarios are inside runScenario before either goes on.
      let arrived = 0
      let bothIn
      const together = new Promise(resolve => (bothIn = resolve))
      const seen = {}
      const harnessFor = name => {
        const harness = harnessOf()
        harness.runScenario = async (spec, scenario, handoff, live) => {
          const before = {
            file: live.env.TS_E2E_HANDOVER,
            key: live.env.MASON_API_KEY,
            daemon: live.env.MASON_DAEMON,
            home: live.env.MASON_DAEMON_HOME,
            maestro: live.maestro
          }
          if (++arrived === 2) bothIn()
          await together
          // After the other run handed its own over: still this run's.
          const handover = JSON.parse(
            readFileSync(live.env.TS_E2E_HANDOVER, 'utf8')
          )
          seen[name] = {
            before,
            after: {
              file: live.env.TS_E2E_HANDOVER,
              key: live.env.MASON_API_KEY,
              daemon: live.env.MASON_DAEMON,
              home: live.env.MASON_DAEMON_HOME,
              maestro: live.maestro
            },
            handover,
            processHandover: process.env.TS_E2E_HANDOVER
          }
          const result = {
            scenario: `${spec.id}#${scenario}`,
            surface: handoff.surface,
            status: 'passed',
            checkpoints: [],
            shortfalls: [
              { step: 'mail', tool: `gog-${name}`, why: name, issue: name }
            ]
          }
          writeFileSync(
            join(handoff.runDir, 'result.json'),
            JSON.stringify(result)
          )
          return result
        }
        return harness
      }
      const web = needsOf({
        apps: [],
        secrets: ['jev'],
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: [] }
          }
        },
        scenarios: ['plain']
      })
      const deviceRun = depsOf({
        needs: needsOf({ secrets: ['jev'] }),
        harness: harnessFor('device'),
        secrets: { ...SECRETS, jev: 'jev-for-the-device-run' },
        toolPaths: () => toolsHere
      })
      const webRun = depsOf({
        needs: web,
        harness: harnessFor('web'),
        secrets: { ...SECRETS, jev: 'jev-for-the-web-run' },
        toolPaths: () => toolsHere
      })
      // A sweep's runs share its process, so its Mason homes (masonScratch): the in-process client has one.
      const sweep = join(dir, 'sweep')
      const [device, browser] = await Promise.all([
        runOne(
          options({
            runId: 'c1',
            runDir: join(dir, 'c1'),
            masonScratch: sweep
          }),
          deviceRun
        ),
        runOne(
          options({
            runId: 'c2',
            runDir: join(dir, 'c2'),
            masonScratch: sweep
          }),
          webRun
        )
      ])
      assert.equal(device.code, 0, said.join('\n'))
      assert.equal(browser.code, 0, said.join('\n'))
      for (const name of ['device', 'web'])
        assert.deepEqual(seen[name].after, seen[name].before, name)
      assert.equal(seen.device.after.file, join(dir, 'c1', 'handover.json'))
      assert.equal(seen.web.after.file, join(dir, 'c2', 'handover.json'))
      assert.equal(seen.device.handover.secrets.jev, 'jev-for-the-device-run')
      assert.equal(seen.web.handover.secrets.jev, 'jev-for-the-web-run')
      // Each run's own target key: the web run's browser is the mesh's too.
      assert.equal(seen.device.after.key, MASON_KEY)
      assert.equal(seen.web.after.key, MASON_KEY)
      assert.deepEqual(
        [seen.device.after.daemon, seen.web.after.daemon],
        ['e2e-run-c1', 'e2e-run-c2']
      )
      assert.deepEqual(
        [seen.device.after.home, seen.web.after.home],
        [join(sweep, 'mason', 'daemon'), join(sweep, 'mason', 'daemon')]
      )
      assert.notEqual(seen.device.after.maestro, seen.web.after.maestro)
      for (const name of ['device', 'web'])
        assert.equal(seen[name].processHandover, undefined)
      // Each result's shortfalls are its own run's.
      assert.deepEqual(
        device.result.runner.shortfalls.map(row => row.tool),
        ['gog-device']
      )
      assert.deepEqual(
        browser.result.runner.shortfalls.map(row => row.tool),
        ['gog-web']
      )
    })

    it('removes the handover files after a failure, and after a stop', async () => {
      const { harness, seen } = watching({ fails: 'the scenario broke' })
      deps = depsOf({ harness, toolPaths: () => toolsHere })
      const { result } = await runOne(options(), deps)
      assert.equal(result.status, 'harness-error')
      assert.equal(existsSync(seen.file), false)
      // A stop: the sweep's signal lets go of what the run holds while its scenario is still running.
      let finish
      const held = new HeldReleases()
      const waiting = harnessOf()
      let file
      waiting.runScenario = async (spec, scenario, handoff, live) => {
        file = live.env.TS_E2E_HANDOVER
        await new Promise(resolve => (finish = resolve))
        return {
          scenario: `${spec.id}#${scenario}`,
          surface: handoff.surface,
          status: 'passed',
          checkpoints: []
        }
      }
      deps = depsOf({ harness: waiting, held, toolPaths: () => toolsHere })
      const running = runOne(options({ runDir: join(dir, 'run2') }), deps)
      const finishNow = () => finish
      for (let i = 0; i < 50 && finishNow() == null; i++)
        await new Promise(resolve => setImmediate(resolve))
      assert.ok(existsSync(file))
      await held.releaseAll()
      assert.equal(existsSync(file), false)
      finish()
      await running
    })

    it("puts a device's webcam crop in the handoff, and blocks mason-gap:webcam-crops for a bench-webcam role on a device Mason lists none for", async () => {
      const needs = needsOf({
        surfaces: {
          'ios-app': {
            devices: [
              {
                role: 'app',
                needs: ['ios-phone', 'bench-webcam'],
                simulator: 'never'
              }
            ]
          }
        }
      })
      const crop = { x: 10, y: 20, w: 300, h: 600 }
      const withCrop = fakeMaestro({
        devices: [
          {
            ...meshDevice('IPHONE1'),
            capabilities: {
              class: 'ios-phone',
              features: ['bench-webcam'],
              webcamCrop: crop
            }
          }
        ]
      })
      const secrets = { ...SECRETS, webcam: 'rtsps://bench-cam.test/stream-1' }
      const { code } = await runOne(
        options({ runId: 'w1' }),
        depsOf({
          needs,
          maestro: withCrop,
          secrets,
          toolPaths: () => toolsHere
        })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(runs[0].handoff.devices.app, {
        id: 'IPHONE1@node-m',
        deviceClass: 'ios-phone',
        real: true,
        webcamCrop: crop
      })
      const without = fakeMaestro({
        devices: [meshDevice('IPHONE1', { features: ['bench-webcam'] })]
      })
      const { code: blocked, result } = await runOne(
        options({ runId: 'w2', runDir: join(dir, 'run-w2') }),
        depsOf({ needs, maestro: without, secrets, toolPaths: () => toolsHere })
      )
      assert.equal(blocked, 2)
      assert.match(
        result.reason,
        /^mason-gap:webcam-crops: Mason lists no webcam crop for IPHONE1@node-m/
      )
      // The lease it took goes; the gap is a shortfall.
      assert.ok(without.calls.some(call => call[0] === 'release'))
      assert.deepEqual(
        result.runner.shortfalls.map(row => row.capability ?? row.tool),
        ['mason-gap:webcam-crops']
      )
    })

    it('leases the bench-webcam device Mason lists a crop for, though a crop-less one sorts first', async () => {
      const needs = needsOf({
        surfaces: {
          'ios-app': {
            devices: [
              {
                role: 'app',
                needs: ['ios-phone', 'bench-webcam'],
                simulator: 'never'
              }
            ]
          }
        }
      })
      const crop = { x: 1, y: 2, w: 30, h: 60 }
      // IPHONE1 sorts first and has no crop; IPHONE2 has one.
      const mixed = fakeMaestro({
        devices: [
          meshDevice('IPHONE1', { features: ['bench-webcam'] }),
          {
            ...meshDevice('IPHONE2'),
            capabilities: {
              class: 'ios-phone',
              features: ['bench-webcam'],
              webcamCrop: crop
            }
          }
        ]
      })
      const secrets = { ...SECRETS, webcam: 'rtsps://bench-cam.test/stream-1' }
      const { code } = await runOne(
        options({ runId: 'w3', runDir: join(dir, 'run-w3') }),
        depsOf({ needs, maestro: mixed, secrets, toolPaths: () => toolsHere })
      )
      assert.equal(code, 0, said.join('\n'))
      assert.deepEqual(runs[0].handoff.devices.app, {
        id: 'IPHONE2@node-m',
        deviceClass: 'ios-phone',
        real: true,
        webcamCrop: crop
      })
      assert.deepEqual(
        mixed.calls.filter(call => call[0] === 'lease').map(call => call[1]),
        ['IPHONE2@node-m']
      )
    })
  })

  describe('the Mason shortfalls in result.json and run.log (U24)', () => {
    it("adds the needs' shortfalls, the harness's own and a Blocked mason-gap: reason's, once each, and ends run.log with the section", async () => {
      // A streaming spec on a pool stack, with a soak block still handed: rsync over OpenSSH (its HLS mirror), and no soak command.
      const streaming = needsOf({
        stack: 'isolated',
        apps: [],
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['video'] }
          }
        },
        scenarios: ['paused']
      })
      const harness = harnessOf()
      const runScenario = harness.runScenario
      harness.runScenario = async (...args) => {
        const result = await runScenario(...args)
        // The harness met gog, and noted it twice; and ssh, which the needs already derive.
        const noted = {
          ...result,
          shortfalls: [
            {
              step: 'mail',
              tool: 'gog',
              why: 'reads the test mailbox',
              issue: 'Mason reads a test mailbox for a scenario'
            },
            { step: 'mail', tool: 'gog', why: 'again', issue: 'x' },
            { step: 'stack', tool: 'ssh', why: 'w', issue: 'i' }
          ]
        }
        writeFileSync(
          join(args[2].runDir, 'result.json'),
          JSON.stringify(noted)
        )
        return noted
      }
      const handleFile = join(dir, 'handle.json')
      writeFileSync(
        handleFile,
        JSON.stringify({
          id: 's',
          name: 'pool-03',
          origin: 'https://pool-03.stacks.example.test',
          services: []
        })
      )
      const secrets = {
        ...SECRETS,
        soak: {
          tvRemote: { command: ['/opt/bench/tv-remote'] },
          ndiCapture: { command: [] }
        }
      }
      const deps = depsOf({
        needs: streaming,
        harness,
        secrets,
        platform: 'darwin',
        // A video row's browser decodes video.
        maestro: fakeMaestro({
          devices: [
            meshBrowser('browser-video-1', { features: ['gpu', 'videoDecode'] })
          ]
        }),
        loadCheckout: () => ({
          checkout,
          spec: {
            id: 'streaming/targeted/gap-seek',
            needs: streaming,
            scenarios: { paused: async () => {} }
          },
          harness
        })
      })
      const { code, result } = await runOne(
        options({
          file: join(
            checkout,
            'e2e',
            'tests',
            'streaming',
            'targeted',
            'gap-seek.e2e.ts'
          ),
          stackHandle: handleFile
        }),
        deps
      )
      assert.equal(code, 0, said.join('\n'))
      const names = result.runner.shortfalls.map(
        row => row.tool ?? row.capability
      )
      // A streaming spec's are its needs' (the video role's swift, the HLS mirror's rsync and ssh) and the harness's: no soak command, whatever the caller hands.
      assert.deepEqual(names, ['swift', 'rsync', 'ssh', 'gog'])
      assert.ok(
        result.runner.shortfalls.every(
          row => row.scenario === 'streaming/targeted/gap-seek#paused'
        )
      )
      assert.deepEqual(
        JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).runner
          .shortfalls,
        result.runner.shortfalls
      )
      const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
        .trim()
        .split('\n')
      const section = log.indexOf('Mason shortfalls:')
      assert.ok(section > 0 && log[section - 1].startsWith('result: '))
      assert.equal(log.length - section - 1, names.length)
      assert.match(
        log.at(-1),
        /^ {2}gog\tmail\treads the test mailbox\t\(issue: Mason reads a test mailbox for a scenario\)$/
      )
      assert.ok(
        log.includes(
          "  rsync\tstack\tcopies the streaming stack's HLS tree by rsync over OpenSSH, through mason ssh-config (streamingStack.ts)\t(issue: Mason copies a directory tree from a test machine)"
        ),
        log.join('\n')
      )
    })

    it('names a Blocked mason-gap: reason as its shortfall, and says none when there are none', async () => {
      const deps = depsOf({
        testingSecretsFor: async () => {
          throw new Blocked(
            "mason-gap:testing-secrets: Mason answered 404 for the list of the teamstation-e2e project's secrets on https://mason.test"
          )
        }
      })
      const { code, result } = await runOne(options(), deps)
      assert.equal(code, 2)
      assert.deepEqual(
        result.runner.shortfalls.map(row => [row.capability, row.step]),
        [['mason-gap:testing-secrets', 'secrets']]
      )
      assert.deepEqual(
        JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).runner
          .shortfalls,
        result.runner.shortfalls
      )
      const plain = await runOne(
        options({ runDir: join(dir, 'plain') }),
        depsOf()
      )
      assert.deepEqual(plain.result.runner.shortfalls, [])
      assert.equal(
        readFileSync(join(dir, 'plain', 'run.log'), 'utf8')
          .trim()
          .split('\n')
          .at(-1),
        'Mason shortfalls: none'
      )
    })

    it("still lists the needs' stack and tool rows when the run is Blocked fetching the testing secrets", async () => {
      // A streaming spec on a pool stack, whose browser needs video: its rows are derived before the secrets step.
      const streaming = needsOf({
        stack: 'isolated',
        apps: [],
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: ['video'] }
          }
        },
        scenarios: ['unanswered-read']
      })
      const harness = harnessOf()
      const deps = depsOf({
        needs: streaming,
        harness,
        platform: 'darwin',
        testingSecretsFor: async () => {
          throw new Blocked(
            "mason-gap:testing-secrets: Mason answered 404 for the list of the teamstation-e2e project's secrets on https://mason.test"
          )
        },
        loadCheckout: () => ({
          checkout,
          spec: {
            id: 'streaming/targeted/owner-panel',
            needs: streaming,
            scenarios: { 'unanswered-read': async () => {} }
          },
          harness
        })
      })
      const { code, result } = await runOne(
        options({
          file: join(
            checkout,
            'e2e',
            'tests',
            'streaming',
            'targeted',
            'owner-panel.e2e.ts'
          ),
          runDir: join(dir, 'blocked')
        }),
        deps
      )
      assert.equal(code, 2)
      assert.match(result.reason, /^mason-gap:testing-secrets/)
      const names = result.runner.shortfalls.map(
        row => row.tool ?? row.capability
      )
      for (const tool of ['swift', 'rsync', 'ssh', 'mason-gap:testing-secrets'])
        assert.ok(names.includes(tool), names.join(', '))
      assert.ok(
        result.runner.shortfalls.every(
          row =>
            row.scenario === 'streaming/targeted/owner-panel#unanswered-read'
        )
      )
      const log = readFileSync(join(dir, 'blocked', 'run.log'), 'utf8')
      assert.match(log, /Mason shortfalls:\n(.*\n)* {2}swift\t/)
    })
  })

  it("lets a sweep's signal release what a run in flight holds, each once", async () => {
    let finish
    const held = new HeldReleases()
    const harness = harnessOf()
    const runScenario = harness.runScenario
    harness.runScenario = async (...args) => {
      await new Promise(resolve => (finish = resolve))
      return await runScenario(...args)
    }
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1'), meshBrowser('browser-generic-1')]
    })
    const needs = needsOf({
      surfaces: {
        'ios-app': {
          devices: [{ role: 'app', needs: ['ios-phone'], simulator: 'never' }],
          browser: { role: 'browser', needs: [] }
        }
      }
    })
    const running = runOne(options(), depsOf({ maestro, harness, needs, held }))
    const finishNow = () => finish
    for (let i = 0; i < 50 && finishNow() == null; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.equal(held.held.size, 1)
    await held.releaseAll()
    assert.equal(maestro.calls.filter(call => call[0] === 'release').length, 2)
    assert.ok(said.includes('released browser-generic-1@node-m'))
    assert.ok(said.includes('released IPHONE1@node-m'))
    finish()
    await running
    assert.equal(maestro.calls.filter(call => call[0] === 'release').length, 2)
    assert.equal(
      said.filter(line => line === 'released browser-generic-1@node-m').length,
      1
    )
    assert.equal(held.held.size, 0)
  })
  it('lets go at once of a lease the hub grants after the sweep was stopped, mid-step, and blocks', async () => {
    const held = new HeldReleases()
    const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    // The signal comes while the hub is granting the lease (with its attach): the runs' releases run before the run holds it.
    const lease = maestro.lease
    maestro.lease = async leaseOptions => {
      const handle = await lease(leaseOptions)
      await held.releaseAll()
      return handle
    }
    const { code, result } = await runOne(options(), depsOf({ maestro, held }))
    assert.deepEqual(
      [code, result.status, result.reason],
      [
        2,
        'blocked',
        'stopped by a signal while IPHONE1@node-m was being leased'
      ]
    )
    const steps = maestro.calls.map(call => call[0])
    assert.deepEqual(steps.slice(steps.indexOf('lease')), [
      'lease',
      'close',
      'release'
    ])
    assert.ok(said.includes('released IPHONE1@node-m'))
    assert.equal(held.held.size, 0)
    // A run that begins once the sweep is stopping leases nothing.
    const later = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    const blocked = await runOne(
      options({ runDir: join(dir, 'later') }),
      depsOf({ maestro: later, held })
    )
    assert.deepEqual(
      [blocked.code, blocked.result.reason],
      [2, 'stopped by a signal before this run began']
    )
    assert.deepEqual(later.calls, [])
  })

  it('lets go of what it holds last first, and goes on past a release that fails, logging it', async () => {
    const maestro = fakeMaestro({
      devices: [meshDevice('IPHONE1'), meshBrowser('browser-generic-1')]
    })
    const order = []
    const release = maestro.lease
    maestro.lease = async leaseOptions => {
      const handle = await release(leaseOptions)
      const recorded = handle.release
      handle.release = async () => {
        order.push('lease')
        await recorded()
      }
      return handle
    }
    maestro.close = async () => order.push('client')
    const needs = needsOf({
      surfaces: {
        'ios-app': {
          devices: [{ role: 'app', needs: ['ios-phone'], simulator: 'never' }],
          browser: { role: 'browser', needs: [] }
        }
      }
    })
    const deps = depsOf({ maestro, needs })
    deps.browserPool = (...args) => ({
      ...browserPool(...args),
      close: async () => {
        order.push('browser')
        throw new Error('the daemon did not answer')
      }
    })
    const { code } = await runOne(options(), deps)
    assert.equal(code, 0)
    // Taken: the client, the lease, the browser; let go of: the browser (which fails), the lease, the client.
    assert.deepEqual(order, ['browser', 'lease', 'client'])
    assert.ok(said.includes('release failed: the daemon did not answer'))
    assert.ok(said.includes('released IPHONE1@node-m'))
  })

  it("tells a lone run's signal handler its id, directory and target, and writes result.json Blocked when a signal stops it", async () => {
    let view
    let targetAtStart = 'unset'
    const harness = harnessOf()
    const runScenario = harness.runScenario
    harness.runScenario = async (...args) => {
      // A signal comes while the scenario is under way.
      view.stopped('SIGTERM')
      return await runScenario(...args)
    }
    const deps = depsOf({
      harness,
      onRun: run => {
        view = run
        targetAtStart = run.target
      }
    })
    await runOne(options({ runId: 'r-sig' }), deps)
    assert.equal(view.runId, 'r-sig')
    assert.equal(view.runDir, join(dir, 'run'))
    assert.equal(targetAtStart, undefined)
    assert.deepEqual(
      [view.target.origin, view.target.source],
      ['https://mason.test', 'MASON_API_KEY']
    )
    // Without --run-id the id is the start and the pid.
    assert.equal(
      newRunId(new Date('2026-12-07T22:30:05Z'), 4242),
      '20261207-223005-4242'
    )
    assert.match(newRunId(), new RegExp(`^\\d{8}-\\d{6}-${process.pid}$`))
    // The stop's result.json, as the signal handler has it written (the harness here writes its own over it later).
    let written
    const stopped = depsOf({
      onRun: run => {
        run.stopped('SIGINT')
        written = JSON.parse(
          readFileSync(join(run.runDir, 'result.json'), 'utf8')
        )
      }
    })
    await runOne(options({ runDir: join(dir, 'stopped') }), stopped)
    assert.deepEqual(
      [written.status, written.reason, written.runner.runDir],
      ['blocked', 'stopped by SIGINT', join(dir, 'stopped')]
    )
  })

  it("keeps a signal's drain and finally's as one: the signal's waits for the slow release finally's has in flight", async () => {
    const held = new HeldReleases()
    let fail
    const harness = harnessOf()
    harness.runScenario = async () =>
      await new Promise((resolve, reject) => (fail = reject))
    const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
    let releasing = false
    let letLeaseGo
    const lease = maestro.lease
    maestro.lease = async leaseOptions => {
      const handle = await lease(leaseOptions)
      const recorded = handle.release
      handle.release = async () => {
        releasing = true
        await new Promise(resolve => (letLeaseGo = resolve))
        await recorded()
      }
      return handle
    }
    const needs = needsOf({
      surfaces: {
        'ios-app': {
          devices: [{ role: 'app', needs: ['ios-phone'], simulator: 'never' }]
        }
      }
    })
    const deps = depsOf({ maestro, harness, needs, held })
    const running = runOne(options(), deps)
    const failNow = () => fail
    for (let i = 0; i < 50 && failNow() == null; i++)
      await new Promise(resolve => setImmediate(resolve))
    let letGo = false
    const signalled = held.releaseAll().then(() => (letGo = true))
    const releasingNow = () => releasing
    for (let i = 0; i < 50 && !releasingNow(); i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.equal(releasing, true)
    // The scenario fails while the drain's release is in flight; the run's finally drains too.
    fail(new Error('the scenario lost its device'))
    for (let i = 0; i < 20; i++)
      await new Promise(resolve => setImmediate(resolve))
    // The lease's release is still in flight: the signal's drain has not answered.
    assert.equal(letGo, false)
    assert.equal(maestro.calls.filter(call => call[0] === 'release').length, 0)
    letLeaseGo()
    await signalled
    assert.equal(maestro.calls.filter(call => call[0] === 'release').length, 1)
    const { result } = await running
    assert.equal(result.status, 'harness-error')
    assert.equal(maestro.calls.filter(call => call[0] === 'release').length, 1)
  })

  it("makes a stopped run's result.json Blocked over what it holds, keeping its shortfalls; a run that reported before the signal keeps its result and code", async () => {
    let view
    let written
    let answered
    const harness = harnessOf()
    harness.runScenario = async (spec, scenario, handoff) => {
      const noted = {
        scenario: `${spec.id}#${scenario}`,
        surface: handoff.surface,
        status: 'passed',
        checkpoints: ['c1'],
        shortfalls: [{ step: 'mail', tool: 'gog', why: 'w', issue: 'i' }]
      }
      writeFileSync(join(handoff.runDir, 'result.json'), JSON.stringify(noted))
      // The signal comes once the harness has written its result, before the run's own report.
      answered = view.stopped('SIGTERM')
      written = JSON.parse(
        readFileSync(join(handoff.runDir, 'result.json'), 'utf8')
      )
      return noted
    }
    await runOne(
      options({ runDir: join(dir, 'mid') }),
      depsOf({ harness, onRun: run => (view = run) })
    )
    assert.equal(answered, undefined)
    assert.deepEqual(
      [written.status, written.reason, written.scenario, written.checkpoints],
      [
        'blocked',
        'stopped by SIGTERM',
        'app-shell/splash/phone-launch#frames',
        ['c1']
      ]
    )
    assert.deepEqual(
      written.runner.shortfalls.map(row => [row.scenario, row.tool]),
      [['app-shell/splash/phone-launch#frames', 'gog']]
    )
    assert.equal(written.runner.runDir, join(dir, 'mid'))
    assert.match(
      readFileSync(join(dir, 'mid', 'run.log'), 'utf8'),
      /Mason shortfalls:\n {2}gog\t/
    )

    // Reported before any signal: the stop leaves result.json and answers the run's code.
    const done = await runOne(
      options({ runDir: join(dir, 'done') }),
      depsOf({ onRun: run => (view = run) })
    )
    const before = readFileSync(join(dir, 'done', 'result.json'), 'utf8')
    assert.equal(view.stopped('SIGINT'), done.code)
    assert.equal(readFileSync(join(dir, 'done', 'result.json'), 'utf8'), before)

    // Reported once a signal had stopped it: the stop's status, the run's outcomes kept.
    const held = new HeldReleases()
    const late = harnessOf()
    const lateScenario = late.runScenario
    late.runScenario = async (...args) => {
      await held.releaseAll()
      const result = await lateScenario(...args)
      return {
        ...result,
        shortfalls: [{ step: 'mail', tool: 'gog', why: 'w', issue: 'i' }]
      }
    }
    const stoppedRun = await runOne(
      options({ runDir: join(dir, 'late') }),
      depsOf({ harness: late, held, onRun: run => (view = run) })
    )
    assert.equal(stoppedRun.code, 0)
    assert.equal(view.stopped('SIGINT'), undefined)
    const rewritten = JSON.parse(
      readFileSync(join(dir, 'late', 'result.json'), 'utf8')
    )
    assert.deepEqual(
      [rewritten.status, rewritten.reason],
      ['blocked', 'stopped by SIGINT']
    )
    assert.deepEqual(
      rewritten.runner.shortfalls.map(row => row.tool),
      ['gog']
    )
  })

  it("makes a scenario's stray rejection or throw the run's harness-error, at once, releasing what it holds", async () => {
    const { EventEmitter } = await import('node:events')
    for (const event of ['unhandledRejection', 'uncaughtException']) {
      const proc = new EventEmitter()
      const maestro = fakeMaestro({ devices: [meshDevice('IPHONE1')] })
      // The spec starts a recording in the background and awaits other work; the recording fails, unawaited, and the scenario never settles.
      const harness = {
        ...harnessOf(),
        runScenario: async () => {
          setTimeout(
            () =>
              proc.emit(
                event,
                new Error('startRecording is not supported on this browser')
              ),
            1
          )
          return await new Promise(() => {})
        }
      }
      const runDir = join(dir, `stray-${event}`)
      const deps = depsOf({
        maestro,
        harness,
        process: proc,
        needs: needsOf({
          surfaces: {
            'ios-app': {
              devices: [
                { role: 'app', needs: ['ios-phone'], simulator: 'never' }
              ]
            }
          }
        })
      })
      const { code, result } = await runOne(options({ runDir }), deps)
      const what =
        event === 'unhandledRejection'
          ? 'an unhandled rejection'
          : 'an uncaught exception'
      assert.deepEqual(
        [code, result.status, result.reason],
        [
          3,
          'harness-error',
          `${what} during the scenario: startRecording is not supported on this browser`
        ]
      )
      assert.equal(
        JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')).status,
        'harness-error'
      )
      assert.match(
        readFileSync(join(runDir, 'run.log'), 'utf8'),
        /StrayError: .*\n.*Error: startRecording is not supported/
      )
      assert.equal(
        maestro.calls.filter(call => call[0] === 'release').length,
        1
      )
      // The run's own listeners go with it.
      assert.equal(proc.listenerCount(event), 0)
    }
  })

  it('makes a scenario that passes after a stray error a harness-error all the same', async () => {
    const { EventEmitter } = await import('node:events')
    const proc = new EventEmitter()
    const harness = harnessOf()
    const runScenario = harness.runScenario
    harness.runScenario = async (...args) => {
      proc.emit('unhandledRejection', 'a late rejection')
      return await runScenario(...args)
    }
    const { code, result } = await runOne(
      options({ runDir: join(dir, 'late') }),
      depsOf({ harness, process: proc })
    )
    assert.deepEqual(
      [code, result.status, result.reason],
      [
        3,
        'harness-error',
        'an unhandled rejection during the scenario: a late rejection'
      ]
    )
  })

  describe('on a cloud phone (--allow-cloud)', () => {
    const ANDROID_BUILD = {
      id: 52,
      app: 'app.teamstation.develop',
      branch: 'paul/newFeature',
      platform: 'android',
      version: '1.2',
      buildNumber: '7',
      commit: COMMIT,
      download: '/api/v2/builds/52/download'
    }
    const androidNeeds = (needs = ['android-phone']) =>
      needsOf({
        apps: ['teamstation-android'],
        surfaces: {
          'android-app': {
            devices: [{ role: 'app', needs, simulator: 'never' }]
          }
        }
      })
    const androidOptions = extra =>
      options({
        apps: { 'teamstation-android': 'app.teamstation.develop' },
        ...extra
      })
    const specFile = text => {
      mkdirSync(join(checkout, 'e2e', 'tests'), { recursive: true })
      writeFileSync(join(checkout, 'e2e', 'tests', 'x.e2e.ts'), text)
    }
    const upStack = () => {
      const id = 'e2e-stack-cloud-20261126-195000'
      writePrivate(join(env.TS_E2E_LEDGERS, `${id}.json`), {
        id,
        stamp: '20261126-195000',
        state: 'up',
        version: 3,
        resources: { machine: { pool: 'pool-07' } }
      })
      writePrivate(join(env.TS_E2E_STACKS, `${id}.json`), {
        id,
        name: 'pool-07',
        origin: 'https://pool-07.stacks.example.test',
        machine: 'tm-78',
        services: []
      })
    }
    /** A harness whose runScenario is a step in the client's calls, so the release's place is seen. */
    const markedHarness = maestro => ({
      ...harnessOf(),
      runScenario: async (spec, scenario, handoff) => {
        maestro.calls.push(['runScenario'])
        runs.push({ handoff })
        const result = {
          scenario: `${spec.id}#${scenario}`,
          surface: handoff.surface,
          status: 'passed',
          checkpoints: []
        }
        writeFileSync(
          join(handoff.runDir, 'result.json'),
          JSON.stringify(result)
        )
        return result
      }
    })

    it('with "only", leases a cloud phone first, skips clearState on it, releases it as soon as the scenario ends, and records the minutes', async () => {
      specFile(
        "export default { scenarios: { frames: async (ctx, m) => m.tapOn('Next') } }\n"
      )
      upStack()
      const maestro = fakeMaestro({
        devices: [meshDevice('PIXEL1', { cls: 'android-phone' })],
        cloud: { trialRemaining: 699.42, deviceMinutes: 4.2 }
      })
      const { code, result } = await runOne(
        androidOptions({ stack: 'pool-07' }),
        depsOf({
          maestro,
          needs: androidNeeds(),
          harness: markedHarness(maestro),
          mason: fakeMason([ANDROID_BUILD]),
          config: { ...config, allowCloud: 'only' }
        })
      )
      assert.deepEqual([code, result.status], [0, 'passed'])
      assert.deepEqual(runs[0].handoff.devices.app, {
        id: 'df-0a1b2c3d@node-m',
        deviceClass: 'android-phone',
        real: true,
        cloud: true
      })
      const steps = maestro.calls
        .map(call => call[0])
        .filter(name => name !== 'devices')
      // No mesh lease, no clearState, no trial read; the release comes straight after the scenario.
      assert.deepEqual(steps, [
        'lease cloud',
        'attach',
        'installApp',
        'openLink',
        'killApp',
        'launchApp',
        'runScenario',
        'release',
        'close'
      ])
      assert.deepEqual(result.runner.cloud, [
        {
          role: 'app',
          device: 'df-0a1b2c3d@node-m',
          deviceMinutes: { metered: 4.2, total: 4.2, estimated: true }
        }
      ])
      assert.deepEqual(
        JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).runner
          .cloud,
        result.runner.cloud
      )
      const log = readFileSync(join(dir, 'run', 'run.log'), 'utf8')
      for (const line of [
        'app: cloud android-phone df-0a1b2c3d@node-m leased',
        'clearState app.teamstation.develop: skipped on a cloud phone, launched fresh for this run',
        'cloud: released df-0a1b2c3d@node-m: about 4.2 device minutes (4.2 metered)',
        'released df-0a1b2c3d@node-m'
      ]) {
        assert.ok(log.includes(line), line)
      }
      assert.equal(
        log.split('\n').filter(line => line === 'released df-0a1b2c3d@node-m')
          .length,
        1
      )
    })

    it("tells the harness a cloud phone is cloud, never a simulator, and leaves a mesh phone's platformInfo as it is", async () => {
      specFile('export default {}\n')
      // Device Farm's Pixels report themselves as emulators.
      const emulated = {
        platform: 'android',
        isSimulator: true,
        osVersion: '14.0',
        screenWidth: 1080,
        screenHeight: 2400
      }
      /** A harness that attaches the role's device and reads its platformInfo, as TeamStation's does to label it. */
      const infoHarness = seen => ({
        ...harnessOf(),
        runScenario: async (spec, scenario, handoff, live) => {
          const device = await live.maestro.attach({
            device: handoff.devices.app.id,
            platform: 'android'
          })
          seen.push(await device.platformInfo())
          await device.run([{ tapOn: 'Next' }])
          const result = {
            scenario: `${spec.id}#${scenario}`,
            surface: handoff.surface,
            status: 'passed',
            checkpoints: []
          }
          writeFileSync(
            join(handoff.runDir, 'result.json'),
            JSON.stringify(result)
          )
          return result
        }
      })
      const seen = []
      const cloudy = fakeMaestro({ devices: [], platformInfo: emulated })
      const { code, result } = await runOne(
        androidOptions(),
        depsOf({
          maestro: cloudy,
          needs: androidNeeds(),
          harness: infoHarness(seen),
          mason: fakeMason([ANDROID_BUILD]),
          config: { ...config, allowCloud: 'only' }
        })
      )
      assert.equal(code, 0, result.reason)
      assert.deepEqual(seen, [
        {
          platform: 'android-cloud',
          isSimulator: false,
          osVersion: '14.0',
          screenWidth: 1080,
          screenHeight: 2400
        }
      ])
      const meshSeen = []
      const mesh = fakeMaestro({
        devices: [meshDevice('PIXEL1', { cls: 'android-phone' })],
        platformInfo: { ...emulated, isSimulator: false }
      })
      await runOne(
        androidOptions({ runDir: join(dir, 'mesh') }),
        depsOf({
          maestro: mesh,
          needs: androidNeeds(),
          harness: infoHarness(meshSeen),
          mason: fakeMason([ANDROID_BUILD]),
          config: { ...config, allowCloud: true }
        })
      )
      assert.deepEqual(meshSeen, [{ ...emulated, isSimulator: false }])
    })

    it('labels the platformInfo of a cloud phone alone, and passes everything else through', async () => {
      const calls = []
      const handle = {
        platformInfo: async () => ({ platform: 'ios', isSimulator: true }),
        tapOn: async function (args) {
          calls.push([this === handle, args])
        },
        id: 'df-1@node-m'
      }
      const other = {
        platformInfo: async () => ({ platform: 'android', isSimulator: true })
      }
      const client = {
        attach: async options =>
          options.device.startsWith('df-1') ? handle : other,
        devices: async function () {
          return this === client
        }
      }
      const labelled = cloudLabelled(client, ['df-1@node-m'])
      const cloud = await labelled.attach({ device: 'df-1' })
      assert.deepEqual(await cloud.platformInfo(), {
        platform: 'ios-cloud',
        isSimulator: false
      })
      await cloud.tapOn({ text: 'A' })
      assert.deepEqual(calls, [[true, { text: 'A' }]])
      assert.equal(cloud.id, 'df-1@node-m')
      assert.deepEqual(
        await (
          await labelled.attach({ device: 'PIXEL1@node-m' })
        ).platformInfo(),
        { platform: 'android', isSimulator: true }
      )
      assert.equal(await labelled.devices(), true)
      assert.equal(cloudPlatformInfo(undefined), undefined)
      assert.deepEqual(
        cloudPlatformInfo({ platform: 'android-cloud', isSimulator: true }),
        { platform: 'android-cloud', isSimulator: false }
      )
    })

    it('with true, takes a free mesh phone first and a cloud phone only once none is free, before any wait', async () => {
      specFile('export default {}\n')
      const free = fakeMaestro({
        devices: [meshDevice('PIXEL1', { cls: 'android-phone' })]
      })
      await runOne(
        androidOptions(),
        depsOf({
          maestro: free,
          needs: androidNeeds(),
          mason: fakeMason([ANDROID_BUILD]),
          config: { ...config, allowCloud: true }
        })
      )
      assert.equal(
        free.calls.some(call => call[0] === 'lease cloud'),
        false
      )
      const busy = fakeMaestro({
        devices: [
          meshDevice('PIXEL1', { cls: 'android-phone', lease: { id: 'x' } })
        ]
      })
      let now = 0
      const { code } = await runOne(
        androidOptions({ runDir: join(dir, 'r2') }),
        depsOf({
          maestro: busy,
          needs: androidNeeds(),
          mason: fakeMason([ANDROID_BUILD]),
          clock: () => now,
          sleep: async ms => (now += ms),
          config: { ...config, allowCloud: true }
        })
      )
      assert.equal(code, 0)
      assert.equal(now, 0)
      assert.equal(
        busy.calls.filter(call => call[0] === 'lease cloud').length,
        1
      )
      // Unset, the runner never asks the cloud.
      const unset = fakeMaestro({ devices: [] })
      const off = await runOne(
        androidOptions({ runDir: join(dir, 'r3') }),
        depsOf({
          maestro: unset,
          needs: androidNeeds(),
          clock: () => now,
          sleep: async ms => (now += ms)
        })
      )
      assert.equal(
        off.result.reason,
        'no free physical android-phone (asked: node-m, node-k)'
      )
      assert.equal(
        unset.calls.some(
          call => call[0].startsWith('devicefarm') || call[0] === 'lease cloud'
        ),
        false
      )
    })

    it('keeps a role that needs what a cloud phone lacks off the cloud, by declared feature or by a step its spec calls, and waits for the mesh', async () => {
      let now = 0
      specFile('export default {}\n')
      const declared = fakeMaestro({ devices: [] })
      const camera = await runOne(
        androidOptions(),
        depsOf({
          maestro: declared,
          needs: androidNeeds(['android-phone', 'camera']),
          clock: () => now,
          sleep: async ms => (now += ms),
          config: { ...config, allowCloud: 'only' }
        })
      )
      assert.deepEqual(
        [camera.code, camera.result.reason],
        [
          2,
          'no cloud phone: the role needs camera, which a cloud phone lacks; allowCloud "only" takes no physical device'
        ]
      )
      assert.equal(
        declared.calls.some(
          call => call[0] === 'lease cloud' || call[0] === 'devicefarm.account'
        ),
        false
      )
      assert.ok(
        said.includes(
          'app: no cloud phone: the role needs camera, which a cloud phone lacks'
        )
      )
      specFile(
        "export default { scenarios: { a: async (ctx, m) => { await m.startRecording({ path: 'x' }); await m.addMedia({ files: [] }) } } }\n"
      )
      const called = fakeMaestro({ devices: [] })
      const recording = await runOne(
        androidOptions({ runDir: join(dir, 'r2') }),
        depsOf({
          maestro: called,
          needs: androidNeeds(),
          clock: () => now,
          sleep: async ms => (now += ms),
          config: { ...config, allowCloud: true }
        })
      )
      assert.equal(recording.code, 2)
      assert.equal(
        called.calls.some(call => call[0] === 'lease cloud'),
        false
      )
      assert.ok(
        said.includes(
          'app: no cloud phone: the spec calls screen recording (e2e/tests/x.e2e.ts), addMedia (e2e/tests/x.e2e.ts), which a cloud phone lacks'
        )
      )
    })

    it('with "only", never leases a physical device for a role a cloud phone cannot take, even a free one', async () => {
      specFile(
        'export default { scenarios: { a: async (ctx, m) => { await m.clearState() } } }\n'
      )
      const maestro = fakeMaestro({
        devices: [meshDevice('PIXEL1', { cls: 'android-phone' })]
      })
      const { code, result } = await runOne(
        androidOptions(),
        depsOf({
          maestro,
          needs: androidNeeds(),
          config: { ...config, allowCloud: 'only' }
        })
      )
      assert.deepEqual([code, result.status], [2, 'blocked'])
      assert.match(
        result.reason,
        /^no cloud phone: the spec calls clearState .*; allowCloud "only" takes no physical device$/
      )
      assert.equal(
        maestro.calls.some(call => call[0].startsWith('lease')),
        false
      )
    })

    it('takes --allow-cloud from the command line onto the settings, and keeps no trial gate or ledger', async () => {
      specFile('export default {}\n')
      const maestro = fakeMaestro({
        devices: [],
        cloud: { trialRemaining: 0, deviceMinutes: 3 }
      })
      const { code, result } = await runOne(
        androidOptions({ runId: 'r-flag', allowCloud: true }),
        depsOf({
          maestro,
          needs: androidNeeds(),
          mason: fakeMason([ANDROID_BUILD])
        })
      )
      assert.deepEqual([code, result.status], [0, 'passed'])
      assert.equal(
        maestro.calls.some(call => call[0] === 'devicefarm.account'),
        false
      )
      assert.deepEqual(
        result.runner.cloud.map(row => [row.device, row.deviceMinutes.total]),
        [['df-0a1b2c3d@node-m', 3]]
      )
      assert.equal(existsSync(join(dir, 'state', 'cloud-spend.json')), false)
    })

    it('releases the cloud phone when the scenario throws, once, and records the minutes', async () => {
      specFile('export default {}\n')
      const maestro = fakeMaestro({
        devices: [],
        cloud: { deviceMinutes: 1.5 }
      })
      const harness = {
        ...harnessOf(),
        runScenario: async () => {
          maestro.calls.push(['runScenario'])
          throw new Error('the scenario broke')
        }
      }
      const { code, result } = await runOne(
        androidOptions(),
        depsOf({
          maestro,
          needs: androidNeeds(),
          harness,
          mason: fakeMason([ANDROID_BUILD]),
          config: { ...config, allowCloud: 'only' }
        })
      )
      assert.deepEqual([code, result.status], [3, 'harness-error'])
      const steps = maestro.calls
        .map(call => call[0])
        .filter(name => name !== 'devices')
      assert.deepEqual(steps.slice(steps.indexOf('runScenario')), [
        'runScenario',
        'release',
        'close'
      ])
      assert.deepEqual(
        JSON.parse(readFileSync(join(dir, 'run', 'result.json'), 'utf8')).runner
          .cloud[0].deviceMinutes.total,
        1.5
      )
    })
  })
})

describe("meshGap: the cloud phones count only with --allow-cloud, as the sweep's scheduler counts them", () => {
  it('sees no Mason gap a cloud phone fills once cloud phones are allowed', async () => {
    const mesh = [
      meshDevice('IPHONE1'),
      meshDevice('CLOUD1', {
        hub: 'cloud',
        location: 'cloud',
        features: ['appearance']
      })
    ]
    const maestro = {
      devices: async () => mesh,
      hubStatus: async () => ({ name: 'node-m', peers: [] })
    }
    const roles = [
      { role: 'app', needs: ['ios-phone', 'appearance'], simulator: 'never' }
    ]
    assert.match(
      await meshGap(maestro, roles, {}),
      /^mason-gap:appearance: no physical ios-phone on the mesh has appearance/
    )
    assert.equal(await meshGap(maestro, roles, { allowCloud: true }), undefined)
    assert.equal(
      await meshGap(maestro, roles, { allowCloud: 'only' }),
      undefined
    )
    // The removed setting counts for nothing.
    assert.match(
      await meshGap(maestro, roles, { allowCloudDevices: true }),
      /^mason-gap:appearance/
    )
  })
})
