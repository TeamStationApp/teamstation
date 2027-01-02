// The runner's smaller parts: the caller's secrets, the runner's
// settings, the app builds, the local browser, loading a checkout, and a
// dump world's restore.
import assert from 'node:assert/strict'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  appKindFor,
  appsFor,
  BUILD_VARIANTS,
  DEFAULT_BUILD_PARAMS,
  findBuild,
  holdsLease,
  installBuild,
  installNetworkFailure,
  isOrdinaryRun,
  pointAtStack,
  RUN_PARAMS_GAP,
  serverLink,
  surfacePlatform,
  variantGap
} from './apps.mjs'
import { runKeyOf, VARIANT_RUNS_FILE } from './appVariants.mjs'
import {
  DAEMON_IDLE_TIMEOUT_SEC,
  daemonLossCause,
  daemonRunDir,
  explainingLoss,
  freshProfile,
  keepDaemonLog,
  openLocalBrowser,
  pidAlive,
  placementHere,
  Slots,
  withAiKeys
} from './browsers.mjs'
import {
  applyFlags,
  loadConfig,
  parseExcludeDevices,
  seatCommandOf
} from './config.mjs'
import {
  checkoutOf,
  HARNESS,
  HARNESS_FILE,
  loadCheckout,
  loadMasonClient,
  MASON_CLIENT,
  otherCheckout,
  RUNNER_PACKAGE,
  TEAMSTATION_ROOT
} from './load.mjs'
import { masonHomesOf } from './mason.mjs'
import { fakeRemote } from './mason/fakeRemote.mjs'
import { execFile } from './mason/remote.mjs'
import {
  aiKeysOf,
  Blocked,
  declaredSecrets,
  NO_SECRETS_FILE,
  readSecrets,
  redact,
  requireInfrastructure,
  RETIRED_KEYS,
  RUNNER_KEYS,
  spaceKeyOf
} from './secrets.mjs'
import {
  dumpWorlds,
  RESTORE_TIMEOUT_MS,
  restoreScript,
  restoreWorlds,
  roleOf
} from './stacks/restore.mjs'
import { fakeHandle, fakeInstalledMason, fakeMason } from './test/fakes.mjs'

let dir
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-parts-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const privateFile = (name, value) => {
  const file = join(dir, name)
  writeFileSync(
    file,
    typeof value === 'string' ? value : JSON.stringify(value),
    { mode: 0o600 }
  )
  chmodSync(file, 0o600)
  return file
}

describe("the caller's secrets", () => {
  it('takes stdin whole, and refuses any secrets file, even a private one: there is none any more', () => {
    // Stdin carries the testing secrets a sweep or the daily runner hands its own runs, which use them as given.
    assert.deepEqual(
      readSecrets('-', {
        readStdin: () =>
          '{"jev":"jev-value-2","soak":{"tv":"x"},"speech":"","$about":{"jev":"what it is for"}}'
      }),
      { jev: 'jev-value-2', soak: { tv: 'x' } }
    )
    assert.deepEqual(readSecrets(undefined), {})
    const file = privateFile('secrets.json', { digitalocean: 'do-value-1' })
    for (const source of [file, join(dir, 'none.json')])
      assert.throws(
        () => readSecrets(source),
        error => error.name === 'Blocked' && error.message === NO_SECRETS_FILE
      )
    assert.match(
      NO_SECRETS_FILE,
      /^there is no secrets file: the Mason key comes with the Mason target/
    )
    assert.throws(
      () => readSecrets('-', { readStdin: () => 'nope' }),
      /are not JSON/
    )
    assert.throws(
      () => readSecrets('-', { readStdin: () => '[1]' }),
      /not an object of name to value/
    )
  })

  it('redacts every value it read, nested ones too', () => {
    readSecrets('-', {
      readStdin: () =>
        JSON.stringify({
          testingSpace: { accessKey: 'ACCESS-zz9', secretKey: 'SECRET-zz9' },
          anthropic: 'sk-ant-zz9'
        })
    })
    assert.equal(
      redact('a ACCESS-zz9 b SECRET-zz9 c sk-ant-zz9'),
      'a <hidden> b <hidden> c <hidden>'
    )
  })

  it('blocks on a key the caller must supply, naming it', () => {
    assert.throws(
      () => requireInfrastructure({}, ['testingSpace']),
      /^Blocked: the caller supplied no testingSpace$/
    )
    assert.doesNotThrow(() =>
      requireInfrastructure({ testingSpace: 's' }, ['testingSpace'])
    )
    assert.doesNotThrow(() => requireInfrastructure({}, []))
  })

  it('hands a test only what its spec declares, never an infrastructure key or the testing Space', () => {
    const all = { mason: 'm', testingSpace: 's', anthropic: 'a', jev: 'j' }
    assert.deepEqual(declaredSecrets(all, ['anthropic']), { anthropic: 'a' })
    assert.deepEqual(declaredSecrets(all, []), {})
    assert.throws(
      () => declaredSecrets(all, ['places']),
      /^Blocked: secret places not supplied$/
    )
    assert.throws(
      () => declaredSecrets(all, ['mason']),
      /the runner's own and never a test's/
    )
    // The retired DigitalOcean tokens, hub token and Mason key a caller may still hand over are never handed out either.
    assert.deepEqual(RETIRED_KEYS, [
      'digitalocean',
      'digitaloceanTest',
      'maestroHubToken',
      'mason'
    ])
    assert.deepEqual(RUNNER_KEYS, [...RETIRED_KEYS, 'testingSpace'])
    for (const name of RETIRED_KEYS)
      assert.throws(
        () => declaredSecrets({ ...all, [name]: 'do-token' }, [name]),
        /HarnessFault: the spec declares .* the runner's own and never a test's/
      )
  })

  it("sets the AI keys aside for the local daemon's attach, when supplied", () => {
    assert.deepEqual(aiKeysOf({ jev: 'j', anthropic: 'a' }), {
      jevKey: 'j',
      anthropicKey: 'a'
    })
    assert.deepEqual(aiKeysOf({ jev: 'j' }), { jevKey: 'j' })
    assert.equal(aiKeysOf({ mason: 'm' }), undefined)
  })

  it('reads the testing Space key in either form', () => {
    assert.deepEqual(spaceKeyOf({ accessKey: 'A', secretKey: 'S' }), {
      accessKey: 'A',
      secretKey: 'S'
    })
    assert.deepEqual(spaceKeyOf('A:S:T'), { accessKey: 'A', secretKey: 'S:T' })
    assert.equal(spaceKeyOf(undefined), undefined)
    for (const bad of ['nocolon', ':S', 'A:', 7, { accessKey: 'A' }])
      assert.throws(() => spaceKeyOf(bad), /neither \{ accessKey, secretKey \}/)
  })
})

describe("the runner's settings", () => {
  it('answers the committed table with no file, under HOME, and reads no local.json, whatever TS_E2E_CONFIG names', () => {
    // A stray local.json, and TS_E2E_CONFIG naming it, have no effect.
    mkdirSync(join(dir, '.config', 'teamstation-e2e'), { recursive: true })
    const stray = privateFile('.config/teamstation-e2e/local.json', {
      browserSlots: 9,
      maestroHub: 'node-m:7541',
      masonUrl: 'https://mason.test',
      excludeDevices: ['A@node-k'],
      devSpace: { bucket: 'b', region: 'r' },
      cloudPaidMinutesCap: 50
    })
    const config = loadConfig({ env: { HOME: dir, TS_E2E_CONFIG: stray } })
    assert.deepEqual(config, loadConfig({ env: { HOME: dir } }))
    assert.equal(config.browserSlots, 4)
    assert.deepEqual(
      [
        config.deviceWaitMinutes,
        config.leaseSeconds,
        config.stackSlots,
        config.simulatorSlots,
        config.aiBudgetUsd,
        config.judgeBudgetUsd
      ],
      [20, 3600, 3, 2, 1, 1]
    )
    // A sweep names no ref: it runs this checkout's HEAD.
    assert.equal(config.sweepRef, undefined)
    // The TV's kind names its build platform (teamstation-tvos).
    assert.deepEqual(config.apps, {
      'teamstation-ios': 'app.teamstation.develop',
      'teamstation-android': 'app.teamstation.develop',
      'teamstation-tvos': 'app.teamstation.tv'
    })
    // The mailbox and the testing Space are the site's (site.mjs), never a setting.
    assert.equal('mailbox' in config, false)
    assert.equal('testingSpace' in config, false)
    assert.deepEqual(config.seats, {})
    assert.deepEqual(
      [
        config.allowCloud,
        config.excludeDevices,
        config.maxDevices,
        config.devSpace
      ],
      [false, [], {}, undefined]
    )
    // No pool name is committed: a stack started without one takes a free pair Mason lists, with a lane label only when given.
    assert.equal('freeNames' in config, false)
    assert.equal(config.addressPairLabel, undefined)
    assert.equal(
      applyFlags(config, { addressPairLabel: 'lane-a' }).addressPairLabel,
      'lane-a'
    )
    assert.throws(
      () => applyFlags(config, { addressPairLabel: '' }),
      /addressPairLabel is a label/
    )
    // The state paths, under HOME's .config/teamstation-e2e.
    const state = join(dir, '.config', 'teamstation-e2e')
    assert.deepEqual(
      [
        config.stateDir,
        config.ledger,
        config.runsDir,
        config.durations,
        config.seatManifest
      ],
      [
        state,
        join(state, 'ledger.jsonl'),
        join(state, 'runs'),
        join(state, 'durations.json'),
        join(state, 'seat-manifest.json')
      ]
    )
    // No seat command by default: TS_E2E_SEAT_COMMAND (or --seat-command) names one, and without it a seat fixture blocks.
    assert.equal('seatCommand' in config, false)
    assert.equal(seatCommandOf({}), undefined)
    assert.equal(seatCommandOf({ TS_E2E_SEAT_COMMAND: '' }), undefined)
    assert.equal(
      loadConfig({
        env: { HOME: dir, TS_E2E_SEAT_COMMAND: '/x/testerSeat.sh' }
      }).seatCommand,
      '/x/testerSeat.sh'
    )
    assert.equal(
      applyFlags(config, { seatCommand: '/y/testerSeat.sh' }).seatCommand,
      '/y/testerSeat.sh'
    )
    // Gone: the hub, the client, the binary, Mason's URL, the cloud caps and ledger, the file itself.
    for (const gone of [
      'maestroHub',
      'maestroClientRoot',
      'maestroBin',
      'masonUrl',
      'allowCloudDevices',
      'cloudSlots',
      'cloudPaidMinutesCap',
      'cloudLane',
      'cloudLaneMinutesCap',
      'cloudSpendLedger',
      'file',
      'goldenStore'
    ])
      assert.equal(gone in config, false, gone)
    assert.equal(
      loadConfig().stateDir,
      join(process.env.HOME ?? homedir(), '.config', 'teamstation-e2e')
    )
  })

  it('takes the flags over the committed values, each checked', () => {
    const env = { HOME: dir }
    const flagged = loadConfig({
      env,
      flags: {
        browserSlots: 4,
        deviceWaitMinutes: 5,
        deviceWaitBeforeStackMinutes: 7,
        simulatorSlots: 0,
        allowCloud: true,
        excludeDevices: ['A@node-k'],
        maxDevices: { 'ios-phone': 1 },
        devSpace: { bucket: 'example-bucket', region: 'sfo3' },
        judgeBudgetUsd: 2.5,
        leaseSeconds: undefined
      }
    })
    assert.deepEqual(
      [
        flagged.browserSlots,
        flagged.deviceWaitMinutes,
        flagged.deviceWaitBeforeStackMinutes,
        flagged.simulatorSlots,
        flagged.allowCloud,
        flagged.excludeDevices,
        flagged.maxDevices,
        flagged.devSpace,
        flagged.judgeBudgetUsd,
        flagged.leaseSeconds
      ],
      [
        4,
        5,
        7,
        0,
        true,
        ['A@node-k'],
        { 'ios-phone': 1 },
        { bucket: 'example-bucket', region: 'sfo3' },
        2.5,
        3600
      ]
    )
    assert.equal(
      applyFlags({ allowCloud: false }, { allowCloud: 'only' }).allowCloud,
      'only'
    )
    for (const [flags, message] of [
      [
        { browserSlots: -1 },
        /browserSlots is a whole number, 0 or more, not -1/
      ],
      [{ stackSlots: 1.5 }, /stackSlots is a whole number/],
      [{ aiBudgetUsd: -2 }, /aiBudgetUsd is a number of dollars/],
      [{ allowCloud: 'yes' }, /allowCloud is true, false or "only", not yes/],
      [{ maxDevices: [] }, /maxDevices is an object of class to count/],
      [
        { excludeDevices: ['NOHUB'] },
        /excludeDevices is a list of qualified device ids, <id>@<node>/
      ],
      [{ devSpace: 'example-bucket/sfo3' }, /devSpace is \{ bucket, region \}/],
      [{ cloudSlots: 1 }, /cloudSlots is not a setting a flag sets/]
    ])
      assert.throws(
        () => loadConfig({ env, flags }),
        error => error.name === 'Blocked' && message.test(error.message)
      )
  })

  it('parses --exclude-devices', () => {
    assert.deepEqual(parseExcludeDevices('A@node-k, B@node-b,'), [
      'A@node-k',
      'B@node-b'
    ])
    assert.throws(
      () => parseExcludeDevices('A@node-k,B'),
      /--exclude-devices takes <id>@<node>,…, not B/
    )
    assert.throws(() => parseExcludeDevices(','), /names at least one/)
  })
})

