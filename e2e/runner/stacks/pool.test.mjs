import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'

import {
  BUILDER_LABEL,
  STREAMTEST_IMAGE,
  variantName
} from '../images/image.mjs'
import { masonHomesOf } from '../mason.mjs'
import { FAKE_KEY, fakeRemoteFor, startFakeMason } from '../mason/fakeMason.mjs'
import { masonMachines } from '../mason/machines.mjs'
import { execFile, relayOnlySsh } from '../mason/remote.mjs'
import { Blocked, redact } from '../secrets.mjs'
import { stackPool } from '../site.mjs'
import { fakeInstalledMason } from '../test/fakes.mjs'
import { certificateFile } from './certStore.mjs'
import { BROWSER_TAG, DAILY_TAG } from './names.mjs'
import {
  ANTHROPIC_API,
  APNS_FIELDS,
  apnsOf,
  BASELINE_MAILBOX,
  BASELINE_WORLD,
  BRING_BACK_TIMEOUT_MS,
  BROUGHT_UP,
  BUILD_ENVIRONMENT,
  BUILDER,
  builderOutside,
  builderUnitOf,
  caddyfileOf,
  CLAIM_TRIES,
  claimStackId,
  COLLECTOR,
  collectorConfigProgram,
  contextOf,
  deployScript,
  DEV_SPACE_NEEDED,
  devSpaceFrom,
  dirsOf,
  down,
  dsnOf,
  FAULT_PORT,
  fetchLog,
  filesOf,
  GOOGLE_MAPS,
  guardLedger,
  IDLE_GAP_MS,
  IDLE_MBPS,
  IDLE_MS,
  imageOutside,
  initScriptOf,
  isLive,
  isPublicAddress,
  keyedServices,
  LOG_COLLECTOR,
  main,
  mergedSections,
  nameOf,
  openRtmpBench,
  originOf,
  ORPHAN_MS,
  PACK_CERTIFICATES,
  pagesOriginOf,
  pagesSiteOf,
  parseUpArgs,
  placesOf,
  postgresSection,
  PUBLISHER_PATHS,
  PUBLISHER_PORT,
  quietSinceOf,
  readerOf,
  REAL_DICTATION,
  REAL_MODEL,
  REAL_PUSH,
  reap,
  RELAY_SSH,
  resolveRef,
  RESTART_PORT,
  RESTARTER,
  restarterUnitOf,
  RTMP_BENCH,
  SERVER,
  serverConfigOf,
  SERVICE_SECRETS,
  serviceSecrets,
  serviceSections,
  serviceSectionsStep,
  servicesIn,
  servicesProgram,
  shellQuote,
  SPACE_EXTRA_HOURS,
  spaceCorsMissing,
  spaceCorsOf,
  spaceRegionOf,
  STACK_BUILDS,
  STACK_DISK_GB,
  STACK_TTL_MINUTES,
  stackIdOf,
  stackImageReady,
  stackServices,
  stampIn,
  stopStackComingUp,
  STREAM_PUBLISHER,
  suppliedServices,
  TAG,
  testingSpaceOf,
  TRAFFIC_COMMAND,
  trafficOf,
  ufwRules,
  UNITS,
  up,
  USAGE,
  validBucket,
  validIp,
  VIEWPORT_PROBE,
  VIEWPORT_PROBE_PREPARE,
  VIEWPORT_PROBE_START,
  webEnvOf,
  writePrivate,
  XAI_DICTATION
} from './pool.mjs'

const POOL = stackPool()

const SHA = 'abcdef0123456789abcdef0123456789abcdef01'
/** A stack brought up with its publisher, as the streaming specs' stacks are (and npm run e2e-stack's). */
const PUB = { services: ['stream-publisher'] }
const BENCH = '198.51.100.7'
/** The dev Space the fixtures are in, made up: what --dev-space example-bucket/sfo3 gives. */
const DEV_SPACE = { bucket: 'example-bucket', region: 'sfo3' }
const NOW = new Date('2026-11-12T21:00:05Z')
const ID = 'e2e-stack-20261112-210005'

/** Every top-level key of the ref's serverConfigSchema.ts that a stack sets. */
const SCHEMA_KEYS = [
  'listenHost',
  'listenPort',
  'clusterWorkers',
  'databaseUrl',
  'redis',
  'workDir',
  'mediaDir',
  'space',
  'sessionSecret',
  'mediaSecret',
  'deviceEventControlSecret',
  'primaryUrlOverride',
  'corsOrigins',
  'sentry',
  'live',
  'testSettings',
  'chatHistoryRecoveryEnabled',
  'ffmpegPath',
  'ffmpegVersion',
  'appLinks',
  'dictation',
  'speech',
  'googleMaps'
]

/** A made-up xAI key a real-dictation stack is brought up with. */
const SPEECH_KEY = 'xai-speech-key-value-77'
/** A made-up Google Maps web key a google-maps stack is brought up with. */
const MAPS_KEY = 'maps-web-key-value-88'
/** A made-up Anthropic key a real-dictation stack's dictation offers Claude with. */
const ANTHROPIC_KEY = 'anthropic-dictation-key-value-99'
/** Both keys a real-dictation stack is brought up with. */
const DICTATION_KEYS = { speech: SPEECH_KEY, anthropic: ANTHROPIC_KEY }
/** A real-dictation stack's dictation: xAI's recogniser and Grok, and Anthropic's entry on the schema's default baseUrl. */
const REAL_DICTATION_SECTION = {
  apiKey: SPEECH_KEY,
  ...XAI_DICTATION,
  anthropic: { apiKey: ANTHROPIC_KEY }
}

/** The Mac's and the machines' side: git, ssh and scp, recorded; ssh and scp in remote()'s shape, `<id>` first. */
function fakeExec({
  deployCode = 0,
  faults = true,
  publisher = 'yes',
  services = ['mail-capture'],
  logsBack = 'scp'
} = {}) {
  const calls = []
  const exec = async (file, args, options = {}) => {
    calls.push({ file, args, input: options.input })
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
    if (file === 'git') return ok(`${SHA}\trefs/heads/${args[2]}\n`)
    if (file === 'ssh') {
      const [, command] = args
      if (String(command).includes('e2e-deploy.sh')) {
        return deployCode === 0
          ? ok(
              `faults: ${faults ? 'yes' : 'no'}\n${faults ? `services: ${JSON.stringify(services)}\n` : ''}== deployed`
            )
          : {
              code: deployCode,
              stdout: 'npm ERR! the build failed',
              stderr: ''
            }
      }
      if (command === 'bash -s')
        return publisher === 'fails'
          ? {
              code: 1,
              stdout: '== the fixtures',
              stderr: 'the SynthB fixture is not the one the manifest names'
            }
          : ok(`== node\npublisher: ${publisher}\n`)
      if (String(command).startsWith('stat -c %s -- ')) {
        return logsBack === 'none'
          ? {
              code: 1,
              stdout: '',
              stderr: `stat: cannot statx '${/'([^']+)'/.exec(command)[1]}': No such file or directory\n`
            }
          : ok('10\nover ssh\n')
      }
      // Caddy's certificate store, packed and read back as base64; a kept one, written from base64 on stdin.
      if (String(command).includes('base64 -w0 /root/caddy-certs.tgz'))
        return ok(packedArchive(gzipSync('certificates')))
      if (String(command).includes('base64 -d > /root/caddy-certs.tgz'))
        return ok()
      if (String(command).startsWith('journalctl -u teamstation-e2e-publisher'))
        return ok('the replay journal\n')
      if (String(command).startsWith('journalctl'))
        return ok("the units' journal\n")
      return ok()
    }
    // Back from a machine: its certificate store and its logs.
    if (file === 'scp' && /^tm-[^:]+:\//.test(String(args[0]))) {
      if (logsBack !== 'scp' && /\.log$/.test(String(args[0])))
        return {
          code: 1,
          stdout: '',
          stderr: `scp: ${String(args[0]).split(':')[1]}: No such file or directory\nscp: second line\n`
        }
      writeFileSync(args[1], 'log lines\n')
      return ok()
    }
    return ok()
  }
  return { exec, calls }
}

/** What the machine prints for keepCertificate: sha256sum's line for the archive, then its base64. */
function packedArchive(bytes, digestOf = bytes) {
  const digest = createHash('sha256').update(digestOf).digest('hex')
  return `${digest}  /root/caddy-certs.tgz\n${Buffer.from(bytes).toString('base64')}`
}

