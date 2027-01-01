// npm run e2e -- <command>: the end-to-end runner and what goes with it.
//
//   run <teamstation file> [--scenario s] [--surface s] [--stack <id | <pool name>>] [--fault f]
//       [--stage s] [--accept-goldens <checkpoint>…] [--label l] [--build-ref r [--app-at-build-ref]] [--run-dir d]
//       [--artifacts d] [--keep-screens] [--stack-handle <file>] [--run-id id]
//       [--exclude-devices <id>@<node>,…] [--allow-cloud] [--dev-space <bucket>/<region>]
//       [--lease [<role>=]<lease id>:<device id>@<node>]…
//       --app <kind>=<id>… [--secrets -]
//   sweep [--category c] [--only <spec#scenario[@surface]>…] [--stacks K] [--names <pool name>… | --address-label l]
//         [--max-devices ios-phone=1,android-phone=1] [--exclude-devices <id>@<node>,…] [--allow-cloud] [--fault f] [--accept-goldens <checkpoint>…]
//       [--browser-droplets N] [--browser-slots N] [--size s] [--browser-size s] [--stage s] [--build-ref r [--app-at-build-ref]] [--app <kind>=<id>…]
//       [--dev-space <bucket>/<region>] [--secrets -]
//   judge-eval [--import-from-store <dir>] [--budget-usd n] [--secrets -]
//   secrets check [--secrets -]
//   stack up [--ref r (default: this checkout's HEAD)] [--label l] [--name <pool name> | --address-label l] [--bench-ip a] [--size s] [--services real-dictation,google-maps,stream-publisher,rtmp-bench]
//       [--dev-space <bucket>/<region>] [--secrets -]
//   stack down <id>
//   stack status | prune
//   stack certificates import <dir> [--secrets -]
//   devices
//   doctor [--category c | --only <spec#scenario[@surface]>…]
//   exec [--secret-names a,b] [--secrets -] [--run-dir d] -- <command…>
//   goldens import --from-store <dir> --manifest <file> --to <stage> [--secrets -]
//   goldens pins --manifest <file>
//   goldens merge --from <stage> --to <stage> [--secrets -]
//   goldens drop --stage <stage> [--secrets -]
//   goldens prune [--dry-run] [--secrets -]
//
// The runner runs the checkout it is in (load.mjs TEAMSTATION_ROOT): its
// specs, its harness, its goldens pins and its manifest. `--checkout` is
// refused, naming the checkout to cd to; to run an older commit, check it
// out, and that commit's runner runs it. A sweep runs this checkout's HEAD
// only: `--ref` is refused, as are uncommitted changes to tracked files and
// a HEAD no branch on origin points at (sweep.mjs checkoutFor).
//
// Exit codes: 0 passed, 1 failed, 2 blocked or refused, 3 harness error, 4
// needs review or unbaselined; `run --fault` exits 0 when the fault was
// caught and 1 when not; a lone run stopped by SIGINT or SIGTERM exits 130
// or 143. No settings file and no secrets file is read (config.mjs,
// secrets.mjs): every secret is a testing secret, fetched by name from Mason
// (testingSecrets.mjs) unless handed over on stdin, and none is ever
// printed. The Mason target (machines, Spaces, devices, builds and testing
// secrets) comes from MASON_API_KEY with MASON_URL, else mason
// login's config (mason.mjs). A pool stack's dev Space is `--dev-space`'s,
// else Mason's DEV_SPACE testing secret, and its certificate archive is kept
// in the testing Space (`TS_E2E_CERTIFICATES` names a local directory
// instead; stacks/certStore.mjs). `stack certificates import <dir>` uploads
// each `<name>.tgz` in `<dir>` to the testing Space, saying names only.
//
// A lone `run` stopped by SIGINT or SIGTERM lets go of what it holds
// (stopOnSignals): its leases by their recorded ids, its local browser
// daemon, its stack (one still coming up is stopped, and what its ledger
// names taken down), then every lease on the Mason target still labelled
// with its run id; its result.json is Blocked `stopped by <signal>` and it
// exits 130 or 143. A second signal exits at once. A lease its caller holds
// (`--lease`, callerLeases.mjs) is never among them.
//
// `doctor` is the preflight: the target and whether it answers, the
// committed settings, the client, the pinned binary and its drivers/, the
// runner's daemon home, the tools (tools.mjs checkTools), one leased
// generic Mason mesh browser drawn on, screenshotted and released (or
// skipped when none is free), which testing secrets Mason has, and the
// Mason shortfalls of this checkout's selected scenarios;
// exit 0, or 2 when anything is Blocked or fails. `exec` runs one command
// with what a run hands over (handover.mjs): a run directory, the named
// testing secrets (or those on stdin), the handover file and environment;
// it forwards SIGINT and SIGTERM, deletes the handover's files and exits
// with the command's code.
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { constants as osConstants, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { NEEDS_BUILD_REF } from './buildRefs.mjs'
import { parseLeases } from './callerLeases.mjs'
import { capabilitiesOf, DEVICE_CLASSES } from './capabilities.mjs'
import {
  applyFlags,
  DEFAULTS,
  loadConfig,
  parseExcludeDevices
} from './config.mjs'
import {
  dropStage,
  importStore,
  mergeStages,
  pinnedAtRefs,
  pruneShared,
  readSuite,
  spaceClient,
  storeHistoryReader,
  writePins
} from './goldens.mjs'
import {
  applyEnv,
  handoverEnv,
  SETTINGS_SECRETS,
  TARGET_VARS,
  writeHandover
} from './handover.mjs'
import {
  HeldReleases,
  RUN_RELEASE_GRACE_MS,
  SIGNAL_EXIT_CODES,
  SIGNAL_REPEAT_WINDOW_MS,
  STACK_TEARDOWN_GRACE_MS
} from './held.mjs'
import { hubSleep } from './hubOutage.mjs'
import { judgeEval } from './judgeEval.mjs'
import {
  loadMasonClient,
  MASON_CLIENT,
  otherCheckout,
  TEAMSTATION_ROOT
} from './load.mjs'
import {
  BUILD_KEY_ENV,
  buildKeyOf,
  connectTarget,
  daemonHome,
  devicesUrl,
  driversOf,
  installedMason,
  masonTarget,
  NO_TARGET,
  readyLocalDaemon
} from './mason.mjs'
import { masonFor, sizeOf } from './mason/machines.mjs'
import {
  CLI_VERSION_HEADER,
  execFile,
  versionRefusal
} from './mason/remote.mjs'
import {
  excludedSet,
  isFree,
  isPhysical,
  nodeOf,
  releaseLeasesByHolder
} from './mesh.mjs'
import {
  BROWSER_GAP,
  browserDown,
  browserGap,
  browserPool
} from './meshBrowsers.mjs'
import { requirePushed } from './pushed.mjs'
import { leaseHolder, newRunId, runOne } from './run.mjs'
import {
  Blocked,
  HarnessFault,
  NO_SECRETS_FILE,
  readSecrets,
  redact,
  requireInfrastructure,
  RETIRED_KEYS,
  RUNNER_KEYS,
  spaceKeyOf
} from './secrets.mjs'
import {
  preflightShortfalls,
  shortfallTotals,
  totalLines
} from './shortfalls.mjs'
import { hasSite, setHandedSite, stackPool, testingSpace } from './site.mjs'
import {
  CERTIFICATES_PREFIX,
  certificatesLocation,
  importCertificates,
  spaceCertStore
} from './stacks/certStore.mjs'
import { labelFromBranch } from './stacks/names.mjs'
import {
  broughtUpWith,
  contextOf,
  devSpaceFlag,
  devSpaceFrom,
  down,
  parseUpArgs,
  reap,
  SERVICE_SECRETS,
  status,
  up
} from './stacks/pool.mjs'
import { dumpWorlds } from './stacks/restore.mjs'
import { readManifest } from './sweep/items.mjs'
import { refRefused, runSweep, sweepDefaults } from './sweep/sweep.mjs'
import {
  checkTestingSecrets,
  loadSite,
  partialDownloads,
  PROJECT,
  testingSecretsFor
} from './testingSecrets.mjs'
import { checkTools, toolPaths } from './tools.mjs'

/** Flags that take every value up to the next flag, and those that may come more than once. */
const LISTS = new Set(['--accept-goldens', '--only', '--names'])
const REPEATED = new Set(['--app', '--lease'])
const SWITCHES = new Set([
  '--dry-run',
  '--keep-screens',
  '--allow-cloud',
  '--app-at-build-ref'
])

/** The positional words and the flags of a command line. */
export function parseFlags(argv) {
  const words = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      words.push(arg)
      continue
    }
    if (SWITCHES.has(arg)) {
      flags[arg] = true
      continue
    }
    if (LISTS.has(arg)) {
      const values = []
      while (argv[i + 1] != null && !argv[i + 1].startsWith('--'))
        values.push(argv[++i])
      if (values.length === 0)
        throw new Blocked(`${arg} names at least one value`)
      flags[arg] = [...(flags[arg] ?? []), ...values]
      continue
    }
    const value = argv[i + 1]
    if (value == null || (value.startsWith('--') && value !== '-'))
      throw new Blocked(`${arg} needs a value`)
    i++
    if (REPEATED.has(arg)) flags[arg] = [...(flags[arg] ?? []), value]
    else if (flags[arg] != null) throw new Blocked(`${arg} is given twice`)
    else flags[arg] = value
  }
  return { words, flags }
}