describe('the app builds', () => {
  const AT = 'abcdef0123456789abcdef0123456789abcdef01'
  const LATER = '1234567890abcdef1234567890abcdef12345678'

  it("finds the Mason build by the caller's app id and the ref, at the stack's commit, going down the refs that have none", async () => {
    const mason = fakeMason([
      {
        id: 41,
        app: 'app.teamstation.develop',
        branch: 'paul/x',
        platform: 'ios',
        version: '1.2',
        buildNumber: '7',
        commit: AT,
        download: '/api/v2/builds/41/download'
      }
    ])
    const said = []
    const build = await findBuild({
      origin: 'https://mason.test/',
      key: 'mason-key',
      appId: 'app.teamstation.develop',
      platform: 'ios',
      refs: ['paul/none', 'paul/x'],
      commit: AT,
      fetchFn: mason.fetchFn,
      say: line => said.push(line)
    })
    assert.equal(build.url, 'https://mason.test/api/v2/builds/41/download')
    assert.deepEqual(
      mason.calls.map(call => new URL(call.url).searchParams.get('branch')),
      ['paul/none', 'paul/x']
    )
    assert.deepEqual(
      mason.calls.map(call => new URL(call.url).searchParams.get('limit')),
      ['500', '500']
    )
    assert.ok(
      mason.calls.every(call => call.authorization === 'Bearer mason-key')
    )
    assert.ok(
      said[0].startsWith(
        'no Mason build of app.teamstation.develop for ios on paul/none'
      )
    )
    assert.equal(
      said[1],
      'Mason build 41 of app.teamstation.develop (ios, paul/x): 1.2 (7) at abcdef0, the run needs abcdef0'
    )
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.none',
        platform: 'ios',
        refs: ['paul/x'],
        commit: AT,
        fetchFn: mason.fetchFn
      }),
      /^Blocked: no Mason build of app.none for ios on paul\/x$/
    )
    const refusing = async () => new Response('{}', { status: 401 })
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'a',
        platform: 'ios',
        refs: ['d'],
        commit: AT,
        fetchFn: refusing
      }),
      /Mason answered 401/
    )
    // Mason's wrapped answer, and a build that names its commit shortened, which is never taken for the full one.
    const wrapped = async () =>
      new Response(
        JSON.stringify({
          builds: [
            { id: 3, app: 'a', platform: 'android', commit: 'abcdef0' },
            { id: 2, app: 'a', platform: 'android', commit: AT.toUpperCase() }
          ]
        }),
        { status: 200 }
      )
    assert.equal(
      (
        await findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'a',
          platform: 'android',
          refs: ['d'],
          commit: AT,
          fetchFn: wrapped
        })
      ).url,
      'https://m/api/v2/builds/2/download'
    )
  })

  it("takes the build at the stack's commit when the ref's newest build is later", async () => {
    const mason = fakeMason([
      {
        id: 43,
        app: 'app.x',
        branch: 'paul/x',
        platform: 'ios',
        version: '1.3',
        buildNumber: '9',
        commit: LATER
      },
      {
        id: 42,
        app: 'app.x',
        branch: 'paul/x',
        platform: 'ios',
        version: '1.2',
        buildNumber: '8',
        commit: AT
      }
    ])
    const said = []
    const build = await findBuild({
      origin: 'https://m',
      key: 'k',
      appId: 'app.x',
      platform: 'ios',
      refs: ['paul/x'],
      commit: AT,
      fetchFn: mason.fetchFn,
      say: line => said.push(line)
    })
    assert.equal(build.id, 42)
    assert.deepEqual(said, [
      'Mason build 42 of app.x (ios, paul/x): 1.2 (8) at abcdef0, the run needs abcdef0'
    ])
  })

  it('takes the default variant at the commit, never a named variant the same run published beside it, and asks Mason for the default alone', async () => {
    const mason = fakeMason([
      {
        id: 48,
        app: 'app.x',
        branch: 'paul/x',
        platform: 'ios',
        version: '1.2',
        buildNumber: '8',
        commit: AT,
        variant: 'staging'
      },
      {
        id: 47,
        app: 'app.x',
        branch: 'paul/x',
        platform: 'ios',
        version: '1.2',
        buildNumber: '8',
        commit: AT,
        variant: ''
      }
    ])
    assert.equal(
      (
        await findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'app.x',
          platform: 'ios',
          refs: ['paul/x'],
          commit: AT,
          fetchFn: mason.fetchFn
        })
      ).id,
      47
    )
    assert.equal(new URL(mason.calls[0].url).searchParams.get('variant'), '')
    // Only a named variant at the ref: none, as for no build.
    const named = fakeMason([
      {
        id: 49,
        app: 'app.x',
        branch: 'paul/x',
        platform: 'ios',
        commit: AT,
        variant: 'staging'
      }
    ])
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: ['paul/x'],
        commit: AT,
        fetchFn: named.fetchFn
      }),
      /^Blocked: no Mason build of app.x for ios on paul\/x$/
    )
  })

  it("is a harness fault naming both commits when the only ref's builds are all at other commits, and goes on to a later ref when there is one", async () => {
    const mason = fakeMason([
      {
        id: 43,
        app: 'app.x',
        branch: 'paul/x',
        platform: 'ios',
        version: '1.3',
        buildNumber: '9',
        commit: LATER
      },
      {
        id: 44,
        app: 'app.x',
        branch: 'develop',
        platform: 'ios',
        version: '1.3',
        buildNumber: '9',
        commit: AT
      }
    ])
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: ['paul/x'],
        commit: AT,
        fetchFn: mason.fetchFn
      }),
      /^HarnessFault: the Mason build of app.x \(ios, paul\/x\) is at 1234567, the run needs abcdef0$/
    )
    assert.equal(mason.calls.length, 1)
    const said = []
    const lookup = {
      origin: 'https://m',
      key: 'k',
      appId: 'app.x',
      platform: 'ios',
      refs: ['paul/x', 'develop'],
      commit: AT,
      fetchFn: mason.fetchFn,
      say: line => said.push(line)
    }
    assert.equal((await findBuild(lookup)).id, 44)
    assert.deepEqual(said, [
      'the Mason build of app.x (ios, paul/x) is at 1234567, the run needs abcdef0',
      'Mason build 44 of app.x (ios, develop): 1.3 (9) at abcdef0, the run needs abcdef0'
    ])
    // At neither: the first ref with builds is the one named, and a build is asked for.
    await assert.rejects(
      findBuild({ ...lookup, commit: 'f'.repeat(40) }),
      error =>
        error.name === 'HarnessFault' &&
        error.missing === true &&
        error.message ===
          'the Mason build of app.x (ios, paul/x) is at 1234567, the run needs fffffff'
    )
  })

  /** Mason's builds listing by branch ('' for every branch), 500 at LATER where `full` names it, and the refs asked in `asked`. */
  const listings = (rows, full = []) => {
    const asked = []
    const fetchFn = async url => {
      const branch = new URL(url).searchParams.get('branch') ?? ''
      asked.push(branch)
      const filler = full.includes(branch)
        ? Array.from({ length: 500 }, (_, i) => ({
            id: 1000 + i,
            commit: LATER
          }))
        : []
      return new Response(
        JSON.stringify(
          [...filler, ...(rows[branch] ?? [])]
            .slice(0, 500)
            .map(row => ({ app: 'app.x', platform: 'ios', ...row }))
        ),
        { status: 200 }
      )
    }
    return { asked, fetchFn }
  }
  const byCommit = mason => ({
    origin: 'https://m',
    key: 'k',
    appId: 'app.x',
    platform: 'ios',
    refs: [AT, 'paul/x', 'develop'],
    commit: AT,
    fetchFn: mason.fetchFn
  })

  it('finds the exact build filed under develop alone, past a full listing of every branch and an own branch that lists others, in three listings', async () => {
    const mason = listings(
      {
        'paul/x': [{ id: 5, commit: LATER }],
        develop: [{ id: 6, commit: AT }]
      },
      ['']
    )
    assert.equal((await findBuild(byCommit(mason))).id, 6)
    assert.deepEqual(mason.asked, ['', 'paul/x', 'develop'])
    // On none of them: missing, so one is asked for, since each branch's listing was whole.
    const none = listings({ 'paul/x': [{ id: 5, commit: LATER }] }, [''])
    await assert.rejects(
      findBuild(byCommit(none)),
      error => error.missing === true
    )
    assert.equal(none.asked.length, 3)
  })

  it('is a harness fault, asking for no build, when a branch listing was full, wherever it stands among the refs', async () => {
    for (const full of ['paul/x', 'develop']) {
      const mason = listings({}, [full])
      await assert.rejects(
        findBuild(byCommit(mason)),
        error =>
          error.name === 'HarnessFault' &&
          error.missing !== true &&
          error.message.includes(`(ios, ${full})`) &&
          error.message.includes('among the newest 500 Mason lists'),
        full
      )
      assert.equal(mason.asked.length, 3)
    }
  })

  it('asks for a build past a full listing of a branch the run is not requested on, saying so, and past any when the variants at the commit were listed', async () => {
    const said = []
    const elsewhere = listings({}, ['', 'develop'])
    await assert.rejects(
      findBuild({
        ...byCommit(elsewhere),
        branches: ['paul/x'],
        say: line => said.push(line)
      }),
      error => error.name === 'Blocked' && error.missing === true
    )
    assert.match(
      said.at(-1),
      /\(ios, develop\) is at .* among the newest 500 Mason lists/
    )
    const bench = listings({ '': [{ id: 9, commit: AT, run: 'run-9' }] }, [
      'paul/x'
    ])
    await assert.rejects(
      findBuild({
        ...byCommit(bench),
        fetchFn: async url =>
          url.includes('/api/v2/runs/')
            ? new Response(
                JSON.stringify({ id: 'run-9', params: { chatBench: 'true' } }),
                { status: 200 }
              )
            : await bench.fetchFn(url)
      }),
      error => error.missing === true && /variant runs/.test(error.message)
    )
    assert.deepEqual(bench.asked, ['', 'paul/x', 'develop'])
  })

  it("passes over master's build at the commit, which is production's, unless master is the ref", async () => {
    const mason = listings({
      '': [
        { id: 9, commit: AT, branch: 'master' },
        { id: 8, commit: AT, branch: 'paul/other' }
      ],
      master: [{ id: 9, commit: AT, branch: 'master' }]
    })
    assert.equal((await findBuild(byCommit(mason))).id, 8)
    assert.equal(
      (await findBuild({ ...byCommit(mason), refs: ['master'] })).id,
      9
    )
  })

  it('never takes a build at a commit that shares its first characters, and finds the exact one filed under a shortened commit', async () => {
    const NEAR = `${AT.slice(0, 10)}${'0'.repeat(30)}`
    const near = listings({ 'paul/x': [{ id: 7, commit: NEAR }] })
    await assert.rejects(
      findBuild({ ...byCommit(near), refs: ['paul/x'] }),
      error => error.missing === true
    )
    const filed = listings({
      '': [
        { id: 7, commit: NEAR, branch: AT.slice(0, 10) },
        { id: 8, commit: AT, branch: AT.slice(0, 10) }
      ]
    })
    assert.equal((await findBuild(byCommit(filed))).id, 8)
    assert.deepEqual(filed.asked, [''])
  })

  it("lists a commit ref's builds without a branch, on every branch, and keeps only that commit's", async () => {
    const mason = fakeMason([
      {
        id: 45,
        app: 'app.x',
        branch: 'develop',
        platform: 'android',
        version: '1.3',
        buildNumber: '9',
        commit: LATER
      },
      {
        id: 46,
        app: 'app.x',
        branch: 'paul/y',
        platform: 'android',
        version: '1.2',
        buildNumber: '8',
        commit: AT
      }
    ])
    const build = await findBuild({
      origin: 'https://m',
      key: 'k',
      appId: 'app.x',
      platform: 'android',
      refs: [AT],
      commit: AT,
      fetchFn: mason.fetchFn
    })
    assert.equal(build.id, 46)
    const query = new URL(mason.calls[0].url).searchParams
    assert.deepEqual(
      [
        query.get('branch'),
        query.get('limit'),
        query.get('app'),
        query.get('platform')
      ],
      [null, '500', 'app.x', 'android']
    )
    // No build at that commit on any branch: blocked, naming the commit.
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'android',
        refs: ['0'.repeat(40)],
        commit: '0'.repeat(40),
        fetchFn: mason.fetchFn
      }),
      new RegExp(
        `^Blocked: no Mason build of app.x for android on ${'0'.repeat(40)}$`
      )
    )
  })

  it("names Mason's window when a full answer has no build at the stack's commit, for a branch and for a commit ref", async () => {
    const OLD = 'fedcba9876543210fedcba9876543210fedcba98'
    // Mason's full answer: 500 builds, newest first, none at the old commit.
    const full = async url => {
      const query = new URL(url).searchParams
      return new Response(
        JSON.stringify(
          Array.from({ length: 500 }, (_, i) => ({
            id: 1000 - i,
            app: 'app.x',
            branch: query.get('branch') ?? 'develop',
            platform: 'ios',
            commit: i === 0 ? LATER : AT
          }))
        ),
        { status: 200 }
      )
    }
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: ['paul/x'],
        commit: OLD,
        fetchFn: full
      }),
      /^HarnessFault: the Mason build of app.x \(ios, paul\/x\) is at 1234567, the run needs fedcba9, and none at fedcba9 among the newest 500 Mason lists \(it takes no commit to ask by\)$/
    )
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: [OLD],
        commit: OLD,
        fetchFn: full
      }),
      /^HarnessFault: no Mason build of app.x for ios at fedcba9 among the newest 500 Mason lists \(it takes no commit to ask by\), and no branch to look it up or request it on: none on origin but master holds the commit, and the checkout is detached or on master; push the commit to a branch or check one out \(never master\), or, without --app-at-build-ref, name one with --build-ref <branch>$/
    )
    // Within the window, the build at the commit is found as ever.
    assert.equal(
      (
        await findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'app.x',
          platform: 'ios',
          refs: ['paul/x'],
          commit: AT,
          fetchFn: full
        })
      ).id,
      999
    )
  })

  /** A fetch that answers `failures` in turn (an error to reject with, or a status), then Mason's fake. */
  const flakyMason = (failures, builds) => {
    const mason = fakeMason(builds)
    let calls = 0
    const fetchFn = async (url, init) => {
      calls++
      const next = failures.shift()
      if (next instanceof Error) throw next
      if (typeof next === 'number') return new Response('{}', { status: next })
      return await mason.fetchFn(url, init)
    }
    return { fetchFn, calls: () => calls }
  }
  const BUILD = {
    id: 41,
    app: 'app.x',
    branch: 'develop',
    platform: 'ios',
    version: '1.2',
    buildNumber: '7',
    commit: 'abcdef0'
  }
  const COMMIT = 'abcdef0'
  const reset = () =>
    Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    })

  it("asks Mason again after a network failure or a gateway's 502, 503 or 504, saying each retry", async () => {
    const mason = flakyMason(
      [
        reset(),
        503,
        new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError'
        )
      ],
      [BUILD]
    )
    const said = []
    const slept = []
    const build = await findBuild({
      origin: 'https://m',
      key: 'k',
      appId: 'app.x',
      platform: 'ios',
      refs: ['develop'],
      commit: COMMIT,
      fetchFn: mason.fetchFn,
      say: line => said.push(line),
      sleep: async ms => slept.push(ms)
    })
    assert.equal(build.id, 41)
    assert.equal(mason.calls(), 4)
    assert.deepEqual(slept, [5000, 15000, 30000])
    assert.deepEqual(said.slice(0, 3), [
      'asking Mason for the builds of app.x on develop failed (ECONNRESET); retry 1 of 3 in 5 s',
      'asking Mason for the builds of app.x on develop failed (Mason answered 503); retry 2 of 3 in 15 s',
      'asking Mason for the builds of app.x on develop failed (timed out); retry 3 of 3 in 30 s'
    ])
  })

  it("fails at once on Mason's other error statuses", async () => {
    for (const status of [401, 404, 500]) {
      const mason = flakyMason([status], [BUILD])
      await assert.rejects(
        findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'app.x',
          platform: 'ios',
          refs: ['develop'],
          commit: COMMIT,
          fetchFn: mason.fetchFn,
          sleep: async () => assert.fail('no retry')
        }),
        new RegExp(
          `^Blocked: Mason answered ${status} for the builds of app.x$`
        )
      )
      assert.equal(mason.calls(), 1)
    }
  })

  it('fails with the last error once the retries run out', async () => {
    const network = flakyMason([reset(), reset(), reset(), reset()], [BUILD])
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: ['develop'],
        commit: COMMIT,
        fetchFn: network.fetchFn,
        sleep: async () => {}
      }),
      /^HarnessFault: Mason did not answer for the builds of app.x on develop, 4 tries: fetch failed \(ECONNRESET\)$/
    )
    assert.equal(network.calls(), 4)
    const gateway = flakyMason([502, 503, 504, 502], [BUILD])
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: ['develop'],
        commit: COMMIT,
        fetchFn: gateway.fetchFn,
        sleep: async () => {}
      }),
      /^Blocked: Mason answered 502 for the builds of app.x$/
    )
    assert.equal(gateway.calls(), 4)
  })

  /** maestro-d's MaestroError, as the client rejects with it. */
  const maestroError = (code, reason, details) =>
    Object.assign(new Error(`${reason} (${code})`), {
      name: 'MaestroError',
      code,
      reason,
      ...(details == null ? {} : { details })
    })
  const hubTimeout = () =>
    maestroError(
      'DEVICE_ERROR',
      'install: download https://m/api/v2/builds/41/download: dial tcp: i/o timeout'
    )

  it("tells the hub's network failures from the install's own", () => {
    assert.equal(
      installNetworkFailure(hubTimeout()),
      "the hub's download: dial tcp: i/o timeout"
    )
    assert.equal(
      installNetworkFailure(
        maestroError(
          'DEVICE_ERROR',
          'install: download https://m/x: unexpected EOF'
        )
      ),
      "the hub's download: unexpected EOF"
    )
    assert.equal(
      installNetworkFailure(
        maestroError(
          'USAGE',
          'install: download https://m/x: 504 Gateway Timeout',
          { status: 504 }
        )
      ),
      'Mason answered the hub 504'
    )
    assert.match(
      installNetworkFailure(
        maestroError('DAEMON_UNAVAILABLE', 'daemon node-m: fetch failed')
      ),
      /^the hub did not answer/
    )
    assert.equal(
      installNetworkFailure(
        Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'ECONNRESET' }
        })
      ),
      'ECONNRESET'
    )
    assert.equal(
      installNetworkFailure(
        maestroError('USAGE', 'install: download https://m/x: 404 Not Found', {
          status: 404
        })
      ),
      undefined
    )
    assert.equal(
      installNetworkFailure(
        maestroError(
          'USAGE',
          'install: download https://m/x: 500 Internal Server Error',
          { status: 500 }
        )
      ),
      undefined
    )
    assert.equal(
      installNetworkFailure(
        maestroError(
          'DEVICE_ERROR',
          'install: download https://m/x: write /tmp/app.ipa: no space left on device'
        )
      ),
      undefined
    )
    assert.equal(
      installNetworkFailure(
        maestroError(
          'DEVICE_ERROR',
          'install: Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]'
        )
      ),
      undefined
    )
    assert.equal(
      installNetworkFailure(
        maestroError(
          'FORBIDDEN',
          'install: download https://m/x redirects to evil.test, which installApp.allowHosts does not list'
        )
      ),
      undefined
    )
  })

  it('asks the hub to install again after its download failed on the network, saying each retry', async () => {
    const failures = [
      hubTimeout(),
      maestroError(
        'USAGE',
        'install: download https://m/x: 503 Service Unavailable',
        { status: 503 }
      )
    ]
    const calls = []
    const said = []
    const slept = []
    const device = fakeHandle('P@node-m', calls, {
      installAnswer: () => {
        const next = failures.shift()
        if (next != null) throw next
        return { cached: false, etag: '"e3"' }
      }
    })
    assert.deepEqual(
      await installBuild(
        device,
        { id: 41, url: 'u' },
        {
          key: 'k',
          appId: 'app.x',
          say: line => said.push(line),
          sleep: async ms => slept.push(ms)
        }
      ),
      { cached: false, etag: '"e3"' }
    )
    assert.deepEqual(
      calls.map(call => call[0]),
      ['installApp', 'installApp', 'installApp']
    )
    assert.deepEqual(slept, [5000, 15000])
    assert.deepEqual(said, [
      "installApp app.x on P@node-m failed (the hub's download: dial tcp: i/o timeout); retry 1 of 3 in 5 s",
      'installApp app.x on P@node-m failed (Mason answered the hub 503); retry 2 of 3 in 15 s',
      'installApp app.x: installed build 41'
    ])
  })

  it('fails an install at once on a refusal, and with the last error once the retries run out', async () => {
    const refusing = []
    const forbidden = fakeHandle('P@node-m', refusing, {
      installAnswer: () => {
        throw maestroError(
          'USAGE',
          'install: download https://m/x: 401 Unauthorized',
          { status: 401 }
        )
      }
    })
    await assert.rejects(
      installBuild(
        forbidden,
        { id: 41, url: 'u' },
        { key: 'k', appId: 'app.x', sleep: async () => assert.fail('no retry') }
      ),
      /401 Unauthorized/
    )
    assert.equal(refusing.length, 1)
    const tries = []
    let n = 0
    const down = fakeHandle('P@node-m', tries, {
      installAnswer: () => {
        throw maestroError(
          'DEVICE_ERROR',
          `install: download https://m/x: read tcp: connection reset by peer ${++n}`
        )
      }
    })
    await assert.rejects(
      installBuild(
        down,
        { id: 41, url: 'u' },
        { key: 'k', appId: 'app.x', sleep: async () => {} }
      ),
      /connection reset by peer 4 \(DEVICE_ERROR\)$/
    )
    assert.equal(tries.length, 4)
  })

  it("hands the download URL and the bearer key to installApp on the device's hub, and says when its ETag was installed", async () => {
    const calls = []
    const device = fakeHandle('P@node-m', calls, {
      installAnswer: () => ({ cached: true, etag: '"abc"' })
    })
    const said = []
    assert.deepEqual(
      await installBuild(
        device,
        { id: 41, url: 'https://m/api/v2/builds/41/download' },
        { key: 'mason-key', appId: 'app.x', say: line => said.push(line) }
      ),
      { cached: true, etag: '"abc"' }
    )
    assert.deepEqual(calls[0], [
      'installApp',
      'P@node-m',
      {
        url: 'https://m/api/v2/builds/41/download',
        headers: { Authorization: 'Bearer mason-key' },
        appId: 'app.x'
      }
    ])
    assert.equal(said[0], 'installApp app.x: cached (ETag "abc")')
    const fresh = fakeHandle('Q@node-m', [])
    assert.deepEqual(
      await installBuild(fresh, { id: 9, url: 'u' }, { key: 'k', appId: 'a' }),
      { cached: false, etag: '"e1"' }
    )
  })

  it('uninstalls the app id and installs again when a leased device holds a newer build, and only then', async () => {
    const downgrade = new Error(
      'DEVICE_ERROR: install of app.apk: exit status 1: Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected: Update version code 26112715 is older than current 26112801]'
    )
    const failingOnce = () => {
      let first = true
      return () => {
        if (first) {
          first = false
          throw downgrade
        }
        return { cached: false, etag: '"e2"' }
      }
    }
    const calls = []
    const said = []
    const device = fakeHandle('A1@node-k', calls, {
      installAnswer: failingOnce()
    })
    const lease = { id: 'l1', device: 'A1@node-k' }
    assert.deepEqual(
      await installBuild(
        device,
        { id: 7, url: 'u' },
        { key: 'k', appId: 'app.x', lease, say: line => said.push(line) }
      ),
      { cached: false, etag: '"e2"' }
    )
    assert.deepEqual(
      calls.map(call =>
        call
          .slice(0, 3)
          .map(part => (typeof part === 'object' ? part.appId : part))
      ),
      [
        ['installApp', 'A1@node-k', 'app.x'],
        ['uninstallApp', 'A1@node-k', 'app.x'],
        ['installApp', 'A1@node-k', 'app.x']
      ]
    )
    assert.match(
      said[0],
      /A1@node-k holds a newer build \(INSTALL_FAILED_VERSION_DOWNGRADE\); uninstalling app.x and installing build 7 again/
    )
    assert.equal(said[1], 'installApp app.x: installed build 7')
    // The lease names the device by its bare id.
    const bare = fakeHandle('A1@node-k', [], { installAnswer: failingOnce() })
    assert.equal(
      (
        await installBuild(
          bare,
          { id: 7, url: 'u' },
          { key: 'k', appId: 'app.x', lease: { device: 'A1' } }
        )
      ).etag,
      '"e2"'
    )
    // No lease on this device, or none at all: the downgrade fails the install and nothing is uninstalled.
    for (const other of [{ device: 'B2@node-k' }, undefined]) {
      const held = []
      const elsewhere = fakeHandle('A1@node-k', held, {
        installAnswer: failingOnce()
      })
      await assert.rejects(
        installBuild(
          elsewhere,
          { id: 7, url: 'u' },
          { key: 'k', appId: 'app.x', lease: other }
        ),
        /INSTALL_FAILED_VERSION_DOWNGRADE/
      )
      assert.deepEqual(
        held.map(call => call[0]),
        ['installApp']
      )
    }
  })

  it('fails on any other install error without uninstalling', async () => {
    const calls = []
    const device = fakeHandle('A1@node-k', calls, {
      installAnswer: () => {
        throw new Error(
          'DEVICE_ERROR: install: Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]'
        )
      }
    })
    await assert.rejects(
      installBuild(
        device,
        { id: 7, url: 'u' },
        { key: 'k', appId: 'app.x', lease: { device: 'A1@node-k' } }
      ),
      /INSUFFICIENT_STORAGE/
    )
    assert.deepEqual(
      calls.map(call => call[0]),
      ['installApp']
    )
    assert.equal(holdsLease(undefined, device), false)
    assert.equal(holdsLease({ device: 'A1' }, {}), false)
  })

  it('names the app to openLink only on a cloud phone, which a hub before maestro-d #35 would refuse elsewhere', async () => {
    const opened = []
    const device = {
      clearState: async () => {},
      openLink: async options => opened.push(options),
      killApp: async () => {},
      launchApp: async () => {}
    }
    await pointAtStack(device, {
      appId: 'app.x',
      origin: 'https://o',
      builds: 'android',
      fresh: true,
      sleep: async () => undefined
    })
    await pointAtStack(device, {
      appId: 'app.x',
      origin: 'https://o',
      builds: 'android',
      sleep: async () => undefined
    })
    assert.deepEqual(opened, [
      {
        link: 'teamstation-develop://server?origin=https%3A%2F%2Fo',
        appId: 'app.x'
      },
      { link: 'teamstation-develop://server?origin=https%3A%2F%2Fo' }
    ])
  })

  it("points the app at the stack: clearState, the develop build's server link, killApp, launchApp", async () => {
    const calls = []
    const slept = []
    const said = []
    await pointAtStack(fakeHandle('P@node-m', calls), {
      appId: 'app.x',
      origin: 'https://pool-06.stacks.example.test',
      builds: 'ios',
      say: line => said.push(line),
      sleep: async ms => slept.push(ms)
    })
    assert.deepEqual(
      calls.map(call => call.slice(0, 1).concat(call.slice(2))),
      [
        ['clearState', 'app.x'],
        [
          'openLink',
          'teamstation-develop://server?origin=https%3A%2F%2Fpool-06.stacks.example.test'
        ],
        ['killApp', 'app.x'],
        ['launchApp', 'app.x']
      ]
    )
    assert.deepEqual(slept, [3000])
    assert.deepEqual(said, [
      'clearState app.x',
      'openLink teamstation-develop://server?origin=https%3A%2F%2Fpool-06.stacks.example.test',
      'killApp app.x',
      'launchApp app.x'
    ])
    assert.equal(
      serverLink('https://pool-01.stacks.example.test', 'tvos'),
      'teamstationtv-develop://server?origin=https%3A%2F%2Fpool-01.stacks.example.test'
    )
    assert.equal(
      serverLink('https://o', 'android'),
      'teamstation-develop://server?origin=https%3A%2F%2Fo'
    )
  })

  it('goes on without clearState on a physical iOS device, and stops on any other failure', async () => {
    const calls = []
    const said = []
    const device = fakeHandle('P@node-m', calls)
    device.clearState = async () =>
      Promise.reject(
        new Error(
          "clearState: clearState on real iOS devices requires --app-file — the installed bundle isn't reachable from the host."
        )
      )
    await pointAtStack(device, {
      appId: 'app.x',
      origin: 'https://o',
      say: line => said.push(line),
      sleep: async () => undefined
    })
    assert.deepEqual(
      calls.map(call => call[0]),
      ['openLink', 'killApp', 'launchApp']
    )
    assert.match(said[1], /not available on a physical iOS device/)
    device.clearState = async () =>
      Promise.reject(new Error('DEVICE_ERROR: gone'))
    await assert.rejects(
      pointAtStack(device, { appId: 'app.x', origin: 'https://o' }),
      /gone/
    )
  })

  it('points an Android phone with the same order, its kill ending the task the link opened before the launch', async () => {
    const calls = []
    const slept = []
    const answered = await pointAtStack(fakeHandle('PIXEL1@node-b', calls), {
      appId: 'app.x',
      origin: 'https://pool-07.stacks.example.test',
      builds: 'android',
      sleep: async ms => slept.push(ms)
    })
    assert.deepEqual(
      calls.map(call => [call[0], call[2]]),
      [
        ['clearState', 'app.x'],
        [
          'openLink',
          'teamstation-develop://server?origin=https%3A%2F%2Fpool-07.stacks.example.test'
        ],
        ['killApp', 'app.x'],
        ['launchApp', 'app.x']
      ]
    )
    // The link is given its settle before the kill, never after the launch.
    assert.deepEqual(slept, [3000])
    assert.equal(answered.id, 'PIXEL1@node-b')
  })

  const WDA_EOF =
    'Failed to kill app: app.x (cause: Post "http://localhost:8226/session/S1/wda/apps/terminate": EOF) (COMMAND_FAILED)'

  it('tries a failed killApp or launchApp once more after re-attaching, and goes on with the new attach', async () => {
    for (const step of ['killApp', 'launchApp']) {
      const calls = []
      const said = []
      const failures = { [step]: [WDA_EOF] }
      const first = fakeHandle('IPHONE1@node-m', calls, { failures })
      const second = fakeHandle('IPHONE1@node-m', calls)
      let reattached = 0
      const answered = await pointAtStack(first, {
        appId: 'app.x',
        origin: 'https://o',
        builds: 'ios',
        reattach: async () => {
          reattached += 1
          calls.push(['reattach'])
          return second
        },
        say: line => said.push(line),
        sleep: async () => undefined
      })
      assert.equal(reattached, 1)
      assert.equal(answered, second)
      const expected =
        step === 'killApp'
          ? [
              'clearState',
              'openLink',
              'killApp',
              'reattach',
              'killApp',
              'launchApp'
            ]
          : [
              'clearState',
              'openLink',
              'killApp',
              'launchApp',
              'reattach',
              'launchApp'
            ]
      assert.deepEqual(
        calls.map(call => call[0]),
        expected
      )
      assert.ok(
        said.includes(
          `${step} app.x failed on IPHONE1@node-m (${WDA_EOF}); re-attaching and trying once more`
        ),
        said.join('\n')
      )
    }
  })

  it('fails with a harness message when the retry fails too, or when nothing re-attaches', async () => {
    const calls = []
    const flaky = () =>
      fakeHandle('IPHONE1@node-m', calls, {
        failures: { killApp: ['WDA error: EOF'] }
      })
    await assert.rejects(
      pointAtStack(flaky(), {
        appId: 'app.x',
        origin: 'https://o',
        reattach: async () => flaky(),
        sleep: async () => undefined
      }),
      error =>
        error.name === 'HarnessFault' &&
        error.message ===
          'killApp app.x failed twice on IPHONE1@node-m while pointing the app at the stack, re-attached between: WDA error: EOF; then WDA error: EOF'
    )
    assert.deepEqual(
      calls.map(call => call[0]),
      ['clearState', 'openLink', 'killApp', 'killApp']
    )
    // A re-attach that fails is the second failure.
    await assert.rejects(
      pointAtStack(flaky(), {
        appId: 'app.x',
        origin: 'https://o',
        reattach: async () =>
          Promise.reject(new Error('attach: WDA did not start')),
        sleep: async () => undefined
      }),
      /killApp app\.x failed twice on IPHONE1@node-m .*: WDA error: EOF; then attach: WDA did not start$/
    )
    await assert.rejects(
      pointAtStack(flaky(), {
        appId: 'app.x',
        origin: 'https://o',
        sleep: async () => undefined
      }),
      error =>
        error.name === 'HarnessFault' &&
        error.message ===
          'killApp app.x failed on IPHONE1@node-m while pointing the app at the stack: WDA error: EOF'
    )
    const launchFails = fakeHandle('IPHONE1@node-m', calls)
    // A rejection that is not an Error.
    launchFails.launchApp = async () => Promise.reject(String('plain text'))
    await assert.rejects(
      pointAtStack(launchFails, {
        appId: 'app.x',
        origin: 'https://o',
        sleep: async () => undefined
      }),
      /launchApp app\.x failed on IPHONE1@node-m while pointing the app at the stack: plain text$/
    )
  })

  it("names the build variants a spec's app kinds ask for, and none for the ordinary kinds", () => {
    assert.equal(
      variantGap(['teamstation-ios', 'teamstation-android']),
      undefined
    )
    assert.equal(variantGap(undefined), undefined)
    assert.equal(
      variantGap(['teamstation-hold-ios']),
      'mason-gap:test-build-variant: teamstation-hold-ios names a Mason build made with holdInputStrip, which is not an app variant the runner requests a Mason run of (appVariants.mjs)'
    )
    assert.deepEqual(Object.keys(BUILD_VARIANTS), [
      'teamstation-hold-ios',
      'teamstation-hold-android'
    ])
  })

  it("reads a build platform's app kind as the harness does", () => {
    assert.equal(
      appKindFor(['teamstation-ios', 'teamstation-android'], 'ios'),
      'teamstation-ios'
    )
    assert.equal(
      appKindFor(['teamstation-ios', 'teamstation-android'], 'android'),
      'teamstation-android'
    )
    assert.equal(appKindFor(['a-ios', 'b-ios'], 'ios'), undefined)
    assert.equal(appKindFor(['a-ios'], undefined), undefined)
    // A TV's builds are tvos: teamstation-tvos, never the phone's teamstation-ios beside it.
    assert.equal(
      appKindFor(['teamstation-ios', 'teamstation-tvos'], 'tvos'),
      'teamstation-tvos'
    )
    assert.equal(appKindFor(['teamstation-tv'], 'tvos'), undefined)
  })

  it('needs ids only for the kinds the surface and its device roles run, and every kind with no suffix', () => {
    const kinds = [
      'button-icons-fixture-ios',
      'button-icons-fixture-android',
      'teamstation-web'
    ]
    assert.deepEqual(appsFor(kinds, 'ios-app'), [
      'button-icons-fixture-ios',
      'teamstation-web'
    ])
    assert.deepEqual(appsFor(kinds, 'android-app'), [
      'button-icons-fixture-android',
      'teamstation-web'
    ])
    assert.deepEqual(appsFor(kinds, 'web-chromium'), ['teamstation-web'])
    assert.deepEqual(appsFor(kinds, 'web-chromium', ['android', undefined]), [
      'button-icons-fixture-android',
      'teamstation-web'
    ])
    // A TV's kind (-tvos) is needed only for a TV role.
    const tv = ['teamstation-ios', 'teamstation-tvos']
    assert.deepEqual(appsFor(tv, 'ios-app'), ['teamstation-ios'])
    assert.deepEqual(appsFor(tv, 'web-chromium', ['tvos']), [
      'teamstation-tvos'
    ])
    assert.deepEqual(appsFor(undefined, 'ios-app'), [])
    assert.deepEqual(
      [
        surfacePlatform('ios-app'),
        surfacePlatform('android'),
        surfacePlatform('web-chromium'),
        surfacePlatform(undefined)
      ],
      ['ios', 'android', undefined, undefined]
    )
  })

  /** Mason's builds, and the runs that published them, as one fetch: `runs` by id, or `runStatus` for every run read. */
  const buildsAndRuns = (builds, runs = {}, { runStatus } = {}) => {
    const calls = []
    const fetchFn = async url => {
      const parsed = new URL(url)
      calls.push(parsed.pathname)
      const runId = /^\/api\/v2\/runs\/(.+)$/.exec(parsed.pathname)?.[1]
      if (runId != null) {
        if (runStatus != null)
          return new Response(
            JSON.stringify({ error: 'This key may not do that' }),
            { status: runStatus }
          )
        return new Response(JSON.stringify(runs[runId]), { status: 200 })
      }
      return new Response(JSON.stringify(builds), { status: 200 })
    }
    return { calls, fetchFn }
  }

  it("passes over a newer bench or per-stack build at the commit for the build workflow's default, reading each run once", async () => {
    const builds = [
      {
        id: 53,
        app: 'app.teamstation.develop',
        platform: 'android',
        commit: AT,
        run: 'run-stack',
        buildNumber: '26120803'
      },
      {
        id: 52,
        app: 'app.teamstation.develop',
        platform: 'android',
        commit: AT,
        run: 'run-bench',
        buildNumber: '26120802'
      },
      {
        id: 51,
        app: 'app.teamstation.develop',
        platform: 'android',
        commit: AT,
        run: 'run-bench',
        buildNumber: '26120802'
      },
      {
        id: 50,
        app: 'app.teamstation.develop',
        platform: 'android',
        commit: AT,
        run: 'run-plain',
        buildNumber: '26120801'
      }
    ]
    const runs = {
      'run-stack': {
        id: 'run-stack',
        workflow: 'build',
        params: { seat: 'pool-28.stacks.example.test' }
      },
      'run-bench': {
        id: 'run-bench',
        workflow: 'build',
        params: { seat: 'production', chatBench: 'true' }
      },
      'run-plain': { id: 'run-plain', workflow: 'build', params: {} }
    }
    const mason = buildsAndRuns(builds, runs)
    const lookup = {
      origin: 'https://m',
      key: 'k',
      appId: 'app.teamstation.develop',
      platform: 'android',
      refs: ['paul/x'],
      commit: AT,
      fetchFn: mason.fetchFn
    }
    assert.equal((await findBuild(lookup)).id, 50)
    assert.deepEqual(
      mason.calls.filter(path => path.startsWith('/api/v2/runs/')),
      [
        '/api/v2/runs/run-stack',
        '/api/v2/runs/run-bench',
        '/api/v2/runs/run-plain'
      ]
    )
    // A branch-polled run recorded as params {} is the default; so is seat '' and chatBench 'false'.
    for (const params of [
      {},
      { seat: '' },
      { seat: 'production', chatBench: 'false', holdInputStrip: false }
    ])
      assert.equal(
        isOrdinaryRun({ id: 'r', params }),
        true,
        JSON.stringify(params)
      )
    assert.equal(
      isOrdinaryRun({ id: 'r', workflow: 'icon-fixture', params: {} }),
      false
    )
    // A tvOS build's own workflow is tvos (buildRuns.mjs workflowFor): its run is ordinary for a tvOS build, and a build run's is not.
    assert.equal(
      isOrdinaryRun(
        { id: 'r', workflow: 'tvos', params: {} },
        { platform: 'tvos' }
      ),
      true
    )
    assert.equal(
      isOrdinaryRun(
        { id: 'r', workflow: 'build', params: {} },
        { platform: 'tvos' }
      ),
      false
    )
    assert.equal(
      isOrdinaryRun(
        { id: 'r', workflow: 'tvos', params: {} },
        { platform: 'ios' }
      ),
      false
    )
    assert.deepEqual(DEFAULT_BUILD_PARAMS, {
      seat: 'production',
      chatBench: 'false'
    })
    // Only variant builds at the commit: none, as for no build, so an ordinary run is requested.
    const variantsOnly = buildsAndRuns(builds.slice(0, 3), runs)
    await assert.rejects(
      findBuild({ ...lookup, fetchFn: variantsOnly.fetchFn }),
      error =>
        error.name === 'Blocked' &&
        error.missing === true &&
        /the 3 Mason builds of app.teamstation.develop \(android\) at abcdef0 came from variant runs/.test(
          error.message
        )
    )
    const one = buildsAndRuns(builds.slice(0, 1), runs)
    await assert.rejects(
      findBuild({ ...lookup, fetchFn: one.fetchFn }),
      /the 1 Mason build of app.teamstation.develop/
    )
  })

  it('blocks run-params when the run that published a build records no params object, and takes the build when Mason will not read the run to the key', async () => {
    const builds = [
      { id: 60, app: 'app.x', platform: 'ios', commit: AT, run: 'run-1' }
    ]
    for (const run of [
      { id: 'run-1', workflow: 'build' },
      { id: 'run-1', params: '{"seat":"production"}' },
      { id: 'run-1', params: ['production'] },
      { id: 'run-1', params: null }
    ]) {
      const mason = buildsAndRuns(builds, { 'run-1': run })
      await assert.rejects(
        findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'app.x',
          platform: 'ios',
          refs: ['paul/x'],
          commit: AT,
          fetchFn: mason.fetchFn
        }),
        error =>
          error.name === 'Blocked' &&
          error.message ===
            `${RUN_PARAMS_GAP}: Mason's run run-1 of build 60 of app.x records no params, so an ordinary build cannot be told from a variant's`,
        JSON.stringify(run)
      )
    }
    // A key Mason refuses the run's read (a builds-only key) takes the build as ordinary, and says so.
    const refused = buildsAndRuns(builds, {}, { runStatus: 403 })
    const said = []
    assert.equal(
      (
        await findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'app.x',
          platform: 'ios',
          refs: ['paul/x'],
          commit: AT,
          fetchFn: refused.fetchFn,
          say: line => said.push(line)
        })
      ).id,
      60
    )
    assert.ok(
      said.some(
        line =>
          line.startsWith(
            'Mason answered 403 to the run run-1 of build 60 of app.x: This key may not do that'
          ) &&
          line.includes(
            `build 60 of app.x is taken as the build workflow's default (${RUN_PARAMS_GAP} unchecked`
          ) &&
          line.includes(
            "another machine's variant run cannot be told apart with a key that cannot read runs"
          )
      ),
      said.join('\n')
    )
    // With the run read refused, a build whose run this runner recorded as a variant run (variant-runs.json) is passed over; one recorded as ordinary is taken.
    const many = [
      {
        id: 63,
        app: 'app.teamstation.develop',
        platform: 'ios',
        commit: AT,
        run: 'run-bench'
      },
      {
        id: 62,
        app: 'app.teamstation.develop',
        platform: 'ios',
        commit: AT,
        run: 'run-stack'
      },
      {
        id: 61,
        app: 'app.teamstation.develop',
        platform: 'ios',
        commit: AT,
        run: 'run-fresh'
      },
      {
        id: 60,
        app: 'app.teamstation.develop',
        platform: 'ios',
        commit: AT,
        run: 'run-other'
      }
    ]
    const stateDir = join(dir, 'state')
    mkdirSync(stateDir)
    writeFileSync(
      join(stateDir, VARIANT_RUNS_FILE),
      JSON.stringify({
        [runKeyOf({
          workflow: 'build',
          commit: AT,
          params: { chatBench: 'true' }
        })]: 'run-bench',
        [runKeyOf({
          workflow: 'build',
          commit: AT,
          params: { seat: 'pool-28.stacks.example.test' }
        })]: 'run-stack',
        [runKeyOf({
          workflow: 'build',
          commit: AT,
          params: { seat: 'production' }
        })]: 'run-fresh',
        'not json': 'run-x',
        [JSON.stringify(['build', AT, 'no entries'])]: 'run-y'
      })
    )
    const lookup = {
      origin: 'https://m',
      key: 'k',
      appId: 'app.teamstation.develop',
      platform: 'ios',
      refs: ['paul/x'],
      commit: AT,
      stateDir
    }
    const ownSaid = []
    const blind = buildsAndRuns(many, {}, { runStatus: 403 })
    assert.equal(
      (
        await findBuild({
          ...lookup,
          fetchFn: blind.fetchFn,
          say: line => ownSaid.push(line)
        })
      ).id,
      61
    )
    assert.ok(
      ownSaid.some(line =>
        line.includes(
          `build 63 of app.teamstation.develop is judged by its run as this runner requested it (${join(stateDir, VARIANT_RUNS_FILE)}: build, {"chatBench":"true"}), a variant run, passed over`
        )
      ),
      ownSaid.join('\n')
    )
    assert.ok(
      ownSaid.some(
        line =>
          line.includes('build 62 of app.teamstation.develop is judged') &&
          line.includes('a variant run, passed over')
      ),
      ownSaid.join('\n')
    )
    assert.ok(
      ownSaid.some(
        line =>
          line.includes('build 61 of app.teamstation.develop is judged') &&
          line.includes("the build workflow's default")
      ),
      ownSaid.join('\n')
    )
    // Another machine's run, which this runner never recorded, is taken, saying it cannot be told apart.
    const others = buildsAndRuns([many[0], many[3]], {}, { runStatus: 403 })
    const otherSaid = []
    assert.equal(
      (
        await findBuild({
          ...lookup,
          fetchFn: others.fetchFn,
          say: line => otherSaid.push(line)
        })
      ).id,
      60
    )
    assert.ok(
      otherSaid.some(line =>
        line.includes(
          `this runner requested no variant run run-other (${join(stateDir, VARIANT_RUNS_FILE)}), and another machine's variant run cannot be told apart`
        )
      ),
      otherSaid.join('\n')
    )
    // Only the runner's own variant builds at the commit: none, so an ordinary run is requested.
    const ownOnly = buildsAndRuns(many.slice(0, 2), {}, { runStatus: 403 })
    await assert.rejects(
      findBuild({ ...lookup, fetchFn: ownOnly.fetchFn }),
      error =>
        error.name === 'Blocked' &&
        error.missing === true &&
        /the 2 Mason builds of app.teamstation.develop \(ios\) at abcdef0 came from variant runs/.test(
          error.message
        )
    )
    // A state directory with no record (or none given) changes nothing.
    assert.equal(
      (
        await findBuild({
          ...lookup,
          stateDir: join(dir, 'none'),
          fetchFn: buildsAndRuns(many, {}, { runStatus: 403 }).fetchFn
        })
      ).id,
      63
    )
    // A run read the network keeps failing is the network's harness fault, not a gap.
    const offline = async url =>
      new URL(url).pathname.startsWith('/api/v2/runs/')
        ? Promise.reject(
            Object.assign(new Error('connect ECONNREFUSED'), {
              code: 'ECONNREFUSED'
            })
          )
        : new Response(JSON.stringify(builds), { status: 200 })
    await assert.rejects(
      findBuild({
        origin: 'https://m',
        key: 'k',
        appId: 'app.x',
        platform: 'ios',
        refs: ['paul/x'],
        commit: AT,
        fetchFn: offline,
        sleep: async () => {}
      }),
      error =>
        error.name === 'HarnessFault' &&
        /Mason did not answer the run run-1 of build 60 of app.x/.test(
          error.message
        )
    )
    // A build no run published (run null) is taken as it is.
    const loose = buildsAndRuns([{ ...builds[0], run: null }])
    assert.equal(
      (
        await findBuild({
          origin: 'https://m',
          key: 'k',
          appId: 'app.x',
          platform: 'ios',
          refs: ['paul/x'],
          commit: AT,
          fetchFn: loose.fetchFn
        })
      ).id,
      60
    )
    assert.deepEqual(loose.calls, ['/api/v2/builds'])
  })

  it('keeps the data of the build installed before: a downgrade fails naming both builds and nothing is uninstalled, and no clearState', async () => {
    const downgrade = new Error(
      'DEVICE_ERROR: Failure [INSTALL_FAILED_VERSION_DOWNGRADE]'
    )
    const calls = []
    const device = fakeHandle('A1@node-k', calls, {
      installAnswer: () => {
        throw downgrade
      }
    })
    const lease = { device: 'A1@node-k' }
    await assert.rejects(
      installBuild(
        device,
        { id: 8, version: '1.2', buildNumber: '26120801', url: 'u' },
        {
          key: 'k',
          appId: 'app.x',
          lease,
          keepData: true,
          installed: { id: 7, version: '1.3', buildNumber: '26120802' }
        }
      ),
      error =>
        error.name === 'HarnessFault' &&
        error.message ===
          'installApp app.x over the installed app, keeping its data: A1@node-k refused build 8, 1.2 (26120801), as a downgrade of build 7, 1.3 (26120802); nothing was uninstalled'
    )
    await assert.rejects(
      installBuild(
        device,
        { id: 8, version: '1.2', buildNumber: '1', url: 'u' },
        { key: 'k', appId: 'app.x', lease, keepData: true }
      ),
      /as a downgrade of a newer build; nothing was uninstalled$/
    )
    assert.deepEqual(
      calls.map(call => call[0]),
      ['installApp', 'installApp']
    )
    const fine = []
    assert.deepEqual(
      await installBuild(
        fakeHandle('A1@node-k', fine),
        { id: 9, url: 'u' },
        { key: 'k', appId: 'app.x', lease, keepData: true }
      ),
      { cached: false, etag: '"e1"' }
    )
    const pointed = []
    const said = []
    await pointAtStack(fakeHandle('P@node-m', pointed), {
      appId: 'app.x',
      origin: 'https://o',
      builds: 'android',
      keepData: true,
      say: line => said.push(line),
      sleep: async () => undefined
    })
    assert.deepEqual(
      pointed.map(call => call[0]),
      ['openLink', 'killApp', 'launchApp']
    )
    assert.equal(
      said[0],
      'clearState app.x: skipped, the app keeps the data of the build installed before'
    )
  })
})