describe('an e2e stack', () => {
  let mason
  let machines
  let home
  let env

  // Every pool name a pair in sfo3, and the streamtest image there; `extra` adds to the fake's options (its addressOf).
  const useMason = (extra = {}) => {
    mason = startFakeMason({
      pairs: POOL.map((name, i) => ({
        name: `${name}.stacks.example.test`,
        ip: `203.0.113.${i + 1}`
      })),
      snapshots: [
        {
          id: 'ts-stream',
          name: `${variantName(STREAMTEST_IMAGE)}-sfo3`,
          regions: ['sfo3']
        }
      ],
      ...extra
    })
    machines = masonMachines({
      url: mason.url,
      key: mason.key,
      fetchFn: mason.fetchFn,
      sleep: async () => {},
      pollMs: 0
    })
  }

  beforeEach(() => {
    useMason()
    home = mkdtempSync(join(tmpdir(), 'e2e-stack-'))
    env = {
      HOME: home,
      TS_E2E_STACKS: join(home, 'stacks'),
      TS_E2E_LEDGERS: join(home, 'logs'),
      TS_E2E_CERTIFICATES: join(home, 'keys', 'e2e-certificates')
    }
    // The runner's state directory.
    mkdirSync(join(home, '.config', 'teamstation-e2e'), { recursive: true })
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  // The stack's health and seed routes, as its API and fault server answer them: each seed recorded.
  const seeds = []
  const stackFetch = ({
    seed = {
      status: 200,
      body: {
        accounts: {
          coach: { email: 'coach@example.test', password: 'baseline-secret' },
          parent: { email: 'p@example.test', password: 'baseline-secret' }
        }
      }
    },
    health = { status: 'ok', version: `1.1.0-e2e-x-${SHA.slice(0, 7)}` },
    healthFails = 0
  } = {}) => {
    let failures = healthFails
    return async (url, init = {}) => {
      if (String(url).endsWith('/api/v1/health')) {
        if (failures-- > 0) throw new TypeError('fetch failed')
        return new Response(JSON.stringify(health), { status: 200 })
      }
      seeds.push({ url, init, body: JSON.parse(init.body) })
      if (seed instanceof Error) throw seed
      return new Response(
        typeof seed.body === 'string' ? seed.body : JSON.stringify(seed.body),
        { status: seed.status }
      )
    }
  }
  beforeEach(() => {
    seeds.length = 0
  })
  // Mason lists every pool name free, so a test's stacks take the lowest.
  const deps = extra => ({
    machines,
    remoteFor: fakeRemoteFor(extra.exec ?? fakeExec().exec),
    env,
    now: NOW,
    pollMs: 0,
    sleep: async () => {},
    confirmTries: 2,
    hostname: 'bench',
    pid: 4242,
    alive: () => false,
    fetchFn: stackFetch(),
    ...extra
  })
  const dirs = () => dirsOf(env)
  const ledgerOf = id =>
    JSON.parse(readFileSync(filesOf(dirs(), id).ledger, 'utf8'))
  const posted = () =>
    mason.calls
      .filter(
        call => call.method === 'POST' && call.path === '/api/v2/test-machines'
      )
      .map(call => call.body)
  /** What is left alive on Mason: machines not ending, Spaces not going. */
  const left = () => [
    ...mason.live().map(machine => `machine ${machine.id}`),
    ...[...mason.state.spaces.values()]
      .filter(space => !['deleting', 'deleted'].includes(space.state))
      .map(space => `Space ${space.name}`)
  ]
  /** The address Mason answered for a machine: the one its `up` must use. */
  const addressAt = id => mason.state.machines.get(id).address
  const pair = name =>
    mason.state.pairs.find(row => row.name === `${name}.stacks.example.test`)
  // Another run on the same frozen clock takes the same id only where no ledger or handle has it and its Space name is gone:
  // each fresh run gets its own stacks and ledgers directories inside the test's home, which afterEach removes whole.
  const fresh = () => {
    const at = mkdtempSync(join(home, 'fresh-'))
    Object.assign(env, {
      TS_E2E_STACKS: join(at, 'stacks'),
      TS_E2E_LEDGERS: join(at, 'logs')
    })
    mason.state.spaces.delete(ID)
  }
  const deployOf = calls =>
    calls.find(
      call =>
        call.file === 'ssh' && String(call.args[1]).includes('e2e-deploy.sh')
    )

  /** remoteFor whose waitForSsh, ssh and copies are recorded in `order`, as `wait <id>`, `ssh <id> <command>` and `scp <from> <to>`. */
  const orderedRemoteFor = (exec, order) => id => {
    const host = fakeRemoteFor(exec)(id)
    return {
      ...host,
      waitForSsh: async () => {
        order.push(`wait ${id}`)
      },
      ssh: async (command, input) => {
        order.push(`ssh ${id} ${command}`)
        return await host.ssh(command, input)
      },
      copyTo: async (from, to) => {
        order.push(`scp ${from} ${id}:${to}`)
        return await host.copyTo(from, to)
      },
      copyBack: async (from, to) => {
        order.push(`scp ${id}:${from} ${to}`)
        return await host.copyBack(from, to)
      }
    }
  }

  it('waits for each machine to answer through the relay before its first ssh', async () => {
    const { exec } = fakeExec()
    const order = []
    await up(
      contextOf(
        deps({ exec, remoteFor: orderedRemoteFor(exec, order), say: () => {} })
      ),
      { devSpace: DEV_SPACE, ref: 'develop', ...PUB }
    )
    const { machine, publisher } = ledgerOf(ID).resources
    for (const id of [machine.id, publisher.id]) {
      const first = order.findIndex(line => line.startsWith(`ssh ${id} `))
      assert.ok(first >= 0, id)
      assert.ok(
        order.includes(`wait ${id}`) && order.indexOf(`wait ${id}`) < first,
        order.join(', ')
      )
    }
  })

  it("takes both machines' addresses from Mason's record and runs no metadata call on any machine", async () => {
    const { exec, calls } = fakeExec()
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      ...PUB
    })
    const { machine, publisher } = ledgerOf(ID).resources
    assert.equal(machine.ip, addressAt(machine.id))
    assert.notEqual(machine.ip, pair('pool-01').ip)
    assert.equal(publisher.ip, addressAt(publisher.id))
    assert.ok(
      calls.every(
        call => !JSON.stringify(call.args).includes('169.254.169.254')
      ),
      'a metadata call ran'
    )
  })

  it("blocks up when Mason answers the stack's machine ready with no address, before any relay wait or deploy, and ends what it made", async () => {
    useMason({
      addressOf: machine =>
        machine.request.addressPairName != null ? undefined : '198.51.100.60'
    })
    const { exec } = fakeExec()
    const order = []
    const said = []
    const failed = await up(
      contextOf(
        deps({
          exec,
          remoteFor: orderedRemoteFor(exec, order),
          say: line => {
            said.push(line)
            order.push(`say ${line}`)
          }
        })
      ),
      { devSpace: DEV_SPACE, ref: 'develop', ...PUB }
    ).catch(caught => caught)
    const stackId = [...mason.state.machines.values()].find(
      row => row.request.addressPairName != null
    ).id
    assert.ok(failed instanceof Blocked, String(failed))
    assert.equal(
      failed.message,
      `mason-gap:machine-address: Mason answered ${stackId} ready with no public address`
    )
    assert.ok(!order.includes(`wait ${stackId}`), order.join(', '))
    const failedAt = order.findIndex(line => line.startsWith('say up failed'))
    assert.ok(failedAt >= 0, said.join('\n'))
    const toStack = order
      .map((line, at) => ({ line, at }))
      .filter(
        ({ line }) =>
          line.startsWith(`ssh ${stackId} `) ||
          (line.startsWith('scp ') && line.includes(stackId))
      )
    for (const { line, at } of toStack) {
      assert.ok(at > failedAt, line)
      assert.ok(!line.includes('e2e-deploy.sh'), line)
      assert.ok(!line.includes('base64 -d > /root/caddy-certs.tgz'), line)
    }
    assert.deepEqual(left(), [])
    assert.equal(pair('pool-01').state, 'free')
  })

  it('blocks up when Mason answers the publisher ready with no address, before its relay wait or setup, and ends both machines', async () => {
    useMason({
      addressOf: machine =>
        machine.request.addressPairName == null ? undefined : '198.51.100.61'
    })
    const { exec } = fakeExec()
    const order = []
    const failed = await up(
      contextOf(
        deps({ exec, remoteFor: orderedRemoteFor(exec, order), say: () => {} })
      ),
      { devSpace: DEV_SPACE, ref: 'develop', ...PUB }
    ).catch(caught => caught)
    const publisherId = [...mason.state.machines.values()].find(
      row => row.request.addressPairName == null
    ).id
    assert.ok(failed instanceof Blocked, String(failed))
    assert.equal(
      failed.message,
      `mason-gap:machine-address: Mason answered ${publisherId} ready with no public address`
    )
    assert.ok(!order.includes(`wait ${publisherId}`), order.join(', '))
    assert.ok(
      !order.some(line => line === `ssh ${publisherId} bash -s`),
      'the publisher was set up'
    )
    assert.deepEqual(left(), [])
    assert.equal(pair('pool-01').state, 'free')
  })

  it("uses a pair's IP as the stack's address where Mason answers that (a VM host's pair)", async () => {
    useMason({ addressOf: (machine, held) => held?.ip ?? '198.51.100.77' })
    const { exec, calls } = fakeExec()
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      ...PUB
    })
    const { machine, publisher } = ledgerOf(ID).resources
    assert.equal(machine.ip, pair('pool-01').ip)
    assert.equal(publisher.ip, '198.51.100.77')
    const setup = calls.find(
      call =>
        call.file === 'ssh' &&
        call.args[0] === publisher.id &&
        call.args[1] === 'bash -s'
    )
    assert.ok(
      String(setup.input).includes(
        `ufw allow proto tcp from ${pair('pool-01').ip} to any port 9400\n`
      )
    )
  })

  it("asks the relay with the key and URL the pool's machines are made with", async t => {
    // The installed mason the default remote looks for: a stand-in, whatever this machine has.
    const given = process.env.MASON_CLI_BIN
    process.env.MASON_CLI_BIN = fakeInstalledMason(join(env.HOME, 'installed'))
    t.after(() => {
      if (given == null) delete process.env.MASON_CLI_BIN
      else process.env.MASON_CLI_BIN = given
    })
    const seen = []
    const exec = async (file, args, options = {}) => {
      seen.push(options.env)
      return { code: 0, stdout: '', stderr: '' }
    }
    // mason ssh runs under the run's Mason homes when the caller hands them, else this context's own, made under its runs directory: never ~/.mason.
    const homes = masonHomesOf(join(env.HOME, 'run'))
    const homesEnv = {
      MASON_DAEMON_HOME: homes.daemon,
      MASON_CONFIG: homes.config,
      HOME: homes.cli
    }
    await contextOf({
      mason: { url: 'https://mason.example.test', key: 'relay-key' },
      masonHomes: homes,
      exec
    })
      .remoteFor('tm-abcdefghij')
      .ssh('true')
    const own = contextOf({ exec, env, runsDir: join(env.HOME, 'runs') })
    await own.remoteFor('tm-abcdefghij').ssh('true')
    await own.remoteFor('tm-abcdefghi2').ssh('true')
    assert.deepEqual(seen[0], {
      MASON_URL: 'https://mason.example.test',
      MASON_API_KEY: 'relay-key',
      MASON_TARGET: '',
      MASON_PIN: '',
      ...homesEnv
    })
    const [made] = readdirSync(join(env.HOME, 'runs')).filter(name =>
      name.startsWith('stacks-')
    )
    const ownHomes = masonHomesOf(join(env.HOME, 'runs', made))
    // One set of homes for the context, made once.
    assert.deepEqual(seen.slice(1), [
      {
        MASON_DAEMON_HOME: ownHomes.daemon,
        MASON_CONFIG: ownHomes.config,
        HOME: ownHomes.cli
      },
      {
        MASON_DAEMON_HOME: ownHomes.daemon,
        MASON_CONFIG: ownHomes.config,
        HOME: ownHomes.cli
      }
    ])
    assert.equal(statSync(ownHomes.daemon).mode & 0o777, 0o700)
  })

  it('keeps the copied logs of a stack out of the synced ledger directory', () => {
    const files = filesOf(dirs(), ID)
    assert.equal(files.ledger, join(env.TS_E2E_LEDGERS, `${ID}.json`))
    assert.equal(
      files.logs,
      join(env.HOME, '.local', 'state', 'teamstation-e2e', 'stack-logs', ID)
    )
    assert.equal(
      filesOf(dirsOf({ ...env, TS_E2E_STACK_LOGS: '/x/logs' }), ID).logs,
      join('/x/logs', ID)
    )
  })

  it('comes up on a testing name by its address pair, with a publisher on public addresses, and down ends everything its ledger names', async () => {
    const { exec, calls } = fakeExec()
    const said = []
    const files = filesOf(dirs(), ID)
    assert.equal(
      await up(contextOf(deps({ exec, say: line => said.push(line) })), {
        devSpace: DEV_SPACE,
        ref: 'paul/streamingBaselineBuild',
        ...PUB
      }),
      files.handle
    )
    const [publisherBody, stackBody] = posted()
    const ledger = ledgerOf(ID)
    const stackId = ledger.resources.machine.id
    const publisherId = ledger.resources.publisher.id
    // The stack: from the streamtest image, holding the lowest free name's pair, with its labels and TTL; its ufw in its init script.
    assert.deepEqual(
      [
        stackBody.fromSnapshot,
        stackBody.addressPairName,
        stackBody.minCores,
        stackBody.minMemoryGb,
        stackBody.minDiskGb,
        stackBody.ttlMinutes,
        stackBody.labels
      ],
      [
        `${variantName(STREAMTEST_IMAGE)}-sfo3`,
        'pool-01.stacks.example.test',
        4,
        8,
        STACK_DISK_GB,
        STACK_TTL_MINUTES,
        [TAG, ID, 'name:pool-01']
      ]
    )
    assert.equal(stackBody.initScript, initScriptOf(ufwRules('stack')))
    assert.ok(stackBody.initScript.includes(relayOnlySsh()))
    assert.doesNotMatch(stackBody.initScript, /to any port (5432|1936)/)
    assert.deepEqual(
      [pair('pool-01').state, pair('pool-01').machine],
      ['assigned', stackId]
    )
    // The publisher: small, plain Ubuntu, a public address, the stack's labels and no name.
    assert.deepEqual(
      [
        publisherBody.platform,
        publisherBody.minCores,
        publisherBody.minMemoryGb,
        publisherBody.minDiskGb,
        publisherBody.publicIp,
        publisherBody.labels,
        publisherBody.addressPairName
      ],
      [
        { os: 'ubuntu', version: '24.04' },
        1,
        2,
        undefined,
        true,
        [TAG, ID, 'publisher'],
        undefined
      ]
    )
    assert.equal(publisherBody.initScript, initScriptOf(ufwRules('publisher')))
    // The Space: the stack's own, named for it, in its region.
    assert.deepEqual(
      mason.calls.find(
        call => call.method === 'POST' && call.path === '/api/v2/test-storage'
      ).body,
      {
        name: ID,
        region: 'sfo3',
        ttlHours: STACK_TTL_MINUTES / 60 + SPACE_EXTRA_HOURS,
        cors: {
          origins: ['https://pool-01.stacks.example.test'],
          methods: ['GET', 'HEAD'],
          allowedHeaders: ['Range']
        }
      }
    )
    assert.deepEqual(mason.state.spaces.get(ID).cors, {
      origins: ['https://pool-01.stacks.example.test'],
      methods: ['GET', 'HEAD'],
      allowedHeaders: ['Range'],
      maxAgeSeconds: 3000
    })
    // The publisher, set up from the stack's commit, admitting the stack's public address alone on 9400.
    const setUp = calls.find(
      call => call.file === 'ssh' && call.args[1] === 'bash -s'
    )
    assert.equal(setUp.args[0], publisherId)
    // e2e/publisher/ first, then (a commit before the move) e2e/rigs/streaming/; rtmpPublish.ts from where the replay server was.
    assert.ok(
      setUp.input.includes(
        `for dir in e2e/publisher e2e/rigs/streaming; do\n  if curl -fsSL --retry 3 https://raw.githubusercontent.com/TeamStationApp/teamstation/${SHA}/$dir/replayServer.ts -o /srv/e2e-publisher/app/replayServer.ts; then replay=$dir; break; fi\ndone\n`
      ),
      setUp.input
    )
    assert.ok(
      setUp.input.includes(
        `curl -fsSL --retry 3 https://raw.githubusercontent.com/TeamStationApp/teamstation/${SHA}/$replay/rtmpPublish.ts -o /srv/e2e-publisher/app/rtmpPublish.ts\n`
      )
    )
    assert.ok(
      setUp.input.includes(
        `ufw allow proto tcp from ${addressAt(stackId)} to any port 9400\n`
      )
    )
    // The deploy: on stdin, the ref's commit, the Space's key, Caddy proxying the publisher's public address, RTMP admitted from it.
    const deploy = deployOf(calls)
    assert.equal(deploy.args[0], stackId)
    assert.match(deploy.input, new RegExp(`fetch -q --depth 1 origin ${SHA}`))
    assert.ok(deploy.input.includes(`fake-space-secret-${ID}`))
    assert.ok(
      deploy.input.includes(
        `reverse_proxy ${addressAt(publisherId)}:${PUBLISHER_PORT}`
      )
    )
    assert.ok(
      deploy.input.includes(
        `ufw allow proto tcp from ${addressAt(publisherId)} to any port 1936\n`
      )
    )
    // No bench address: no hostssl line.
    assert.doesNotMatch(deploy.input, /hostssl/)
    assert.equal(ledger.state, 'up')
    assert.equal(ledger.version, 3)
    assert.equal(ledger.owner, undefined)
    // The name's certificate is kept for its next stack, in TS_E2E_CERTIFICATES's directory, read back over ssh.
    assert.equal(
      certificateFile(dirs().certificates, 'pool-01'),
      join(home, 'keys', 'e2e-certificates', 'pool-01.tgz')
    )
    assert.equal(
      gunzipSync(
        readFileSync(certificateFile(dirs().certificates, 'pool-01'))
      ).toString('utf8'),
      'certificates'
    )
    assert.ok(
      !calls.some(
        call =>
          call.file === 'scp' &&
          call.args.some(arg => String(arg).endsWith('caddy-certs.tgz'))
      ),
      'no certificate archive goes through a file here'
    )
    assert.equal(
      statSync(certificateFile(dirs().certificates, 'pool-01')).mode & 0o777,
      0o600
    )
    assert.equal(statSync(dirs().certificates).mode & 0o777, 0o700)

    said.length = 0
    assert.equal(
      await main(['down', ID], deps({ exec, say: line => said.push(line) })),
      0
    )
    assert.deepEqual(left(), [])
    // The name's pair is free again for the next stack.
    assert.equal(pair('pool-01').state, 'free')
    const logs = filesOf(dirs(), ID).logs
    for (const name of [
      'api.log',
      'ingest.log',
      'faults.log',
      'caddy.log',
      'journal.log',
      'publisher.log'
    ])
      assert.ok(existsSync(join(logs, name)), name)
    assert.equal(
      readFileSync(join(logs, 'publisher.log'), 'utf8'),
      'the replay journal\n'
    )
    assert.equal(ledgerOf(ID).state, 'removed')
    assert.equal(existsSync(files.handle), false)
    assert.ok(said.includes(`deleted the Space ${ID}`))
    assert.ok(said.at(-1).includes('removed and confirmed gone'))
  })

  it('writes the handle at mode 0600 with every field the suite reads, and the bench rules only with --bench-ip', async () => {
    const { exec, calls } = fakeExec()
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: SHA,
      benchIp: '203.0.113.9',
      ...PUB
    })
    const file = filesOf(dirs(), ID).handle
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const handle = JSON.parse(readFileSync(file, 'utf8'))
    const { machine, publisher } = ledgerOf(ID).resources
    assert.deepEqual(
      [
        handle.version,
        handle.id,
        handle.name,
        handle.origin,
        handle.api,
        handle.machine,
        handle.machineIp
      ],
      [
        4,
        ID,
        'pool-01',
        'https://pool-01.stacks.example.test',
        'https://pool-01.stacks.example.test/api/v1',
        machine.id,
        addressAt(machine.id)
      ]
    )
    assert.deepEqual(handle.address, {
      name: 'pool-01.stacks.example.test',
      ip: '203.0.113.1'
    })
    assert.equal(
      handle.faults.url,
      'https://pool-01.stacks.example.test/__e2e/'
    )
    assert.match(handle.faults.token, /^[0-9a-f]{64}$/)
    assert.deepEqual(handle.publisher, {
      machine: publisher.id,
      ip: addressAt(publisher.id),
      url: 'https://pool-01.stacks.example.test/__e2e/publishers',
      token: handle.faults.token
    })
    for (const gone of ['ssh', 'sshKeyFile', 'droplet', 'reservedIp', 'team'])
      assert.equal(handle[gone], undefined, gone)
    assert.equal(handle.serverLog, SERVER.serverLog)
    assert.equal(handle.hlsRoot, '/srv/e2e/media/work/videos')
    // The database as the machine sees it: a client forwards 5432 and swaps in its own port.
    assert.match(
      handle.databaseUrl,
      /^postgres:\/\/e2e_20261112_210005:[0-9a-f]{64}@127\.0\.0\.1:5432\/teamstation$/
    )
    assert.equal(handle.rtmp, 'rtmp://pool-01.stacks.example.test:1936')
    assert.deepEqual(handle.bucket, {
      name: ID,
      region: 'sfo3',
      endpoint: 'https://sfo3.digitaloceanspaces.com'
    })
    assert.equal(handle.createdAt, NOW.toISOString())
    assert.deepEqual(handle.serverConfig.live, {
      enabled: true,
      bindHost: '0.0.0.0',
      port: 1936
    })
    // The script entry brings its stack up with the publisher: its services name it once its health answered.
    assert.deepEqual(
      [handle.stamp, handle.commit, handle.pagesOrigin, handle.services],
      [
        '20261112-210005',
        SHA,
        pagesOriginOf('pool-01'),
        ['mail-capture', 'stream-publisher']
      ]
    )
    // --bench-ip alone opens RTMP to the bench, and records no rtmpBench: that is the rtmp-bench service's.
    assert.equal(handle.rtmpBench, undefined)
    // The bench given: RTMP from it in the stack's ufw; Postgres is never opened to it, nor given a hostssl line (reached through a forward).
    assert.equal(
      posted()[1].initScript,
      initScriptOf(ufwRules('stack', '203.0.113.9'))
    )
    assert.match(
      posted()[1].initScript,
      /from 203\.0\.113\.9 to any port 1936\nufw --force enable/
    )
    assert.doesNotMatch(posted()[1].initScript, /port 5432/)
    assert.doesNotMatch(deployOf(calls).input, /hostssl/)
  })

  it('takes everything down when the deploy fails, and exits non-zero', async () => {
    const { exec } = fakeExec({ deployCode: 1 })
    const said = []
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3', '--ref', 'broken'],
        deps({ exec, say: line => said.push(line) })
      ),
      1
    )
    assert.deepEqual(left(), [])
    assert.equal(ledgerOf(ID).state, 'removed')
    assert.equal(existsSync(filesOf(dirs(), ID).handle), false)
    assert.ok(
      said.some(
        line =>
          line.includes('the deploy failed') &&
          line.includes('npm ERR! the build failed')
      )
    )
    assert.ok(said.includes(`taking ${ID} down`))
  })

  it('tells its caller it failed before it takes anything down, and takes it down whatever the caller answers', async () => {
    const { exec } = fakeExec({ deployCode: 1 })
    const said = []
    let standing
    await assert.rejects(
      up(contextOf(deps({ exec, say: line => said.push(line) })), {
        devSpace: DEV_SPACE,
        ref: 'broken',
        onFailed: async () => {
          standing = left().length
          throw new Error('the phone was not released')
        }
      }),
      /the deploy failed/
    )
    assert.ok(standing > 0)
    assert.deepEqual(left(), [])
    assert.ok(
      said.indexOf('the phone was not released') <
        said.indexOf(`taking ${ID} down`)
    )
    assert.ok(said.includes('the phone was not released'))
  })

  it("hands the deploy the commit's kept build, says what it did, and removes old builds only once it kept one", async () => {
    const LINKS = {
      get: 'https://space.example.test/b?s=signed-get',
      put: 'https://space.example.test/b?s=signed-put'
    }
    /** A stack brought up while the machine prints `build` for its build: what was asked of the store, the deploy's script and the log. */
    const upWith = async ({ build, services, links, prune } = {}) => {
      fresh()
      const said = []
      const asked = []
      const { exec, calls } = fakeExec({
        services: ['mail-capture', ...(services ?? [])]
      })
      await up(
        contextOf(
          deps({
            exec: async (file, args, options) => {
              const answer = await exec(file, args, options)
              return build != null && String(args[1]).includes('e2e-deploy.sh')
                ? { ...answer, stdout: `app build: ${build}\n${answer.stdout}` }
                : answer
            },
            say: line => said.push(line),
            appBuilds: {
              links: async sha => {
                asked.push(['links', sha])
                if (links instanceof Error) throw links
                return LINKS
              },
              prune: async () => {
                asked.push(['prune'])
                if (prune instanceof Error) throw prune
              }
            }
          })
        ),
        {
          devSpace: DEV_SPACE,
          ref: 'develop',
          ...(services == null ? {} : { services })
        }
      )
      return { said, asked, script: deployOf(calls).input }
    }
    const kept = await upWith({ build: 'kept' })
    assert.deepEqual(kept.asked, [['links', SHA], ['prune']])
    assert.ok(
      kept.script.includes(LINKS.get) && kept.script.includes(LINKS.put)
    )
    assert.ok(
      kept.said.includes(
        'built abcdef0, and kept the build for the next stack of it'
      )
    )
    assert.ok(kept.said.every(line => !line.includes('signed-')))
    const reused = await upWith({ build: 'reused' })
    assert.deepEqual(reused.asked, [['links', SHA]])
    assert.ok(
      reused.said.includes('the build of abcdef0 is one an earlier stack kept')
    )
    const made = await upWith({ build: 'made' })
    assert.deepEqual(made.asked, [['links', SHA]])
    assert.ok(made.said.includes('built abcdef0; the build was not kept'))
    // A removal that fails is said, and the stack is up.
    const unpruned = await upWith({
      build: 'kept',
      prune: new Error('the Space is slow')
    })
    assert.ok(
      unpruned.said.includes(
        'old kept builds were not removed: the Space is slow'
      )
    )
    // A Space that cannot be asked, and a build with variables of its own: the stack makes its own.
    const unasked = await upWith({ links: new Error('no testing Space') })
    assert.ok(
      unasked.said.includes(
        'the kept builds cannot be asked: no testing Space; this stack makes its own'
      )
    )
    assert.doesNotMatch(unasked.script, /app build/)
    const collector = await upWith({ services: ['log-collector'] })
    assert.deepEqual(collector.asked, [])
    assert.doesNotMatch(collector.script, /app build/)
    assert.match(collector.script, /TS_SENTRY_DSN='https:/)
  })

  it('takes a stack down through a linked stacks directory, and saves its ledger removed even when its handle is refused, saying so', async () => {
    const real = join(home, 'real-stacks')
    mkdirSync(real)
    symlinkSync(real, join(home, 'linked-stacks'))
    env.TS_E2E_STACKS = join(home, 'linked-stacks')
    const { exec } = fakeExec()
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3', '--ref', SHA],
        deps({ exec, say: () => {} })
      ),
      0
    )
    assert.equal(existsSync(join(real, `${ID}.json`)), true)
    // The stacks directory the runner was given, through its link, is its own: the handle goes.
    assert.equal(await main(['down', ID], deps({ exec, say: () => {} })), 0)
    assert.equal(ledgerOf(ID).state, 'removed')
    assert.equal(existsSync(join(real, `${ID}.json`)), false)

    // A handle swapped for a link: refused and kept, said, and the ledger still saved removed, so the next down finds nothing live.
    fresh()
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3', '--ref', SHA],
        deps({ exec, say: () => {} })
      ),
      0
    )
    const handle = filesOf(dirs(), ID).handle
    renameSync(handle, join(home, 'moved-handle.json'))
    symlinkSync(join(home, 'moved-handle.json'), handle)
    const said = []
    assert.equal(
      await main(['down', ID], deps({ exec, say: line => said.push(line) })),
      0
    )
    assert.equal(ledgerOf(ID).state, 'removed')
    assert.ok(
      said.some(
        line =>
          line.startsWith(`${ID}: refused to remove`) &&
          line.includes('a symbolic link, never followed') &&
          line.endsWith('; remove it by hand')
      ),
      said.join('\n')
    )
    assert.equal(
      readFileSync(join(home, 'moved-handle.json'), 'utf8').length > 0,
      true
    )
    assert.deepEqual(left(), [])
  })

  it('names its id before anything is made, and a stop takes down all it made', async () => {
    const { exec } = fakeExec()
    const stop = new AbortController()
    const named = []
    // Stopped once the stack's machine is asked for.
    const watched = {
      ...machines,
      make: async (request, options) => {
        const made = await machines.make(request, options)
        if (request.addressPairName != null) stop.abort()
        return made
      }
    }
    const error = await up(
      contextOf(deps({ exec, machines: watched, say: () => {} })),
      {
        devSpace: DEV_SPACE,
        ref: 'develop',
        signal: stop.signal,
        onLedger: id => named.push(id)
      }
    ).catch(caught => caught)
    assert.equal(error.name, 'AbortError')
    assert.deepEqual(named, [ID])
    assert.deepEqual(left(), [])
    assert.equal(ledgerOf(ID).state, 'removed')
  })

  it('takes the next name when another run claimed the first, and blocks when every free name is taken', async () => {
    const { exec } = fakeExec()
    const said = []
    // Another run's machine takes pool-01 between this run's listing and its create.
    mason.refuse(
      'POST',
      /test-machines$/,
      422,
      'Address pair pool-01.stacks.example.test is pending',
      undefined,
      body => body.addressPairName != null
    )
    const handle = JSON.parse(
      readFileSync(
        await up(contextOf(deps({ exec, say: line => said.push(line) })), {
          devSpace: DEV_SPACE,
          ref: 'develop'
        }),
        'utf8'
      )
    )
    assert.equal(handle.name, 'pool-02')
    assert.ok(
      said.includes(
        'pool-01 was claimed first by another run; trying the next name'
      )
    )
    // The retry asks for the next name's pair in that pair's own region, read from the listing it was picked from.
    const retried = mason.calls.filter(
      call =>
        call.method === 'POST' &&
        call.path === '/api/v2/test-machines' &&
        call.body.addressPairName === 'pool-02.stacks.example.test'
    )
    assert.deepEqual(
      retried.map(call => call.body.region),
      [pair('pool-02').region]
    )
    fresh()
    // A wanted name another run took first is not traded for another.
    mason.refuse(
      'POST',
      /test-machines$/,
      422,
      'Address pair pool-05.stacks.example.test is assigned',
      undefined,
      body => body.addressPairName != null
    )
    await assert.rejects(
      up(contextOf(deps({ exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop',
        name: 'pool-05'
      }),
      /pool-05 was claimed first by another run/
    )
    fresh()
    // Another run's stack holds pool-02.
    Object.assign(pair('pool-02'), { state: 'assigned', machine: 'tm-other' })
    // Every pair Mason lists held: blocks as a Mason gap, naming each holder.
    const before = mason.state.pairs.map(row => ({ ...row }))
    for (const row of mason.state.pairs)
      if (row.name !== 'pool-02.stacks.example.test')
        Object.assign(row, { state: 'assigned', machine: 'tm-elsewhere' })
    const held = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    }).catch(caught => caught)
    assert.equal(held.name, 'Blocked')
    assert.match(
      held.message,
      /^mason-gap:address-pairs: no free address pair on Mason for a stack started without a name \(pool-01 held by tm-elsewhere; pool-02 held by tm-other; /
    )
    mason.state.pairs.splice(0, mason.state.pairs.length, ...before)
    fresh()
    // A wanted name held.
    await assert.rejects(
      up(contextOf(deps({ exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop',
        name: 'pool-02'
      }),
      /^Error: pool-02 is held by tm-other$/
    )
  })

  it("blocks as a Mason gap when the names are not in its pool, or none is in the image's region, before making a stack machine", async () => {
    const { exec } = fakeExec()
    mason.state.pairs.length = 0
    const unpooled = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    }).catch(caught => caught)
    assert.deepEqual(
      [unpooled.name, unpooled.message],
      [
        'Blocked',
        "mason-gap:address-pairs: Mason's address pool holds no testing name"
      ]
    )
    // Before any image is built or machine asked for.
    assert.deepEqual(posted(), [])
    assert.equal(
      mason.calls.some(call => call.path.startsWith('/api/v2/snapshots')),
      false
    )
    fresh()
    const named = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      name: 'pool-07'
    }).catch(caught => caught)
    assert.equal(
      named.message,
      "mason-gap:address-pairs: pool-07.stacks.example.test is not in Mason's address pool"
    )
    fresh()
    mason.state.pairs.push({
      name: 'pool-07.stacks.example.test',
      ip: '203.0.113.7',
      region: 'nyc3',
      state: 'free'
    })
    // A pair in another region: the image of that place is built (its name says where), and a builder Mason put elsewhere is refused.
    mason.state.placedIn = 'sfo3'
    const elsewhere = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      name: 'pool-07'
    }).catch(caught => caught)
    assert.deepEqual(
      [elsewhere.name, elsewhere.message],
      [
        'Blocked',
        "mason-gap:machine-region: Mason made the streamtest image's builder in sfo3, and the candidate names' address pairs are in nyc3; the builder is destroyed and no image was taken"
      ]
    )
    assert.ok(
      mason.calls.some(
        call =>
          call.path ===
          `/api/v2/snapshots/${variantName(STREAMTEST_IMAGE)}-nyc3`
      )
    )
    // The builder was asked for in the pair's region.
    assert.equal(posted()[0].region, 'nyc3')
    assert.equal(
      posted().filter(body => body.addressPairName != null).length,
      0
    )
    assert.deepEqual(left(), [])
    fresh()
    // A pair of another cloud account: the image of that place is asked for by its name, and one of another account under it is refused.
    Object.assign(mason.state.pairs.at(-1), {
      region: 'sfo3',
      account: 'acct-b'
    })
    const placed = `${variantName(STREAMTEST_IMAGE)}-sfo3-acct-b`
    mason.state.snapshots.set('ts-stream-b', {
      id: 'ts-stream-b',
      name: placed,
      state: 'available',
      regions: ['sfo3'],
      provider: 'digitalocean acct-a'
    })
    const otherAccount = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      name: 'pool-07'
    }).catch(caught => caught)
    assert.equal(
      otherAccount.message,
      `mason-gap:machine-region: the streamtest image is in sfo3 of digitalocean acct-a, pool-07's address pair in sfo3 of acct-b; ${placed} is used by its name until it expires unused or is deleted on Mason, and the next up then builds it anew`
    )
    fresh()
    mason.state.snapshots.get('ts-stream-b').regions = undefined
    const regionless = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      name: 'pool-07'
    }).catch(caught => caught)
    assert.match(regionless.message, /the streamtest image is in no region/)
  })

  it('groups the candidate pairs into places, one per region and account, each with its free names', () => {
    const at = (name, row) => ({
      name: `${name}.stacks.example.test`,
      state: 'free',
      ...row
    })
    const pairs = [
      at('pool-03', { region: 'nyc3' }),
      at('pool-01', { region: 'sfo3', account: 'acct-b' }),
      at('pool-02', { region: 'sfo3', account: 'acct-b', state: 'assigned' }),
      at('pool-04', { region: 'sfo3', account: 'acct-b' })
    ]
    const said = rows => rows.map(({ place, names }) => [place, names])
    assert.deepEqual(said(placesOf(pairs)), [
      ['sfo3-acct-b', ['pool-01', 'pool-04']],
      ['nyc3', ['pool-03']]
    ])
    assert.deepEqual(said(placesOf(pairs, undefined, new Set(['pool-01']))), [
      ['sfo3-acct-b', ['pool-04']],
      ['nyc3', ['pool-03']]
    ])
    assert.deepEqual(said(placesOf(pairs, 'pool-03')), [['nyc3', ['pool-03']]])
    assert.deepEqual(said(placesOf(pairs, 'pool-02')), [['sfo3-acct-b', []]])
    assert.deepEqual(placesOf([]), [])
  })

  it("says why an image cannot make a machine at a place: another region or account, but never a host pair's account", () => {
    const place = { region: 'sfo3', account: 'acct-a', names: ['pool-01'] }
    const image = { regions: ['sfo3'], provider: 'digitalocean acct-a' }
    assert.equal(imageOutside(image, 'i', place), undefined)
    assert.equal(imageOutside({ regions: ['sfo3'] }, 'i', place), undefined)
    assert.match(
      imageOutside({ ...image, provider: 'digitalocean acct-b' }, 'i', place),
      /^the streamtest image is in sfo3 of digitalocean acct-b, pool-01's address pair in sfo3 of acct-a; i is used/
    )
    assert.match(
      imageOutside(undefined, 'i', { ...place, names: ['a', 'b'] }),
      /^the streamtest image is in no region, 2 free address pairs in sfo3; /
    )
    // A VM host's pair: its account holds the DNS record alone.
    assert.equal(
      imageOutside({ regions: ['local-vm'], provider: 'host f00d' }, 'i', {
        ...place,
        region: 'local-vm',
        host: { name: 'vm' }
      }),
      undefined
    )
  })

  it("refuses a streamtest builder Mason placed where no candidate name's pair is, and takes no image there", async () => {
    const { exec } = fakeExec()
    mason.state.snapshots.delete('ts-stream')
    Object.assign(
      mason.state.pairs.find(row => row.name === 'pool-07.stacks.example.test'),
      { region: 'nyc3' }
    )
    mason.state.placedIn = 'sfo3'
    const misplaced = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      name: 'pool-07'
    }).catch(caught => caught)
    assert.deepEqual(
      [misplaced.name, misplaced.message],
      [
        'Blocked',
        "mason-gap:machine-region: Mason made the streamtest image's builder in sfo3, and the candidate names' address pairs are in nyc3; the builder is destroyed and no image was taken"
      ]
    )
    assert.equal(
      mason.calls.some(
        call => call.path.endsWith('/snapshots') && call.method === 'POST'
      ),
      false
    )
    assert.deepEqual(mason.live(), [])
    assert.equal(builderOutside('sfo3', { region: 'sfo3' }), undefined)
    assert.equal(builderOutside('sfo3', {}), undefined)
  })

  describe('a pool spanning three regions', () => {
    const IMAGE = variantName(STREAMTEST_IMAGE)
    /** The pool's pairs, the lowest names in `east`, the most in `west`: by name `east`, `west`, `far`. */
    const span = () => {
      mason.state.pairs.splice(
        0,
        mason.state.pairs.length,
        ...[
          ['pool-01', 'east'],
          ['pool-02', 'east'],
          ['pool-03', 'west'],
          ['pool-04', 'west'],
          ['pool-05', 'west'],
          ['pool-06', 'far']
        ].map(([name, region], i) => ({
          name: `${name}.stacks.example.test`,
          ip: `203.0.113.${i + 1}`,
          account: 'acct-a',
          region,
          state: 'free'
        }))
      )
      mason.state.snapshots.clear()
    }
    const imageIn = (place, row = {}) =>
      mason.state.snapshots.set(`ts-${place}`, {
        id: `ts-${place}`,
        name: `${IMAGE}-${place}-acct-a`,
        state: 'available',
        regions: [place],
        provider: 'digitalocean acct-a',
        ...row
      })
    const hold = (...names) => {
      for (const name of names)
        Object.assign(pair(name), { state: 'assigned', machine: 'tm-other' })
    }
    const bring = async (options = {}, extra = {}) => {
      const result = await up(
        contextOf(deps({ exec: fakeExec().exec, say: () => {}, ...extra })),
        { devSpace: DEV_SPACE, ref: 'develop', ...options }
      ).catch(caught => caught)
      return result instanceof Error
        ? result
        : JSON.parse(readFileSync(result, 'utf8'))
    }
    const builders = () => posted().filter(body => body.addressPairName == null)

    beforeEach(span)

    it('asks for the image builder in one region with a free pair, and takes its name there', async () => {
      const handle = await bring()
      assert.equal(handle.name, 'pool-03', handle.message)
      // The region with the most free pairs, which the image serves longest.
      assert.deepEqual(
        builders().map(body => body.region),
        ['west']
      )
      assert.equal(
        posted().find(body => body.addressPairName != null).region,
        'west'
      )
      assert.deepEqual(
        [...mason.state.snapshots.values()].map(row => row.name),
        [`${IMAGE}-west-acct-a`]
      )
    })

    it('prefers a region whose image is there, then one whose image is being built, over building another', async () => {
      imageIn('far')
      imageIn('east', { state: 'creating' })
      assert.equal((await bring()).name, 'pool-06')
      assert.deepEqual(builders(), [])
      fresh()
      // `far` has no free pair now: the image another run is building is waited for.
      assert.equal((await bring()).name, 'pool-01')
      assert.deepEqual(builders(), [])
    })

    it('says whether a stack that devices wait for has its image somewhere, and why not', async () => {
      const lines = []
      const ready = async (extra = {}) =>
        await stackImageReady(
          contextOf(deps({ say: line => lines.push(line), ...extra }))
        )
      assert.equal(await ready(), false)
      imageIn('east', { state: 'creating' })
      assert.equal(await ready(), false)
      assert.deepEqual(lines, [
        "the stack's image is still to be made in west-acct-a",
        "the stack's image is still to be made in east-acct-a"
      ])
      imageIn('far')
      assert.equal(await ready(), true)
      // No pair is free: up blocks on that at once, before any device is leased.
      hold('pool-01', 'pool-02', 'pool-03', 'pool-04', 'pool-05', 'pool-06')
      assert.equal(await ready(), false)
      assert.match(lines[2], /no free address pair on Mason/)
      const away = {
        ...machines,
        addresses: async () => {
          throw new Error('fetch failed')
        }
      }
      assert.equal(await ready({ machines: away }), true)
      assert.match(lines[3], /fetch failed$/)
      assert.deepEqual(posted(), [])
    })

    it('passes over an image of the name that its region cannot use, and says why when no region is left', async () => {
      imageIn('west', { regions: ['east'] })
      const said = []
      const handle = await bring({}, { say: line => said.push(line) })
      assert.equal(handle.name, 'pool-01', handle.message)
      assert.deepEqual(
        builders().map(body => body.region),
        ['east']
      )
      fresh()
      imageIn('east', { provider: 'digitalocean acct-b' })
      mason.state.snapshots.forEach((row, id) => {
        if (id !== 'ts-east' && row.name.includes('-east-'))
          mason.state.snapshots.delete(id)
      })
      hold('pool-06')
      const blocked = await bring()
      assert.equal(blocked.name, 'Blocked')
      assert.equal(
        blocked.message,
        `mason-gap:machine-region: ${[
          `the streamtest image is in east of digitalocean acct-b, pool-02's address pair in east of acct-a; ${IMAGE}-east-acct-a is used by its name until it expires unused or is deleted on Mason, and the next up then builds it anew`,
          `the streamtest image is in east of digitalocean acct-a, 3 free address pairs in west; ${IMAGE}-west-acct-a is used by its name until it expires unused or is deleted on Mason, and the next up then builds it anew`,
          'far-acct-a has no free address pair'
        ].join('; ')}`
      )
    })

    it('goes on to another region when Mason puts the builder elsewhere, or offers none there', async () => {
      mason.state.placedIn = 'east'
      const handle = await bring()
      assert.equal(handle.name, 'pool-01', handle.message)
      assert.deepEqual(
        builders().map(body => body.region),
        ['west', 'east']
      )
      // The misplaced builder is gone and left no image.
      assert.deepEqual(
        [...mason.state.snapshots.values()].map(row => row.name),
        [`${IMAGE}-east-acct-a`]
      )
      fresh()
      span()
      mason.state.placedIn = undefined
      hold('pool-01', 'pool-02')
      mason.refuse(
        'POST',
        /test-machines$/,
        422,
        'No region west offers ubuntu@24.04'
      )
      assert.equal((await bring()).name, 'pool-06')
      fresh()
      // Any other refusal of the builder is the failure it was.
      span()
      mason.refuse('POST', /test-machines$/, 422, 'Size x is not available')
      assert.match((await bring()).message, /Size x is not available/)
      assert.deepEqual(
        builders().filter(body => body.region === 'east').length,
        1
      )
    })

    it("goes on to another region when Mason offers no size with the stack's disk in the first, asking each for the same disk", async () => {
      mason.refuse(
        'POST',
        /test-machines$/,
        422,
        `No size has ${STACK_DISK_GB} GB of disk for ubuntu 24.04 in local-west`,
        undefined,
        body => body.addressPairName != null && body.region === 'west'
      )
      const handle = await bring()
      assert.equal(handle.name, 'pool-01', handle.message)
      const stacks = posted().filter(body => body.addressPairName != null)
      assert.deepEqual(
        stacks.map(body => [body.region, body.minDiskGb]),
        [
          ['west', STACK_DISK_GB],
          ['east', STACK_DISK_GB]
        ]
      )
      assert.deepEqual(
        builders().map(body => body.region),
        ['west', 'east']
      )
    })

    it("blocks on Mason's disk refusal when the refused place held the stack's only name: one it was given, or the last free one", async () => {
      const noDisk = new RegExp(
        `^mason-gap:machine-region: Mason POST \\S+ answered 422: No size has ${STACK_DISK_GB} GB of disk for ubuntu 24\\.04 in local-far`
      )
      const refuseFar = () =>
        mason.refuse(
          'POST',
          /test-machines$/,
          422,
          `No size has ${STACK_DISK_GB} GB of disk for ubuntu 24.04 in local-far`,
          undefined,
          body => body.addressPairName != null && body.region === 'far'
        )
      refuseFar()
      const named = await bring({ name: 'pool-06' })
      assert.equal(named.name, 'Blocked', named.message)
      assert.match(named.message, noDisk)
      fresh()
      span()
      hold('pool-01', 'pool-02', 'pool-03', 'pool-04', 'pool-05')
      refuseFar()
      const last = await bring()
      assert.equal(last.name, 'Blocked', last.message)
      assert.match(
        last.message,
        new RegExp(
          `${noDisk.source}; east-acct-a has no free address pair; west-acct-a has no free address pair$`
        )
      )
      // One ask in far for each run, with the stack's disk, and none after the refusal.
      assert.deepEqual(
        posted()
          .filter(body => body.addressPairName != null)
          .map(body => [body.region, body.minDiskGb]),
        [
          ['far', STACK_DISK_GB],
          ['far', STACK_DISK_GB]
        ]
      )
    })

    describe('with VM hosts beside the cloud regions', () => {
      /** Two VM hosts, `vm-a` with `pool-07` and `vm-b` with `pool-08`: fewer free pairs than `west`, and the highest names. */
      const hosts = () =>
        ['vm-a', 'vm-b'].forEach((name, i) =>
          mason.state.pairs.push({
            name: `pool-0${i + 7}.stacks.example.test`,
            ip: `198.51.100.${i + 1}`,
            account: 'acct-a',
            region: `local-${name}`,
            host: { name },
            state: 'free'
          })
        )
      const ready = () => {
        imageIn('west')
        for (const name of ['vm-a', 'vm-b'])
          imageIn(`local-${name}`, { provider: `proxmox ${name}` })
      }
      const stacks = () =>
        posted()
          .filter(body => body.addressPairName != null)
          .map(body => body.region)
      const refuseAt = (region, status, error, code) =>
        mason.refuse(
          'POST',
          /test-machines$/,
          status,
          error,
          undefined,
          body => body.addressPairName != null && body.region === region,
          code
        )

      beforeEach(() => {
        hosts()
        ready()
      })

      it('makes the stack on a host, though a region has more free pairs and its image too', async () => {
        const handle = await bring()
        assert.equal(handle.name, 'pool-07', handle.message)
        assert.deepEqual(stacks(), ['local-vm-a'])
        assert.deepEqual(builders(), [])
      })

      it('builds the image on a host that has none before it takes a region that has one, and prefers the host that has it', async () => {
        mason.state.snapshots.delete('ts-local-vm-a')
        assert.equal((await bring()).name, 'pool-08')
        assert.deepEqual(builders(), [])
        fresh()
        // vm-b's one pair is held by the first stack now.
        assert.equal((await bring()).name, 'pool-07')
        assert.deepEqual(
          builders().map(body => [body.region, body.minDiskGb]),
          [['local-vm-a', 50]]
        )
      })

      it('goes on past a host that is full or away, to the next host and then a region', async () => {
        refuseAt(
          'local-vm-a',
          503,
          "No room for this test machine: vm-a's host is full",
          'pools-full'
        )
        refuseAt(
          'local-vm-b',
          502,
          'No test-machine provider answered: proxmox vm-b: the host is offline'
        )
        const handle = await bring()
        assert.equal(handle.name, 'pool-03', handle.message)
        assert.deepEqual(stacks(), ['local-vm-a', 'local-vm-b', 'west'])
      })

      it('with devices waiting, goes on from a full host to a region that has the image, before a host that has none', async () => {
        const full = () =>
          refuseAt(
            'local-vm-a',
            503,
            "No room for this test machine: vm-a's host is full",
            'pools-full'
          )
        mason.state.snapshots.delete('ts-local-vm-b')
        full()
        const handle = await bring({ imageFirst: true })
        assert.equal(handle.name, 'pool-03', handle.message)
        assert.deepEqual(stacks(), ['local-vm-a', 'west'])
        assert.deepEqual(builders(), [])
        fresh()
        full()
        assert.equal((await bring()).name, 'pool-08')
        assert.deepEqual(
          builders().map(body => body.region),
          ['local-vm-b']
        )
      })

      it('goes on past a host whose create fails after Mason took it', async () => {
        mason.endWith({
          state: 'destroyed',
          reason:
            "create-failed: Proxmox task failed: VM 108 already exists on node 'vm-a'"
        })
        const handle = await bring()
        assert.equal(handle.name, 'pool-08', handle.message)
        assert.deepEqual(stacks(), ['local-vm-a', 'local-vm-b'])
      })

      it('stops at a refusal that says nothing of the place, or may have made the machine', async () => {
        refuseAt('local-vm-a', 503, 'Service Unavailable')
        assert.match((await bring()).message, /answered 503/)
        assert.deepEqual(stacks(), ['local-vm-a'])
      })
    })

    it("goes on to another region when other runs take the first one's pairs, its publisher made once", async () => {
      imageIn('far')
      imageIn('east')
      hold('pool-02')
      const took = name =>
        mason.refuse(
          'POST',
          /test-machines$/,
          422,
          `Address pair ${name}.stacks.example.test is pending`,
          undefined,
          body => body.addressPairName === `${name}.stacks.example.test`
        )
      took('pool-01')
      const handle = await bring(PUB)
      assert.equal(handle.name, 'pool-06', handle.message)
      assert.equal(builders().length, 1)
      fresh()
      // With every region's pairs gone, the block is that no pair is free.
      hold('pool-03', 'pool-04', 'pool-05', 'pool-06')
      took('pool-01')
      assert.match(
        (await bring()).message,
        /^mason-gap:address-pairs: no free address pair on Mason/
      )
    })

    it("keeps a named stack in its own pair's region, whatever images the others have", async () => {
      imageIn('west')
      const handle = await bring({ name: 'pool-06' })
      assert.equal(handle.name, 'pool-06', handle.message)
      assert.deepEqual(
        builders().map(body => body.region),
        ['far']
      )
      fresh()
      // A held name fails before any image is built for it.
      hold('pool-02')
      const before = builders().length
      assert.match(
        (await bring({ name: 'pool-02' })).message,
        /^pool-02 is held by tm-other$/
      )
      assert.equal(builders().length, before)
      fresh()
      // A pair Mason gives no region can hold no stack.
      pair('pool-01').region = undefined
      assert.equal(
        (await bring({ name: 'pool-01' })).message,
        "mason-gap:machine-region: Mason gives pool-01's address pair no region"
      )
    })
  })

  it("takes a free pair Mason lists without --name, the lowest, from no committed list; with a lane label, asks Mason for that lane's pairs", async () => {
    const { exec } = fakeExec()
    // Mason lists only pool-05 and pool-09, pool-05 held: the runner takes pool-09, a name nothing here names.
    mason.state.pairs.splice(
      0,
      mason.state.pairs.length,
      {
        name: 'pool-05.stacks.example.test',
        ip: '203.0.113.5',
        region: 'sfo3',
        state: 'assigned',
        machine: 'tm-other'
      },
      {
        name: 'pool-09.stacks.example.test',
        ip: '203.0.113.9',
        region: 'sfo3',
        state: 'free'
      }
    )
    const any = JSON.parse(
      readFileSync(
        await up(contextOf(deps({ exec, say: () => {} })), {
          devSpace: DEV_SPACE,
          ref: 'develop'
        }),
        'utf8'
      )
    )
    assert.equal(any.name, 'pool-09')
    assert.ok(
      mason.calls
        .filter(call => call.path.startsWith('/api/v2/addresses'))
        .every(call => call.path === '/api/v2/addresses')
    )
    fresh()
    // A lane label goes to Mason as ?label=; a Mason that filters by it answers that lane's pairs alone.
    mason.state.pairs.splice(
      0,
      mason.state.pairs.length,
      {
        name: 'pool-03.stacks.example.test',
        ip: '203.0.113.3',
        region: 'sfo3',
        state: 'free',
        labels: ['lane-b']
      },
      {
        name: 'pool-11.stacks.example.test',
        ip: '203.0.113.11',
        region: 'sfo3',
        state: 'free',
        labels: ['lane-a']
      }
    )
    mason.state.filtersByLabel = true
    const said = []
    const labelled = JSON.parse(
      readFileSync(
        await up(
          contextOf(
            deps({ exec, addressLabel: 'lane-a', say: line => said.push(line) })
          ),
          { devSpace: DEV_SPACE, ref: 'develop' }
        ),
        'utf8'
      )
    )
    assert.equal(labelled.name, 'pool-11')
    assert.ok(
      mason.calls.some(call => call.path === '/api/v2/addresses?label=lane-a')
    )
    fresh()
    // A Mason that does not filter by label answers every pair: any free one is taken.
    mason.state.filtersByLabel = false
    const unfiltered = JSON.parse(
      readFileSync(
        await up(
          contextOf(deps({ exec, addressLabel: 'lane-a', say: () => {} })),
          { devSpace: DEV_SPACE, ref: 'develop' }
        ),
        'utf8'
      )
    )
    assert.equal(unfiltered.name, 'pool-03')
    fresh()
    // A lane whose pairs are all held: Blocked as a Mason gap, naming the label.
    mason.state.filtersByLabel = true
    Object.assign(mason.state.pairs[1], {
      state: 'assigned',
      machine: 'tm-lane-a'
    })
    const none = await up(
      contextOf(deps({ exec, addressLabel: 'lane-a', say: () => {} })),
      { devSpace: DEV_SPACE, ref: 'develop' }
    ).catch(caught => caught)
    assert.equal(none.name, 'Blocked')
    assert.match(
      none.message,
      /^mason-gap:address-pairs: no free address pair labelled lane-a on Mason/
    )
    // --name still takes the name given, whatever the label.
    fresh()
    mason.state.filtersByLabel = false
    const named = JSON.parse(
      readFileSync(
        await up(
          contextOf(deps({ exec, addressLabel: 'lane-a', say: () => {} })),
          { devSpace: DEV_SPACE, ref: 'develop', name: 'pool-03' }
        ),
        'utf8'
      )
    )
    assert.equal(named.name, 'pool-03')
  })

  it("makes nothing without --dev-space or Mason's DEV_SPACE, though a stray local.json names a devSpace", async () => {
    // A local.json is read by nothing: its devSpace has no effect.
    mkdirSync(join(home, '.config', 'teamstation-e2e'), { recursive: true })
    writeFileSync(
      join(home, '.config', 'teamstation-e2e', 'local.json'),
      JSON.stringify({ devSpace: { bucket: 'example-bucket', region: 'sfo3' } })
    )
    const { exec, calls } = fakeExec()
    const said = []
    const before = mason.calls.length
    const missing =
      "secret devSpace is not among Mason's teamstation-e2e secrets (DEV_SPACE)"
    assert.equal(
      await main(['up', '--ref', 'paul/streamingBaselineBuild'], {
        ...deps({ exec, say: line => said.push(line) }),
        devSpaceSecret: async () => {
          throw new Blocked(missing)
        }
      }),
      1
    )
    assert.ok(said.includes(missing), said.join('\n'))
    // up itself refuses a call that resolved none.
    await assert.rejects(
      up(contextOf(deps({ exec, say: () => {} })), { ref: 'develop' }),
      error => error.name === 'Blocked' && error.message === DEV_SPACE_NEEDED
    )
    assert.deepEqual(left(), [])
    assert.deepEqual(calls, [])
    assert.equal(mason.calls.length, before)
    assert.equal(existsSync(join(home, 'logs')), false)
  })

  it("brings a stack up in the dev Space Mason's DEV_SPACE names when --dev-space is not given", async () => {
    const { exec } = fakeExec()
    const said = []
    let asked = 0
    assert.equal(
      await main(['up', '--ref', 'develop'], {
        ...deps({ exec, say: line => said.push(line) }),
        devSpaceSecret: async () => {
          asked++
          return { devSpace: 'example-bucket/sfo3' }
        }
      }),
      0
    )
    assert.equal(asked, 1)
    assert.ok(
      said.some(line => line.startsWith('handle: ')),
      said.join('\n')
    )
    // --dev-space given: Mason is not asked.
    assert.equal(
      await main(
        ['up', '--ref', 'develop', '--dev-space', 'example-bucket/sfo3'],
        {
          ...deps({
            exec,
            say: () => {},
            now: new Date(NOW.getTime() + 60_000)
          }),
          devSpaceSecret: async () => {
            asked++
            return {}
          }
        }
      ),
      0
    )
    assert.equal(asked, 1)
  })

  it('takes the dev Space from --dev-space, else the devSpace secret, and blocks on a malformed secret without its value', () => {
    const given = { bucket: 'given', region: 'nyc3' }
    assert.equal(
      devSpaceFrom(given, { devSpace: 'example-bucket/sfo3' }),
      given
    )
    assert.deepEqual(
      devSpaceFrom(undefined, { devSpace: ' example-bucket/sfo3\n' }),
      DEV_SPACE
    )
    assert.equal(devSpaceFrom(undefined, {}), undefined)
    assert.equal(devSpaceFrom(undefined), undefined)
    assert.throws(
      () => devSpaceFrom(undefined, { devSpace: 'private-bucket-name' }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          "Mason's DEV_SPACE testing secret is not <bucket>/<region>"
    )
  })

  it('parses --dev-space, and refuses a value that is not <bucket>/<region>', () => {
    assert.deepEqual(
      parseUpArgs(['--dev-space', 'example-bucket/sfo3']).devSpace,
      DEV_SPACE
    )
    assert.equal(parseUpArgs([]).devSpace, undefined)
    for (const bad of ['example-bucket', '/sfo3', 'a/b/c'])
      assert.throws(
        () => parseUpArgs(['--dev-space', bad]),
        error =>
          error.name === 'Blocked' &&
          /--dev-space takes <bucket>\/<region>/.test(error.message)
      )
  })

  it('fails a stream-publisher stack whose ref has no replay server, and comes down when its setup fails', async () => {
    const quiet = fakeExec({ publisher: 'no' })
    const said = []
    await assert.rejects(
      up(contextOf(deps({ exec: quiet.exec, say: line => said.push(line) })), {
        devSpace: DEV_SPACE,
        ref: 'develop',
        ...PUB
      }),
      /^Error: develop has no replay server \(e2e\/publisher\/replayServer\.ts or e2e\/rigs\/streaming\/replayServer\.ts\): a stack brought up with stream-publisher would have no cameras$/
    )
    assert.deepEqual(left(), [])
    assert.equal(ledgerOf(ID).state, 'removed')
    fresh()
    const failing = fakeExec({ publisher: 'fails' })
    await assert.rejects(
      up(contextOf(deps({ exec: failing.exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop',
        ...PUB
      }),
      /the publisher's setup failed/
    )
    assert.deepEqual(left(), [])
    assert.equal(ledgerOf(ID).state, 'removed')
  })

  it('makes no publisher for a stack without stream-publisher: no machine, Caddy route, ufw rule or handle publisher, and none in its ledger', async () => {
    const { exec, calls } = fakeExec()
    const said = []
    const handle = JSON.parse(
      readFileSync(
        await up(contextOf(deps({ exec, say: line => said.push(line) })), {
          devSpace: DEV_SPACE,
          ref: 'develop'
        }),
        'utf8'
      )
    )
    // One machine only: the stack's.
    assert.equal(posted().length, 1)
    assert.ok(!posted()[0].labels.includes('publisher'))
    assert.equal(ledgerOf(ID).resources.publisher, undefined)
    assert.ok(
      !calls.some(call => call.file === 'ssh' && call.args[1] === 'bash -s'),
      'no publisher set up'
    )
    const deploy = deployOf(calls)
    assert.doesNotMatch(deploy.input, /__e2e\/publishers/)
    assert.doesNotMatch(deploy.input, /to any port 1936/)
    assert.equal(handle.publisher, undefined)
    assert.deepEqual(handle.services, ['mail-capture'])
    assert.ok(
      !said.some(line => /publisher|replay/.test(line)),
      said.join('\n')
    )
    assert.equal(await main(['down', ID], deps({ exec, say: () => {} })), 0)
    assert.deepEqual(left(), [])
  })

  it('brings a stack up with stream-publisher: the publisher machine, its ufw rule, the Caddy route and the handle publisher', async () => {
    const { exec, calls } = fakeExec()
    const handle = JSON.parse(
      readFileSync(
        await up(contextOf(deps({ exec, say: () => {} })), {
          devSpace: DEV_SPACE,
          ref: 'develop',
          ...PUB
        }),
        'utf8'
      )
    )
    const { publisher, machine } = ledgerOf(ID).resources
    assert.deepEqual(
      posted().map(body => body.labels.at(-1)),
      ['publisher', 'name:pool-01']
    )
    assert.ok(
      calls
        .find(call => call.file === 'ssh' && call.args[1] === 'bash -s')
        .input.includes(
          `ufw allow proto tcp from ${addressAt(machine.id)} to any port 9400\n`
        )
    )
    assert.ok(
      deployOf(calls).input.includes(
        `handle /__e2e/publishers* {\n\t\treverse_proxy ${addressAt(publisher.id)}:${PUBLISHER_PORT}`
      )
    )
    assert.deepEqual(handle.publisher, {
      machine: publisher.id,
      ip: addressAt(publisher.id),
      url: 'https://pool-01.stacks.example.test/__e2e/publishers',
      token: handle.faults.token
    })
    assert.deepEqual(handle.services, ['mail-capture', 'stream-publisher'])
  })

  describe('rtmp-bench', () => {
    /** The stack's fetches, with its fault server's caller route answering `caller` (each call recorded). */
    const callerFetch = (caller, asked = []) => {
      const stack = stackFetch()
      return async (url, init = {}) => {
        if (String(url).endsWith('/__e2e/caller')) {
          asked.push({
            url: String(url),
            authorization: init.headers?.authorization
          })
          return new Response(JSON.stringify({ address: caller }), {
            status: 200
          })
        }
        return await stack(url, init)
      }
    }
    const ufwLines = calls =>
      calls
        .filter(
          call =>
            call.file === 'ssh' && String(call.args[1]).startsWith('ufw allow')
        )
        .map(call => [call.args[0], call.args[1]])

    it("reads the caller's address from the stack once it is healthy, opens RTMP to it on the stack's machine, and records it", async () => {
      const { exec, calls } = fakeExec()
      const asked = []
      const said = []
      const handle = JSON.parse(
        readFileSync(
          await up(
            contextOf(
              deps({
                exec,
                fetchFn: callerFetch('64.233.160.200', asked),
                say: line => said.push(line)
              })
            ),
            { devSpace: DEV_SPACE, ref: 'develop', services: [RTMP_BENCH] }
          ),
          'utf8'
        )
      )
      assert.deepEqual(asked, [
        {
          url: 'https://pool-01.stacks.example.test/__e2e/caller',
          authorization: `Bearer ${handle.faults.token}`
        }
      ])
      const stackId = ledgerOf(ID).resources.machine.id
      assert.deepEqual(ufwLines(calls), [
        [stackId, 'ufw allow proto tcp from 64.233.160.200 to any port 1936']
      ])
      assert.deepEqual(handle.rtmpBench, { address: '64.233.160.200' })
      assert.deepEqual(handle.services, ['mail-capture', 'rtmp-bench'])
      assert.ok(said.includes('rtmp-bench: RTMP is open to 64.233.160.200'))
      // No publisher unless asked.
      assert.equal(handle.publisher, undefined)
    })

    it('takes --bench-ip as the address, asks no caller and runs no ufw of its own', async () => {
      const { exec, calls } = fakeExec()
      const asked = []
      const handle = JSON.parse(
        readFileSync(
          await up(
            contextOf(
              deps({
                exec,
                fetchFn: callerFetch('64.233.160.200', asked),
                say: () => {}
              })
            ),
            {
              devSpace: DEV_SPACE,
              ref: 'develop',
              benchIp: BENCH,
              services: [STREAM_PUBLISHER, RTMP_BENCH]
            }
          ),
          'utf8'
        )
      )
      assert.deepEqual(asked, [])
      assert.deepEqual(ufwLines(calls), [])
      assert.deepEqual(handle.rtmpBench, { address: BENCH })
      assert.deepEqual(handle.services, [
        'mail-capture',
        'stream-publisher',
        'rtmp-bench'
      ])
      // The init script admits it.
      assert.match(
        posted()[1].initScript,
        new RegExp(
          `from ${BENCH.replaceAll('.', '\\.')} to any port 1936\nufw --force enable`
        )
      )
    })

    it('blocks up, and takes the stack down, when the stack sees the caller at an address that is not public', async () => {
      for (const [n, caller] of [
        '10.1.2.3',
        '192.168.1.20',
        '127.0.0.1',
        '::1',
        '::ffff:c0a8:101',
        '203.0.113.9'
      ].entries()) {
        if (n > 0) fresh()
        const { exec, calls } = fakeExec()
        const error = await up(
          contextOf(
            deps({ exec, fetchFn: callerFetch(caller), say: () => {} })
          ),
          { devSpace: DEV_SPACE, ref: 'develop', services: [RTMP_BENCH] }
        ).catch(caught => caught)
        assert.deepEqual(
          [error.name, error.message],
          [
            'Blocked',
            `rtmp-bench: the stack saw the caller as ${caller}, not a public address`
          ]
        )
        assert.deepEqual(ufwLines(calls), [])
        assert.deepEqual(left(), [])
        assert.equal(ledgerOf(ID).state, 'removed')
      }
    })

    it('reads, refuses and opens on its own: the route, its answer and the ufw line', async () => {
      const ran = []
      const host = {
        ssh: async command => {
          ran.push(command)
          return { code: 0, stdout: '', stderr: '' }
        }
      }
      const faults = {
        url: 'https://pool-02.stacks.example.test/__e2e/',
        token: 'fault-token-value-41'
      }
      const answering = (status, body) => ({
        fetchFn: async () =>
          new Response(typeof body === 'string' ? body : JSON.stringify(body), {
            status
          })
      })
      assert.deepEqual(
        await openRtmpBench(answering(200, { address: '2606:4700::7' }), {
          host,
          faults
        }),
        { address: '2606:4700::7' }
      )
      assert.deepEqual(ran, [
        'ufw allow proto tcp from 2606:4700::7 to any port 1936'
      ])
      assert.deepEqual(
        await openRtmpBench({}, { host, faults, benchIp: BENCH }),
        { address: BENCH }
      )
      const blocked = async (ctx, options, message) => {
        const error = await openRtmpBench(ctx, {
          host,
          faults,
          ...options
        }).catch(caught => caught)
        assert.deepEqual([error.name, error.message], ['Blocked', message])
      }
      await blocked(
        answering(401, 'no'),
        {},
        'rtmp-bench: GET https://pool-02.stacks.example.test/__e2e/caller answered 401'
      )
      await blocked(
        answering(200, 'not json'),
        {},
        'rtmp-bench: the stack saw the caller as no address, not a public address'
      )
      await blocked(
        { fetchFn: async () => Promise.reject(new TypeError('fetch failed')) },
        {},
        'rtmp-bench: GET https://pool-02.stacks.example.test/__e2e/caller: fetch failed'
      )
      await blocked(
        {},
        { faults: undefined },
        "rtmp-bench: the stack has no fault server to read the caller's address from, and no --bench-ip was given"
      )
      // A faults url without its trailing slash reads the same route.
      const urls = []
      await openRtmpBench(
        {
          fetchFn: async url => {
            urls.push(url)
            return new Response('{"address":"64.233.160.3"}')
          }
        },
        {
          host,
          faults: {
            ...faults,
            url: 'https://pool-02.stacks.example.test/__e2e'
          }
        }
      )
      assert.deepEqual(urls, [
        'https://pool-02.stacks.example.test/__e2e/caller'
      ])
      const refused = {
        ssh: async () => ({
          code: 1,
          stdout: '',
          stderr: 'ERROR: problem running ufw\n'
        })
      }
      await assert.rejects(
        openRtmpBench(answering(200, { address: '64.233.160.4' }), {
          host: refused,
          faults
        }),
        /^Error: rtmp-bench: ufw allow for 64\.233\.160\.4 failed: ERROR: problem running ufw$/
      )
    })

    it('tells a public address from a private, loopback, link-local, shared or reserved one', () => {
      for (const address of [
        '8.8.8.8',
        '172.32.0.1',
        '100.128.0.1',
        '192.0.1.1',
        '198.51.101.7',
        '203.0.112.9',
        '2606:4700::1111',
        '2001:db9::1',
        '::ffff:8.8.8.8',
        '::ffff:808:808',
        '::FFFF:0808:0808',
        '0:0:0:0:0:ffff:8.8.8.8'
      ])
        assert.equal(isPublicAddress(address), true, address)
      for (const address of [
        '10.0.0.1',
        '192.168.0.10',
        '127.0.0.1',
        '172.16.0.1',
        '172.31.255.255',
        '169.254.1.1',
        '100.64.0.1',
        '0.0.0.0',
        '198.18.0.1',
        '224.0.0.1',
        '::1',
        '::',
        'fc00::1',
        'fd12::1',
        'fe80::1',
        'ff02::1',
        '::ffff:10.0.0.1',
        '',
        'pool-01.stacks.example.test',
        '1.2.3',
        undefined
      ])
        assert.equal(isPublicAddress(address), false, String(address))
      // An IPv4-mapped address in hex is judged as itself: ::ffff:c0a8:101 is 192.168.1.1.
      for (const address of [
        '::ffff:c0a8:101',
        '::ffff:a00:1',
        '::ffff:7f00:1',
        '0:0:0:0:0:ffff:c0a8:0101',
        '::ffff:c633:6407'
      ])
        assert.equal(isPublicAddress(address), false, address)
      // The documentation and protocol-assignment blocks, which no bench publishes from, and the deprecated IPv4-compatible block.
      for (const address of [
        '192.0.2.1',
        '198.51.100.7',
        '203.0.113.9',
        '192.0.0.8',
        '2001:db8::1',
        '2001:0DB8:85a3::8a2e:370:7334',
        '::8.8.8.8',
        '::808:808'
      ])
        assert.equal(isPublicAddress(address), false, address)
    })

    it('names what a stack supplies: its services line, the publisher once it answered, the bench once it is open', () => {
      assert.deepEqual(suppliedServices(['mail-capture']), ['mail-capture'])
      assert.deepEqual(
        suppliedServices(['mail-capture'], {
          publisher: true,
          rtmpBench: true
        }),
        ['mail-capture', 'stream-publisher', 'rtmp-bench']
      )
      assert.deepEqual(
        suppliedServices(['stream-publisher'], { publisher: true }),
        ['stream-publisher']
      )
      assert.deepEqual(PUBLISHER_PATHS, ['e2e/publisher', 'e2e/rigs/streaming'])
    })
  })

  it('takes the stack down when its machine cannot be made, and when the publisher cannot', async () => {
    const { exec } = fakeExec()
    // The publisher made first, then the stack's machine stuck.
    mason.endWith(null, {
      state: 'destroyed',
      reason: 'stuck: the host key never matched the pinned key'
    })
    await assert.rejects(
      up(contextOf(deps({ exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop',
        ...PUB
      }),
      /is destroyed: stuck: the host key never matched/
    )
    assert.deepEqual(left(), [])
    assert.equal(pair('pool-01').state, 'free')
    fresh()
    mason.endWith({
      state: 'init-failed',
      reason: 'The init script exited 1',
      log: 'ufw: command not found\n'
    })
    await assert.rejects(
      up(contextOf(deps({ exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop',
        ...PUB
      }),
      /is init-failed: The init script exited 1\nufw: command not found/
    )
    assert.deepEqual(left(), [])
  })

  it('takes everything down when the server answers at another commit, or not at all', async () => {
    const { exec } = fakeExec()
    await assert.rejects(
      up(
        contextOf(
          deps({
            exec,
            fetchFn: stackFetch({
              health: { status: 'ok', version: '1.0.0-e2e-x-0000000' }
            }),
            say: () => {}
          })
        ),
        { devSpace: DEV_SPACE, ref: 'develop' }
      ),
      /the server is at 1\.0\.0-e2e-x-0000000, not abcdef0/
    )
    assert.deepEqual(left(), [])
    fresh()
    await assert.rejects(
      up(
        contextOf(
          deps({
            exec,
            fetchFn: stackFetch({
              health: { status: 'degraded', version: 'x' }
            }),
            say: () => {}
          })
        ),
        { devSpace: DEV_SPACE, ref: 'develop' }
      ),
      /the health check answered degraded/
    )
    fresh()
    await assert.rejects(
      up(
        contextOf(
          deps({
            exec,
            fetchFn: stackFetch({ healthFails: 10 }),
            say: () => {}
          })
        ),
        { devSpace: DEV_SPACE, ref: 'develop' }
      ),
      /https:\/\/pool-01\.stacks\.example\.test did not answer from here: fetch failed/
    )
    fresh()
    const busy = async url =>
      String(url).endsWith('/health')
        ? new Response('', { status: 502 })
        : stackFetch()(url)
    await assert.rejects(
      up(contextOf(deps({ exec, fetchFn: busy, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop'
      }),
      /did not answer from here: answered 502/
    )
    fresh()
    // A blip on the way is ridden out.
    const handle = await up(
      contextOf(
        deps({ exec, fetchFn: stackFetch({ healthFails: 2 }), say: () => {} })
      ),
      { devSpace: DEV_SPACE, ref: 'develop' }
    )
    assert.ok(existsSync(handle))
  })

  it('copies a kept certificate to the machine over ssh, and says so when it cannot', async () => {
    mkdirSync(join(home, 'keys', 'e2e-certificates'), { recursive: true })
    writeFileSync(certificateFile(dirs().certificates, 'pool-01'), 'kept')
    const { exec } = fakeExec()
    const said = []
    const sentCalls = []
    const failing = async (file, args, options = {}) => {
      if (file === 'ssh' && String(args[1]).includes('base64 -d >')) {
        sentCalls.push({ args, input: options.input })
        return { code: 1, stdout: '', stderr: 'lost connection\n' }
      }
      return await exec(file, args, options)
    }
    await up(contextOf(deps({ exec: failing, say: line => said.push(line) })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    const where = `${join(home, 'keys', 'e2e-certificates')} (TS_E2E_CERTIFICATES)`
    assert.ok(
      said.includes(
        `pool-01: could not copy the certificate kept in ${where}: lost connection`
      ),
      said.join('\n')
    )
    // The archive went as base64 on stdin, never on a command line.
    const [sent] = sentCalls
    assert.equal(sent.input, Buffer.from('kept').toString('base64'))
    assert.doesNotMatch(sent.args.join(' '), /a2VwdA/)
    // Healthy all the same, and the certificate it ends with kept again.
    assert.ok(said.includes(`pool-01: certificate saved to ${where}`))
    assert.equal(
      gunzipSync(
        readFileSync(certificateFile(dirs().certificates, 'pool-01'))
      ).toString('utf8'),
      'certificates'
    )

    // Sent, it says where from: the name's next stack.
    await down(contextOf(deps({ exec, say: () => {} })), ID)
    said.length = 0
    await up(
      contextOf(
        deps({
          exec,
          say: line => said.push(line),
          now: new Date(NOW.getTime() + 60_000)
        })
      ),
      {
        devSpace: DEV_SPACE,
        ref: 'develop'
      }
    )
    assert.ok(
      said.includes(`pool-01: certificate from ${where}`),
      said.join('\n')
    )
  })

  it("keeps no certificate when Caddy's store was not packed, or the store refuses it, and comes up all the same", async () => {
    const { exec } = fakeExec()
    const said = []
    const unpacked = async (file, args, options) =>
      file === 'ssh' && String(args[1]).includes('base64 -w0')
        ? { code: 1, stdout: '', stderr: 'tar: nothing\n' }
        : await exec(file, args, options)
    const store = {
      where: 'the fake store',
      load: async () => {
        throw new Error('the Space is unreachable')
      },
      save: async () => {
        throw new Error('the Space refused it')
      }
    }
    await up(
      contextOf(
        deps({
          exec: unpacked,
          say: line => said.push(line),
          certificates: store
        })
      ),
      { devSpace: DEV_SPACE, ref: 'develop' }
    )
    assert.ok(
      said.includes(
        "pool-01: no kept certificate read from the fake store: the Space is unreachable; Caddy asks Let's Encrypt"
      ),
      said.join('\n')
    )
    assert.ok(
      said.includes(
        "pool-01: Caddy's certificates were not packed, so none was kept"
      )
    )
    await down(
      contextOf(deps({ exec, say: () => {}, certificates: store })),
      ID
    )
    said.length = 0
    await up(
      contextOf(
        deps({
          exec,
          say: line => said.push(line),
          now: new Date(NOW.getTime() + 60_000),
          certificates: { ...store, load: async () => undefined }
        })
      ),
      { devSpace: DEV_SPACE, ref: 'develop' }
    )
    assert.ok(
      said.includes(
        "pool-01: no certificate kept in the fake store; Caddy asks Let's Encrypt"
      )
    )
    assert.ok(
      said.includes(
        'pool-01: certificate not saved to the fake store: the Space refused it'
      )
    )
  })

  it('keeps only a certificate archive whose SHA-256 matches and that is gzip, else the kept one stays', async () => {
    const good = gzipSync('certificates')
    const kept = gzipSync('kept before')
    const cases = [
      {
        // A stray line on stdout corrupts the base64: the digest catches it.
        stdout: packedArchive(
          Buffer.concat([good, Buffer.from('stray')]),
          good
        ),
        said: 'the certificate archive read back does not match its SHA-256, so the one in the fake store stays',
        saved: undefined
      },
      {
        stdout: packedArchive(Buffer.from('not an archive')),
        said: 'the certificate archive read back is not gzip, so the one in the fake store stays',
        saved: undefined
      },
      {
        // No digest line at all is not packed.
        stdout: good.toString('base64'),
        said: "Caddy's certificates were not packed, so none was kept",
        saved: undefined
      },
      {
        // A line before the digest is tolerated: the digest line is found by its shape.
        stdout: `motd\n${packedArchive(good)}\n`,
        said: 'certificate saved to the fake store',
        saved: good
      }
    ]
    for (const [index, each] of cases.entries()) {
      const { exec } = fakeExec()
      const said = []
      let saved
      const store = {
        where: 'the fake store',
        load: async () => kept,
        save: async (_name, bytes) => {
          saved = Buffer.from(bytes)
        }
      }
      const packing = async (file, args, options) =>
        file === 'ssh' && String(args[1]).includes('base64 -w0')
          ? { code: 0, stdout: each.stdout, stderr: '' }
          : await exec(file, args, options)
      await up(
        contextOf(
          deps({
            exec: packing,
            say: line => said.push(line),
            now: new Date(NOW.getTime() + index * 60_000),
            certificates: store
          })
        ),
        { devSpace: DEV_SPACE, ref: 'develop' }
      )
      // The name may move on to the next one in the pool between ups.
      assert.ok(
        said.some(line => line.replace(/^pool-\d+: /, '') === each.said),
        said.join('\n')
      )
      assert.deepEqual(saved, each.saved)
      await down(
        contextOf(deps({ exec, say: () => {}, certificates: store })),
        ID
      )
    }
  })

  it("keeps the certificate in the testing Space with the caller's key, else Mason's", async () => {
    const objects = new Map()
    const keys = []
    const fakeSpace = ({ key, space }) => {
      keys.push({ key, bucket: space.bucket })
      return {
        get: async name => objects.get(name),
        put: async (name, bytes, type) => {
          assert.equal(type, 'application/gzip')
          objects.set(name, Buffer.from(bytes))
        }
      }
    }
    const { TS_E2E_CERTIFICATES: _local, ...spaceEnv } = env
    const { exec } = fakeExec()
    const said = []
    await up(
      contextOf({
        ...deps({ exec, say: line => said.push(line) }),
        env: spaceEnv,
        testingSpaceKey: 'ACCESS:SECRET',
        spaceClient: fakeSpace
      }),
      { devSpace: DEV_SPACE, ref: 'develop' }
    )
    assert.equal(
      gunzipSync(objects.get('stack-certificates/pool-01.tgz')).toString(
        'utf8'
      ),
      'certificates'
    )
    assert.deepEqual(keys, [
      {
        key: { accessKey: 'ACCESS', secretKey: 'SECRET' },
        bucket: 'testing-bucket'
      }
    ])
    assert.ok(
      said.includes(
        "pool-01: no certificate kept in the testing Space (stack-certificates/); Caddy asks Let's Encrypt"
      )
    )
    assert.ok(
      said.includes(
        'pool-01: certificate saved to the testing Space (stack-certificates/)'
      )
    )
    assert.equal(existsSync(join(home, 'keys')), false)

    // Without a key of the caller's, Mason's testingSpace, fetched once from the target the environment names.
    keys.length = 0
    said.length = 0
    const asked = []
    const masonSecrets = async (url, init) => {
      asked.push(String(url))
      assert.equal(init.headers.authorization, 'Bearer mason-key')
      return String(url).endsWith('/secrets')
        ? Response.json([{ id: 'v1', name: 'TESTING_SPACE', configs: [] }])
        : Response.json({ value: 'MASON:KEY' })
    }
    const space = testingSpaceOf({
      env: { MASON_API_KEY: 'mason-key', MASON_URL: 'https://mason.example' },
      makeSpace: fakeSpace,
      fetchFn: masonSecrets
    })
    await space()
    assert.deepEqual(keys, [
      {
        key: { accessKey: 'MASON', secretKey: 'KEY' },
        bucket: 'testing-bucket'
      }
    ])
    assert.deepEqual(asked, [
      'https://mason.example/api/v2/projects/teamstation-e2e/secrets',
      'https://mason.example/api/v2/projects/teamstation-e2e/secrets/v1'
    ])
    // A key handed as a function is asked for then.
    keys.length = 0
    await testingSpaceOf({ key: async () => 'FN:KEY', makeSpace: fakeSpace })()
    assert.deepEqual(keys[0].key, { accessKey: 'FN', secretKey: 'KEY' })
  })

  it('brings a log scp cannot copy back over ssh, at mode 0600, and names each that did not come back, and still comes down', async () => {
    const viaSsh = fakeExec({ logsBack: 'ssh' })
    const said = []
    await up(contextOf(deps({ exec: viaSsh.exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    await down(
      contextOf(deps({ exec: viaSsh.exec, say: line => said.push(line) })),
      ID
    )
    const logs = filesOf(dirs(), ID).logs
    assert.equal(readFileSync(join(logs, 'api.log'), 'utf8'), 'over ssh\n')
    assert.equal(statSync(join(logs, 'api.log')).mode & 0o777, 0o600)
    assert.ok(said.some(line => line.includes('api.log (over ssh)')))
    fresh()
    const none = fakeExec({ logsBack: 'none' })
    said.length = 0
    await up(contextOf(deps({ exec: none.exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    await down(
      contextOf(deps({ exec: none.exec, say: line => said.push(line) })),
      ID
    )
    assert.ok(
      said.some(line =>
        /not back: api\.log \(scp exit 1: scp: \/srv\/e2e\/log\/api\.log: No such file or directory; ssh exit 1: stat: cannot statx/.test(
          line
        )
      ),
      said.join('\n')
    )
    assert.deepEqual(left(), [])
  })

  it('brings no log back from a machine Mason says has ended, and gives each teardown call a deadline', async () => {
    const { exec, calls } = fakeExec()
    const said = []
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    const machineId = ledgerOf(ID).resources.machine.id
    mason.machine(machineId).state = 'destroyed'
    const before = calls.length
    await down(contextOf(deps({ exec, say: line => said.push(line) })), ID)
    assert.ok(
      said.includes(
        `${machineId} is destroyed on Mason: no logs to bring back`
      ),
      said.join('\n')
    )
    assert.deepEqual(
      calls
        .slice(before)
        .filter(
          call =>
            call.args[0] === machineId ||
            String(call.args[0]).startsWith(`${machineId}:`)
        ),
      []
    )
    assert.deepEqual(left(), [])
    // A live machine: every ssh and scp of the teardown ends past BRING_BACK_TIMEOUT_MS.
    fresh()
    const deadlines = []
    const timed = fakeExec()
    const remoteFor = id => {
      const host = fakeRemoteFor(timed.exec)(id)
      return {
        ...host,
        ssh: async (command, input, options) => {
          deadlines.push(options?.timeoutMs)
          return await host.ssh(command, input)
        },
        copyBack: async (from, to, options) => {
          deadlines.push(options?.timeoutMs)
          return await host.copyBack(from, to)
        }
      }
    }
    await up(contextOf(deps({ exec: timed.exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    await down(
      contextOf(deps({ exec: timed.exec, remoteFor, say: () => {} })),
      ID
    )
    assert.ok(deadlines.length >= 5, String(deadlines.length))
    assert.ok(
      deadlines.every(ms => ms === BRING_BACK_TIMEOUT_MS),
      deadlines.join(', ')
    )
  })

  it('refuses to take down a ledger of another key, of a DigitalOcean stack, or naming machines that are not its own, before removing anything', async () => {
    const { exec } = fakeExec()
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      ...PUB
    })
    const ledger = ledgerOf(ID)
    // Another key made it: Mason answers 404 for its machines.
    mason.state.machines.delete(ledger.resources.machine.id)
    ledger.owner = 'key:other'
    writePrivate(filesOf(dirs(), ID).ledger, ledger)
    await assert.rejects(
      down(contextOf(deps({ exec, say: () => {} })), ID),
      new RegExp(
        `${ID}'s machines were made by key:other; this key cannot see them: take it down with that key`
      )
    )
    // Its Space is still there: nothing was removed.
    assert.equal(mason.state.spaces.get(ID).state, 'ready')
    // A machine whose labels lack the stack id.
    const strange = {
      ...ledger,
      resources: {
        ...ledger.resources,
        machine: {
          ...ledger.resources.machine,
          id: ledger.resources.publisher.id
        }
      }
    }
    mason.machine(ledger.resources.publisher.id).labels = ['someone-else']
    writePrivate(filesOf(dirs(), ID).ledger, strange)
    await assert.rejects(
      down(contextOf(deps({ exec, say: () => {} })), ID),
      /refusing to remove the machine tm-.*: it is not e2e-stack-20261112-210005's/
    )
    // A DigitalOcean stack's ledger.
    writePrivate(filesOf(dirs(), ID).ledger, {
      version: 2,
      id: ID,
      stamp: '20261112-210005',
      state: 'up',
      resources: { droplet: { id: 9, name: ID } }
    })
    await assert.rejects(
      down(contextOf(deps({ exec, say: () => {} })), ID),
      new RegExp(
        `refusing a DigitalOcean stack's ledger \\(${ID}, up\\): take it down with origin/master's stack prune`
      )
    )
  })

  it("asks Mason for the Space's CORS: the stack's own origin, GET and HEAD, the Range header; a refusal or a Mason that ignores it fails up and takes the stack down", async () => {
    assert.deepEqual(spaceCorsOf('pool-07'), {
      origins: [originOf('pool-07')],
      methods: ['GET', 'HEAD'],
      allowedHeaders: ['Range']
    })
    // The pages stand-in reads nothing from the Space: its origin is not in the rule.
    assert.ok(
      !spaceCorsOf('pool-07').origins.includes(pagesOriginOf('pool-07'))
    )
    const { exec } = fakeExec()
    // Mason refuses the rule (as it does a provider failure setting it): up fails with Mason's reason, and nothing is left.
    mason.refuse(
      'POST',
      /test-storage$/,
      502,
      `Test Space ${ID} could not be made: the provider refused the CORS rule`
    )
    const said = []
    await assert.rejects(
      up(contextOf(deps({ exec, say: line => said.push(line) })), {
        devSpace: DEV_SPACE,
        ref: 'develop'
      }),
      new RegExp(
        `502: Test Space ${ID} could not be made: the provider refused the CORS rule`
      )
    )
    assert.ok(
      said.some(line =>
        /^up failed: .*the provider refused the CORS rule/.test(line)
      ),
      said.join('\n')
    )
    assert.deepEqual(left(), [])
    fresh()
    // A Mason before test Space CORS makes the Space without it: Blocked as a Mason gap, and the Space is deleted again.
    mason.state.ignoresCors = true
    const blocked = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    }).catch(caught => caught)
    mason.state.ignoresCors = false
    assert.deepEqual(
      [blocked.name, blocked.message],
      ['Blocked', spaceCorsMissing(ID)]
    )
    assert.match(
      blocked.message,
      /^mason-gap:space-cors: .* needs Mason 2\.3\.0 or later$/
    )
    assert.deepEqual(left(), [])
    fresh()
  })

  it("waits out its Space's create before deleting it, takes down machines a create left without answering, and says what is left when something will not go", async () => {
    const { exec } = fakeExec()
    const said = []
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    // A create that never answered, under the stack's labels.
    mason.state.machines.set('tm-stray', {
      id: 'tm-stray',
      state: 'ready',
      labels: [TAG, ID],
      createdAt: NOW.getTime()
    })
    mason.refuse(
      'DELETE',
      /test-storage/,
      409,
      `Test Space ${ID} is still being created; delete it once the create ends`
    )
    const before = mason.calls.length
    await down(contextOf(deps({ exec, say: line => said.push(line) })), ID)
    assert.ok(said.includes(`destroyed tm-stray, labelled ${ID}`))
    // The key's machines are listed once; the confirm reads each machine by its id.
    assert.equal(
      mason.calls
        .slice(before)
        .filter(
          call => call.method === 'GET' && call.path === '/api/v2/test-machines'
        ).length,
      1
    )
    assert.ok(
      mason.calls
        .slice(before)
        .some(
          call =>
            call.method === 'GET' &&
            call.path === '/api/v2/test-machines/tm-stray'
        )
    )
    assert.deepEqual(left(), [])
    fresh()
    // A machine Mason will not end.
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    const stuck = ledgerOf(ID).resources.machine.id
    mason.refuse(
      'DELETE',
      new RegExp(`test-machines/${stuck}$`),
      500,
      'DigitalOcean answered 500'
    )
    said.length = 0
    assert.equal(
      await main(['down', ID], deps({ exec, say: line => said.push(line) })),
      1
    )
    assert.match(
      said.at(-1),
      new RegExp(
        `${ID} is not all gone: the machine ${stuck}; run down again, or reap`
      )
    )
    assert.equal(ledgerOf(ID).state, 'removing')
    assert.equal(await main(['down', ID], deps({ exec, say: () => {} })), 0)
    assert.deepEqual(left(), [])
  })

  it("reaps a left-over stack, the key's orphaned stack machines and Spaces, and its sweeps' left-over browser machines, and names a DigitalOcean ledger", async () => {
    const { exec } = fakeExec()
    const old = NOW.getTime() - ORPHAN_MS - 1000
    // A stack another run on this machine left creating.
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    const leftOver = ledgerOf(ID)
    leftOver.state = 'creating'
    writePrivate(filesOf(dirs(), ID).ledger, leftOver)
    // An orphan stack machine and Space no ledger here names, a day old; a young one; another tool's machine.
    mason.state.machines.set('tm-orphan', {
      id: 'tm-orphan',
      state: 'ready',
      labels: [TAG, 'e2e-stack-x-20261110-200000'],
      createdAt: old
    })
    mason.state.machines.set('tm-young', {
      id: 'tm-young',
      state: 'ready',
      labels: [TAG, 'e2e-stack-y-20261112-200000'],
      createdAt: NOW.getTime() - 1000
    })
    mason.state.machines.set('tm-daily', {
      id: 'tm-daily',
      state: 'ready',
      labels: [DAILY_TAG],
      createdAt: old
    })
    mason.state.spaces.set('e2e-stack-x-20261110-200000', {
      name: 'e2e-stack-x-20261110-200000',
      state: 'ready',
      createdAt: old
    })
    mason.state.spaces.set('e2e-stack-y-20261112-200000', {
      name: 'e2e-stack-y-20261112-200000',
      state: 'ready',
      createdAt: NOW.getTime() - 1000
    })
    mason.state.spaces.set('ci-artifacts', {
      name: 'ci-artifacts',
      state: 'ready',
      createdAt: old
    })
    // Browser machines: of a sweep this machine ran and that ended 7 h ago, of one going on, and of one no ledger names.
    const runs = join(home, 'runs')
    for (const [stamp, state] of [
      ['20261112-140000', 'done'],
      ['20261112-200000', 'running']
    ]) {
      mkdirSync(join(runs, `e2e-sweep-${stamp}`), { recursive: true })
      writeFileSync(
        join(runs, `e2e-sweep-${stamp}`, 'ledger.json'),
        JSON.stringify({
          id: `e2e-sweep-${stamp}`,
          stamp,
          state,
          host: 'bench',
          pid: 7
        })
      )
    }
    const browser = (id, stamp, ageMs) =>
      mason.state.machines.set(id, {
        id,
        state: 'ready',
        labels: [
          BROWSER_TAG,
          `${BROWSER_TAG}-${stamp}`,
          `e2e-browser-${stamp}-01`
        ],
        createdAt: NOW.getTime() - ageMs
      })
    browser('tm-b-ended', '20261112-140000', 7 * 3600_000)
    browser('tm-b-going', '20261112-200000', 7 * 3600_000)
    browser('tm-b-unknown', '20261112-120000', 9 * 3600_000)
    writePrivate(join(env.TS_E2E_LEDGERS, 'e2e-stack-20261101-000000.json'), {
      version: 2,
      id: 'e2e-stack-20261101-000000',
      stamp: '20261101-000000',
      state: 'up',
      resources: {}
    })
    const said = []
    const gone = await reap(
      contextOf(
        deps({
          exec,
          runsDir: runs,
          alive: pid => pid === 7,
          say: line => said.push(line)
        })
      )
    )
    assert.deepEqual(
      gone.sort(),
      [
        ID,
        'Space e2e-stack-x-20261110-200000',
        'browser machine tm-b-ended',
        'machine tm-orphan of e2e-stack-x-20261110-200000'
      ].sort()
    )
    assert.deepEqual(
      mason
        .live()
        .map(machine => machine.id)
        .sort(),
      ['tm-b-going', 'tm-b-unknown', 'tm-daily', 'tm-young']
    )
    assert.equal(mason.state.spaces.get('ci-artifacts').state, 'ready')
    assert.ok(
      said.includes(
        "a DigitalOcean stack's ledger (e2e-stack-20261101-000000, up): take it down with origin/master's stack prune before the base merges"
      )
    )
    assert.ok(
      said.some(line =>
        line.startsWith(
          'destroying the browser machine tm-b-ended: its sweep is not going on'
        )
      )
    )
    // The unknown sweep's machine waits its day.
    const later = await reap(
      contextOf(
        deps({
          exec,
          runsDir: runs,
          alive: pid => pid === 7,
          now: new Date(NOW.getTime() + ORPHAN_MS),
          say: () => {}
        })
      )
    )
    assert.ok(later.includes('browser machine tm-b-unknown'))
  })

  it('reaps an up stack whose machine Mason ended at its TTL, and leaves an up one whose machine is ready', async () => {
    const { exec } = fakeExec()
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    const said = []
    assert.deepEqual(
      await reap(contextOf(deps({ exec, say: line => said.push(line) }))),
      []
    )
    mason.machine(ledgerOf(ID).resources.machine.id).state = 'destroyed'
    assert.deepEqual(
      await reap(contextOf(deps({ exec, say: line => said.push(line) }))),
      [ID]
    )
    assert.ok(said.includes(`${ID}'s machine has ended; taking it down`))
    assert.equal(ledgerOf(ID).state, 'removed')
    assert.deepEqual(left(), [])
  })

  // A process saves its stack `up` as its last act, then ends: a reap that
  // read the ledger just before finds the process gone and the stack in use.
  for (const [when, answers] of [
    ['as the ledgers are gone through', [false]],
    ['as the live ones are listed', [true, false]]
  ])
    it(`leaves a stack another run finishes bringing up ${when}`, async () => {
      const { exec } = fakeExec()
      await up(contextOf(deps({ exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop'
      })
      const { ledger: file } = filesOf(dirs(), ID)
      const finished = { ...ledgerOf(ID), pid: 4711 }
      writePrivate(file, { ...finished, state: 'creating' })
      const before = left()
      const said = []
      const gone = await reap(
        contextOf(
          deps({
            exec,
            alive: pid => {
              assert.equal(pid, 4711)
              const alive = answers.shift()
              if (alive === false) writePrivate(file, finished)
              return alive
            },
            say: line => said.push(line)
          })
        )
      )
      assert.deepEqual(gone, [])
      assert.deepEqual(said, [])
      assert.equal(ledgerOf(ID).state, 'up')
      assert.deepEqual(left(), before)
      assert.deepEqual(answers, [])
    })

  describe('an idle stack', () => {
    const HOUR = 60 * 60 * 1000
    const at = ms => new Date(NOW.getTime() + ms)
    /** `exec`, with the stack's machine answering TRAFFIC_COMMAND from `traffic`, each ask counted. */
    const withTraffic = (exec, traffic) => {
      const asked = []
      return {
        asked,
        exec: async (file, args, options) => {
          if (file !== 'ssh' || args[1] !== TRAFFIC_COMMAND)
            return await exec(file, args, options)
          asked.push(args[0])
          return traffic()
        }
      }
    }
    const counters = (bytes, boot = 'boot-1') => ({
      code: 0,
      stdout: `${boot}\n${bytes}\n`,
      stderr: ''
    })
    const brought = async exec =>
      await up(contextOf(deps({ exec, say: () => {} })), {
        devSpace: DEV_SPACE,
        ref: 'develop'
      })
    // The reaper's own process, never the one that brought the stack up.
    const reapAt = async (ms, exec, said = [], extra = {}) =>
      await reap(
        contextOf(
          deps({
            exec,
            now: at(ms),
            pid: 5151,
            say: line => said.push(line),
            ...extra
          })
        )
      )

    it('is taken down once its machine has carried no traffic for IDLE_MS, sampled each reap', async () => {
      let bytes = 1_000_000
      const { exec, asked } = withTraffic(fakeExec().exec, () =>
        counters(bytes)
      )
      await brought(exec)
      const said = []
      // Younger than IDLE_MS: its machine is not asked.
      assert.deepEqual(await reapAt(HOUR, exec, said), [])
      assert.deepEqual(asked, [])
      // The first sample starts the quiet; a few kB a sample keeps it.
      assert.deepEqual(await reapAt(2 * HOUR, exec, said), [])
      bytes += 100_000
      assert.deepEqual(await reapAt(2 * HOUR + 40 * 60_000, exec, said), [])
      bytes += 100_000
      assert.deepEqual(await reapAt(3 * HOUR + 20 * 60_000, exec, said), [])
      assert.equal(ledgerOf(ID).state, 'up')
      bytes += 100_000
      assert.deepEqual(await reapAt(4 * HOUR, exec, said), [ID])
      assert.equal(asked.length, 4)
      assert.ok(
        said.includes(
          `${ID} is up but has carried no traffic for 2 h; taking it down`
        )
      )
      assert.equal(ledgerOf(ID).state, 'removed')
      assert.deepEqual(left(), [])
      assert.deepEqual(
        JSON.parse(readFileSync(filesOf(dirs(), ID).traffic, 'utf8')),
        {
          boot: 'boot-1',
          bytes: 1_300_000,
          at: at(4 * HOUR).getTime(),
          quietSince: at(2 * HOUR).getTime()
        }
      )
    })

    it('counts its quiet again from a sample that carried traffic, or from a reboot', async () => {
      let bytes = 1_000_000
      let boot = 'boot-1'
      const { exec } = withTraffic(fakeExec().exec, () => counters(bytes, boot))
      await brought(exec)
      assert.deepEqual(await reapAt(2 * HOUR, exec), [])
      // About 0.17 Mbps over 40 minutes: in use.
      bytes += 50_000_000
      assert.deepEqual(await reapAt(2 * HOUR + 40 * 60_000, exec), [])
      assert.deepEqual(await reapAt(3 * HOUR + 20 * 60_000, exec), [])
      // A reboot's counters start over, so they say nothing of the time before it.
      boot = 'boot-2'
      bytes = 10
      assert.deepEqual(await reapAt(4 * HOUR, exec), [])
      assert.deepEqual(await reapAt(4 * HOUR + 40 * 60_000, exec), [])
      assert.deepEqual(await reapAt(5 * HOUR + 20 * 60_000, exec), [])
      assert.deepEqual(await reapAt(6 * HOUR, exec), [ID])
    })

    it('stays, unasked, while a run of this machine holds it, and stays when its machine does not answer', async () => {
      let answer = counters(1_000_000)
      const { exec, asked } = withTraffic(fakeExec().exec, () => answer)
      await brought(exec)
      for (const ms of [2 * HOUR, 3 * HOUR, 4 * HOUR, 5 * HOUR])
        assert.deepEqual(await reapAt(ms, exec, [], { alive: () => true }), [])
      assert.deepEqual(asked, [])
      // Another machine's stack is never asked either.
      assert.deepEqual(
        await reapAt(5 * HOUR, exec, [], { hostname: 'elsewhere' }),
        []
      )
      assert.deepEqual(asked, [])
      answer = { code: 255, stdout: '', stderr: 'mason ssh: no route\n' }
      const said = []
      assert.deepEqual(await reapAt(5 * HOUR, exec, said), [])
      assert.ok(
        said.includes(
          `could not read ${ID}'s traffic, so it stays: ssh exit 255: mason ssh: no route`
        )
      )
      answer = counters('')
      assert.deepEqual(await reapAt(5 * HOUR, exec, said), [])
      assert.ok(said.at(-1).startsWith(`could not read ${ID}'s traffic`))
      assert.equal(ledgerOf(ID).state, 'up')
    })

    it("is not asked about by up's own reap", async () => {
      const { exec, asked } = withTraffic(fakeExec().exec, () =>
        counters(1_000_000)
      )
      await brought(exec)
      await up(
        contextOf(deps({ exec, now: at(5 * HOUR), pid: 5151, say: () => {} })),
        {
          devSpace: DEV_SPACE,
          ref: 'develop'
        }
      )
      assert.deepEqual(asked, [])
      assert.equal(ledgerOf(ID).state, 'up')
    })
  })

  it('lists the pool from Mason, then ledgers, nameless stack machines and Spaces', async () => {
    const { exec } = fakeExec()
    await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop',
      ...PUB
    })
    const { machine, publisher } = ledgerOf(ID).resources
    Object.assign(pair('pool-03'), { state: 'outside' })
    Object.assign(pair('pool-04'), {
      state: 'invalid',
      reason: 'the reserved IP 203.0.113.4 is gone'
    })
    mason.state.pairs.splice(mason.state.pairs.indexOf(pair('pool-05')), 1)
    writePrivate(join(env.TS_E2E_LEDGERS, 'e2e-stack-20261101-000000.json'), {
      version: 2,
      id: 'e2e-stack-20261101-000000',
      stamp: '20261101-000000',
      state: 'up',
      resources: {}
    })
    const said = []
    assert.equal(
      await main(['status'], deps({ exec, say: line => said.push(line) })),
      0
    )
    assert.equal(
      said[0],
      `pool-01: held by ${machine.id} (${ID}), 203.0.113.1 in sfo3`
    )
    assert.equal(said[1], 'pool-02: free (203.0.113.2, sfo3)')
    assert.equal(said[2], 'pool-03: outside, 203.0.113.3 in sfo3')
    assert.equal(
      said[3],
      'pool-04: invalid (the reserved IP 203.0.113.4 is gone), 203.0.113.4 in sfo3'
    )
    assert.equal(said[4], "pool-05: not in Mason's address pool")
    assert.ok(said.includes(`ledger ${ID}: up, from bench`))
    assert.ok(
      said.includes(
        "ledger e2e-stack-20261101-000000: a DigitalOcean stack's ledger (e2e-stack-20261101-000000, up): take it down with origin/master's stack prune before the base merges"
      )
    )
    assert.ok(
      said.includes(`machine ${publisher.id} (ready), ${ID}'s publisher`)
    )
    assert.ok(said.includes(`Space ${ID} (ready)`))
    mason.state.machines.set('tm-lost', {
      id: 'tm-lost',
      state: 'ready',
      labels: [TAG],
      createdAt: NOW.getTime()
    })
    said.length = 0
    await main(['status'], deps({ exec, say: line => said.push(line) }))
    assert.ok(
      said.includes('machine tm-lost (ready) of no stack, holding no name')
    )
  })

  it('never prints the Mason key, a Space secret, the database password or a server secret', async () => {
    const { exec, calls } = fakeExec()
    const said = []
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3'],
        deps({ exec, say: line => said.push(line) })
      ),
      0
    )
    assert.equal(
      await main(['down', ID], deps({ exec, say: line => said.push(line) })),
      0
    )
    const deploy = deployOf(calls)
    const secrets = [
      FAKE_KEY,
      `fake-space-secret-${ID}`,
      ...deploy.input.match(/[0-9a-f]{64}/g)
    ]
    for (const value of secrets)
      assert.equal(
        said.some(line => line.includes(value)),
        false,
        value
      )
  })

  it('builds the streamtest image when it is missing, on a builder labelled with the stack', async () => {
    mason.state.snapshots.clear()
    const { exec, calls } = fakeExec()
    // The builder's snapshot answers its regions once available.
    const watched = {
      ...machines,
      snapshot: async name => {
        const found = await machines.snapshot(name)
        return found == null ? found : { ...found, regions: ['sfo3'] }
      }
    }
    await up(contextOf(deps({ exec, machines: watched, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    })
    const builder = posted()[0]
    assert.deepEqual(builder.labels, [BUILDER_LABEL, TAG, ID])
    // Asked for where the pool's pairs are, and the stack's own machine in its pair's region.
    assert.equal(builder.region, 'sfo3')
    assert.equal(
      posted().find(body => body.addressPairName != null).region,
      'sfo3'
    )
    assert.ok(
      calls.some(
        call => call.file === 'ssh' && call.args[1] === STREAMTEST_IMAGE.command
      )
    )
  })

  it('seeds baseline once through its seed route before it is up, naming the roles and never a password', async () => {
    const { exec } = fakeExec()
    const said = []
    const ledgerAtSeed = []
    const plain = stackFetch()
    const fetchFn = async (url, init) => {
      if (!String(url).endsWith('/health'))
        ledgerAtSeed.push(ledgerOf(ID).state)
      return await plain(url, init)
    }
    const handle = JSON.parse(
      readFileSync(
        await up(
          contextOf(deps({ exec, fetchFn, say: line => said.push(line) })),
          { devSpace: DEV_SPACE, ref: 'develop' }
        ),
        'utf8'
      )
    )
    assert.equal(seeds.length, 1)
    assert.equal(seeds[0].url, 'https://pool-01.stacks.example.test/__e2e/seed')
    assert.equal(seeds[0].init.method, 'POST')
    assert.equal(
      seeds[0].init.headers.authorization,
      `Bearer ${handle.faults.token}`
    )
    assert.deepEqual(seeds[0].body, {
      world: BASELINE_WORLD,
      mailbox: BASELINE_MAILBOX
    })
    assert.deepEqual(ledgerAtSeed, ['creating'])
    assert.equal(ledgerOf(ID).state, 'up')
    assert.ok(
      said.includes(
        `seeded baseline on ${ID} through its seed route: 2 account(s), coach, parent`
      )
    )
    assert.ok(
      said.findIndex(line => line.startsWith('healthy from here')) <
        said.findIndex(line => line.startsWith('seeded baseline'))
    )
    assert.equal(
      said.some(line => line.includes('baseline-secret')),
      false
    )
  })

  it('blocks and takes the stack down when the baseline seed fails, or there is no seed route', async () => {
    for (const [seed, reason] of [
      [
        { status: 500, body: { error: 'the seeder exited 1' } },
        /^baseline seed failed: POST https:\/\/pool-01\.stacks\.example\.test\/__e2e\/seed answered 500: \{"error":"the seeder exited 1"\}$/
      ],
      [
        new Error('connect ECONNREFUSED'),
        /^baseline seed failed: POST https:\/\/pool-01\.stacks\.example\.test\/__e2e\/seed: connect ECONNREFUSED$/
      ],
      [
        { status: 200, body: 'not json' },
        /^baseline seed failed: POST .*seed answered no manifest$/
      ],
      [
        { status: 200, body: { accounts: {} } },
        /^baseline seed failed: the baseline manifest names no account$/
      ]
    ]) {
      const { exec } = fakeExec()
      const error = await up(
        contextOf(deps({ exec, fetchFn: stackFetch({ seed }), say: () => {} })),
        { devSpace: DEV_SPACE, ref: 'develop' }
      ).catch(caught => caught)
      assert.equal(error.name, 'Blocked')
      assert.match(error.message, reason)
      assert.deepEqual(left(), [])
      assert.equal(ledgerOf(ID).state, 'removed')
      fresh()
    }
    const { exec } = fakeExec({ faults: false })
    const error = await up(contextOf(deps({ exec, say: () => {} })), {
      devSpace: DEV_SPACE,
      ref: 'develop'
    }).catch(caught => caught)
    assert.equal(
      error.message,
      `baseline seed failed: ${ID} has no fault server, so no seed route`
    )
    assert.deepEqual(left(), [])
  })

  it('brings a stack up with real-dictation and google-maps: each key in serverConfig.json on the machine alone, kept out of every argument, line, ledger and handle', async () => {
    const { exec, calls } = fakeExec({
      services: ['mail-capture', REAL_DICTATION, GOOGLE_MAPS]
    })
    const said = []
    const handleFile = await up(
      contextOf(deps({ exec, say: line => said.push(line) })),
      {
        devSpace: DEV_SPACE,
        ref: 'develop',
        services: [REAL_DICTATION, GOOGLE_MAPS],
        secrets: {
          ...DICTATION_KEYS,
          googleMaps: MAPS_KEY,
          mason: 'not-for-the-stack'
        }
      }
    )
    assert.deepEqual(JSON.parse(readFileSync(handleFile, 'utf8')).services, [
      'mail-capture',
      REAL_DICTATION,
      GOOGLE_MAPS
    ])
    assert.deepEqual(ledgerOf(ID).services, [REAL_DICTATION, GOOGLE_MAPS])
    assert.ok(
      said.includes(
        `${ID}: teamstation develop at ${SHA.slice(0, 7)}, with real-dictation, google-maps`
      )
    )
    const deploy = deployOf(calls)
    assert.equal(deploy.input.includes('not-for-the-stack'), false)
    const config = JSON.parse(
      /cat >serverConfig\.json <<'CONFIG'\n([\s\S]*?)\nCONFIG\n/.exec(
        deploy.input
      )[1]
    )
    assert.deepEqual(
      [config.dictation, config.speech, config.googleMaps],
      [REAL_DICTATION_SECTION, { apiKey: SPEECH_KEY }, { webApiKey: MAPS_KEY }]
    )
    assert.ok(
      deploy.input.includes(
        'step "serverConfig.json\'s dictation, speech, googleMaps for the services the stack is brought up with"'
      )
    )
    for (const key of [SPEECH_KEY, ANTHROPIC_KEY, MAPS_KEY]) {
      assert.ok(deploy.input.includes(key), key)
      assert.equal(
        calls.some(call => call.args.some(arg => String(arg).includes(key))),
        false,
        key
      )
      assert.equal(
        said.some(line => line.includes(key)),
        false,
        key
      )
      for (const file of [filesOf(dirs(), ID).ledger, handleFile])
        assert.equal(readFileSync(file, 'utf8').includes(key), false, file)
    }
  })

  it('brings a stack up with stack-builds and log-collector, asking the caller for no secret, with their steps in its deploy and their routes in its Caddyfile', async () => {
    const { exec, calls } = fakeExec({
      services: ['mail-capture', STACK_BUILDS, LOG_COLLECTOR]
    })
    const said = []
    const handleFile = await up(
      contextOf(deps({ exec, say: line => said.push(line) })),
      {
        devSpace: DEV_SPACE,
        ref: 'develop',
        services: [STACK_BUILDS, LOG_COLLECTOR]
      }
    )
    assert.deepEqual(JSON.parse(readFileSync(handleFile, 'utf8')).services, [
      'mail-capture',
      STACK_BUILDS,
      LOG_COLLECTOR
    ])
    assert.deepEqual(ledgerOf(ID).services, [STACK_BUILDS, LOG_COLLECTOR])
    const deploy = deployOf(calls).input
    assert.ok(
      deploy.includes(
        `cat >${BUILDER.file} <<'BUILDER'\n${BUILDER.source}BUILDER\n`
      )
    )
    assert.ok(
      deploy.includes(
        builderUnitOf({ sha: SHA, dsn: dsnOf('pool-01.stacks.example.test') })
      )
    )
    assert.ok(
      deploy.includes(
        `TS_MEDIA_ORIGINS="$MEDIA_ORIGINS" TS_SENTRY_DSN='https://develop@pool-01.stacks.example.test/102' npm run build.web`
      )
    )
    // Both renders of the Caddyfile carry the services: the fault server's has their routes and serves the builder's web root.
    assert.match(
      deploy,
      /^\thandle \/__e2e\/builds\* \{\n\t\treverse_proxy 127\.0\.0\.1:9600\n\t\}$/m
    )
    assert.match(
      deploy,
      /^\t@e2eLogs path \/ingest\/\* \/api\/\*\/envelope \/api\/\*\/envelope\/$/m
    )
    assert.match(deploy, /^\timport teamstationSite \/srv\/e2e\/web$/m)
    assert.match(deploy, /^\timport teamstationSite \/srv\/e2e\/app\/dist$/m)
    // A service with no secret asks for none, even with none given.
    assert.deepEqual(
      serviceSecrets([STACK_BUILDS, LOG_COLLECTOR], undefined),
      {}
    )
  })

  it('blocks before anything is made when a service has no key or is none a stack is brought up with, and comes down when its services line leaves one out', async () => {
    const { exec, calls } = fakeExec()
    const ctx = contextOf(deps({ exec, say: () => {} }))
    for (const secrets of [
      undefined,
      {},
      { speech: '' },
      { anthropic: ANTHROPIC_KEY }
    ]) {
      const error = await up(ctx, {
        devSpace: DEV_SPACE,
        ref: 'develop',
        services: [REAL_DICTATION],
        secrets
      }).catch(caught => caught)
      assert.deepEqual(
        [error.name, error.message],
        [
          'Blocked',
          "real-dictation needs the caller's speech secret, which was not supplied"
        ]
      )
    }
    const missing = await up(ctx, {
      devSpace: DEV_SPACE,
      ref: 'develop',
      services: [REAL_DICTATION, GOOGLE_MAPS],
      secrets: DICTATION_KEYS
    }).catch(caught => caught)
    assert.deepEqual(
      [missing.name, missing.message],
      [
        'Blocked',
        "google-maps needs the caller's googleMaps secret, which was not supplied"
      ]
    )
    // real-push's apns text is checked before anything is made.
    const apns = await up(ctx, {
      devSpace: DEV_SPACE,
      ref: 'develop',
      services: [REAL_PUSH],
      secrets: { apns: 'not json' }
    }).catch(caught => caught)
    assert.deepEqual(
      [apns.name, apns.message],
      [
        'Blocked',
        'secret apns (APNS) is not JSON holding keyId, teamId, p8Key and topic'
      ]
    )
    const unknown = await up(ctx, {
      devSpace: DEV_SPACE,
      ref: 'develop',
      services: ['mail-capture'],
      secrets: { speech: SPEECH_KEY }
    }).catch(caught => caught)
    assert.equal(
      unknown.message,
      'a stack is brought up with real-dictation, google-maps, real-model, real-push, stack-builds, log-collector, viewport-probe, stream-publisher, rtmp-bench, not mail-capture'
    )
    assert.deepEqual(calls, [])
    assert.deepEqual(posted(), [])
    const error = await up(ctx, {
      devSpace: DEV_SPACE,
      ref: 'develop',
      services: [REAL_DICTATION],
      secrets: DICTATION_KEYS
    }).catch(caught => caught)
    assert.equal(
      error.message,
      `${ID} was brought up with real-dictation, which its services line does not report: ["mail-capture"]`
    )
    assert.deepEqual(left(), [])
  })

  it('brings up a plain stack seeded with baseline on the script entry, and takes its Mason from the environment', async () => {
    const { exec } = fakeExec()
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3'],
        deps({ exec, say: () => {} })
      ),
      0
    )
    assert.deepEqual(
      seeds.map(seed => seed.body),
      [{ world: BASELINE_WORLD, mailbox: BASELINE_MAILBOX }]
    )
    // No publisher machine: only a stack asked for stream-publisher has one.
    assert.equal(posted().length, 1)
    // Without a Mason key in the environment, it says so before making anything.
    const said = []
    assert.equal(
      await main(['status'], {
        env: { HOME: home },
        say: line => said.push(line)
      }),
      1
    )
    assert.match(said.at(-1), /no Mason key was given/)
  })

  it('answers usage and refusals with their codes', async () => {
    const said = []
    const say = line => said.push(line)
    assert.equal(await main([], deps({ say })), 2)
    assert.equal(said.at(-1), USAGE)
    assert.equal(
      USAGE,
      'usage: npm run e2e-stack -- up [--ref <ref>] [--name <pool name>] [--bench-ip <address>] [--size <slug or NxGB>] [--dev-space <bucket>/<region>] | down <id> | status | reap'
    )
    assert.equal(await main(['down'], deps({ say })), 2)
    assert.equal(await main(['down', 'stress-abc'], deps({ say })), 1)
    assert.match(said.at(-1), /not an e2e-stack id/)
    assert.equal(
      await main(['down', 'e2e-stack-20261112-000000'], deps({ say })),
      1
    )
    assert.match(said.at(-1), /no ledger/)
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3', '--bogus', 'x'],
        deps({ say })
      ),
      1
    )
    // A name outside the pool is never handed out.
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3', '--name', 'pool-33'],
        deps({ say })
      ),
      1
    )
    assert.match(said.at(-1), /--name is one of pool-01 … pool-32, not pool-33/)
    assert.equal(
      await main(
        ['up', '--dev-space', 'example-bucket/sfo3', '--size', 'huge'],
        deps({ say })
      ),
      1
    )
    assert.match(said.at(-1), /huge is no size/)
    assert.equal(await main(['reap'], deps({ say })), 0)
    assert.equal(said.at(-1), 'nothing to reap')
  })
})