/** Refuses --app-at-build-ref with no --build-ref to name the commit. */
const refuseAppAtBuildRef = flags => {
  if (flags['--app-at-build-ref'] === true && flags['--build-ref'] == null)
    throw new Blocked(NEEDS_BUILD_REF)
}

/** `--app kind=id`, as kind to id. */
export function parseApps(values = []) {
  const apps = {}
  for (const value of values) {
    const at = value.indexOf('=')
    if (at <= 0 || at === value.length - 1)
      throw new Blocked(`--app takes <kind>=<app id>, not ${value}`)
    apps[value.slice(0, at)] = value.slice(at + 1)
  }
  return apps
}

/**
 * The sweep's browser droplets, refused while every browser row leases its
 * browser from the Mason mesh: a droplet's runner is handed no Mason key, so
 * each row it ran would be Blocked. The droplet pass goes in module 16.
 */
export function noBrowserDroplets(count) {
  if (count > 0)
    throw new Blocked(
      "--browser-droplets: a browser row leases its browser from the Mason mesh, and a browser droplet's runner holds no Mason key; run the sweep without it"
    )
  return count
}

/** `--max-devices ios-phone=1,android-phone=1`: how many physical devices of each class a sweep holds at once. */
export function parseMaxDevices(value) {
  const caps = {}
  for (const pair of String(value)
    .split(',')
    .filter(part => part !== '')) {
    const [deviceClass, count, extra] = pair.split('=')
    const n = Number(count)
    if (
      extra != null ||
      !DEVICE_CLASSES.includes(deviceClass) ||
      !Number.isInteger(n) ||
      n < 0
    ) {
      throw new Blocked(
        `--max-devices takes <class>=<count>,… with a class of ${DEVICE_CLASSES.join(', ')}, not ${pair}`
      )
    }
    caps[deviceClass] = n
  }
  return caps
}

const only = (flags, allowed, command) => {
  for (const flag of Object.keys(flags))
    if (!allowed.includes(flag))
      throw new Blocked(
        `${command} takes ${allowed.join(', ') || 'no flags'}, not ${flag}`
      )
}

/** A size flag's value, checked when it is read, before anything is made: a slug that names its cores and memory, or <cores>x<GB>. */
const sizeFlag = (flags, flag) => {
  if (flags[flag] == null) return undefined
  try {
    sizeOf(flags[flag])
  } catch (error) {
    throw new Blocked(`${flag}: ${error.message}`)
  }
  return flags[flag]
}

/** The secrets handed over on stdin (`--secrets -`); `--secrets-file` is refused: there is no secrets file. */
const secretsOf = (flags, deps) => {
  if (flags['--secrets-file'] != null) throw new Blocked(NO_SECRETS_FILE)
  if (flags['--secrets'] != null && flags['--secrets'] !== '-')
    throw new Blocked('--secrets takes - (the JSON on stdin)')
  return readSecrets(flags['--secrets'], { readStdin: deps.readStdin })
}

/** The caller's secrets with the testing secrets of `names` they did not hand over fetched from Mason: one object. */
const withTesting = async (given, names, config, deps, say) =>
  await (deps.testingSecretsFor ?? testingSecretsFor)({
    given,
    names,
    resolveTarget: () =>
      (deps.masonTarget ?? masonTarget)({ env: deps.env ?? process.env }),
    fetchFn: deps.fetchFn,
    stateDir: config.stateDir,
    testingSpace: testingSpace(),
    say
  })

/** `--dev-space <bucket>/<region>`, or nothing. */
const devSpaceOf = flags =>
  flags['--dev-space'] == null ? undefined : devSpaceFlag(flags['--dev-space'])

const spaceOf = async (given, config, deps, say) => {
  const secrets = await withTesting(given, ['testingSpace'], config, deps, say)
  requireInfrastructure(secrets, ['testingSpace'])
  return (deps.spaceClient ?? spaceClient)({
    key: spaceKeyOf(secrets.testingSpace),
    space: testingSpace()
  })
}

/**
 * What `stack` builds its pool context from: the Mason target, the pool's
 * own deps, the address label, the runs directory and, when handed over, the
 * testing Space key, which reaches the certificate store as run's and
 * sweep's do.
 */
export function stackContextOptions({ given, config, deps, say }) {
  return {
    mason: masonFor(deps.env ?? process.env, deps.masonTarget),
    ...(deps.poolDeps ?? {}),
    addressLabel: config.addressPairLabel,
    runsDir: config.runsDir,
    env: deps.env ?? process.env,
    ...(given.testingSpace == null
      ? {}
      : { testingSpaceKey: given.testingSpace }),
    say
  }
}