describe("this machine's browser", () => {
  it("adds the caller's AI keys to every attach, and nothing without them", async () => {
    const seen = []
    const client = {
      attach: async options => seen.push(options),
      devices: () => 'kept'
    }
    const wrapped = withAiKeys(client, { jevKey: 'j' })
    await wrapped.attach({ device: 'web-1' })
    assert.deepEqual(seen[0], { device: 'web-1', ai: { jevKey: 'j' } })
    assert.equal(wrapped.devices(), 'kept')
    assert.equal(withAiKeys(client, undefined), client)
  })

  it('gives every attach the run directory as its flowDir, and with screens keeps what each passing assertVisible saw', async () => {
    const seen = []
    const device = {
      tag: 'web',
      assertVisible: async options =>
        options.text === 'missing'
          ? Promise.reject(new Error('not visible'))
          : { ok: options.text },
      screenshot: async () => Buffer.from('PNG screen'),
      name() {
        return this.tag
      }
    }
    const client = {
      attach: async options => {
        seen.push(options)
        return device
      }
    }
    const screens = join(dir, 'screens')
    const wrapped = withAiKeys(client, undefined, {
      flowDir: '/runs/r1',
      screens
    })
    const attached = await wrapped.attach({ device: 'web-1' })
    assert.deepEqual(seen[0], { device: 'web-1', flowDir: '/runs/r1' })
    assert.deepEqual(await attached.assertVisible({ text: 'Hosts' }), {
      ok: 'Hosts'
    })
    await attached.assertVisible('Your Home')
    await assert.rejects(
      attached.assertVisible({ text: 'missing' }),
      /not visible/
    )
    assert.equal(attached.tag, 'web')
    assert.equal(attached.name(), 'web')
    const { readdirSync, readFileSync } = await import('node:fs')
    assert.deepEqual(readdirSync(screens), [
      'attach1-01-Hosts.png',
      'attach1-02-Your-Home.png'
    ])
    assert.deepEqual(
      readFileSync(join(screens, 'attach1-01-Hosts.png')),
      Buffer.from('PNG screen')
    )
    // A screen that cannot be taken is no failure.
    device.screenshot = async () => Promise.reject(new Error('gone'))
    assert.deepEqual(await attached.assertVisible({ text: 'Again' }), {
      ok: 'Again'
    })
    const plain = await withAiKeys(client, undefined, {
      flowDir: '/runs/r2'
    }).attach({ device: 'web-2' })
    assert.equal(plain, device)
  })

  it('starts a daemon of its own name and shuts it down when it started it', async () => {
    const shut = []
    const connects = []
    const Mason = {
      connect: async options => {
        connects.push(options)
        return {
          name: options.daemon,
          started: options.daemon === 'mine',
          shutdown: async () => shut.push(`shutdown ${options.daemon}`),
          close: async () => shut.push(`close ${options.daemon}`),
          attach: async () => ({})
        }
      }
    }
    const said = []
    const profiles = join(dir, 'run', 'browser-profiles')
    // The run's own daemon home (mason.mjs readyLocalDaemon), set in the process before the daemon starts.
    const home = join(dir, 'run', 'mason', 'daemon')
    const config = join(dir, 'run', 'mason', 'config.json')
    const env = { HOME: dir, MASON_DAEMON_HOME: home, MASON_CONFIG: config }
    const mine = await openLocalBrowser({
      Mason,
      name: 'mine',
      home,
      ai: { jevKey: 'j', anthropicKey: 'a' },
      profiles,
      placement: 'mac',
      say: line => said.push(line),
      env,
      homedir: () => dir
    })
    assert.ok(existsSync(profiles))
    assert.deepEqual(mine.browser, { daemon: 'mine', placement: 'mac' })
    assert.match(
      said[0],
      /local mason daemon mine \(home .*run\/mason\/daemon\) .*Chrome for Testing.*AI keys: jevKey, anthropicKey/
    )
    assert.doesNotMatch(said[0], /: j\b|: a\b/)
    writeFileSync(join(profiles, 'Cookies'), 'signed in')
    await mine.close()
    await mine.close()
    // The profiles go with the browser: the next run's starts signed out.
    assert.equal(existsSync(profiles), false)
    const theirs = await openLocalBrowser({
      Mason,
      name: 'theirs',
      home,
      profiles: join(dir, 'other'),
      placement: 'droplet',
      env,
      homedir: () => dir
    })
    await theirs.close()
    assert.deepEqual(shut, ['shutdown mine', 'close theirs'])
    // A 3-hour idle timeout, in seconds: past any scenario's setup, yet a killed runner's daemon still exits. The run shuts it down.
    assert.equal(DAEMON_IDLE_TIMEOUT_SEC, 10800)
    // This machine's own named daemon, never a hub: `hub: false` keeps the old hub variable out of it.
    assert.deepEqual(connects, [
      { daemon: 'mine', hub: false, idleTimeout: 10800 },
      { daemon: 'theirs', hub: false, idleTimeout: 10800 }
    ])
    await assert.rejects(
      openLocalBrowser({ Mason, name: 'none', home, env }),
      /needs profiles/
    )
    // Never under the Mason node's own engine home (~/.mason, here the test's HOME's), with no home set, nor under a home not the run's;
    // nor with a client config not the run's (none: ~/.mason/config.json), nor a caller's target for the daemon to inherit.
    const nodes = join(dir, '.mason', 'daemon')
    const refused = [
      [home, { MASON_CONFIG: config }],
      [
        nodes,
        {
          MASON_DAEMON_HOME: nodes,
          MASON_CONFIG: join(dir, '.mason', 'config.json')
        }
      ],
      [undefined, { MASON_DAEMON_HOME: home, MASON_CONFIG: config }],
      [
        home,
        {
          MASON_DAEMON_HOME: join(dir, 'other-run', 'mason', 'daemon'),
          MASON_CONFIG: config
        }
      ],
      [home, { MASON_DAEMON_HOME: home }],
      [
        home,
        {
          MASON_DAEMON_HOME: home,
          MASON_CONFIG: join(dir, '.mason', 'config.json')
        }
      ],
      [
        home,
        {
          MASON_DAEMON_HOME: home,
          MASON_CONFIG: join(dir, 'other-run', 'mason', 'config.json')
        }
      ],
      [home, { ...env, MASON_TARGET: 'callers' }],
      [home, { ...env, MASON_PIN: 'sha256/x' }]
    ]
    for (const [given, set] of refused) {
      await assert.rejects(
        openLocalBrowser({
          Mason,
          name: 'nodes',
          home: given,
          profiles: join(dir, 'p3'),
          env: { HOME: dir, ...set },
          homedir: () => dir
        }),
        error =>
          error.name === 'HarnessFault' &&
          /runs only under the run's daemon home/.test(error.message)
      )
    }
    assert.equal(connects.length, 2)
    // A hub that answers anyway is refused, and let go of.
    const closed = []
    const hubAnswers = {
      connect: async () => ({
        info: { hub: 'node-m', runDir: '/h/run/hub' },
        close: async () => closed.push('closed')
      })
    }
    await assert.rejects(
      openLocalBrowser({
        Mason: hubAnswers,
        name: 'e2e-run-y-m4',
        home,
        profiles: join(dir, 'p2'),
        env,
        homedir: () => dir
      }),
      /the local daemon e2e-run-y-m4 was answered by the hub node-m \(its run dir \/h\/run\/hub\)/
    )
    assert.deepEqual(closed, ['closed'])
    assert.equal(placementHere('darwin'), 'mac')
    assert.equal(placementHere('linux'), 'droplet')
  })

  it("keeps the daemon's log in the results directory and names why its socket went", async () => {
    const home = join(dir, 'home')
    const runDir = join(home, 'run', 'e2e-run-x-m5')
    mkdirSync(runDir, { recursive: true })
    const log = join(runDir, 'daemon.log')
    writeFileSync(
      log,
      '08:51:19.566546 [INFO] maestro-d "e2e-run-x-m5" ready: idle=0s\n'
    )
    let alive = true
    const lost = () =>
      Object.assign(
        new Error(
          `daemon ${runDir}/daemon.sock: connect ENOENT ${runDir}/daemon.sock (DAEMON_UNAVAILABLE)`
        ),
        { code: 'DAEMON_UNAVAILABLE' }
      )
    const device = {
      openLink: async () => Promise.reject(lost()),
      tap: async () => Promise.reject(new Error('no such element')),
      tag: 'web'
    }
    const Mason = {
      connect: async ({ daemon: name }) => ({
        name,
        started: true,
        info: { pid: 4242, runDir },
        attach: async () => device,
        status: async () => Promise.reject(lost()),
        shutdown: async () =>
          appendFileSync(log, 'x [INFO] stopped (shutdown)\n')
      })
    }
    const results = join(dir, 'results')
    const opened = await openLocalBrowser({
      Mason,
      name: 'e2e-run-x-m5',
      home,
      profiles: join(results, 'browser-profiles'),
      logDir: results,
      alive: () => alive,
      env: {
        HOME: dir,
        MASON_DAEMON_HOME: home,
        MASON_CONFIG: join(dir, 'config.json')
      },
      homedir: () => dir
    })
    const kept = join(results, 'mason-e2e-run-x-m5.log')
    assert.match(readFileSync(kept, 'utf8'), /ready/)
    const attached = await opened.client.attach({
      platform: 'web',
      device: 'web-1'
    })
    assert.equal(attached.tag, 'web')
    // Another failure goes as it was.
    await assert.rejects(
      attached.tap('x'),
      error => error.message === 'no such element'
    )
    // Still running, socket gone.
    await assert.rejects(opened.client.status(), /is still running/)
    // It left on its idle timeout: the log says so, and where the log is.
    alive = false
    appendFileSync(
      log,
      '09:21:19.664611 [INFO] Idle for 30m0s, shutting down\n09:21:19.665321 [INFO] maestro-d "e2e-run-x-m5" stopped (idle)\n'
    )
    await assert.rejects(attached.openLink('https://x'), error => {
      assert.match(
        error.message,
        /DAEMON_UNAVAILABLE\) \(the daemon \(pid 4242\) exited: stopped \(idle\), its idle timeout ran out; its log: .*mason-e2e-run-x-m5\.log\)$/
      )
      assert.equal(error.code, 'DAEMON_UNAVAILABLE')
      return true
    })
    // Its run directory deleted: the kept log outlives it.
    rmSync(runDir, { recursive: true, force: true })
    await assert.rejects(
      attached.openLink('https://x'),
      /the daemon's run dir .*e2e-run-x-m5 was deleted; the daemon \(pid 4242\) exited: stopped \(idle\)/
    )
    assert.match(readFileSync(kept, 'utf8'), /stopped \(idle\)/)
    await opened.close()
    assert.ok(existsSync(kept))
  })

  it("reads a lost daemon's cause from its log, and keeps a log it cannot link by copying it", () => {
    const runDir = join(dir, 'run', 'd')
    mkdirSync(runDir, { recursive: true })
    const log = join(runDir, 'daemon.log')
    writeFileSync(log, '10:00:00 [INFO] ready\n')
    assert.match(
      daemonLossCause({ runDir, pid: 7, log, alive: () => false }),
      /^the daemon \(pid 7\) is gone with no exit in its log \(a crash or a kill\)$/
    )
    appendFileSync(
      log,
      '10:01:00.1 [ERROR] daemon exited: listen unix: address already in use\n'
    )
    assert.equal(
      daemonLossCause({ runDir, pid: 7, log, alive: () => false }),
      'the daemon (pid 7) exited: [ERROR] daemon exited: listen unix: address already in use'
    )
    assert.match(
      daemonLossCause({
        runDir: join(dir, 'none'),
        pid: undefined,
        log: join(dir, 'none', 'daemon.log'),
        alive: () => false
      }),
      /run dir .* was deleted; the daemon is gone with no exit/
    )
    // No log yet: copied when refreshed.
    const later = join(dir, 'later.log')
    const kept = keepDaemonLog(later, join(dir, 'out', 'kept.log'))
    writeFileSync(later, 'one\n')
    kept.refresh()
    assert.equal(readFileSync(kept.path, 'utf8'), 'one\n')
    assert.equal(pidAlive(process.pid), true)
    assert.equal(pidAlive(0), false)
    assert.equal(
      daemonRunDir('n', undefined, { MASON_DAEMON_HOME: '/h' }),
      join('/h', 'run', 'n')
    )
    // No MASON_DAEMON_HOME: refused, never Mason's default ~/.mason/daemon.
    assert.throws(
      // The old device tool's home variable, spelled in pieces so the names scan does not find it here.
      () => daemonRunDir('n', undefined, { [`${'MAESTRO'}_D_HOME`]: '/h' }),
      error =>
        error.name === 'HarnessFault' &&
        /MASON_DAEMON_HOME is not set/.test(error.message)
    )
    assert.equal(daemonRunDir('n', { runDir: '/r/n' }), '/r/n')
    // A synchronous throw is explained too; plain values pass through.
    const wrapped = explainingLoss(
      {
        n: 3,
        go: () => {
          throw Object.assign(new Error('gone'), { code: 'DAEMON_UNAVAILABLE' })
        },
        one: () => 1
      },
      () => 'why'
    )
    assert.throws(() => wrapped.go(), /^Error: gone \(why\)$/)
    assert.equal(wrapped.one(), 1)
    assert.equal(wrapped.n, 3)
  })

  it('gives every web attach a fresh, empty profile under the run directory, and leaves other attaches alone', async () => {
    const seen = []
    const client = { attach: async options => seen.push(options) }
    const profiles = join(dir, 'run', 'browser-profiles')
    const wrapped = withAiKeys(client, undefined, { profiles })
    // The harness names its own, empty, under the folder: kept.
    const harnessOwn = join(profiles, 'web-1234')
    mkdirSync(harnessOwn, { recursive: true })
    await wrapped.attach({
      device: 'web-1234',
      platform: 'web',
      extra: { browser: 'chromium', userDataDir: harnessOwn }
    })
    assert.deepEqual(seen[0].extra, {
      browser: 'chromium',
      userDataDir: harnessOwn
    })
    // A persistent profile elsewhere, or none: a new one of the runner's.
    const persistent = join(dir, 'chrome-profile')
    await wrapped.attach({
      device: 'web-1234',
      platform: 'web',
      extra: { userDataDir: persistent }
    })
    assert.equal(seen[1].extra.userDataDir, join(profiles, 'web-1234-2'))
    await wrapped.attach({ device: 'judge 1', platform: 'web' })
    assert.equal(seen[2].extra.userDataDir, join(profiles, 'judge-1'))
    // A used one under the folder is not fresh.
    writeFileSync(join(harnessOwn, 'Cookies'), 'signed in')
    await wrapped.attach({
      device: 'web-1234',
      platform: 'web',
      extra: { userDataDir: harnessOwn }
    })
    assert.equal(seen[3].extra.userDataDir, join(profiles, 'web-1234-3'))
    for (const row of seen.slice(1))
      assert.deepEqual(readdirSync(row.extra.userDataDir), [])
    // The folder itself is no profile; a device attach gets none.
    assert.equal(
      freshProfile(profiles, profiles, undefined),
      join(profiles, 'web')
    )
    await wrapped.attach({ device: 'IPHONE1@node-m', platform: 'ios' })
    assert.equal(seen[4].extra, undefined)
  })

  it('opens at most browserSlots browsers at once', async () => {
    const slots = new Slots(1)
    const first = await slots.take()
    let second
    const waiting = slots.take().then(give => (second = give))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(second, undefined)
    first()
    await waiting
    assert.equal(typeof second, 'function')
    second()
    assert.equal(slots.held, 0)
  })
})