describe('an e2e stack, piece by piece', () => {
  it('reads its flags', () => {
    assert.deepEqual(parseUpArgs([]), {
      ref: 'develop',
      name: undefined,
      benchIp: undefined,
      size: 's-4vcpu-8gb-amd'
    })
    assert.deepEqual(
      parseUpArgs([
        '--ref',
        'r',
        '--name',
        'pool-08',
        '--bench-ip',
        '192.0.2.1',
        '--size',
        '8x16'
      ]),
      { ref: 'r', name: 'pool-08', benchIp: '192.0.2.1', size: '8x16' }
    )
    assert.throws(() => parseUpArgs(['--size', 'c-8']), /c-8 is no size/)
    // Thirty-two names, none retired.
    assert.deepEqual(
      [POOL.length, POOL[0], POOL[8], POOL.at(-1)],
      [32, 'pool-01', 'pool-09', 'pool-32']
    )
    assert.equal(originOf('pool-03'), 'https://pool-03.stacks.example.test')
    assert.equal(nameOf([TAG, ID, 'name:pool-04']), 'pool-04')
    assert.equal(nameOf([TAG]), undefined)
    assert.equal(stackIdOf([TAG, ID, 'name:pool-04']), ID)
    assert.equal(stackIdOf(undefined), undefined)
    assert.deepEqual(
      [spaceRegionOf('sfo3'), spaceRegionOf('nyc1')],
      ['sfo3', 'sfo3']
    )
    assert.equal(spaceRegionOf('ams3'), 'ams3')
    assert.throws(() => parseUpArgs(['--ref']), /up takes/)
    assert.equal(validIp('192.0.2.1'), '192.0.2.1')
    assert.throws(() => validIp('192.0.2.300'), /not an IPv4/)
    assert.throws(() => validIp('example.com'), /not an IPv4/)
    assert.equal(
      stampIn('e2e-stack-20261112-210005-admin-up'),
      '20261112-210005'
    )
    assert.equal(stampIn('e2e-stack-20261112-2100059'), undefined)
    assert.equal(stampIn('stress-20261112-210005'), undefined)
  })

  it('resolves a ref to its commit', async () => {
    const lines =
      '1111111111111111111111111111111111111111\trefs/heads/x\n2222222222222222222222222222222222222222\trefs/tags/v1\n3333333333333333333333333333333333333333\trefs/tags/v1^{}\n'
    const exec = async () => ({ code: 0, stdout: lines, stderr: '' })
    assert.equal(await resolveRef(exec, 'x'), '1'.repeat(40))
    assert.equal(await resolveRef(exec, 'v1'), '3'.repeat(40))
    assert.equal(await resolveRef(exec, SHA), SHA)
    await assert.rejects(resolveRef(exec, 'nope'), /no branch or tag nope/)
    await assert.rejects(
      resolveRef(
        async () => ({ code: 128, stdout: '', stderr: 'fatal: offline' }),
        'x'
      ),
      /could not ask GitHub about x: fatal: offline/
    )
  })

  it("opens a stack's 80 and 443 to any source, SSH to Mason's relay, RTMP to the bench only when it is named, and never Postgres", () => {
    const base = [
      'ufw --force reset',
      'ufw default deny incoming',
      'ufw default allow outgoing',
      RELAY_SSH
    ]
    assert.deepEqual(ufwRules('stack', BENCH), [
      ...base,
      'ufw allow 80/tcp',
      'ufw allow 443/tcp',
      `ufw allow proto tcp from ${BENCH} to any port 1936`,
      'ufw --force enable'
    ])
    assert.deepEqual(ufwRules('stack'), [
      ...base,
      'ufw allow 80/tcp',
      'ufw allow 443/tcp',
      'ufw --force enable'
    ])
    assert.equal(RELAY_SSH, relayOnlySsh())
    // The pages stand-in is on 443 under its own name: no port of its own.
    assert.equal(
      ufwRules('stack', BENCH).some(rule => /8443/.test(rule)),
      false
    )
  })

  it("lets a publisher be reached by SSH from Mason's relay alone, and runs the rules in a machine's init script", () => {
    assert.deepEqual(ufwRules('publisher'), [
      'ufw --force reset',
      'ufw default deny incoming',
      'ufw default allow outgoing',
      RELAY_SSH,
      'ufw --force enable'
    ])
    assert.throws(
      () => ufwRules('stack', 'not-an-address'),
      /not an IPv4 address/
    )
    assert.throws(
      () => ufwRules('browser'),
      /no firewall rules for a browser machine/
    )
    assert.equal(
      initScriptOf(['ufw --force enable']),
      '#!/bin/bash\nset -euo pipefail\nsystemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service || true\nufw --force enable\n'
    )
  })

  it("runs a publisher's rules where no relay connection ran them: 22 stays shut and the firewall is enabled", async () => {
    const ran = await execFile('env', [
      '-u',
      'SSH_CLIENT',
      'sh',
      '-c',
      `set -e; ufw() { echo "$@"; }\n${ufwRules('publisher').join('\n')}`
    ])
    assert.equal(ran.code, 0)
    assert.equal(
      ran.stderr,
      'relay-only ssh: no SSH_CLIENT, so no relay to admit; 22 stays shut\n'
    )
    const calls = ran.stdout.trimEnd().split('\n')
    assert.deepEqual(calls, [
      '--force reset',
      'default deny incoming',
      'default allow outgoing',
      '--force enable'
    ])
    assert.equal(
      calls.some(call => /port 22\b/.test(call)),
      false
    )
  })

  it("writes a server config of the schema's keys, for this server alone", () => {
    const config = serverConfigOf({
      site: 'pool-01.stacks.example.test',
      space: {
        name: 'b',
        region: 'sfo3',
        endpoint: 'https://sfo3.digitaloceanspaces.com',
        accessKeyId: 'A',
        secretAccessKey: 'S'
      },
      role: 'r',
      dbPassword: 'p w',
      secrets: { session: 's', media: 'm', deviceEventControl: 'd' }
    })
    for (const key of Object.keys(config))
      assert.ok(SCHEMA_KEYS.includes(key), key)
    assert.equal(config.clusterWorkers, 2)
    assert.equal(config.testSettings, true)
    assert.equal(config.chatHistoryRecoveryEnabled, true)
    assert.deepEqual(config.live, {
      enabled: true,
      bindHost: '0.0.0.0',
      port: 1936
    })
    assert.deepEqual(config.corsOrigins, [
      'https://pool-01.stacks.example.test'
    ])
    assert.equal(config.primaryUrlOverride, 'pool-01.stacks.example.test')
    assert.equal(
      config.databaseUrl,
      'postgres://r:p%20w@127.0.0.1:5432/teamstation'
    )
    // The Space Mason made for it, with its own key.
    assert.deepEqual(config.space, {
      endpoint: 'https://sfo3.digitaloceanspaces.com',
      region: 'sfo3',
      bucket: 'b',
      accessKeyId: 'A',
      secretAccessKey: 'S'
    })
    assert.equal(config.space.readOnlySource, undefined)
    assert.equal(config.mediaDir, SERVER.media)
    const tv = config.appLinks.apps.find(
      app => app.origin === 'https://develop.teamstation.app'
    )
    assert.equal(tv?.tvLogin, true)
    assert.ok(
      config.appLinks.knownServers.includes('https://develop.teamstation.app')
    )
    // A stack without real-dictation writes no dictation: the ref's stand-ins have it. Nor, without google-maps, googleMaps.
    assert.equal(config.dictation, undefined)
    assert.equal(config.googleMaps, undefined)
    const sections = serviceSections(
      [REAL_DICTATION, GOOGLE_MAPS, 'mail-capture'],
      { ...DICTATION_KEYS, googleMaps: MAPS_KEY }
    )
    const real = serverConfigOf({
      site: 'pool-01.stacks.example.test',
      space: {
        name: 'b',
        region: 'sfo3',
        endpoint: 'https://sfo3.digitaloceanspaces.com',
        accessKeyId: 'A',
        secretAccessKey: 'S'
      },
      role: 'r',
      dbPassword: 'p',
      secrets: { session: 's', media: 'm', deviceEventControl: 'd' },
      sections
    })
    // Anthropic's entry has the key alone: TeamStation's schema defaults its baseUrl to Anthropic's own.
    assert.deepEqual(real.dictation, {
      apiKey: SPEECH_KEY,
      ...XAI_DICTATION,
      anthropic: { apiKey: ANTHROPIC_KEY }
    })
    // Narration speaks with the same key: a stand-in stack's empty `speech` key would otherwise keep it off.
    assert.deepEqual(real.speech, { apiKey: SPEECH_KEY })
    assert.deepEqual(real.googleMaps, { webApiKey: MAPS_KEY })
    for (const key of Object.keys(real))
      assert.ok(SCHEMA_KEYS.includes(key), key)
    assert.deepEqual(serviceSections([GOOGLE_MAPS], { googleMaps: MAPS_KEY }), {
      googleMaps: { webApiKey: MAPS_KEY }
    })
    assert.deepEqual(serviceSections(['mail-capture']), {})
  })

  it("builds with the deploy's whole version as its build number, which the log collector keeps as a web error's version", () => {
    const script = deployScript({
      site: 'pool-01.stacks.example.test',
      ref: "it's",
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: {},
      caddyfiles: { direct: 'direct {}', faults: 'faults {}' }
    })
    const lines = script.split('\n')
    const at = lines.findIndex(line => line.startsWith('VERSION='))
    assert.ok(
      at >= 0 &&
        lines[at + 1].startsWith('#') &&
        lines[at + 2].startsWith('TS_BUILD_INFO=')
    )
    const dir = mkdtempSync(join(tmpdir(), 'build-info-'))
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ version: '1.5.1' })
      )
      const info = JSON.parse(
        execFileSync(
          'bash',
          [
            '-c',
            `${lines[at]}\n${lines[at + 2]}\nprintf '%s' "$TS_BUILD_INFO"`
          ],
          { cwd: dir, encoding: 'utf8' }
        )
      )
      assert.equal(info.buildNumber, '1.5.1-e2e-20261112-210005-abcdef0')
      assert.equal(info.version, '1.5.1')
      assert.equal(info.branch, "it's")
      assert.equal(info.commit, SHA)
      // The release check the collector applies (src/common/observability/errors.ts).
      assert.match(
        `app.teamstation.web@${info.buildNumber}`,
        /^app\.teamstation\.web@[0-9][0-9A-Za-z.+_-]{0,63}$/
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("takes the commit's kept build between the packages and the services' own steps, and keeps one last, under the stack's own version", () => {
    const args = {
      site: 'pool-01.stacks.example.test',
      ref: 'develop',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: {},
      caddyfiles: { direct: 'direct {}', faults: 'faults {}' },
      services: [VIEWPORT_PROBE],
      appBuild: {
        get: 'https://space.example.test/b?s=get',
        put: 'https://space.example.test/b?s=put'
      }
    }
    const script = deployScript(args)
    const at = [
      'npm ci --no-audit',
      'step "ffmpeg"',
      `VERSION="$(node -p 'require("./package.json").version')-e2e-20261112-210005-abcdef0"`,
      'MEDIA_ORIGINS="$(node src/deploy/mediaOrigins.mjs serverConfig.json)"',
      'url = "https://space.example.test/b?s=get"',
      'rustup toolchain install',
      'npm run build.web\n',
      VIEWPORT_PROBE_PREPARE,
      '>build.json',
      'step "deployed abcdef0"',
      'url = "https://space.example.test/b?s=put"',
      'echo "app build: $APP_BUILD"'
    ].map(text => {
      assert.equal(script.split(text).length, 2, text)
      return script.indexOf(text)
    })
    assert.deepEqual(
      at,
      [...at].sort((a, b) => a - b)
    )
    execFileSync('bash', ['-n'], { input: script })
    // Without the links the stack makes its own build, and says nothing of a kept one.
    const own = deployScript({ ...args, appBuild: undefined })
    assert.doesNotMatch(own, /app build|app-build|stack-media/)
    assert.match(own, /TS_MEDIA_ORIGINS="\$MEDIA_ORIGINS" npm run build\.web/)
    execFileSync('bash', ['-n'], { input: own })
  })

  it("deploys with the ref's own tools, Postgres on localhost alone, and the API log in a file", () => {
    const script = deployScript({
      site: 'pool-01.stacks.example.test',
      ref: "it's",
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: { a: 1 },
      caddyfiles: { direct: 'direct {}', faults: 'faults {}' }
    })
    assert.doesNotMatch(script, /set -x/)
    assert.match(script, /npm ci --no-audit/)
    assert.match(script, /^npm run build$/m)
    assert.match(
      script,
      /TS_MEDIA_ORIGINS="\$MEDIA_ORIGINS" npm run build\.web/
    )
    assert.match(
      script,
      /node src\/deploy\/mediaOrigins\.mjs serverConfig\.json/
    )
    assert.match(script, /node scripts\/testTools\.mjs ffmpeg --server-config/)
    assert.match(script, /grep -q libx265/)
    assert.match(script, /key in asServerConfig\.shape/)
    // Postgres listens on localhost and admits the role from there alone; clients off the machine come through a forward.
    assert.equal(
      script.includes(
        postgresSection({
          site: 'pool-01.stacks.example.test',
          role: 'r1',
          dbPassword: 'pw'
        })
      ),
      true
    )
    assert.match(script, /^listen_addresses = 'localhost'\nssl = off$/m)
    assert.match(
      script,
      /^host {4}teamstation {2}r1 {2}127\.0\.0\.1\/32 {7}scram-sha-256$/m
    )
    assert.doesNotMatch(
      script,
      /hostssl|^ssl = on$|e2e\.crt|listen_addresses = '\*'/m
    )
    assert.match(script, /^port = 5432$/m)
    assert.match(script, /npm run -s migrate -- up/)
    assert.match(script, /StandardOutput=append:\/srv\/e2e\/log\/api\.log/)
    // The fault server, when the ref has it: its unit, token, Places stand-in and Caddyfile.
    assert.match(script, /^if \[ -f e2e\/faults\/server\.ts \]; then$/m)
    assert.match(
      script,
      /ExecStart=\/opt\/node\/bin\/node -r sucrase\/register e2e\/faults\/server\.ts --listen 127\.0\.0\.1:9200 --target http:\/\/127\.0\.0\.1:9100 --places 127\.0\.0\.1:9300 --token-file \/etc\/teamstation-e2e\/token/
    )
    assert.match(
      script,
      /^printf '%s' 'fault-token' >\/etc\/teamstation-e2e\/token$/m
    )
    // The fault server's unit carries the stack's DATABASE_URL, for its seed route, from a file its group alone reads.
    assert.match(
      script,
      /^printf 'DATABASE_URL=%s\\n' 'postgres:\/\/r1:pw@127\.0\.0\.1:5432\/teamstation' >\/etc\/teamstation-e2e\/faults\.env$/m
    )
    assert.match(script, /^chmod 0640 \/etc\/teamstation-e2e\/faults\.env$/m)
    assert.match(
      script,
      /^EnvironmentFile=\/etc\/teamstation-e2e\/faults\.env\nExecStart=\/opt\/node\/bin\/node -r sucrase\/register e2e\/faults\/server\.ts /m
    )
    assert.doesNotMatch(
      script,
      /EnvironmentFile=[^\n]*\nExecStart=\/opt\/node\/bin\/node lib\/server\/index\.js/
    )
    // The API names each scoreboard socket's worker, for the two-worker scenarios.
    assert.match(
      script,
      /^Environment=TS_E2E_WORKER_HEADER=1\nExecStart=\/opt\/node\/bin\/node lib\/server\/index\.js/m
    )
    // No publisher given, no RTMP rule for one.
    assert.doesNotMatch(script, /ufw allow proto tcp from/)
    assert.match(
      script,
      /echo "services: \$\(curl -fsS --max-time 5 http:\/\/127\.0\.0\.1:9200\/__e2e\/health/
    )
    // The services line runs the stack's own program over the health answer, the ref's serverConfig.json and its stand-ins.
    // With E2E_RUNNING, the brought-up units a start step saw healthy, always read defaulted: the script runs under set -u.
    assert.ok(
      script.includes(
        `| E2E_RUNNING="\${E2E_RUNNING:-}" node -e ${shellQuote(servicesProgram)})"`
      )
    )
    assert.match(script, /baseUrl:"http:\/\/127\.0\.0\.1:9300"/)
    // A ref with stackConfig.ts points the server at its stand-ins, after npm ci and before the schema check.
    const pointed = script.indexOf(
      'node -r sucrase/register e2e/faults/stackConfig.ts serverConfig.json --places 127.0.0.1:9300'
    )
    assert.ok(
      script.indexOf('npm ci --no-audit') < pointed &&
        pointed < script.indexOf('key in asServerConfig.shape')
    )
    assert.match(
      script,
      /^if \[ "\$FAULTS" = yes \] && \[ -f e2e\/faults\/stackConfig\.ts \]; then$/m
    )
    assert.match(
      script,
      /^ {2}cat >\/etc\/caddy\/Caddyfile <<'CADDY'\nfaults \{\}\nCADDY$/m
    )
    assert.match(
      script,
      /^ {2}cat >\/etc\/caddy\/Caddyfile <<'CADDY'\ndirect \{\}\nCADDY$/m
    )
    // With the fault server, Caddy's certificate for the pages stand-in too, before the store is packed to be kept.
    const pagesWait = script.indexOf(
      '--resolve pages.pool-01.stacks.example.test:443:127.0.0.1 https://pages.pool-01.stacks.example.test/'
    )
    assert.ok(
      script.indexOf('--resolve pool-01.stacks.example.test:443:127.0.0.1') <
        pagesWait &&
        pagesWait < script.lastIndexOf('tar -czf /root/caddy-certs.tgz')
    )
    assert.match(
      script,
      /^if \[ "\$FAULTS" = yes \]; then\n {2}# The pages stand-in's certificate too/m
    )
    // A kept archive that does not unpack is dropped and Caddy asks Let's Encrypt; the deploy goes on.
    assert.match(
      script,
      /^ {2}if ! tar -xzf \/root\/caddy-certs\.tgz -C \/var\/lib\/caddy\/\.local\/share\/caddy; then\n {4}echo "the kept certificates did not unpack; Caddy asks Let's Encrypt" >&2\n {4}rm -f \/root\/caddy-certs\.tgz\n {2}fi$/m
    )
    assert.match(
      script,
      /caddy has no certificate for pool-01\.stacks\.example\.test/
    )
    assert.match(
      script,
      /ExecStart=\/opt\/node\/bin\/node lib\/server\/ingest\/main\.js\nRestart/
    )
    assert.match(script, /^KillMode=control-group$/m)
    assert.match(script, /enable --now teamstation teamstation-ingest/)
    assert.match(script, /'it'\\''s'/)
    // No observer user: the bench reads the stack as root through mason ssh.
    assert.doesNotMatch(script, /observer|authorized_keys/)
  })

  it("gives a ref whose schema names analyticsReaderUrl the stack's own analytics reader, a role that reads analytics.events alone", () => {
    const args = {
      site: 'pool-01.stacks.example.test',
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'e2e_20261112_210005',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: { a: 1 },
      caddyfiles: { direct: '', faults: '' }
    }
    assert.doesNotMatch(deployScript(args), /analytics/)
    const script = deployScript({ ...args, readerPassword: 'rpw' })
    assert.equal(readerOf('e2e_20261112_210005'), 'e2e_20261112_210005_reader')
    assert.match(
      script,
      /^host {4}teamstation {2}e2e_20261112_210005_reader {2}127\.0\.0\.1\/32 {2}scram-sha-256$/m
    )
    assert.match(
      script,
      /^if grep -q '\^\[\[:space:\]\]\*analyticsReaderUrl:' src\/server\/serverConfigSchema\.ts; then$/m
    )
    assert.ok(
      script.includes(
        `c.analyticsReaderUrl=process.argv[1];require("fs").writeFileSync(f,JSON.stringify(c,null,2))' 'postgres://e2e_20261112_210005_reader:rpw@127.0.0.1:5432/teamstation'`
      )
    )
    for (const line of [
      "create role e2e_20261112_210005_reader login noinherit password 'rpw';",
      'revoke temp on database teamstation from public;',
      'grant usage on schema analytics to e2e_20261112_210005_reader;',
      'grant select on analytics.events to e2e_20261112_210005_reader;'
    ]) {
      assert.ok(script.includes(`\n${line}\n`), line)
    }
    // Set before the schema check; the role made after migrations, before the API starts.
    const set = script.indexOf('c.analyticsReaderUrl=')
    const made = script.indexOf('create role e2e_20261112_210005_reader')
    assert.ok(set < script.indexOf('key in asServerConfig.shape'))
    assert.ok(
      script.indexOf('npm run -s migrate -- up') < made &&
        made < script.indexOf('enable --now teamstation teamstation-ingest')
    )
    // The config step itself, run as the droplet runs it.
    const at = mkdtempSync(join(tmpdir(), 'e2e-reader-'))
    mkdirSync(join(at, 'src', 'server'), { recursive: true })
    writeFileSync(
      join(at, 'src', 'server', 'serverConfigSchema.ts'),
      'export const asServerConfig = asObject({\n  analyticsReaderUrl: asOptional(asString),\n})\n'
    )
    writeFileSync(
      join(at, 'serverConfig.json'),
      JSON.stringify({ databaseUrl: 'x' })
    )
    const step = script.slice(
      script.indexOf('READER=no'),
      script.indexOf('\nfi\n', script.indexOf('READER=no')) + 4
    )
    execFileSync('bash', ['-c', `set -euo pipefail\n${step}\necho "$READER"`], {
      cwd: at
    })
    assert.deepEqual(
      JSON.parse(readFileSync(join(at, 'serverConfig.json'), 'utf8')),
      {
        databaseUrl: 'x',
        analyticsReaderUrl:
          'postgres://e2e_20261112_210005_reader:rpw@127.0.0.1:5432/teamstation'
      }
    )
    rmSync(at, { recursive: true, force: true })
  })

  it('packs the certificate store again when a file changed as tar read it, five times at most', () => {
    // Run with a tar that fails its first `failures` times, saying what each was asked, and no waiting.
    const pack = failures => {
      const { stdout, status } = spawnSync(
        'bash',
        [
          '-c',
          `set -euo pipefail
tries=0
cd() { :; }
ls() { echo certificates; }
sleep() { :; }
tar() { tries=$((tries + 1)); echo "$*"; [ "$tries" -gt ${failures} ]; }
${PACK_CERTIFICATES}`
        ],
        { encoding: 'utf8' }
      )
      return { packed: status === 0, tries: stdout.trim().split('\n') }
    }
    const once = '-czf /root/caddy-certs.tgz certificates'
    assert.deepEqual(pack(0), { packed: true, tries: [once] })
    assert.deepEqual(pack(2), { packed: true, tries: [once, once, once] })
    assert.deepEqual(pack(9), { packed: false, tries: Array(5).fill(once) })
  })

  it("gives the fault server the dev Space's bucket for the stack-media catalogue, and only a bucket's name", () => {
    const args = {
      site: 'pool-01.stacks.example.test',
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: {},
      caddyfiles: { direct: '', faults: '' }
    }
    assert.match(
      deployScript({ ...args, mediaBucket: 'example-media' }),
      /printf 'E2E_MEDIA_BUCKET=%s\\n' 'example-media' >>\/etc\/teamstation-e2e\/faults\.env\n/
    )
    assert.doesNotMatch(deployScript(args), /E2E_MEDIA_BUCKET/)
    assert.equal(validBucket('example-media'), 'example-media')
    assert.throws(() => validBucket("x'; rm"), /not a Spaces bucket/)
    assert.throws(() => validBucket(undefined), /not a Spaces bucket/)
  })

  it("points jev at the Places stand-in only when the ref's schema names jev", () => {
    const script = deployScript({
      site: 'pool-01.stacks.example.test',
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: { a: 1 },
      caddyfiles: { direct: 'direct {}', faults: 'faults {}' }
    })
    const start = script.indexOf('FAULTS=no\n')
    const block = script.slice(
      start,
      script.indexOf('echo "faults: $FAULTS"', start)
    )
    const configOf = schema => {
      const dir = mkdtempSync(join(tmpdir(), 'e2e-stack-jev-'))
      try {
        mkdirSync(join(dir, 'e2e', 'faults'), { recursive: true })
        mkdirSync(join(dir, 'src', 'server'), { recursive: true })
        writeFileSync(join(dir, 'e2e', 'faults', 'server.ts'), '')
        writeFileSync(
          join(dir, 'src', 'server', 'serverConfigSchema.ts'),
          schema
        )
        writeFileSync(join(dir, 'serverConfig.json'), '{"a":1}')
        execFileSync('bash', ['-euo', 'pipefail', '-c', block], { cwd: dir })
        return JSON.parse(readFileSync(join(dir, 'serverConfig.json'), 'utf8'))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    const withJev = configOf(
      'export const asServerConfig = asObject({\n  jev: asOptional(\n    asObject({ baseUrl: asOptional(asString) })\n  )\n})\n'
    )
    assert.deepEqual(withJev.jev, { baseUrl: 'http://127.0.0.1:9300' })
    assert.deepEqual(withJev.googlePlaces, {
      apiKey: 'stub',
      baseUrl: 'http://127.0.0.1:9300'
    })
    const withoutJev = configOf(
      'export const asServerConfig = asObject({\n  // no jevKey here\n  googlePlaces: asOptional(asObject({}))\n})\n'
    )
    assert.equal(withoutJev.jev, undefined)
    assert.deepEqual(withoutJev.googlePlaces, {
      apiKey: 'stub',
      baseUrl: 'http://127.0.0.1:9300'
    })
  })

  it("serves the API and the site with production's snippets on its own paths", () => {
    const caddyfile = caddyfileOf('pool-01.stacks.example.test')
    assert.match(caddyfile, /^\(teamstationApi\) \{$/m)
    assert.match(caddyfile, /forward_auth 127\.0\.0\.1:\{args\[0\]\}/)
    assert.match(
      caddyfile,
      /^\timport teamstationApi 9100 \/srv\/e2e\/media\n\t# .*\n\timport siteAppLinkPaths 9100\n\timport teamstationSite \/srv\/e2e\/app\/dist\n\}$/m
    )
    // Production's app-link paths, from the deploy Caddyfile, ahead of the site: /tv-login answers from the server, not the web app.
    assert.match(
      caddyfile,
      /^\(siteAppLinkPaths\) \{\n\thandle \/\.well-known\/apple-app-site-association \{/m
    )
    assert.match(
      caddyfile,
      /^\thandle \/tv-login \{\n\t\treverse_proxy 127\.0\.0\.1:\{args\[0\]\}\n\t\}/m
    )
    assert.match(
      caddyfile,
      /^pool-01\.stacks\.example\.test \{\n\timport securityHeaders "max-age=31536000; includeSubDomains"\n.*\n\ttls \{\n\t\tissuer acme \{\n\t\t\tdisable_tlsalpn_challenge\n/m
    )
    // The stack sends production's security headers, from the stress copy of the snippet.
    assert.match(
      caddyfile,
      /^\(securityHeaders\) \{\n\theader \{\n\t\tdefer\n/m
    )
    assert.match(
      caddyfile,
      /^\{\n\tlog \{\n\t\toutput file \/var\/log\/caddy\/caddy\.log\n/m
    )
    assert.match(
      caddyfile,
      /^\t\}\n\tkey_type rsa2048\n\tpreferred_chains \{\n\t\troot_common_name "ISRG Root X1"\n\t\}\n\}\n/m
    )
    assert.doesNotMatch(caddyfile, /__e2e/)
    // Through the fault server, which also answers its control routes.
    const faulted = caddyfileOf('pool-01.stacks.example.test', FAULT_PORT)
    assert.match(
      faulted,
      /^\thandle \/__e2e\/\* \{\n\t\treverse_proxy 127\.0\.0\.1:9200\n\t\}\n\timport teamstationApi 9200 /m
    )
    assert.match(faulted, /^\timport siteAppLinkPaths 9200$/m)
    assert.throws(
      () =>
        caddyfileOf(
          'x',
          9100,
          undefined,
          null,
          'pages.x.stacks.example.test',
          'nothing'
        ),
      /the deploy Caddyfile has no \(siteAppLinkPaths\) snippet/
    )
    assert.throws(
      () => caddyfileOf('x', 9100, 'nothing'),
      /no \(securityHeaders\) snippet/
    )
    // The publisher's routes, to its replay server on the private network, ahead of the fault server's.
    // The pages stand-in: a label on the stack's own name, on 443, to the fault server, marked as the pages site.
    assert.equal(pagesSiteOf('pool-01'), 'pages.pool-01.stacks.example.test')
    assert.match(
      faulted,
      /^pages\.pool-01\.stacks\.example\.test \{\n\t# .*\n\ttls \{\n\t\tissuer acme \{\n\t\t\tdisable_tlsalpn_challenge\n\t\t\}\n\t\}\n\treverse_proxy 127\.0\.0\.1:9200 \{\n\t\theader_up X-E2E-Site pages\n\t\}\n\}$/m
    )
    assert.doesNotMatch(faulted, /:8443/)
    // Without the fault server, no pages stand-in.
    assert.doesNotMatch(caddyfile, /^pages\./m)
    assert.match(
      caddyfileOf(
        'pool-07.stacks.example.test',
        FAULT_PORT,
        undefined,
        null,
        'pages.pool-07.stacks.example.test'
      ),
      /^pool-07\.stacks\.example\.test \{$/m
    )
    const replayed = caddyfileOf(
      'pool-01.stacks.example.test',
      FAULT_PORT,
      undefined,
      '10.20.0.5:9400'
    )
    assert.match(
      replayed,
      /^\thandle \/__e2e\/publishers\* \{\n\t\treverse_proxy 10\.20\.0\.5:9400\n\t\}\n\thandle \/__e2e\/\* \{/m
    )
    // The restart-api route, to the restarter, ahead of the rest of the fault server's.
    assert.match(
      replayed,
      /^\thandle \/__e2e\/restart-api \{\n\t\treverse_proxy 127\.0\.0\.1:9500\n\t\}\n\thandle \/__e2e\/store \{\n\t\treverse_proxy 127\.0\.0\.1:9500\n\t\}\n\thandle \/__e2e\/publishers\* \{/m
    )
    assert.match(
      faulted,
      /^\thandle \/__e2e\/restart-api \{\n\t\treverse_proxy 127\.0\.0\.1:9500\n\t\}\n\thandle \/__e2e\/store \{\n\t\treverse_proxy 127\.0\.0\.1:9500\n\t\}\n\thandle \/__e2e\/\* \{/m
    )
    assert.equal(RESTART_PORT, 9500)
  })

  it("serves restart-api from root's restarter, with the fault token, when the ref has the fault server", () => {
    const script = deployScript({
      site: 'pool-01.stacks.example.test',
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: { a: 1 },
      caddyfiles: { direct: 'direct {}', faults: 'faults {}' },
      restarter: '// the restarter\n'
    })
    const faults = script.indexOf(
      'if [ "$FAULTS" = yes ]; then\n  step "the fault server'
    )
    const route = script.indexOf('step "the restart-api route"')
    assert.ok(
      faults > 0 && faults < route && route < script.indexOf('step "caddy"'),
      "inside the fault server's block, before Caddy"
    )
    assert.match(
      script,
      /^ {2}cat >\/opt\/teamstation-e2e\/restarter\.mjs <<'RESTARTER'\n\/\/ the restarter\nRESTARTER$/m
    )
    assert.match(
      script,
      /^ {2}systemctl enable --now teamstation-e2e-restarter$/m
    )
    assert.match(
      script,
      /^ {2}healthy http:\/\/127\.0\.0\.1:9500\/health \|\| /m
    )
    // Its unit is root's (no User=), and names the token, the API's unit and its health endpoint.
    const unit = restarterUnitOf()
    assert.ok(script.includes(unit))
    assert.doesNotMatch(unit, /^User=/m)
    assert.match(
      unit,
      /^ExecStart=\/opt\/node\/bin\/node \/opt\/teamstation-e2e\/restarter\.mjs --listen 127\.0\.0\.1:9500 --token-file \/etc\/teamstation-e2e\/token --unit teamstation --health http:\/\/127\.0\.0\.1:9100\/api\/v1\/health$/m
    )
    // By default the deploy carries this repository's restarter, which holds no line its heredoc would end at.
    assert.equal(
      RESTARTER.source,
      readFileSync(new URL('./restarter.mjs', import.meta.url), 'utf8')
    )
    assert.doesNotMatch(RESTARTER.source, /^RESTARTER$/m)
    const real = deployScript({
      site: 'pool-01.stacks.example.test',
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: {},
      caddyfiles: { direct: '', faults: '' }
    })
    assert.ok(real.includes(`<<'RESTARTER'\n${RESTARTER.source}RESTARTER\n`))
    // Its journal comes back with the stack's logs.
    assert.ok(UNITS.includes('teamstation-e2e-restarter'))
  })

  it('refuses a ledger naming anything not its own', () => {
    assert.throws(
      () => guardLedger({ id: 'stress-1', resources: {} }),
      /not an e2e-stack id/
    )
    assert.throws(
      () =>
        guardLedger({ id: ID, resources: { machine: { name: 'daily-1' } } }),
      /refusing to remove daily-1/
    )
    assert.throws(
      () =>
        guardLedger({
          id: ID,
          resources: { space: { name: 'someone-elses-space' } }
        }),
      /refusing to remove someone-elses-space/
    )
    assert.throws(
      () =>
        guardLedger({
          id: ID,
          resources: { machine: { name: ID, pool: 'pool-33' } }
        }),
      /refusing the machine of pool-33: not a pool name/
    )
    guardLedger({
      id: ID,
      resources: {
        machine: { name: ID, pool: 'pool-16' },
        publisher: { name: `${ID}-pub` },
        space: { name: ID }
      }
    })
  })

  it('counts a run as going on while its process lives, or for a while on another machine', () => {
    const ctx = {
      host: 'bench',
      pid: 1,
      alive: pid => pid === 7,
      now: () => NOW
    }
    assert.equal(isLive({ state: 'up' }, ctx), true)
    assert.equal(isLive({ state: 'removed' }, ctx), false)
    assert.equal(
      isLive({ state: 'creating', host: 'bench', pid: 7 }, ctx),
      true
    )
    assert.equal(
      isLive({ state: 'creating', host: 'bench', pid: 8 }, ctx),
      false
    )
    assert.equal(
      isLive({ state: 'removing', host: 'bench', pid: 1 }, ctx),
      false
    )
    assert.equal(
      isLive(
        { state: 'creating', host: 'other', createdAt: '2026-11-12T20:00:00Z' },
        ctx
      ),
      true
    )
    assert.equal(
      isLive(
        { state: 'creating', host: 'other', createdAt: '2026-11-12T10:00:00Z' },
        ctx
      ),
      false
    )
    // A sweep brings several stacks up in one process: each counts as live to the others' reaps.
    assert.equal(
      isLive(
        { state: 'creating', host: 'bench', pid: 1 },
        { ...ctx, ownLive: true }
      ),
      true
    )
    assert.equal(contextOf({ ownLive: true }).ownLive, true)
    assert.equal(contextOf({}).ownLive, false)
  })
})

describe('the services a stack supplies', () => {
  const standInConfig = {
    dictation: {
      apiKey: 'stub',
      baseUrl: 'http://127.0.0.1:9301/v1',
      sttUrl: 'ws://127.0.0.1:9302/v1/stt'
    }
  }

  it("adds dictation-model when the ref's stand-ins answer dictation on the loopback, beside what the fault server names", () => {
    assert.deepEqual(
      stackServices(
        { ok: true, services: ['mail-capture', 7] },
        standInConfig,
        true
      ),
      ['mail-capture', 'dictation-model']
    )
    assert.deepEqual(stackServices({ ok: true }, standInConfig, true), [
      'dictation-model'
    ])
    assert.deepEqual(
      stackServices({ services: ['dictation-model'] }, standInConfig, true),
      ['dictation-model']
    )
  })

  it('leaves dictation-model out without the stand-ins, or when dictation goes to a real model', () => {
    assert.deepEqual(stackServices({ ok: true }, standInConfig, false), [])
    assert.deepEqual(
      stackServices(
        { ok: true },
        {
          dictation: {
            baseUrl: 'https://api.x.ai/v1',
            sttUrl: 'wss://api.x.ai/v1/stt'
          }
        },
        true
      ),
      []
    )
    assert.deepEqual(
      stackServices(
        { ok: true },
        { dictation: { baseUrl: 'http://127.0.0.1:9301/v1' } },
        true
      ),
      []
    )
    assert.deepEqual(stackServices(undefined, undefined, true), [])
    assert.deepEqual(stackServices({ services: 'mail-capture' }, {}, false), [])
  })

  it("adds real-dictation, and not dictation-model, when dictation is xAI's own with a key, whatever its Anthropic entry", () => {
    const real = serviceSections([REAL_DICTATION], DICTATION_KEYS)
    assert.deepEqual(
      stackServices({ ok: true, services: ['mail-capture'] }, real, true),
      ['mail-capture', REAL_DICTATION]
    )
    assert.deepEqual(stackServices({ ok: true }, real, false), [REAL_DICTATION])
    const { anthropic, ...xaiAlone } = real.dictation
    assert.deepEqual(anthropic, { apiKey: ANTHROPIC_KEY })
    for (const entry of [
      undefined,
      { apiKey: 'stub', baseUrl: 'http://127.0.0.1:9301/v1' }
    ])
      assert.deepEqual(
        stackServices(
          {},
          { dictation: { ...xaiAlone, anthropic: entry } },
          true
        ),
        [REAL_DICTATION]
      )
    // The stand-ins' placeholder, no key, or another host is no real dictation.
    for (const apiKey of ['stub', '', undefined])
      assert.deepEqual(
        stackServices({}, { dictation: { ...XAI_DICTATION, apiKey } }, true),
        []
      )
    assert.deepEqual(
      stackServices(
        {},
        {
          dictation: {
            ...XAI_DICTATION,
            apiKey: SPEECH_KEY,
            baseUrl: 'https://api.example.test/v1'
          }
        },
        true
      ),
      []
    )
    assert.deepEqual(stackServices({}, standInConfig, true), [
      'dictation-model'
    ])
  })

  it('adds google-maps when googleMaps.webApiKey is a key, beside real-dictation when both are there', () => {
    assert.deepEqual(
      stackServices(
        { ok: true, services: ['mail-capture'] },
        { googleMaps: { webApiKey: MAPS_KEY } },
        true
      ),
      ['mail-capture', GOOGLE_MAPS]
    )
    assert.deepEqual(
      stackServices(
        {},
        { ...standInConfig, googleMaps: { webApiKey: MAPS_KEY } },
        true
      ),
      ['dictation-model', GOOGLE_MAPS]
    )
    const both = serviceSections([REAL_DICTATION, GOOGLE_MAPS], {
      ...DICTATION_KEYS,
      googleMaps: MAPS_KEY
    })
    assert.deepEqual(stackServices({}, both, true), [
      REAL_DICTATION,
      GOOGLE_MAPS
    ])
    // The placeholder, no key, a key that is not a string, or no section is no Google map.
    for (const googleMaps of [
      { webApiKey: 'stub' },
      { webApiKey: '' },
      { webApiKey: 7 },
      {},
      null
    ])
      assert.deepEqual(stackServices({}, { googleMaps }, true), [])
  })

  it('picks only the secrets a brought-up service needs, and names the one missing', () => {
    assert.deepEqual(SERVICE_SECRETS, {
      [REAL_DICTATION]: ['speech', 'anthropic'],
      [GOOGLE_MAPS]: ['googleMaps'],
      [REAL_MODEL]: ['anthropic'],
      [REAL_PUSH]: ['apns'],
      [STACK_BUILDS]: [],
      [LOG_COLLECTOR]: [],
      [VIEWPORT_PROBE]: [],
      [STREAM_PUBLISHER]: [],
      [RTMP_BENCH]: []
    })
    // The streaming services need no secret, and make no section.
    assert.deepEqual(serviceSecrets([STREAM_PUBLISHER, RTMP_BENCH], {}), {})
    assert.deepEqual(serviceSections([STREAM_PUBLISHER, RTMP_BENCH], {}), {})
    assert.deepEqual(
      serviceSecrets([GOOGLE_MAPS, REAL_DICTATION], {
        ...DICTATION_KEYS,
        googleMaps: MAPS_KEY,
        jev: 'jev-key-value-55'
      }),
      { googleMaps: MAPS_KEY, ...DICTATION_KEYS }
    )
    assert.throws(
      () =>
        serviceSecrets([GOOGLE_MAPS], { speech: SPEECH_KEY, googleMaps: '' }),
      /^Blocked: google-maps needs the caller's googleMaps secret, which was not supplied$/
    )
    assert.deepEqual(
      serviceSecrets([GOOGLE_MAPS], {
        ...DICTATION_KEYS,
        googleMaps: MAPS_KEY
      }),
      { googleMaps: MAPS_KEY }
    )
    assert.deepEqual(
      serviceSecrets([REAL_DICTATION, 'mail-capture'], {
        ...DICTATION_KEYS,
        jev: 'jev-key-value-55'
      }),
      DICTATION_KEYS
    )
    assert.throws(
      () =>
        serviceSecrets([REAL_DICTATION], {
          speech: SPEECH_KEY,
          jev: 'jev-key-value-55'
        }),
      /^Blocked: real-dictation needs the caller's anthropic secret, which was not supplied$/
    )
    assert.deepEqual(
      serviceSecrets(['mail-capture', 'dictation-model'], {}),
      {}
    )
    assert.deepEqual(serviceSecrets(undefined), {})
    assert.throws(
      () => serviceSecrets([REAL_DICTATION], { jev: 'jev-key-value-55' }),
      /^Blocked: real-dictation needs the caller's speech secret, which was not supplied$/
    )
  })

  it("puts xAI's dictation back over the stand-ins and Google's map key in on the droplet, printing nothing, and a stack without them keeps the stand-ins", () => {
    const sections = serviceSections([REAL_DICTATION, GOOGLE_MAPS], {
      ...DICTATION_KEYS,
      googleMaps: MAPS_KEY
    })
    const args = {
      site: 'pool-01.stacks.example.test',
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      benchIp: BENCH,
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      caddyfiles: { direct: 'd {}', faults: 'f {}' },
      observerKeys: 'ssh-ed25519 K mac'
    }
    const plain = deployScript({
      ...args,
      serverConfig: serverConfigOf({
        site: args.site,
        space: {
          name: 'b',
          region: 'sfo3',
          endpoint: 'https://sfo3.digitaloceanspaces.com',
          accessKeyId: 'A',
          secretAccessKey: 'S'
        },
        role: 'r',
        dbPassword: 'p',
        secrets: { session: 's', media: 'm', deviceEventControl: 'd' }
      })
    })
    // Without it: no dictation of its own, and no step over the stand-ins.
    assert.doesNotMatch(plain, /<<'SECTIONS'|brought up with"/)
    assert.equal(
      /cat >serverConfig\.json <<'CONFIG'\n[\s\S]*?"(dictation|googleMaps)"[\s\S]*?\nCONFIG\n/.test(
        plain
      ),
      false
    )
    assert.equal(serviceSectionsStep({}), '')
    const script = deployScript({
      ...args,
      serverConfig: { a: 1, ...sections },
      sections
    })
    assert.ok(script.includes(serviceSectionsStep(sections)))
    const dir = mkdtempSync(join(tmpdir(), 'stack-real-dictation-'))
    try {
      mkdirSync(join(dir, 'e2e', 'faults'), { recursive: true })
      writeFileSync(join(dir, 'e2e', 'faults', 'standIns.ts'), '')
      // As stackConfig.ts leaves it: every model on the stand-ins.
      writeFileSync(
        join(dir, 'serverConfig.json'),
        JSON.stringify({
          tess: { apiKey: 'stub', baseUrl: 'http://127.0.0.1:9301/v1' },
          dictation: {
            ...standInConfig.dictation,
            anthropic: { apiKey: 'stub', baseUrl: 'http://127.0.0.1:9301/v1' }
          }
        })
      )
      const printed = execFileSync(
        'bash',
        [
          '-euo',
          'pipefail',
          '-c',
          `step() { printf '== %s\\n' "$*"; }\n${serviceSectionsStep(sections)}`
        ],
        { cwd: dir, encoding: 'utf8' }
      )
      assert.equal(
        printed,
        "== serverConfig.json's dictation, speech, googleMaps for the services the stack is brought up with\n"
      )
      const config = JSON.parse(
        readFileSync(join(dir, 'serverConfig.json'), 'utf8')
      )
      // The stand-ins' whole dictation is replaced: their placeholder Anthropic entry, loopback baseUrl and all, is gone.
      assert.deepEqual(config.dictation, {
        apiKey: SPEECH_KEY,
        baseUrl: 'https://api.x.ai/v1',
        sttUrl: 'wss://api.x.ai/v1/stt',
        anthropic: { apiKey: ANTHROPIC_KEY }
      })
      assert.deepEqual(config.googleMaps, { webApiKey: MAPS_KEY })
      assert.deepEqual(config.tess, {
        apiKey: 'stub',
        baseUrl: 'http://127.0.0.1:9301/v1'
      })
      // The services line the droplet then prints, and the runner reads.
      const line = execFileSync(process.execPath, ['-e', servicesProgram], {
        cwd: dir,
        input: '{"ok":true,"services":["mail-capture"]}',
        encoding: 'utf8'
      })
      assert.equal(
        [SPEECH_KEY, ANTHROPIC_KEY, MAPS_KEY].some(key => line.includes(key)),
        false
      )
      assert.deepEqual(servicesIn(`services: ${line}`), [
        'mail-capture',
        REAL_DICTATION,
        GOOGLE_MAPS
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("runs on its own, as the deploy script does, in the ref's checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), 'stack-services-'))
    try {
      const run = (health, files) => {
        for (const [name, text] of Object.entries(files)) {
          mkdirSync(join(dir, name, '..'), { recursive: true })
          writeFileSync(join(dir, name), text)
        }
        return JSON.parse(
          execFileSync(process.execPath, ['-e', servicesProgram], {
            cwd: dir,
            input: health,
            encoding: 'utf8'
          })
        )
      }
      assert.deepEqual(run('not json', {}), [])
      assert.deepEqual(
        run('{"ok":true,"services":["push-capture"]}', {
          'serverConfig.json': JSON.stringify(standInConfig)
        }),
        ['push-capture']
      )
      assert.deepEqual(
        run('{"ok":true,"services":["push-capture"]}', {
          'e2e/faults/standIns.ts': ''
        }),
        ['push-capture', 'dictation-model']
      )
      writeFileSync(join(dir, 'serverConfig.json'), 'not json')
      assert.deepEqual(run('', {}), [])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the services a stack is brought up with, on the machine', () => {
  const SITE = 'pool-01.teamstation.app'
  const render = services =>
    deployScript({
      site: SITE,
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: {},
      services,
      caddyfiles: { direct: 'direct {}', faults: 'faults {}' }
    })
  const SERVICES_LINE = '  echo "services: '
  const AFTER_RESTARTER =
    '  healthy http://127.0.0.1:9500/health || { journalctl -u teamstation-e2e-restarter -n 30 --no-pager; exit 1; }\n'
  /** Runs shell text the way the deploy does (bash, set -euo pipefail), E2E_RUNNING unset, with the machine's commands stubbed. */
  const runShell = (text, cwd) =>
    execFileSync(
      'bash',
      [
        '-c',
        `set -euo pipefail
step() { printf '== %s\\n' "$*"; }
systemctl() { :; }
journalctl() { :; }
healthy() { return 0; }
curl() { printf '%s' '{"ok":true,"services":["mail-capture"]}'; }
${text}`
      ],
      { cwd, env: { PATH: process.env.PATH }, encoding: 'utf8' }
    )

  it("keys a sweep only on the services that need a secret of the caller's", () => {
    assert.deepEqual(
      keyedServices([
        STACK_BUILDS,
        REAL_MODEL,
        LOG_COLLECTOR,
        VIEWPORT_PROBE,
        GOOGLE_MAPS,
        REAL_DICTATION,
        'mail-capture'
      ]),
      [REAL_MODEL, GOOGLE_MAPS, REAL_DICTATION]
    )
    assert.deepEqual(
      keyedServices([STACK_BUILDS, LOG_COLLECTOR, VIEWPORT_PROBE]),
      []
    )
    assert.deepEqual(serviceSecrets([VIEWPORT_PROBE], {}), {})
    // The streaming services need no secret, and still make a sweep's stack of their own.
    assert.deepEqual(
      keyedServices([STACK_BUILDS, STREAM_PUBLISHER, RTMP_BENCH]),
      [STREAM_PUBLISHER, RTMP_BENCH]
    )
    assert.deepEqual(keyedServices(undefined), [])
    assert.deepEqual(
      serviceSecrets([REAL_MODEL], { anthropic: ANTHROPIC_KEY }),
      { anthropic: ANTHROPIC_KEY }
    )
    assert.throws(
      () => serviceSecrets([REAL_MODEL], {}),
      /^Blocked: real-model needs the caller's anthropic secret, which was not supplied$/
    )
  })

  it('renders a stack without services as before but for the services line, which stays where it was, and with services runs their steps in order', () => {
    const plain = render([])
    assert.equal(render(undefined), plain)
    // No service with a start (real-dictation, google-maps, real-model): the services line where it was, before the restart-api route.
    for (const services of [
      [],
      [REAL_DICTATION],
      [GOOGLE_MAPS],
      [REAL_MODEL]
    ]) {
      const script = render(services)
      assert.ok(
        script.indexOf(SERVICES_LINE) <
          script.indexOf('step "the restart-api route"'),
        services.join()
      )
      assert.equal(script.split(SERVICES_LINE).length, 2)
      assert.doesNotMatch(script, /E2E_RUNNING="\$\{E2E_RUNNING:-\} /)
    }
    assert.doesNotMatch(
      plain,
      /viewportProbe|step "viewport-probe|step "the viewport probe|step "stack-builds|step "log-collector|<<'BUILDER'|npm run build\.logs|TS_SENTRY_DSN=|\/srv\/e2e\/web|step "the stack builder|step "the log collector/
    )
    const both = render([STACK_BUILDS, LOG_COLLECTOR, REAL_MODEL])
    assert.doesNotThrow(() => execFileSync('bash', ['-n'], { input: both }))
    // Their prepares after build.web and before the migrations; their starts after the restarter, then the services line, inside the fault server's block.
    const at = text => both.indexOf(text)
    assert.ok(
      at('npm run build.web') < at('step "stack-builds: ') &&
        at('step "stack-builds: ') < at('step "log-collector: ') &&
        at('step "log-collector: ') < at('step "migrate"')
    )
    assert.ok(
      at(AFTER_RESTARTER) < at('  step "the stack builder"') &&
        at('  step "the stack builder"') < at('  step "the log collector"') &&
        at('  step "the log collector"') < at(SERVICES_LINE)
    )
    assert.ok(at(SERVICES_LINE) < at('\nfi\n\nstep "caddy"'))
    assert.equal(both.split(SERVICES_LINE).length, 2)
    assert.ok(
      both.indexOf(
        'teamstation-e2e-builder',
        at('  step "the stack builder"')
      ) < at(SERVICES_LINE)
    )
    assert.ok(
      both.indexOf('teamstation-e2e-logs', at('  step "the log collector"')) <
        at(SERVICES_LINE)
    )
    // Only stack-builds: its start alone, then the line.
    const builds = render([STACK_BUILDS])
    assert.ok(
      builds.indexOf('  step "the stack builder"') <
        builds.indexOf(SERVICES_LINE)
    )
    assert.equal(builds.includes('step "the log collector"'), false)
    assert.equal(builds.includes('TS_SENTRY_DSN='), false)
    assert.doesNotMatch(builderUnitOf({ sha: SHA }), /--dsn/)
    assert.ok(builds.includes(builderUnitOf({ sha: SHA })))
  })

  it('prints the services line with E2E_RUNNING unset and no start, as the base did', () => {
    const plain = render([])
    const line = plain.slice(
      plain.indexOf(SERVICES_LINE),
      plain.indexOf('  step "the restart-api route"')
    )
    const dir = mkdtempSync(join(tmpdir(), 'stack-services-line-'))
    try {
      assert.equal(runShell(line, dir), 'services: ["mail-capture"]\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("runs stack-builds' and log-collector's starts as rendered, then the services line, under set -u with E2E_RUNNING unset, and reports both", () => {
    const script = render([STACK_BUILDS, LOG_COLLECTOR])
    const starts = script.slice(
      script.indexOf(AFTER_RESTARTER) + AFTER_RESTARTER.length,
      script.indexOf('\nfi\n\nstep "caddy"')
    )
    assert.ok(starts.startsWith('  step "the stack builder"'))
    const dir = mkdtempSync(join(tmpdir(), 'stack-starts-'))
    try {
      assert.equal(
        runShell(starts, dir),
        '== the stack builder\n== the log collector\nservices: ["mail-capture","stack-builds","log-collector"]\n'
      )
      // A unit that never answers its health ends the deploy, and its name is never added.
      assert.throws(
        () => runShell(`healthy() { return 1; }\n${starts}`, dir),
        /Command failed/
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stages the viewport probe pages in the web build just made, before the checkout goes to the service user, and starts no unit for them', () => {
    const script = render([VIEWPORT_PROBE])
    assert.doesNotThrow(() => execFileSync('bash', ['-n'], { input: script }))
    const order = [
      ' npm run build.web\n',
      'node e2e/fixtures/viewportProbe/stage.mjs dist\n',
      'chown -R teamstation:teamstation /srv/e2e/app\n',
      'step "migrate"',
      AFTER_RESTARTER,
      '  step "the viewport probe pages"',
      SERVICES_LINE,
      '\nfi\n\nstep "caddy"'
    ].map(text => {
      assert.equal(script.split(text).length, 2, text)
      return script.indexOf(text)
    })
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b)
    )
    // Its own two steps and where the services line stands are all it adds.
    const plain = render([])
    const line = plain.slice(
      plain.indexOf('  # The services the stack supplies'),
      plain.indexOf('  step "the restart-api route"')
    )
    assert.equal(
      script
        .replace(VIEWPORT_PROBE_PREPARE, '')
        .replace(VIEWPORT_PROBE_START, '')
        .replace(line, ''),
      plain.replace(line, '')
    )
  })

  it("reports viewport-probe only when the scoring page is the probe's, and ends the deploy when it is missing or the app's own index", () => {
    const script = render([VIEWPORT_PROBE])
    const start = script.slice(
      script.indexOf(AFTER_RESTARTER) + AFTER_RESTARTER.length,
      script.indexOf('\nfi\n\nstep "caddy"')
    )
    assert.ok(start.startsWith('  step "the viewport probe pages"'))
    const dir = mkdtempSync(join(tmpdir(), 'stack-probe-'))
    const page = join(dir, 'dist', 'viewportProbe', 'scoring.html')
    const refused = error => {
      assert.match(
        error.stderr,
        /^viewport-probe: dist\/viewportProbe\/scoring\.html is not the probe's page$/m
      )
      assert.doesNotMatch(error.stdout, /services: /)
      return true
    }
    try {
      assert.throws(() => runShell(start, dir), refused)
      const index =
        '<!DOCTYPE html><html><body><script defer src="/app-0abc.js"></script></body></html>'
      mkdirSync(join(dir, 'dist', 'viewportProbe'), { recursive: true })
      writeFileSync(page, index)
      assert.throws(() => runShell(start, dir), refused)
      // The page the ref's own stage.mjs makes of that index.
      writeFileSync(join(dir, 'dist', 'index.html'), index)
      execFileSync(process.execPath, [
        fileURLToPath(
          new URL('../../fixtures/viewportProbe/stage.mjs', import.meta.url)
        ),
        join(dir, 'dist')
      ])
      assert.equal(
        runShell(start, dir),
        '== the viewport probe pages\nservices: ["mail-capture","viewport-probe"]\n'
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("gives the builder the deploy's build environment as root, no ProtectHome, and the stack's DSN only when its build.web had one", () => {
    const unit = builderUnitOf({ sha: SHA, dsn: dsnOf(SITE) })
    assert.match(
      unit,
      /^Environment=RUSTUP_HOME=\/opt\/rust\/rustup CARGO_HOME=\/opt\/rust\/cargo HOME=\/root PATH=\/opt\/rust\/cargo\/bin:\/opt\/node\/bin:\/usr\/local\/sbin:\/usr\/local\/bin:\/usr\/sbin:\/usr\/bin:\/sbin:\/bin$/m
    )
    // The values the deploy script exports.
    const exported = render([])
    assert.ok(
      exported.includes(
        `export RUSTUP_HOME=${BUILD_ENVIRONMENT.RUSTUP_HOME} CARGO_HOME=${BUILD_ENVIRONMENT.CARGO_HOME}\n`
      )
    )
    assert.ok(
      exported.includes('export PATH=/opt/rust/cargo/bin:/opt/node/bin:$PATH\n')
    )
    assert.ok(
      BUILD_ENVIRONMENT.PATH.startsWith('/opt/rust/cargo/bin:/opt/node/bin:')
    )
    assert.doesNotMatch(unit, /ProtectHome|^User=/m)
    assert.match(
      unit,
      new RegExp(
        `^ExecStart=/opt/node/bin/node /opt/teamstation-e2e/builder\\.mjs --listen 127\\.0\\.0\\.1:9600 --token-file /etc/teamstation-e2e/token --root /srv/e2e --app /srv/e2e/app --repository https://github\\.com/TeamStationApp/teamstation\\.git --sha ${SHA} --unit teamstation --health http://127\\.0\\.0\\.1:9100/api/v1/health --api-log /srv/e2e/log/api\\.log --dsn https://develop@pool-01\\.teamstation\\.app/102$`,
        'm'
      )
    )
    for (const dsn of [undefined, ''])
      assert.doesNotMatch(builderUnitOf({ sha: SHA, dsn }), /--dsn/)
    // Its prepare: the web root linked to the ref's dist, the builds' directory, the builder beside the restarter, its unit; the DSN the deploy's build.web had.
    const builds = render([STACK_BUILDS])
    assert.match(builds, /^ln -sfn \/srv\/e2e\/app\/dist \/srv\/e2e\/web$/m)
    assert.match(
      builds,
      /^install -d -m 0750 -o teamstation -g teamstation \/srv\/e2e\/builds$/m
    )
    assert.ok(builds.includes(builderUnitOf({ sha: SHA, dsn: undefined })))
    assert.ok(
      render([STACK_BUILDS, LOG_COLLECTOR]).includes(
        builderUnitOf({ sha: SHA, dsn: dsnOf(SITE) })
      )
    )
    assert.doesNotMatch(BUILDER.source, /^BUILDER$/m)
    assert.equal(
      BUILDER.source,
      readFileSync(new URL('./builder.mjs', import.meta.url), 'utf8')
    )
    assert.ok(UNITS.includes(BUILDER.unit) && UNITS.includes(COLLECTOR.unit))
  })

  it("gives log-collector its bundle, its stand-in's certificate for 127.0.0.1, both configs, its unit and the stack's DSN", () => {
    const script = render([LOG_COLLECTOR])
    assert.match(script, /^npm run build\.logs$/m)
    assert.match(
      script,
      /^openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 -subj \/CN=127\.0\.0\.1 -addext subjectAltName=IP:127\.0\.0\.1 -keyout \/srv\/e2e\/logs\/search\.key -out \/srv\/e2e\/logs\/search\.crt 2>\/dev\/null$/m
    )
    assert.ok(
      script.includes(
        `node -e ${shellQuote(collectorConfigProgram(SITE))} /srv/e2e/logs\n`
      )
    )
    assert.match(
      script,
      /^Environment=TS_LOG_CONFIG=\/srv\/e2e\/logs\/config\.json\nExecStart=\/opt\/node\/bin\/node lib\/logServer\/current\.cjs$/m
    )
    assert.match(
      script,
      /^StandardOutput=append:\/srv\/e2e\/log\/collector\.log$/m
    )
    assert.deepEqual(webEnvOf([LOG_COLLECTOR, STACK_BUILDS], { site: SITE }), {
      TS_SENTRY_DSN: 'https://develop@pool-01.teamstation.app/102'
    })
    assert.deepEqual(webEnvOf([REAL_MODEL]), {})
    // The configs, written as the deploy writes them, in a directory of the test's own.
    const dir = mkdtempSync(join(tmpdir(), 'stack-collector-'))
    try {
      writeFileSync(
        join(dir, 'search.crt'),
        '-----BEGIN CERTIFICATE-----\nmade up\n-----END CERTIFICATE-----\n'
      )
      const printed = execFileSync(
        process.execPath,
        ['-e', collectorConfigProgram(SITE), dir],
        { encoding: 'utf8' }
      )
      assert.equal(printed, '')
      const search = JSON.parse(readFileSync(join(dir, 'search.json'), 'utf8'))
      const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
      assert.deepEqual(
        { ...search, password: 'p' },
        {
          listen: '127.0.0.1:9701',
          cert: `${dir}/search.crt`,
          key: `${dir}/search.key`,
          username: 'e2e',
          password: 'p',
          dir: `${dir}/search`
        }
      )
      assert.match(search.password, /^[0-9a-f]{32}$/)
      assert.match(config.readToken, /^[0-9a-f]{48}$/)
      assert.deepEqual(
        { ...config, readToken: 't' },
        {
          host: '127.0.0.1',
          port: 9700,
          spool: `${dir}/spool/rows.jsonl`,
          origins: ['https://pool-01.teamstation.app'],
          projects: {
            101: { app: 'TS', environment: 'development' },
            102: { app: 'TS web', environment: 'development' }
          },
          readToken: 't',
          search: {
            url: 'https://127.0.0.1:9701/',
            username: 'e2e',
            password: search.password,
            ca: readFileSync(join(dir, 'search.crt'), 'utf8')
          }
        }
      )
      for (const file of ['search.json', 'config.json'])
        assert.equal(statSync(join(dir, file)).mode & 0o777, 0o640)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("merges real-model's tess and recap over the stand-in's, keeping its other settings, and a section it does not merge still replaces", () => {
    const sections = serviceSections([REAL_MODEL, GOOGLE_MAPS], {
      anthropic: ANTHROPIC_KEY,
      googleMaps: MAPS_KEY
    })
    assert.deepEqual(sections, {
      tess: { apiKey: ANTHROPIC_KEY, baseUrl: ANTHROPIC_API },
      recap: { apiKey: ANTHROPIC_KEY, baseUrl: ANTHROPIC_API },
      googleMaps: { webApiKey: MAPS_KEY }
    })
    assert.deepEqual(mergedSections([REAL_MODEL, GOOGLE_MAPS, STACK_BUILDS]), [
      'tess',
      'recap'
    ])
    assert.deepEqual(serviceSections([STACK_BUILDS, LOG_COLLECTOR]), {})
    const script = deployScript({
      site: SITE,
      ref: 'r',
      sha: SHA,
      stamp: '20261112-210005',
      role: 'r1',
      dbPassword: 'pw',
      faultToken: 'fault-token',
      serverConfig: { ...sections },
      sections,
      services: [REAL_MODEL, GOOGLE_MAPS],
      caddyfiles: { direct: '', faults: '' }
    })
    assert.ok(script.includes(serviceSectionsStep(sections, ['tess', 'recap'])))
    const dir = mkdtempSync(join(tmpdir(), 'stack-real-model-'))
    try {
      writeFileSync(
        join(dir, 'serverConfig.json'),
        JSON.stringify({
          tess: {
            apiKey: 'stub',
            baseUrl: 'http://127.0.0.1:9301/v1',
            model: 'claude-test'
          },
          recap: { apiKey: 'stub', baseUrl: 'http://127.0.0.1:9301/v1' },
          googleMaps: { webApiKey: 'stub', extra: 1 },
          speech: null
        })
      )
      execFileSync(
        'bash',
        [
          '-euo',
          'pipefail',
          '-c',
          `step() { :; }\n${serviceSectionsStep({ ...sections, speech: { apiKey: 's' } }, ['tess', 'recap', 'speech'])}`
        ],
        { cwd: dir }
      )
      const config = JSON.parse(
        readFileSync(join(dir, 'serverConfig.json'), 'utf8')
      )
      assert.deepEqual(config.tess, {
        apiKey: ANTHROPIC_KEY,
        baseUrl: ANTHROPIC_API,
        model: 'claude-test'
      })
      assert.deepEqual(config.recap, {
        apiKey: ANTHROPIC_KEY,
        baseUrl: ANTHROPIC_API
      })
      assert.deepEqual(config.googleMaps, { webApiKey: MAPS_KEY })
      assert.deepEqual(config.speech, { apiKey: 's' })
      // The services line the machine then prints.
      const line = execFileSync(process.execPath, ['-e', servicesProgram], {
        cwd: dir,
        input: '{"services":["mail-capture"]}',
        encoding: 'utf8'
      })
      assert.deepEqual(JSON.parse(line), [
        'mail-capture',
        GOOGLE_MAPS,
        REAL_MODEL
      ])
      assert.equal(line.includes(ANTHROPIC_KEY), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports real-model when Tess has a key off the loopback, and stack-builds and log-collector only once their starts ran', () => {
    const real = { tess: { apiKey: ANTHROPIC_KEY, baseUrl: ANTHROPIC_API } }
    assert.deepEqual(stackServices({}, real, true), [REAL_MODEL])
    for (const tess of [
      { apiKey: 'stub', baseUrl: ANTHROPIC_API },
      { apiKey: '', baseUrl: ANTHROPIC_API },
      { apiKey: ANTHROPIC_KEY, baseUrl: 'http://127.0.0.1:9301/v1' },
      { apiKey: ANTHROPIC_KEY },
      undefined
    ]) {
      assert.deepEqual(
        stackServices({}, { tess }, true),
        [],
        JSON.stringify(tess)
      )
    }
    assert.deepEqual(
      stackServices(
        { services: ['mail-capture'] },
        {},
        false,
        ' stack-builds log-collector'
      ),
      ['mail-capture', STACK_BUILDS, LOG_COLLECTOR]
    )
    assert.deepEqual(stackServices({}, {}, false, ' log-collector'), [
      LOG_COLLECTOR
    ])
    assert.deepEqual(stackServices({}, {}, false, ' viewport-probe'), [
      VIEWPORT_PROBE
    ])
    for (const running of [undefined, '', ' mail-capture', 'stack-builds-old'])
      assert.deepEqual(stackServices({}, {}, false, running), [])
    // On the machine, from E2E_RUNNING.
    const line = execFileSync(process.execPath, ['-e', servicesProgram], {
      cwd: tmpdir(),
      input: '{}',
      env: { E2E_RUNNING: ' stack-builds' },
      encoding: 'utf8'
    })
    assert.deepEqual(JSON.parse(line), [STACK_BUILDS])
  })

  it('parses the apns secret as JSON with its four fields, remembers its key and key id for redaction, never its topic, and blocks on anything else', () => {
    const fields = {
      keyId: 'APNSKEYID01',
      teamId: 'APNSTEAM001',
      p8Key:
        '-----BEGIN PRIVATE KEY-----apns-p8-value-77-----END PRIVATE KEY-----',
      topic: 'app.teamstation.develop'
    }
    assert.deepEqual(APNS_FIELDS, ['keyId', 'teamId', 'p8Key', 'topic'])
    assert.deepEqual(apnsOf(JSON.stringify({ ...fields, extra: 'x' })), fields)
    assert.equal(
      redact(`sent with ${fields.p8Key} as ${fields.keyId}`),
      'sent with <hidden> as <hidden>'
    )
    // The topic is the develop app's bundle id, which build and install lines name: they stay readable.
    assert.equal(
      redact(`installApp ${fields.topic}: installed build 41`),
      'installApp app.teamstation.develop: installed build 41'
    )
    const refusal =
      /^Blocked: secret apns \(APNS\) is not JSON holding keyId, teamId, p8Key and topic$/
    for (const text of [
      'not json',
      '"a string"',
      '[1]',
      'null',
      JSON.stringify({ ...fields, topic: '' }),
      JSON.stringify({ ...fields, teamId: 7 }),
      JSON.stringify({ keyId: 'k', teamId: 't', p8Key: 'p' })
    ]) {
      assert.throws(() => apnsOf(text), refusal, text)
      assert.throws(
        () => serviceSecrets([REAL_PUSH], { apns: text }),
        refusal,
        text
      )
    }
    assert.throws(
      () => serviceSecrets([REAL_PUSH], {}),
      /^Blocked: real-push needs the caller's apns secret, which was not supplied$/
    )
    assert.deepEqual(keyedServices([REAL_PUSH, STACK_BUILDS]), [REAL_PUSH])
  })

  it("merges real-push's push section with apns as the object, keeping the capture's logFile, and reports real-push only when apns has a key and logOnly is false", () => {
    const fields = {
      keyId: 'APNSKEYID01',
      teamId: 'APNSTEAM001',
      p8Key: 'apns-p8-value-78',
      topic: 'app.teamstation.develop'
    }
    const keys = serviceSecrets([REAL_PUSH], {
      apns: JSON.stringify(fields),
      jev: 'j'
    })
    assert.deepEqual(keys, { apns: JSON.stringify(fields) })
    const sections = serviceSections([REAL_PUSH], keys)
    assert.deepEqual(sections, { push: { apns: fields, logOnly: false } })
    assert.equal(typeof sections.push.apns, 'object')
    assert.deepEqual(mergedSections([REAL_PUSH, REAL_MODEL]), [
      'push',
      'tess',
      'recap'
    ])
    const dir = mkdtempSync(join(tmpdir(), 'stack-real-push-'))
    try {
      writeFileSync(
        join(dir, 'serverConfig.json'),
        JSON.stringify({
          push: { logOnly: true, logFile: '/srv/e2e/push.jsonl' }
        })
      )
      execFileSync(
        'bash',
        [
          '-euo',
          'pipefail',
          '-c',
          `step() { :; }\n${serviceSectionsStep(sections, mergedSections([REAL_PUSH]))}`
        ],
        { cwd: dir }
      )
      const config = JSON.parse(
        readFileSync(join(dir, 'serverConfig.json'), 'utf8')
      )
      assert.deepEqual(config.push, {
        logOnly: false,
        logFile: '/srv/e2e/push.jsonl',
        apns: fields
      })
      const line = execFileSync(process.execPath, ['-e', servicesProgram], {
        cwd: dir,
        input: '{}',
        encoding: 'utf8'
      })
      assert.deepEqual(JSON.parse(line), [REAL_PUSH])
      assert.equal(line.includes(fields.p8Key), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    assert.deepEqual(
      stackServices({}, { push: { apns: fields, logOnly: false } }, false),
      [REAL_PUSH]
    )
    for (const push of [
      { apns: fields, logOnly: true },
      { apns: fields },
      { apns: { ...fields, p8Key: '' }, logOnly: false },
      { logOnly: false },
      undefined
    ]) {
      assert.deepEqual(
        stackServices({}, { push }, false),
        [],
        JSON.stringify(push)
      )
    }
  })

  it("routes the builder's and the collector's paths only through the fault server, and leaves the Caddyfile as it was without them", () => {
    const base = caddyfileOf(SITE, FAULT_PORT, undefined, '10.0.0.2:9400')
    assert.equal(
      caddyfileOf(
        SITE,
        FAULT_PORT,
        undefined,
        '10.0.0.2:9400',
        undefined,
        undefined,
        []
      ),
      base
    )
    assert.equal(
      caddyfileOf(
        SITE,
        FAULT_PORT,
        undefined,
        '10.0.0.2:9400',
        undefined,
        undefined,
        [REAL_MODEL, GOOGLE_MAPS, 'mail-capture']
      ),
      base
    )
    const builds = caddyfileOf(
      SITE,
      FAULT_PORT,
      undefined,
      null,
      undefined,
      undefined,
      [STACK_BUILDS]
    )
    assert.match(
      builds,
      /^\thandle \/__e2e\/store \{\n\t\treverse_proxy 127\.0\.0\.1:9500\n\t\}\n\thandle \/__e2e\/builds\* \{\n\t\treverse_proxy 127\.0\.0\.1:9600\n\t\}\n\thandle \/__e2e\/serve \{\n\t\treverse_proxy 127\.0\.0\.1:9600\n\t\}\n\thandle \/__e2e\/\* \{/m
    )
    assert.match(builds, /^\timport teamstationSite \/srv\/e2e\/web\n\}$/m)
    assert.doesNotMatch(builds, /e2eLogs/)
    const logs = caddyfileOf(
      SITE,
      FAULT_PORT,
      undefined,
      null,
      undefined,
      undefined,
      [LOG_COLLECTOR]
    )
    assert.match(
      logs,
      /^\t@e2eLogs path \/ingest\/\* \/api\/\*\/envelope \/api\/\*\/envelope\/\n\thandle @e2eLogs \{\n\t\trequest_body \{\n\t\t\tmax_size 256KB\n\t\t\}\n\t\treverse_proxy 127\.0\.0\.1:9700\n\t\}\n/m
    )
    assert.ok(
      logs.indexOf('handle @e2eLogs') < logs.indexOf('import teamstationApi')
    )
    assert.match(logs, /^\timport teamstationSite \/srv\/e2e\/app\/dist\n\}$/m)
    // Straight to the API (a ref without the fault server): nothing of either.
    assert.equal(
      caddyfileOf(SITE, 9100, undefined, null, undefined, undefined, [
        STACK_BUILDS,
        LOG_COLLECTOR
      ]),
      caddyfileOf(SITE, 9100)
    )
    assert.deepEqual(Object.keys(BROUGHT_UP), [
      REAL_DICTATION,
      GOOGLE_MAPS,
      REAL_MODEL,
      REAL_PUSH,
      STACK_BUILDS,
      LOG_COLLECTOR,
      VIEWPORT_PROBE,
      STREAM_PUBLISHER,
      RTMP_BENCH
    ])
  })
})

describe('fetchLog', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fetch-log-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps the end of a log bigger than the cap, with a note, at mode 0600', async () => {
    const host = {
      copyBack: async () => ({
        code: 1,
        stdout: '',
        stderr: 'scp: Connection closed\n'
      }),
      ssh: async () => ({
        code: 0,
        stdout: `${3 * 1024 * 1024}\nthe end\n`,
        stderr: ''
      })
    }
    const to = join(dir, 'api.log')
    assert.deepEqual(
      await fetchLog(host, '/srv/e2e/log/api.log', to, 1024 * 1024),
      { ok: true, note: 'over ssh, the last 1 MiB of 3 MiB' }
    )
    assert.equal(
      readFileSync(to, 'utf8'),
      '[truncated: the last 1 MiB of 3 MiB]\nthe end\n'
    )
    assert.equal(statSync(to).mode & 0o777, 0o600)
  })

  it('answers a failure for an exec that throws, and leaves a copied log at mode 0600', async () => {
    const throwing = {
      copyBack: async () => {
        throw new Error('spawn scp ENOENT')
      },
      ssh: async () => ({ code: 255, stdout: '', stderr: '' })
    }
    assert.deepEqual(await fetchLog(throwing, '/x.log', join(dir, 'x.log')), {
      ok: false,
      why: 'scp exit 1: spawn scp ENOENT; ssh exit 255'
    })
    const to = join(dir, 'y.log')
    const copying = {
      copyBack: async (from, file) => {
        writeFileSync(file, 'y\n', { mode: 0o644 })
        return { code: 0, stdout: '', stderr: '' }
      }
    }
    assert.deepEqual(await fetchLog(copying, '/y.log', to), { ok: true })
    assert.equal(statSync(to).mode & 0o777, 0o600)
  })
})

describe('a stack id', () => {
  it('is one run’s alone: a run started in the same second takes the next second’s, and one that finds every id taken gives up', async () => {
    const root = mkdtempSync(join(tmpdir(), 'e2e-claim-'))
    try {
      let at = Date.parse('2026-12-03T04:44:00.400Z')
      const said = []
      const ctx = {
        dirs: { stacks: join(root, 'stacks'), ledgers: join(root, 'ledgers') },
        now: () => new Date(at),
        sleep: async ms => {
          at += ms
        },
        say: line => said.push(line)
      }
      const make = (id, stamp) => ({ id, stamp, state: 'creating' })
      const first = await claimStackId(ctx, 'e2e-lane-e-run', make)
      assert.equal(first.id, 'e2e-stack-e2e-lane-e-run-20261203-044400')
      at = Date.parse('2026-12-03T04:44:00.900Z')
      const second = await claimStackId(ctx, 'e2e-lane-e-run', make)
      assert.equal(second.id, 'e2e-stack-e2e-lane-e-run-20261203-044401')
      assert.deepEqual(said, [
        "e2e-stack-e2e-lane-e-run-20261203-044400 is another run's; trying the next second's"
      ])
      // Each ledger is the claimant's own, written whole.
      assert.equal(
        JSON.parse(
          readFileSync(join(root, 'ledgers', `${first.id}.json`), 'utf8')
        ).stamp,
        '20261203-044400'
      )
      assert.equal(
        JSON.parse(
          readFileSync(join(root, 'ledgers', `${second.id}.json`), 'utf8')
        ).stamp,
        '20261203-044401'
      )
      // A handle left without its ledger takes the id too.
      at = Date.parse('2026-12-03T04:45:00Z')
      mkdirSync(join(root, 'stacks'), { recursive: true })
      writeFileSync(
        join(root, 'stacks', 'e2e-stack-20261203-044500.json'),
        '{}'
      )
      assert.equal(
        (await claimStackId(ctx, undefined, make)).id,
        'e2e-stack-20261203-044501'
      )
      // A frozen clock never reaches a free second.
      const frozen = {
        ...ctx,
        now: () => new Date('2026-12-03T04:44:00Z'),
        sleep: async () => {}
      }
      await assert.rejects(
        claimStackId(frozen, 'e2e-lane-e-run', make),
        new RegExp(
          `no free stack id: e2e-stack-e2e-lane-e-run-20261203-044400 and the ${CLAIM_TRIES - 1} before it`
        )
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('stopping a stack still coming up (one path for a lone run and a sweep)', () => {
  /** An up the test settles: `answer('up' | 'failed', { made, failedAlone })`. */
  const upOf = () => {
    const state = { made: false, failedAlone: false }
    let settle
    const settled = new Promise(resolve => (settle = resolve))
    return {
      state,
      settled,
      answer: (how, next) => {
        Object.assign(state, next)
        return settle(how)
      }
    }
  }

  it('does nothing for an up that failed by itself, and leaves a made stack to its caller', async () => {
    const downs = []
    const failed = upOf()
    failed.state.failedAlone = true
    assert.equal(
      await stopStackComingUp({
        abort: () => assert.fail('no abort'),
        settled: failed.settled,
        state: () => failed.state,
        takeDown: async () => downs.push('x'),
        waitMs: 10
      }),
      'failed'
    )
    const made = upOf()
    made.state.made = true
    assert.equal(
      await stopStackComingUp({
        abort: () => assert.fail('no abort'),
        settled: made.settled,
        state: () => made.state,
        takeDown: async () => downs.push('x'),
        waitMs: 10
      }),
      'made'
    )
    assert.deepEqual(downs, [])
  })

  it("stops an up and takes down its ledger once it stops; one that answers its handle in the wait is the caller's; one that fails by itself in it, its own", async () => {
    const said = []
    const downs = []
    for (const [how, next, outcome, taken] of [
      ['failed', {}, 'stopped', ['s1']],
      ['up', { made: true }, 'made', []],
      ['failed', { failedAlone: true }, 'failed', []]
    ]) {
      downs.length = 0
      const up = upOf()
      let aborted = false
      const stopping = stopStackComingUp({
        abort: () => {
          aborted = true
          return up.answer(how, next)
        },
        settled: up.settled,
        state: () => up.state,
        takeDown: async () => downs.push('s1'),
        waitMs: 5_000,
        sleep: () => new Promise(() => {}),
        say: line => said.push(line),
        name: () => 's1'
      })
      assert.equal(await stopping, outcome)
      assert.ok(aborted)
      assert.deepEqual(downs, taken)
    }
    assert.equal(
      said[0],
      's1 is still being made: stopping it, and taking it down'
    )
  })

  it('takes down what the ledger names after each wait that runs out, says a failed take-down, and answers late when the up never answers', async () => {
    const said = []
    const downs = []
    const up = upOf()
    let first = true
    const takeDown = async () => {
      downs.push('s2')
      if (first) {
        first = false
        throw new Error('machine busy')
      }
    }
    assert.equal(
      await stopStackComingUp({
        abort: () => {},
        settled: up.settled,
        state: () => up.state,
        takeDown,
        waitMs: 2_000,
        sleep: async () => {},
        say: line => said.push(line),
        name: () => 's2'
      }),
      'late'
    )
    assert.deepEqual(downs, ['s2', 's2'])
    assert.deepEqual(said, [
      's2 is still being made: stopping it, and taking it down',
      's2 did not stop within 2 s: taking down what its ledger names, then again once it stops',
      'taking s2 down failed: machine busy'
    ])
    // A second wait in which it stops: stopped, its ledger taken down again.
    const later = upOf()
    let waits = 0
    const sleep = async () =>
      waits++ === 0 ? undefined : await new Promise(() => {})
    const stopping = stopStackComingUp({
      abort: () => {},
      settled: later.settled,
      state: () => later.state,
      takeDown: async () => downs.push('s3'),
      waitMs: 2_000,
      sleep,
      name: () => 's3'
    })
    for (let i = 0; i < 20; i++)
      await new Promise(resolve => setImmediate(resolve))
    later.answer('failed', {})
    assert.equal(await stopping, 'stopped')
    assert.deepEqual(downs.slice(2), ['s3', 's3'])
  })
})

describe("a stack machine's traffic", () => {
  it('reads the boot id and byte count TRAFFIC_COMMAND prints, and nothing else', () => {
    assert.deepEqual(trafficOf('5d9a0d7a-0fff\n1118341743\n'), {
      boot: '5d9a0d7a-0fff',
      bytes: 1118341743
    })
    assert.equal(trafficOf('5d9a0d7a-0fff\n'), undefined)
    assert.equal(trafficOf('5d9a0d7a-0fff\ncat: no such file\n'), undefined)
    assert.equal(trafficOf(''), undefined)
  })

  it('keeps the quiet while the rate stays at or under IDLE_MBPS, and starts it again otherwise', () => {
    const at = 1_000_000_000
    const later = at + 15 * 60_000
    const last = { boot: 'b', bytes: 5000, at, quietSince: at - 60_000 }
    // Exactly IDLE_MBPS over 15 minutes is still quiet; a byte more is not.
    const edge = (IDLE_MBPS * 1e6 * 15 * 60) / 8
    assert.equal(
      quietSinceOf(last, { boot: 'b', bytes: 5000 + edge }, later),
      last.quietSince
    )
    assert.equal(
      quietSinceOf(last, { boot: 'b', bytes: 5000 + edge + 1 }, later),
      later
    )
    assert.equal(quietSinceOf(undefined, { boot: 'b', bytes: 1 }, later), later)
    assert.equal(
      quietSinceOf(last, { boot: 'other', bytes: 6000 }, later),
      later
    )
    assert.equal(quietSinceOf(last, { boot: 'b', bytes: 10 }, later), later)
    // A sample no later than the last one says nothing.
    assert.equal(quietSinceOf(last, { boot: 'b', bytes: 6000 }, at), at)
    assert.equal(
      quietSinceOf(last, { boot: 'b', bytes: 6000 }, at + IDLE_GAP_MS + 1),
      at + IDLE_GAP_MS + 1
    )
    assert.equal(
      quietSinceOf(
        { ...last, quietSince: 'x' },
        { boot: 'b', bytes: 6000 },
        later
      ),
      later
    )
    assert.ok(IDLE_GAP_MS < IDLE_MS)
  })
})