async function stackCommand(words, flags, deps, say) {
  const [action, ...rest] = words
  const given = secretsOf(flags, deps)
  // --address-label: the lane label a stack started without --name takes its address pair with.
  const config = applyFlags(
    deps.config ?? loadConfig({ env: deps.env ?? process.env }),
    { addressPairLabel: flags['--address-label'] }
  )
  const ctx = contextOf(stackContextOptions({ given, config, deps, say }))
  if (action === 'up' && rest.length === 0) {
    only(
      flags,
      [
        '--secrets-file',
        '--secrets',
        '--ref',
        '--label',
        '--name',
        '--bench-ip',
        '--size',
        '--services',
        '--dev-space',
        '--address-label'
      ],
      'stack up'
    )
    const upArgs = [
      '--ref',
      '--name',
      '--bench-ip',
      '--size',
      '--dev-space'
    ].flatMap(flag => (flags[flag] == null ? [] : [flag, flags[flag]]))
    const options = parseUpArgs(upArgs)
    let label = flags['--label']
    // Without --ref, this checkout's HEAD commit, whether or not --label is given, so a run on the stack installs the Mason build made there.
    if (flags['--ref'] == null) {
      const exec = deps.exec ?? execFile
      const checkout = deps.checkout ?? TEAMSTATION_ROOT
      if (label == null)
        label = labelFromBranch(
          (
            await exec('git', [
              '-C',
              checkout,
              'rev-parse',
              '--abbrev-ref',
              'HEAD'
            ])
          ).stdout.trim()
        )
      options.ref = (
        await exec('git', ['-C', checkout, 'rev-parse', 'HEAD'])
      ).stdout.trim()
      // A stack deploys only a pushed commit, so refuse before anything is made, as a sweep does.
      await requirePushed(exec, checkout, options.ref)
    }
    if (label == null && !/^[0-9a-f]{40}$/.test(options.ref))
      label = labelFromBranch(options.ref)
    // --services real-dictation,google-maps: dictation on xAI with the caller's speech key and Anthropic's with their anthropic key, and Google's map with the caller's googleMaps key, on this stack alone.
    const services =
      flags['--services'] == null
        ? []
        : String(flags['--services'])
            .split(',')
            .filter(service => service !== '')
    // Their keys are testing secrets, and so is the dev Space without --dev-space: fetched from Mason unless handed over.
    const names = [
      ...broughtUpWith(services).flatMap(service => SERVICE_SECRETS[service]),
      ...(options.devSpace == null ? ['devSpace'] : [])
    ]
    const secrets =
      names.length === 0
        ? given
        : await withTesting(given, names, config, deps, say)
    const devSpace = devSpaceFrom(options.devSpace, secrets)
    say(
      `dev Space: ${options.devSpace == null ? "Mason's DEV_SPACE" : '--dev-space'}`
    )
    const handle = await (deps.stackUp ?? up)(ctx, {
      ...options,
      devSpace,
      label,
      ...(services.length === 0 ? {} : { services, secrets })
    })
    say(`handle: ${handle}`)
    return 0
  }
  if (action === 'down' && rest.length === 1) {
    only(flags, ['--secrets-file', '--secrets'], 'stack down')
    await down(ctx, rest[0])
    return 0
  }
  if (action === 'status' && rest.length === 0) {
    for (const line of await status(ctx)) say(line)
    return 0
  }
  if (action === 'prune' && rest.length === 0) {
    const gone = await reap(ctx)
    say(gone.length === 0 ? 'nothing to prune' : `pruned ${gone.join(', ')}`)
    return 0
  }
  if (action === 'certificates' && rest[0] === 'import' && rest.length === 2) {
    only(flags, ['--secrets-file', '--secrets'], 'stack certificates import')
    // Always to the testing Space, with its key (Mason's testingSpace unless handed over): TS_E2E_CERTIFICATES is a run's local store, not this.
    const store = spaceCertStore(
      async () => await spaceOf(given, config, deps, say)
    )
    const names = await importCertificates({
      dir: resolve(rest[1]),
      store,
      pool: stackPool(),
      say
    })
    say(`imported ${names.length} certificate archive(s)`)
    return 0
  }
  throw new Blocked(
    'stack takes up, down <id>, status, prune or certificates import <dir>'
  )
}

async function goldensCommand(words, flags, deps, say) {
  const [action] = words
  const config = deps.config ?? loadConfig({ env: deps.env ?? process.env })
  const need = name => {
    if (flags[name] == null)
      throw new Blocked(`goldens ${action} needs ${name}`)
    return flags[name]
  }
  if (action === 'pins') {
    only(flags, ['--manifest'], 'goldens pins')
    const checkout = deps.checkout ?? TEAMSTATION_ROOT
    writePins({
      manifest: resolve(need('--manifest')),
      checkout,
      suite: readSuite(checkout),
      say
    })
    return 0
  }
  const space = await spaceOf(secretsOf(flags, deps), config, deps, say)
  if (action === 'import') {
    only(
      flags,
      ['--from-store', '--manifest', '--to', '--secrets-file', '--secrets'],
      'goldens import'
    )
    const manifest = resolve(need('--manifest'))
    // The manifest is e2e/goldens/manifest.json in a TeamStation checkout, whose goldens.json names the suite.
    const suite = readSuite(dirname(dirname(dirname(manifest))))
    const store = resolve(need('--from-store'))
    await importStore(space, {
      store,
      manifest,
      to: need('--to'),
      suite,
      readBlob: (deps.storeReader ?? storeHistoryReader)(store),
      say
    })
    return 0
  }
  if (action === 'merge') {
    only(
      flags,
      ['--from', '--to', '--secrets-file', '--secrets'],
      'goldens merge'
    )
    await mergeStages(space, {
      from: need('--from'),
      to: need('--to'),
      now: deps.now,
      say
    })
    return 0
  }
  if (action === 'drop') {
    only(flags, ['--stage', '--secrets-file', '--secrets'], 'goldens drop')
    await dropStage(space, { stage: need('--stage'), say })
    return 0
  }
  if (action === 'prune') {
    only(flags, ['--dry-run', '--secrets-file', '--secrets'], 'goldens prune')
    const checkout = deps.checkout ?? TEAMSTATION_ROOT
    const suite = readSuite(checkout)
    const { pinned, commits } = await pinnedAtRefs({
      checkout,
      suite,
      exec: deps.exec ?? execFile
    })
    say(
      `${pinned.size} pinned golden(s) at ${commits} commit(s) of origin/master, origin/develop and the open branches`
    )
    await pruneShared(space, {
      suite,
      pinned,
      dryRun: flags['--dry-run'] === true,
      say
    })
    return 0
  }
  throw new Blocked('goldens takes import, pins, merge, drop or prune')
}

/** Every device the Mason target lists: its qualified id, node, kind, free or held, class and name. */
async function devicesCommand(flags, deps, say) {
  only(flags, [], 'devices')
  const env = deps.env ?? process.env
  const target = (deps.masonTarget ?? masonTarget)({ env })
  const { Mason } = (deps.loadMasonClient ?? loadMasonClient)()
  // The client records what it holds in its home: this command's own, in a run directory of its own, never ~/.mason.
  const config = deps.config ?? loadConfig({ env })
  const runDir = join(
    config.runsDir,
    `devices-${(deps.newRunId ?? newRunId)()}`
  )
  mkdirSync(runDir, { recursive: true })
  const local = await (deps.readyLocalDaemon ?? readyLocalDaemon)({
    env,
    scratch: runDir,
    stateDir: config.stateDir,
    say
  })
  const mason = await (deps.connectTarget ?? connectTarget)({
    Mason,
    target,
    home: local.home,
    say,
    sleep: deps.sleep ?? hubSleep
  })
  try {
    for (const device of await mason.devices()) {
      const own = capabilitiesOf(device)
      const what =
        own == null ? 'no class' : [own.class, ...own.features].join(' ')
      say(
        `${device.id}\t${nodeOf(device)}\t${isPhysical(device) ? 'physical' : (device.kind ?? '?')}\t${isFree(device) ? 'free' : 'held'}\t${what}\t${device.name ?? ''}`
      )
    }
  } finally {
    await mason.close()
  }
  return 0
}

/** The scenarios of a checkout's manifest `doctor` looks at: by `--category` (the id's first part) or `--only` (an id, or `<id>@<surface>`), streaming's included. */
export function doctorSelection(scenarios, { category, only = [] } = {}) {
  const picked = []
  for (const scenario of scenarios) {
    if (category != null && String(scenario.id).split('/')[0] !== category)
      continue
    for (const [surface, needs] of Object.entries(scenario.surfaces ?? {})) {
      const key = `${scenario.id}@${surface}`
      if (
        only.length > 0 &&
        !only.some(word => word === scenario.id || word === key)
      )
        continue
      picked.push({ scenario, surface, needs: needs ?? {}, key })
    }
  }
  const unmatched = only.filter(
    word => !picked.some(row => row.scenario.id === word || row.key === word)
  )
  if (unmatched.length > 0)
    throw new Blocked(
      `--only names no scenario of the manifest: ${unmatched.join(', ')}`
    )
  return picked
}

/** A manifest scenario's needs on one surface, as preflightShortfalls reads them. */
export const manifestNeeds = (row, checkout) => ({
  file: row.scenario.file,
  stack: row.scenario.stack,
  fixtures: row.scenario.fixtures ?? [],
  roles: (row.needs.devices ?? []).map(role => ({
    ...role,
    simulator: role.simulator ?? 'never'
  })),
  browser:
    row.needs.browser ??
    (row.surface === 'web-chromium'
      ? { role: 'browser', needs: [] }
      : undefined),
  dumps:
    checkout == null
      ? 0
      : dumpWorlds(checkout, row.scenario.fixtures ?? []).length
})