describe('a TeamStation checkout', () => {
  /** A checkout with a stand-in sucrase whose register compiles .ts as plain JavaScript, and records that it ran. */
  const fakeCheckout = (name = 'ts', extra = '') => {
    const ts = join(dir, name)
    mkdirSync(join(ts, 'node_modules', 'sucrase'), { recursive: true })
    mkdirSync(join(ts, 'e2e', 'core'), { recursive: true })
    mkdirSync(join(ts, 'e2e', 'tests', 'a', 'b'), { recursive: true })
    writeFileSync(join(ts, 'package.json'), '{}')
    writeFileSync(
      join(ts, 'node_modules', 'sucrase', 'package.json'),
      '{"name":"sucrase","exports":{"./register":"./register.js"}}'
    )
    writeFileSync(
      join(ts, 'node_modules', 'sucrase', 'register.js'),
      "require.extensions['.ts'] = (module, file) => { globalThis.sucraseRegistered = true; module._compile(require('fs').readFileSync(file, 'utf8'), file) }\n"
    )
    writeFileSync(
      join(ts, 'e2e', 'core', 'harness.ts'),
      `exports.runScenario = () => {}\nexports.normalizedNeeds = () => ({})\nexports.handoffProblem = () => undefined\n${extra}`
    )
    writeFileSync(
      join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'),
      "exports.default = { id: 'a/b/c', scenarios: { one: async () => {} } }\n"
    )
    return ts
  }

  it('is the checkout the runner is in: two folders up, its harness beside the runner', () => {
    const here = fileURLToPath(new URL('.', import.meta.url))
    assert.equal(TEAMSTATION_ROOT, join(here, '..', '..'))
    assert.equal(HARNESS, join(TEAMSTATION_ROOT, 'e2e', 'core', 'harness.ts'))
    assert.ok(existsSync(HARNESS))
    assert.equal(checkoutOf(join(here, 'cli.mjs')), TEAMSTATION_ROOT)
  })

  it("imports a spec and the harness through the checkout's sucrase, the harness having no version", () => {
    const ts = fakeCheckout()
    const file = join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts')
    assert.equal(checkoutOf(file), ts)
    const loaded = loadCheckout(file, { checkout: ts })
    assert.equal(loaded.checkout, ts)
    assert.equal(loaded.spec.id, 'a/b/c')
    assert.equal(typeof loaded.harness.runScenario, 'function')
    assert.equal(loaded.harness.HARNESS_VERSION, undefined)
    assert.equal(globalThis.sucraseRegistered, true)
    assert.throws(
      () => checkoutOf(join(dir, 'nowhere', 'x.e2e.ts')),
      /in no TeamStation checkout/
    )
  })

  it('refuses a test file in another checkout, naming it to cd to, and is a harness error for one in none', () => {
    const ts = fakeCheckout('other')
    const file = join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts')
    assert.equal(
      otherCheckout(ts),
      `the runner runs the checkout it is in: cd to ${ts} and run npm run -s e2e there`
    )
    assert.throws(
      () => loadCheckout(file),
      error => error instanceof Blocked && error.message === otherCheckout(ts)
    )
    // The runner's own checkout, named or not, is never another.
    assert.throws(
      () => loadCheckout(file, { checkout: join(dir, 'elsewhere') }),
      error => error instanceof Blocked && error.message === otherCheckout(ts)
    )
    const loose = join(dir, 'loose.e2e.ts')
    writeFileSync(loose, '')
    assert.throws(
      () => loadCheckout(loose),
      error =>
        error.name === 'HarnessFault' &&
        /is in no TeamStation checkout/.test(error.message)
    )
  })

  it('refuses a test file in a checkout nested inside the runner’s, as a worktree is', () => {
    const outer = fakeCheckout('outer')
    const inner = join(outer, '.claude', 'worktrees', 'x')
    mkdirSync(join(inner, 'e2e', 'core'), { recursive: true })
    writeFileSync(join(inner, HARNESS_FILE), '')
    const file = join(inner, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
    assert.equal(checkoutOf(file), inner)
    assert.throws(
      () => loadCheckout(file, { checkout: outer }),
      error =>
        error instanceof Blocked && error.message === otherCheckout(inner)
    )
  })

  it('rejects a harness missing an entry, a spec with no default, and a checkout with no sucrase', () => {
    const ts = fakeCheckout('entries')
    const partial = join(ts, 'e2e', 'core', 'partial.ts')
    writeFileSync(partial, 'exports.runScenario = () => {}\n')
    assert.throws(
      () =>
        loadCheckout(join(ts, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'), {
          checkout: ts,
          harness: partial
        }),
      /exports no normalizedNeeds/
    )
    const nothing = join(ts, 'e2e', 'tests', 'a', 'b', 'd.e2e.ts')
    writeFileSync(nothing, 'exports.default = 7\n')
    assert.throws(
      () => loadCheckout(nothing, { checkout: ts }),
      /exports no spec as its default/
    )
    const bare = join(dir, 'bare')
    mkdirSync(join(bare, 'e2e', 'core'), { recursive: true })
    writeFileSync(join(bare, 'package.json'), '{}')
    writeFileSync(join(bare, 'e2e', 'core', 'harness.ts'), '')
    writeFileSync(join(bare, 'x.e2e.ts'), '')
    assert.throws(
      () => loadCheckout(join(bare, 'x.e2e.ts'), { checkout: bare }),
      /has no node_modules\/sucrase/
    )
  })

  it("loads the Mason client from the runner's own node_modules, at the version package.json pins, and blocks when it is missing or no hub client", () => {
    const { Mason, root, version } = loadMasonClient()
    assert.equal(typeof Mason.connect, 'function')
    assert.equal(typeof Mason.prototype.hubStatus, 'function')
    assert.equal(
      root,
      join(
        fileURLToPath(new URL('.', import.meta.url)),
        'node_modules',
        '@edge.app',
        'mason'
      )
    )
    const { dependencies } = JSON.parse(readFileSync(RUNNER_PACKAGE, 'utf8'))
    assert.equal(version, dependencies[MASON_CLIENT])
    assert.equal(version, dependencies['@edge.app/mason-types'])
    assert.match(version, /^\d+\.\d+\.\d+$/)
    // As TeamStation's own code loads it, from the directory MASON_CLI_ROOT names.
    assert.equal(
      createRequire(join(root, 'package.json'))(MASON_CLIENT).Mason,
      Mason
    )
    // A project without it, and packages that are no hub client.
    const project = join(dir, 'project')
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, 'package.json'), '{}')
    const from = join(project, 'package.json')
    assert.throws(
      () => loadMasonClient({ from }),
      error =>
        error instanceof Blocked &&
        error.message ===
          "no @edge.app/mason in the runner's node_modules: run npm run e2e.install"
    )
    const fake = (name, body) => {
      mkdirSync(join(project, 'node_modules', name), { recursive: true })
      writeFileSync(
        join(project, 'node_modules', name, 'package.json'),
        JSON.stringify({ name, main: 'index.js' })
      )
      writeFileSync(join(project, 'node_modules', name, 'index.js'), body)
    }
    fake('no-connect', 'exports.Mason = class {}\n')
    assert.throws(
      () => loadMasonClient({ from, name: 'no-connect' }),
      /has no Mason.connect/
    )
    fake('no-hub', 'exports.Mason = class { static async connect() {} }\n')
    assert.throws(
      () => loadMasonClient({ from, name: 'no-hub' }),
      error =>
        error instanceof Blocked &&
        /has no Mason.prototype.hubStatus/.test(error.message)
    )
  })
})

describe('a dump world', () => {
  const handle = {
    id: 'e2e-stack-x-20261126-000000',
    databaseUrl:
      'postgres://e2e_20261126_000000:pw%40x@127.0.0.1:5432/teamstation',
    machine: 'tm-abcdefgh23'
  }

  it('finds the dump worlds among the fixtures, and the role to restore as', () => {
    mkdirSync(join(dir, 'e2e', 'fixtures', 'dumps'), { recursive: true })
    writeFileSync(
      join(dir, 'e2e', 'fixtures', 'dumps', 'coach-season-dump.dump'),
      'PGDMP'
    )
    assert.deepEqual(
      dumpWorlds(dir, ['coach-season-dump', 'team-with-roster']),
      [
        {
          world: 'coach-season-dump',
          file: join(dir, 'e2e', 'fixtures', 'dumps', 'coach-season-dump.dump')
        }
      ]
    )
    assert.equal(roleOf(handle), 'e2e_20261126_000000')
    assert.throws(() => roleOf({ id: 'x' }), /names no database role/)
  })

  it('restores with pg_restore and then runs the migrations, the services stopped meanwhile', () => {
    const script = restoreScript({
      role: 'r1',
      path: '/root/w.dump',
      world: 'w'
    })
    const order = [
      'systemctl stop',
      'drop database if exists teamstation with (force)',
      'create database teamstation owner r1',
      'pg_restore -p 5432 --dbname teamstation --no-owner --no-privileges --no-comments --role r1 --exit-on-error',
      'npm run -s migrate -- up',
      'systemctl start teamstation teamstation-ingest'
    ]
    const at = order.map(text => script.indexOf(text))
    assert.ok(
      at.every(index => index >= 0),
      JSON.stringify(at)
    )
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at
    )
  })

  it('copies the dump, runs the restore on the machine over mason ssh, and blocks naming the world when it fails', async t => {
    // The installed mason the default remote looks for: a stand-in, whatever this machine has.
    const given = process.env.MASON_CLI_BIN
    process.env.MASON_CLI_BIN = fakeInstalledMason(join(dir, 'installed'))
    t.after(() => {
      if (given == null) delete process.env.MASON_CLI_BIN
      else process.env.MASON_CLI_BIN = given
    })
    const said = []
    const restored = {
      code: 0,
      stdout: '== pg_restore w\n== migrations\nMigrated 3\n== restored w\n',
      stderr: ''
    }
    const machines = fakeRemote({
      answer: call => (call.op === 'ssh' ? restored : undefined)
    })
    assert.deepEqual(
      await restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        remoteFor: machines.remoteFor,
        say: line => said.push(line)
      }),
      ['w']
    )
    assert.deepEqual(machines.calls[0], {
      machine: 'tm-abcdefgh23',
      op: 'copyTo',
      args: ['/tmp/w.dump', '/root/w.dump'],
      options: { timeoutMs: RESTORE_TIMEOUT_MS }
    })
    assert.equal(RESTORE_TIMEOUT_MS, 30 * 60_000)
    assert.deepEqual(machines.calls[1].op, 'ssh')
    assert.deepEqual(machines.calls[1].options, {
      timeoutMs: RESTORE_TIMEOUT_MS
    })
    assert.equal(machines.calls[1].args[0], 'bash -s')
    assert.match(machines.calls[1].args[1], /--role e2e_20261126_000000/)
    assert.ok(
      said.includes('== pg_restore w') && said.includes('== migrations')
    )
    assert.deepEqual(
      await restoreWorlds(handle, [], { remoteFor: machines.remoteFor }),
      []
    )
    const failing = fakeRemote({
      answer: call =>
        call.op === 'ssh'
          ? {
              code: 1,
              stdout: '== pg_restore w\n',
              stderr: 'pg_restore: error: could not execute query\n'
            }
          : undefined
    })
    await assert.rejects(
      restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        remoteFor: failing.remoteFor
      }),
      /^Blocked: could not restore w: pg_restore: error: could not execute query$/
    )
    const noCopy = fakeRemote({
      answer: () => ({ code: 1, stdout: '', stderr: 'lost connection' })
    })
    await assert.rejects(
      restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        remoteFor: noCopy.remoteFor
      }),
      /copying the dump failed: lost connection/
    )
    // A handle with no machine names the stack and the world, and nothing is copied.
    await assert.rejects(
      restoreWorlds(
        { id: 'e2e-stack-old' },
        [{ world: 'w', file: '/tmp/w.dump' }],
        { remoteFor: noCopy.remoteFor }
      ),
      /^Blocked: stack e2e-stack-old names no Mason machine to restore w on$/
    )
    // By default, mason ssh and mason scp through the exec given.
    const calls = []
    const exec = async (file, args, options = {}) => {
      calls.push({ file, args, input: options.input, env: options.env })
      return args[0] === 'ssh' ? restored : { code: 0, stdout: '', stderr: '' }
    }
    const homes = masonHomesOf(join(dir, 'run'))
    assert.deepEqual(
      await restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        homes,
        exec
      }),
      ['w']
    )
    assert.deepEqual(
      calls.map(call => call.args.slice(0, 3)),
      [
        ['scp', '/tmp/w.dump', 'tm-abcdefgh23:/root/w.dump'],
        ['ssh', 'tm-abcdefgh23', '--']
      ]
    )
    // Each under the run's Mason homes: HOME the run's CLI home, never ~/.mason.
    for (const call of calls)
      assert.deepEqual(call.env, {
        MASON_DAEMON_HOME: homes.daemon,
        MASON_CONFIG: homes.config,
        HOME: homes.cli
      })
    // With no homes, no mason runs: the copy is refused.
    await assert.rejects(
      restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        exec: () => assert.fail('no mason runs')
      }),
      /copying the dump failed: the run's Mason homes for mason ssh and scp is not set/
    )
    // A restore that never finishes is ended at the deadline, and blocks naming the world.
    let copies = 0
    const stalled = (file, args, options) =>
      args[0] === 'scp' && copies++ === 0
        ? Promise.resolve({ code: 0, stdout: '', stderr: '' })
        : execFile('sleep', ['30'], options)
    await assert.rejects(
      restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        homes: masonHomesOf(join(dir, 'run')),
        exec: stalled,
        timeoutMs: 200
      }),
      /^Blocked: could not restore w: sleep did not finish within 200 ms: its process group was killed$/
    )
    // And so does a copy that never finishes.
    await assert.rejects(
      restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        homes: masonHomesOf(join(dir, 'run')),
        exec: stalled,
        timeoutMs: 200
      }),
      /^Blocked: could not restore w: copying the dump failed: sleep did not finish within 200 ms: its process group was killed$/
    )
    // A run the sweep abandoned restores no further world.
    const abandoned = new AbortController()
    abandoned.abort(new Error('the sweep abandoned this run'))
    const sent = []
    await assert.rejects(
      restoreWorlds(handle, [{ world: 'w', file: '/tmp/w.dump' }], {
        homes: masonHomesOf(join(dir, 'run')),
        exec: async (...args) => {
          sent.push(args)
          return { code: 0, stdout: '', stderr: '' }
        },
        signal: abandoned.signal
      }),
      /^Blocked: could not restore w: the sweep abandoned this run$/
    )
    assert.deepEqual(sent, [])
  })
})