/** The page the doctor writes into the leased mesh browser's blank tab (a mesh browser opens web addresses only, never a `data:` URL): text it can be seen to have drawn. */
export const DOCTOR_HTML =
  '<!doctype html><title>teamstation-e2e doctor</title><body style="font:48px sans-serif;padding:64px"><h1>teamstation-e2e doctor</h1><p>A Mason mesh browser drew this page.</p></body>'

/** How long the doctor's mesh browser lease lasts at most, so one it never releases ends by itself. */
export const DOCTOR_LEASE_SECONDS = 300

/**
 * The timers the doctor's browser pool renews its lease with: none. The
 * check takes seconds, so its lease is never renewed and ends
 * DOCTOR_LEASE_SECONDS after it was taken, whatever the doctor is doing.
 */
export const DOCTOR_TIMERS = Object.freeze({
  setInterval: () => undefined,
  clearInterval: () => undefined
})

/**
 * `doctor`: one line (or a few) per check, never a key. Answers 0, or 2
 * when something is Blocked or failed. Each check runs whatever the ones
 * before it answered.
 */
export async function doctor(flags, deps, say) {
  only(flags, ['--category', '--only'], 'doctor')
  if (flags['--category'] != null && flags['--only'] != null)
    throw new Blocked('give --category or --only, not both')
  const env = deps.env ?? process.env
  const config = deps.config ?? loadConfig({ env })
  const fetchFn = deps.fetchFn ?? fetch
  let blocked = 0
  const fail = line => {
    blocked++
    say(`blocked: ${line}`)
  }
  const attempt = async (what, fn) => {
    try {
      return await fn()
    } catch (error) {
      fail(`${what}: ${error instanceof Error ? error.message : String(error)}`)
      for (const line of error?.lines ?? []) say(`  ${line}`)
      return undefined
    }
  }
  const runId = (deps.newRunId ?? newRunId)()
  const runDir = join(config.runsDir, `doctor-${runId}`)
  mkdirSync(runDir, { recursive: true })
  say(`doctor: ${runDir}`)

  // The client, the installed binary and its drivers/.
  const client = await attempt('client', async () =>
    (deps.loadMasonClient ?? loadMasonClient)()
  )
  if (client != null)
    say(`client: ${MASON_CLIENT} ${client.version} at ${client.root}`)
  const mason = await attempt(
    'binary',
    async () => await (deps.installedMason ?? installedMason)({ env })
  )
  if (mason != null) {
    say(
      `binary: mason ${mason.version} at ${mason.bin} (${env.MASON_CLI_BIN ? 'MASON_CLI_BIN' : 'the installed mason, from PATH'})`
    )
    say(`drivers: ${driversOf(mason.bin)}`)
  }
  // The target: where it is from, never its key, and whether its test devices answer, and its host accepts the installed mason.
  // Whether the target's status answered: a target that did not is never connected, so the doctor rides out no outage there.
  let status
  const target = await attempt('target', async () =>
    (deps.masonTarget ?? masonTarget)({ env })
  )
  if (target != null) {
    say(`target: ${target.origin} (${target.source})`)
    // Where the build key comes from, never the key itself: the target's key never touches builds.
    const build = buildKeyOf(env)
    say(
      `build key: ${build == null ? `not set (${BUILD_KEY_ENV}): a device role that installs an app is Blocked` : build.source}`
    )
    status = await attempt('target status', async () => {
      const url = `${devicesUrl(target.origin)}/status`
      let reply
      try {
        reply = await fetchFn(url, {
          headers: {
            authorization: `Bearer ${target.key}`,
            accept: 'application/json',
            // The version the installed mason names on its every request, so the host says here whether it accepts it.
            ...(mason == null ? {} : { [CLI_VERSION_HEADER]: mason.version })
          },
          signal: AbortSignal.timeout(30_000)
        })
      } catch (error) {
        throw new Blocked(`GET ${url} did not answer: ${error.message}`)
      }
      if (mason != null && reply.status === 426)
        throw new Blocked(
          `the Mason host refuses ${mason.bin}: ${versionRefusal(await reply.text()) ?? 'run `mason update`'}`
        )
      if (!reply.ok) throw new Blocked(`GET ${url} answered ${reply.status}`)
      say(`status: GET ${url} answered ${reply.status}`)
      return true
    })
  }

  // The settings: the committed values, and the state directory. No file is read.
  for (const [name, value] of Object.entries(DEFAULTS))
    say(`setting ${name} = ${JSON.stringify(value)} (committed)`)
  say(`setting stateDir = ${config.stateDir} (from HOME)`)
  const stray = join(config.stateDir, 'local.json')
  say(
    existsSync(stray)
      ? `no settings file is read: ${stray} is ignored`
      : 'no settings file is read'
  )

  // What the runner left in its state directory and never deletes: partial fixture downloads.
  await attempt('leftovers', async () => {
    const left = partialDownloads(config.stateDir)
    say(
      left.length === 0
        ? 'leftovers: none'
        : `leftovers: ${left.length}, which the runner never deletes; once no run is using one, remove it by name:`
    )
    for (const path of left) say(`leftover ${path}`)
  })
  const home = await attempt('daemon home', async () =>
    daemonHome({ env, scratch: runDir })
  )
  if (home != null) say(`daemon home: ${home} (this run's; never ~/.mason)`)

  // The tools.
  const lines = await attempt('tools', async () =>
    (deps.checkTools ?? checkTools)()
  )
  for (const line of lines ?? []) say(`tool ${line}`)

  // One generic Mason mesh browser, leased through the runner's pool as a row leases one (never a browser the
  // settings' excludeDevices names), attached on about:blank, DOCTOR_HTML written into it (so the screenshot shows
  // a page the browser drew, not a blank frame), screenshotted and released. A mesh with no generic browser it may
  // lease is a block; one whose every such browser is held is a skip.
  // Nothing starts on this machine: the run directory's Mason homes serve the in-process client alone.
  if (
    client != null &&
    mason != null &&
    target != null &&
    status === true &&
    home != null
  ) {
    await attempt('mesh browser', async () => {
      const local = await (deps.readyLocalDaemon ?? readyLocalDaemon)({
        env,
        scratch: runDir,
        stateDir: config.stateDir,
        say
      })
      let connected
      // The check's own error, which a failed close after it is named under, never replaces.
      let failure
      const closing = async close => {
        try {
          await close()
        } catch (error) {
          if (failure == null || typeof failure !== 'object') throw error
          failure.lines = [
            ...(failure.lines ?? []),
            `and then: ${error instanceof Error ? error.message : String(error)}`
          ]
        }
      }
      try {
        connected = await (deps.connectTarget ?? connectTarget)({
          Mason: client.Mason,
          target,
          home: local.home,
          say,
          sleep: deps.sleep ?? hubSleep,
          ride: false
        })
        const excluded = excludedSet(config.excludeDevices)
        // A mesh with no generic browser the doctor may lease, or only ones listed not ready or not available, can never serve the check: that blocks, it is no skip.
        const listed = await connected.devices()
        const gap =
          browserGap(listed, { needs: [] }, { excluded }) ??
          browserDown(listed, { needs: [] }, { excluded })
        if (gap != null) throw new Blocked(gap)
        const pool = (deps.browserPool ?? browserPool)(
          connected,
          { needs: [] },
          {
            ttlSec: DOCTOR_LEASE_SECONDS,
            holder: leaseHolder({
              runId,
              label: 'doctor',
              host: deps.hostname ?? hostname()
            }),
            waitMinutes: 0,
            excluded,
            timers: DOCTOR_TIMERS,
            say
          }
        )
        let browser
        try {
          browser = await pool.open()
        } catch (error) {
          if (
            error instanceof Blocked &&
            error.message.startsWith(BROWSER_GAP)
          ) {
            say(
              `mesh browser: skipped: no free Mason browser (${error.message})`
            )
            return
          }
          throw error
        }
        let page
        try {
          page = await connected.attach({
            device: browser.id,
            platform: 'web',
            url: 'about:blank',
            appId: 'about:blank',
            extra: { windowSize: '1280x800' }
          })
          const drawn = await page.evalBrowserScript({
            script: `document.open(); document.write(${JSON.stringify(DOCTOR_HTML)}); document.close(); return document.title`
          })
          if (drawn?.data !== 'teamstation-e2e doctor')
            throw new Blocked(
              `the doctor's page did not draw on ${browser.id}: its title reads ${JSON.stringify(drawn?.data ?? null)}`
            )
          const png = await page.screenshot()
          const file = join(runDir, 'doctor-browser.png')
          writeFileSync(file, png)
          say(
            `mesh browser: drew the doctor's page on ${browser.id} (${browser.version}); screenshot ${file} (${png.length} bytes)`
          )
        } catch (error) {
          failure ??= error
          throw error
        } finally {
          await page?.detach?.().catch(() => undefined)
          await closing(async () => await pool.close())
        }
      } catch (error) {
        failure ??= error
        throw error
      } finally {
        try {
          await closing(async () => await connected?.close())
        } finally {
          local.release?.()
        }
      }
    })
  }

  // The testing secrets Mason has: names only.
  let devSpaceState = 'not read: no Mason target'
  if (target != null) {
    await attempt('testing secrets', async () => {
      devSpaceState = 'not read'
      for (const { name, masonName, state } of await (
        deps.checkTestingSecrets ?? checkTestingSecrets
      )({ target, fetchFn })) {
        say(
          `secret ${state === 'present' ? 'present' : state} ${name} (${masonName})`
        )
        if (name === 'devSpace') devSpaceState = state
      }
    })
  }

  // Where a pool stack's dev Space and certificate archives come from: names and places only.
  say(
    `dev Space: --dev-space when given, else Mason's DEV_SPACE testing secret (${devSpaceState})`
  )
  const localCertificates = certificatesLocation(env)
  say(
    localCertificates == null
      ? `stack certificates: the testing Space ${hasSite() ? testingSpace().bucket : '(TESTING_SPACE_SITE, not loaded)'}/${CERTIFICATES_PREFIX}, with the testingSpace key`
      : `stack certificates: ${localCertificates} (TS_E2E_CERTIFICATES), not the testing Space`
  )

  // This checkout's selected scenarios' shortfalls.
  await attempt('shortfalls', async () => {
    const checkout = deps.checkout ?? TEAMSTATION_ROOT
    const picked = doctorSelection(readManifest(checkout), {
      category: flags['--category'],
      only: flags['--only'] ?? []
    })
    const rows = picked.flatMap(row =>
      preflightShortfalls(manifestNeeds(row, checkout), {
        scenario: row.key,
        platform: deps.platform ?? process.platform
      })
    )
    say(
      `shortfalls of ${picked.length} scenario(s) of ${checkout}${flags['--category'] == null ? '' : ` (category ${flags['--category']})`}:`
    )
    for (const line of totalLines(shortfallTotals(rows))) say(line)
  })
  say(blocked === 0 ? 'doctor: ready' : `doctor: ${blocked} check(s) blocked`)
  return blocked === 0 ? 0 : 2
}

/** The comma-separated names of `--secret-names`. */
const namesOf = value =>
  String(value ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(name => name !== '')

/**
 * `exec`: runs `command` with the handover's environment. A run directory
 * (`--run-dir`, else one under the runs directory); the testing secrets
 * `--secret-names` names (fetched from the target, which it needs) or
 * `--secrets -` hands, as the handover's secrets (never the runner's own
 * keys; `gogKeyring` and `webcam` go in its settings); the handover
 * file and environment; the command in its own process group, SIGINT and
 * SIGTERM forwarded once to that whole group (the command and what it started), as is a SIGTERM should exec exit first; the handover's files deleted; the command's exit code.
 */
export async function execCommand(flags, command, deps, say) {
  only(flags, ['--secret-names', '--secrets', '--run-dir'], 'exec')
  if (command.length === 0)
    throw new Blocked(
      'exec runs a command: npm run e2e -- exec [--secret-names a,b] [--secrets -] -- <command…>'
    )
  if (flags['--secrets'] != null && flags['--secrets'] !== '-')
    throw new Blocked('--secrets takes - (the JSON on stdin)')
  const env = deps.env ?? process.env
  const config = deps.config ?? loadConfig({ env })
  const names = namesOf(flags['--secret-names'])
  const given =
    flags['--secrets'] == null
      ? {}
      : readSecrets('-', { readStdin: deps.readStdin })
  const resolveTarget = () => (deps.masonTarget ?? masonTarget)({ env })
  // A target only to fetch: with names it must resolve; else one is used only when it does.
  let target
  if (names.length > 0) target = resolveTarget()
  else {
    try {
      target = resolveTarget()
    } catch (error) {
      if (!String(error?.message ?? '').startsWith(NO_TARGET)) throw error
    }
  }
  const runId = (deps.newRunId ?? newRunId)()
  const runDir = resolve(
    flags['--run-dir'] ?? join(config.runsDir, `exec-${runId}`)
  )
  mkdirSync(runDir, { recursive: true })
  say(`exec: run directory ${runDir}`)
  say(
    target == null
      ? 'exec: no Mason target (MASON_URL and MASON_API_KEY are not handed)'
      : `exec: target ${target.origin} (${target.source})`
  )
  const secrets = await (deps.testingSecretsFor ?? testingSecretsFor)({
    given,
    names,
    resolveTarget: () => target ?? resolveTarget(),
    fetchFn: deps.fetchFn,
    stateDir: config.stateDir,
    testingSpace: testingSpace(),
    say
  })
  // The command's Mason homes are the run directory's (never ~/.mason): set in its environment alone, not this process's.
  const local = await (deps.readyLocalDaemon ?? readyLocalDaemon)({
    env,
    setEnv: {},
    scratch: runDir,
    stateDir: config.stateDir,
    say
  })
  const tools = (deps.toolPaths ?? toolPaths)()
  const client = (deps.loadMasonClient ?? loadMasonClient)()
  say(`exec: Mason client ${MASON_CLIENT} ${client.version} at ${client.root}`)
  // The names the command asked for or was handed, as a spec declares them: never the runner's own keys (testingSpace among them), nor those the handover carries in its settings (gogKeyring, webcam).
  const declared = [...new Set([...names, ...Object.keys(given)])].filter(
    name => !RUNNER_KEYS.includes(name) && !SETTINGS_SECRETS.includes(name)
  )
  const handover = writeHandover({
    runDir,
    target,
    tools,
    config,
    secrets,
    declared
  })
  try {
    const vars = handoverEnv({
      file: handover.file,
      tools,
      clientRoot: client.root,
      bin: local.bin,
      homes: local.homes,
      daemon: `e2e-exec-${runId}`,
      target
    })
    const childEnv = { ...env }
    applyEnv(childEnv, vars, { clear: TARGET_VARS })
    say(`exec: handover ${handover.file}: ${Object.keys(vars).join(', ')}`)
    if (target != null && env.MASON_TARGET != null && env.MASON_TARGET !== '')
      say(
        `exec: MASON_TARGET ${env.MASON_TARGET} handed on as MASON_URL and MASON_API_KEY, and cleared for the command`
      )
    say(`exec: ${command.join(' ')}`)
    const signals = deps.signals ?? process
    // Its own process group: a terminal's Ctrl-C reaches exec alone, which passes it on once, so the command never
    // takes one Ctrl-C for two. Its stdin is the terminal's only when that is no terminal: a background group reading one stops.
    const stdin =
      (deps.stdinIsTty ?? process.stdin.isTTY) === true ? 'ignore' : 'inherit'
    const child = (deps.spawn ?? spawn)(command[0], command.slice(1), {
      stdio: [stdin, 'inherit', 'inherit'],
      env: childEnv,
      detached: true
    })
    // The command's whole process group is signalled, never its leader alone: what it started (a shard's node, its
    // ffmpeg, simulators, servers) shares the group and would otherwise never hear a stop.
    const signalGroup = signal => {
      // A command that never started has no group: its child object alone.
      if (child.pid == null) return child.kill(signal)
      try {
        ;(deps.killGroup ?? process.kill)(-child.pid, signal)
      } catch (error) {
        // The group is already gone: nothing left to stop.
        if (error?.code !== 'ESRCH') throw error
      }
    }
    // Ended with exec, should exec end first: detached, its group no longer gets the terminal's signals.
    const endChild = () =>
      child.exitCode == null &&
      child.signalCode == null &&
      signalGroup('SIGTERM')
    process.once('exit', endChild)
    const forward = signal => {
      say(`exec: ${signal}, passed on to the command's process group`)
      signalGroup(signal)
    }
    signals.on('SIGHUP', forward)
    signals.on('SIGINT', forward)
    signals.on('SIGTERM', forward)
    try {
      return await new Promise(resolve => {
        child.on('error', error => {
          say(`exec: ${command[0]} did not start: ${error.message}`)
          resolve(127)
        })
        child.on('exit', (code, signal) =>
          resolve(code ?? 128 + (osConstants.signals[signal] ?? 0))
        )
      })
    } finally {
      signals.off('SIGHUP', forward)
      signals.off('SIGINT', forward)
      signals.off('SIGTERM', forward)
      process.off('exit', endChild)
    }
  } finally {
    // A refusal is said, never thrown: the command's own exit code stands.
    try {
      handover.remove()
      say(
        `exec: removed ${handover.file}${handover.keyringFile == null ? '' : ` and ${handover.keyringFile}`}`
      )
    } catch (error) {
      say(`exec: ${error.message}; remove it by hand`)
    }
  }
}

/**
 * A lone run's SIGINT and SIGTERM. On the first it says so, marks `held`
 * stopped and runs its releases (the run's leases by the ids it recorded,
 * its browser daemon, its stack, which a stack still coming up is from
 * before up starts: stopped, and taken down; run.mjs) for up to `graceMs`,
 * and a stack teardown under way (held.teardowns), or an attach to a
 * caller's device still unanswered (callerLeases.mjs), for up to
 * `teardownGraceMs` more, then asks the Mason target to release every lease whose label starts with `e2e-run <run id> `
 * under the principal the run's grants answered (mesh.mjs
 * releaseLeasesByHolder): a lease granted while its call was in flight,
 * whose id the run never recorded; never one the run's caller holds
 * (`run --lease`). It then has the run make its
 * result.json Blocked `stopped by <signal>`, keeping its outcomes (Mason
 * shortfalls, accepted goldens, cloud usage), and exits 130 (SIGINT) or 143
 * (SIGTERM); a run that had written its own report before the signal keeps
 * it, and the stop exits with the run's code. `held.releaseAll` waits for a
 * drain the run's own finally has begun (run.mjs), never racing it. A
 * second signal exits at once, with its own code; a repeat of the first
 * signal within `repeatWindowMs` is the same stop (a terminal's Ctrl-C,
 * which reaches npm and the run both, npm passing its copy on). `onRun` takes what
 * runOne tells it of the run (run.mjs deps.onRun); `done` answers the
 * stop's exit code once it has exited (never, in a real process); `off`
 * removes the handlers.
 */
export function stopOnSignals({
  held,
  signals = process,
  exit = code => process.exit(code),
  say,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()),
  graceMs = RUN_RELEASE_GRACE_MS,
  teardownGraceMs = STACK_TEARDOWN_GRACE_MS,
  release = releaseLeasesByHolder,
  fetchFn = fetch,
  now = Date.now,
  repeatWindowMs = SIGNAL_REPEAT_WINDOW_MS
}) {
  let run
  let stopping
  let first
  const stop = async signal => {
    const code = SIGNAL_EXIT_CODES[signal]
    say(`${signal}: the run stops, releasing what it holds`)
    let letGo = false
    const runLetGo = held.releaseAll().then(
      () => (letGo = true),
      error => {
        letGo = true
        say(`releasing the run's devices failed: ${error.message}`)
      }
    )
    await Promise.race([runLetGo, sleep(graceMs)])
    // A stack teardown under way is let finish (its own calls have deadlines): cut short, it leaves the machine, Space and pool name held.
    // An unanswered attach to a caller's device has its own, shorter limit, and is named as what it is.
    if (held.teardowns?.size > 0) {
      const stackUnderWay = () =>
        [...held.teardowns.values()].includes(undefined)
      if (stackUnderWay())
        say(
          `a stack teardown is under way: waiting for it, up to ${teardownGraceMs / 60_000} min more (a second signal exits now)`
        )
      for (const what of held.teardowns.values())
        if (what != null) say(`${what} (a second signal exits now)`)
      if (
        !(await held.teardownsDone({ sleep, limitMs: teardownGraceMs })) &&
        stackUnderWay()
      )
        say(
          `the stack teardown did not end within ${teardownGraceMs / 60_000} min: the reaper takes down what its ledger names`
        )
    }
    if (!letGo)
      say(
        `the run did not let go of what it holds within ${graceMs / 1000} s: Mason is asked to`
      )
    if (run?.target != null) {
      try {
        const { released, refused } = await release({
          target: run.target,
          prefix: `e2e-run ${run.runId} `,
          principal: held.principal,
          // The leases the run's caller holds, whatever their label.
          ...(run.callerLeases?.size > 0 ? { keep: run.callerLeases } : {}),
          fetchFn
        })
        for (const { device, label } of released)
          say(`released ${device}, which ${label} still held on Mason`)
        for (const { device, label, status } of refused)
          say(
            `Mason answered ${status} releasing ${device} (${label}); left as it is`
          )
        if (released.length === 0) say('Mason: no lease of this run left')
      } catch (error) {
        say(`releasing this run's Mason leases failed: ${error.message}`)
      }
    }
    if (run != null) {
      // A run that had finished before the signal keeps its result and its exit code.
      const kept = run.stopped(signal)
      if (kept != null) {
        say(
          `result: ${join(run.runDir, 'result.json')} (the run had finished before ${signal}; exit ${kept})`
        )
        exit(kept)
        return kept
      }
      say(
        `result: ${join(run.runDir, 'result.json')} (blocked: stopped by ${signal}; exit ${code})`
      )
    }
    exit(code)
    return code
  }
  const onSignal = signal => {
    if (stopping != null) {
      if (signal === first.signal && now() - first.at < repeatWindowMs) {
        say(
          `${signal} again within ${repeatWindowMs / 1000} s: the same stop, still releasing`
        )
        return
      }
      say(`${signal} again: exiting now`)
      exit(SIGNAL_EXIT_CODES[signal])
      return
    }
    first = { signal, at: now() }
    stopping = stop(signal)
  }
  signals.on('SIGHUP', onSignal)
  signals.on('SIGINT', onSignal)
  signals.on('SIGTERM', onSignal)
  return {
    onRun: view => (run = view),
    done: () => stopping,
    off: () => {
      signals.off('SIGHUP', onSignal)
      signals.off('SIGINT', onSignal)
      signals.off('SIGTERM', onSignal)
    }
  }
}

/**
 * A lone run whose event loop drains before the run settles: the scenario
 * awaits something nothing is left to settle, and Node would exit 0 with no
 * result.json. On the drain (`beforeExit`, which an explicit exit never
 * fires) it says which result.json was not written, lets go of what the run
 * holds, writes a harness-error result.json in the report's place, and
 * exits 3. `runDirOf` answers the run's directory once runOne has told it
 * (onRun), `resultOf` the scenario and surface the run was asked for; `off`
 * removes the handler.
 */
export function exitOnDrain({
  held,
  events = process,
  exit = code => process.exit(code),
  say,
  runDirOf,
  resultOf = () => ({}),
  // The process's exit code when the loop ends before exit is called: process.exitCode, for the real process alone.
  setExitCode = code => {
    if (events === process) process.exitCode = code
  }
}) {
  let draining = false
  const onDrain = async () => {
    // Releasing schedules work, and its own drain fires the event again.
    if (draining) return
    draining = true
    // Exit 3 even should a release await nothing and the loop drain again before exit(3).
    setExitCode(3)
    const runDir = runDirOf()
    say(
      `harness-error: the run ended without writing ${runDir == null ? 'its result.json' : join(runDir, 'result.json')}: the scenario awaited something nothing was left to settle (exit 3)`
    )
    // The run's directory gets the harness-error in place of the report it never wrote, as a settled run's does (run.mjs).
    const resultFile = runDir == null ? undefined : join(runDir, 'result.json')
    try {
      if (resultFile != null && !existsSync(resultFile))
        writeFileSync(
          resultFile,
          `${redact(
            JSON.stringify(
              {
                ...resultOf(),
                status: 'harness-error',
                reason:
                  'the run ended without writing result.json: the scenario awaited something nothing was left to settle; the runner wrote this one',
                runner: { runDir }
              },
              null,
              2
            )
          )}\n`
        )
    } catch (error) {
      // Still a harness error: let go of what the run holds and exit 3.
      say(`writing ${resultFile} failed: ${error.message}`)
    }
    try {
      await held.releaseAll()
    } catch (error) {
      say(`releasing the run's devices failed: ${error.message}`)
    }
    exit(3)
  }
  events.on('beforeExit', onDrain)
  return { off: () => events.off('beforeExit', onDrain) }
}

/** The runner runs the checkout it is in, every command alike: `--checkout` is refused, naming the checkout to cd to. */
const refuseCheckout = flags => {
  if (flags['--checkout'] != null)
    throw new Blocked(otherCheckout(resolve(flags['--checkout'])))
}

/** One command; answers its exit code. */
/** The commands that read the site: the testing Space, the stacks' addresses or the test mailbox. */
const SITE_COMMANDS = new Set([
  'exec',
  'run',
  'sweep',
  'judge-eval',
  'stack',
  'goldens',
  'doctor'
])

/**
 * The site a sweep hands its droplet run on stdin, beside the secrets (a
 * droplet has no Mason to load it from), or undefined: read only for a
 * `run` on a `--stack-handle` with `--secrets -`.
 */
export function siteOnStdin(command, rest, readStdin) {
  const at = rest.indexOf('--secrets')
  if (command !== 'run' || !rest.includes('--stack-handle')) return undefined
  if (at < 0 || rest[at + 1] !== '-') return undefined
  return readSecrets('-', { readStdin }).site
}

/**
 * A run's deps: main's stdin, read once (the site and the secrets share it,
 * siteOnStdin), unless the caller hands the run its own reader; then the
 * caller's run deps and `extra`.
 */
export const runDepsOf = (deps, extra) => ({
  readStdin: deps.readStdin,
  ...(deps.run ?? {}),
  ...extra
})

/** Those that run on without it when Mason cannot hand it over (`exec` with no target, `goldens pins`, `doctor`): a read of the site then blocks, naming where it comes from. */
const SITE_OPTIONAL = new Set(['exec', 'goldens', 'doctor'])

export async function main(argv, deps = {}) {
  const print = deps.print ?? (line => process.stdout.write(`${line}\n`))
  const say = line => print(redact(line))
  const [command, ...all] = argv
  // exec's command is everything after its first `--`, never parsed as flags.
  const split = command === 'exec' ? all.indexOf('--') : -1
  const rest = split < 0 ? all : all.slice(0, split)
  // Stdin is read once, whoever asks first: the site below, or the command's secrets.
  let stdin
  const readOnce = deps.readStdin ?? (() => readFileSync(0, 'utf8'))
  deps = { ...deps, readStdin: () => (stdin ??= readOnce()) }
  try {
    // The site (site.mjs) is handed over, never committed: on stdin as `site` by a sweep to a machine with no Mason access (a browser droplet), else loaded from Mason, before a command that reaches a stack, the testing Space or a seat.
    const handed = siteOnStdin(command, rest, deps.readStdin)
    if (handed != null) setHandedSite(handed)
    else if (SITE_COMMANDS.has(command))
      try {
        await loadSite({
          resolveTarget: () =>
            (deps.masonTarget ?? masonTarget)({ env: deps.env ?? process.env }),
          fetchFn: deps.fetchFn,
          say
        })
      } catch (error) {
        if (!SITE_OPTIONAL.has(command) || error?.name !== 'Blocked')
          throw error
        say(`site not loaded: ${error.message}`)
      }
    if (command === 'exec') {
      if (split < 0)
        throw new Blocked(
          'exec runs a command after --: npm run e2e -- exec [--secret-names a,b] [--secrets -] [--run-dir d] -- <command…>'
        )
      const { words, flags } = parseFlags(rest)
      refuseCheckout(flags)
      if (words.length > 0)
        throw new Blocked(
          `exec takes its command after --, not ${words.join(' ')}`
        )
      return await execCommand(flags, all.slice(split + 1), deps, say)
    }
    const { words, flags } = parseFlags(rest)
    refuseCheckout(flags)
    if (command === 'run' && words.length === 1) {
      only(
        flags,
        [
          '--scenario',
          '--surface',
          '--stack',
          '--stack-handle',
          '--run-id',
          '--fault',
          '--stage',
          '--accept-goldens',
          '--label',
          '--build-ref',
          '--app-at-build-ref',
          '--run-dir',
          '--artifacts',
          '--app',
          '--secrets-file',
          '--secrets',
          '--harness',
          '--bench-ip',
          '--size',
          '--keep-screens',
          '--exclude-devices',
          '--allow-cloud',
          '--dev-space',
          '--address-label',
          '--seat-command',
          '--lease'
        ],
        'run'
      )
      refuseAppAtBuildRef(flags)
      if (flags['--secrets-file'] != null) throw new Blocked(NO_SECRETS_FILE)
      // What the run holds, which a signal lets go of (stopOnSignals); its id, which the release by label matches.
      const held = new HeldReleases()
      const signalled = stopOnSignals({
        held,
        signals: deps.signals,
        exit: deps.exit,
        say,
        sleep: deps.sleep,
        graceMs: deps.graceMs,
        release: deps.releaseLeasesByHolder,
        fetchFn: deps.fetchFn
      })
      // The run's directory, which a drain names (exitOnDrain).
      let view
      const drained = exitOnDrain({
        held,
        events: deps.signals,
        exit: deps.exit,
        say,
        runDirOf: () => view?.runDir,
        // The spec's resolved scenario and surface, as a settled run's result.json has them.
        resultOf: () => ({
          ...(view?.scenario == null ? {} : { scenario: view.scenario }),
          surface: view?.surface ?? flags['--surface'] ?? ''
        })
      })
      const onRun = run => {
        view = run
        signalled.onRun(run)
      }
      let code
      try {
        ;({ code } = await runOne(
          {
            file: resolve(words[0]),
            scenario: flags['--scenario'],
            surface: flags['--surface'],
            stack: flags['--stack'],
            stackHandle:
              flags['--stack-handle'] == null
                ? undefined
                : resolve(flags['--stack-handle']),
            runId: flags['--run-id'] ?? newRunId(),
            fault: flags['--fault'],
            stage: flags['--stage'],
            acceptGoldens: flags['--accept-goldens'] ?? [],
            label: flags['--label'],
            buildRef: flags['--build-ref'],
            ...(flags['--app-at-build-ref'] === true
              ? { appAtBuildRef: true }
              : {}),
            runDir: flags['--run-dir'],
            artifacts:
              flags['--artifacts'] == null
                ? undefined
                : resolve(flags['--artifacts']),
            apps: parseApps(flags['--app']),
            secretsFile: flags['--secrets'],
            harness: flags['--harness'],
            keepScreens: flags['--keep-screens'] === true,
            benchIp: flags['--bench-ip'],
            size: sizeFlag(flags, '--size'),
            // Added to the settings' excludeDevices.
            ...(flags['--exclude-devices'] == null
              ? {}
              : {
                  excludeDevices: parseExcludeDevices(
                    flags['--exclude-devices']
                  )
                }),
            ...(flags['--allow-cloud'] === true ? { allowCloud: true } : {}),
            ...(flags['--dev-space'] == null
              ? {}
              : { devSpace: devSpaceOf(flags) }),
            ...(flags['--address-label'] == null
              ? {}
              : { addressLabel: flags['--address-label'] }),
            ...(flags['--seat-command'] == null
              ? {}
              : { seatCommand: flags['--seat-command'] }),
            // The devices the caller holds a lease on, by role.
            ...(flags['--lease'] == null
              ? {}
              : { leases: parseLeases(flags['--lease']) })
          },
          runDepsOf(deps, { print, held, onRun })
        ))
      } finally {
        drained.off()
        // Stopping, the handlers stay: a second signal exits at once.
        if (signalled.done() == null) signalled.off()
      }
      if (signalled.done() == null) return code
      // A run that ended while a signal stopped it: the stop writes result.json and exits.
      const stopped = await signalled.done()
      signalled.off()
      return stopped
    }
    if (command === 'sweep' && words.length === 0) {
      // A sweep runs this checkout's HEAD: a ref is checked out, never named.
      if (flags['--ref'] != null) throw new Blocked(refRefused(flags['--ref']))
      only(
        flags,
        [
          '--category',
          '--only',
          '--stacks',
          '--names',
          '--max-devices',
          '--exclude-devices',
          '--fault',
          '--accept-goldens',
          '--browser-droplets',
          '--browser-slots',
          '--stage',
          '--label',
          '--app',
          '--bench-ip',
          '--size',
          '--browser-size',
          '--secrets-file',
          '--secrets',
          '--allow-cloud',
          '--dev-space',
          '--address-label',
          '--build-ref',
          '--app-at-build-ref',
          '--seat-command'
        ],
        'sweep'
      )
      refuseAppAtBuildRef(flags)
      if (flags['--secrets-file'] != null) throw new Blocked(NO_SECRETS_FILE)
      const count = (flag, fallback, least) => {
        if (flags[flag] == null) return fallback
        const value = Number(flags[flag])
        if (!Number.isInteger(value) || value < least)
          throw new Blocked(
            `${flag} is a whole number of at least ${least}, not ${flags[flag]}`
          )
        return value
      }
      const { code } = await (deps.runSweep ?? runSweep)(
        {
          // The branch every build is requested on, for a HEAD that is on none.
          ...(flags['--build-ref'] == null
            ? {}
            : { buildRef: flags['--build-ref'] }),
          ...(flags['--app-at-build-ref'] === true
            ? { appAtBuildRef: true }
            : {}),
          category: flags['--category'],
          only: flags['--only'] ?? [],
          // With --names and no --stacks, the sweep's plain stacks take the names its sets of services leave.
          stacks: count(
            '--stacks',
            flags['--names'] == null ? sweepDefaults.stacks : undefined,
            1
          ),
          names: flags['--names'] ?? [],
          ...(flags['--max-devices'] == null
            ? {}
            : { maxDevices: parseMaxDevices(flags['--max-devices']) }),
          // Added to the settings' excludeDevices.
          ...(flags['--exclude-devices'] == null
            ? {}
            : {
                excludeDevices: parseExcludeDevices(flags['--exclude-devices'])
              }),
          // At most thirty-two pool names exist. Browser droplets are refused: their runner holds no Mason key, and a browser row leases its browser from the mesh.
          browserDroplets: noBrowserDroplets(
            count('--browser-droplets', sweepDefaults.browserDroplets, 0)
          ),
          // The browser rows the sweep runs at once, in place of the settings' browserSlots for this sweep.
          ...(flags['--browser-slots'] == null
            ? {}
            : { browserSlots: count('--browser-slots', undefined, 0) }),
          stage: flags['--stage'],
          ...(flags['--allow-cloud'] === true ? { allowCloud: true } : {}),
          ...(flags['--dev-space'] == null
            ? {}
            : { devSpace: devSpaceOf(flags) }),
          ...(flags['--address-label'] == null
            ? {}
            : { addressLabel: flags['--address-label'] }),
          ...(flags['--seat-command'] == null
            ? {}
            : { seatCommand: flags['--seat-command'] }),
          // Handed to every run, the Mac's and the browser droplets', as `run` takes them.
          ...(flags['--fault'] == null ? {} : { fault: flags['--fault'] }),
          acceptGoldens: flags['--accept-goldens'] ?? [],
          label: flags['--label'],
          apps: parseApps(flags['--app']),
          benchIp: flags['--bench-ip'],
          size: sizeFlag(flags, '--size'),
          browserSize: sizeFlag(flags, '--browser-size'),
          secretsFile: flags['--secrets']
        },
        { ...(deps.sweep ?? {}), print }
      )
      return code
    }
    if (command === 'judge-eval' && words.length === 0) {
      only(
        flags,
        ['--import-from-store', '--budget-usd', '--secrets-file', '--secrets'],
        'judge-eval'
      )
      if (flags['--secrets-file'] != null) throw new Blocked(NO_SECRETS_FILE)
      const budget =
        flags['--budget-usd'] == null
          ? undefined
          : Number(flags['--budget-usd'])
      if (budget != null && !(budget > 0))
        throw new Blocked(
          `--budget-usd is a number of dollars above 0, not ${flags['--budget-usd']}`
        )
      const { code } = await (deps.judgeEval ?? judgeEval)(
        {
          checkout: deps.checkout ?? TEAMSTATION_ROOT,
          importFromStore: flags['--import-from-store'],
          budgetUsd: budget,
          secretsFile: flags['--secrets']
        },
        { ...(deps.judge ?? {}), print }
      )
      return code
    }
    if (command === 'secrets' && words[0] === 'check' && words.length === 1) {
      only(flags, ['--secrets-file', '--secrets'], 'secrets check')
      // What was handed over on stdin, then Mason's: names only, never a value.
      const secrets = secretsOf(flags, deps)
      const handed = Object.keys(secrets)
      const retired = handed.filter(name => RETIRED_KEYS.includes(name))
      const others = handed.filter(name => !RETIRED_KEYS.includes(name))
      if (retired.length > 0)
        say(
          `also supplied, retired (no longer read, never handed out): ${retired.join(', ')}`
        )
      if (others.length > 0) say(`also handed over: ${others.join(', ')}`)
      const target = (deps.masonTarget ?? masonTarget)({
        env: deps.env ?? process.env
      })
      say(`Mason ${target.origin} (${target.source}), project ${PROJECT}:`)
      const rows = await (deps.checkTestingSecrets ?? checkTestingSecrets)({
        target,
        fetchFn: deps.fetchFn
      })
      for (const { name, masonName, state } of rows)
        say(
          `${state === 'present' ? 'present ' : `${state}:`} ${name} (${masonName})`
        )
      // A testing secret Mason holds no default variant of fails the check: a preflight gates on it.
      // The test mailbox is optional: only a scenario that reads mail needs it.
      const short = rows
        .filter(row => row.state !== 'present' && row.name !== 'mailbox')
        .map(row => row.name)
      if (short.length > 0) say(`secrets check: missing ${short.join(', ')}`)
      return short.length > 0 ? 2 : 0
    }
    if (command === 'stack') return await stackCommand(words, flags, deps, say)
    if (command === 'goldens')
      return await goldensCommand(words, flags, deps, say)
    if (command === 'devices' && words.length === 0)
      return await devicesCommand(flags, deps, say)
    if (command === 'doctor' && words.length === 0)
      return await doctor(flags, deps, say)
    say(
      'usage: npm run e2e -- run <file> … | sweep … | judge-eval … | secrets check | stack up|down|status|prune|certificates import | devices | doctor | exec … -- <command> | goldens import|pins|merge|drop|prune  (e2e/runner/README.md)'
    )
    return 2
  } catch (error) {
    const blocked = error instanceof Blocked || error?.name === 'Blocked'
    const fault =
      error instanceof HarnessFault || error?.name === 'HarnessFault'
    say(
      `${blocked ? 'blocked: ' : fault ? 'harness-error: ' : ''}${error instanceof Error ? error.message : String(error)}`
    )
    return blocked ? 2 : fault ? 3 : 1
  }
}

if (
  process.argv[1] != null &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main(process.argv.slice(2)).then(code => process.exit(code))
}
