// npm run e2e -- sweep: every scenario of a TeamStation ref, from the bench.
//
//   1 secrets   the caller's, read once: the infrastructure keys; and the
//               Mason target (mason.mjs), which the Mac pass's devices need
//               and the testing secrets come from: once the items are known,
//               every testing secret they need is fetched from Mason by name
//               (testingSecrets.mjs) and handed to each run, the Mac's and
//               the browser droplets', on its secrets; one Mason does not
//               have is left to the run that needs it, which blocks naming it
//   2 checkout  the one --checkout names (its branch is the ref), else a
//               fetch of --ref into the sweep's directory, installed
//   3 items     each manifest scenario on each surface (a harness of
//               version 2's less its streaming specs), narrowed by
//               --category and --only (items.mjs)
//   4 stacks    K pool stacks of the ref's commit, brought up at once, while
//               the browser droplets are made and set up. For each set of
//               services a stack is brought up with that scenarios declare
//               (real-dictation, google-maps, or both), one stack more,
//               brought up with that set on the caller's keys for it, which
//               only the scenarios declaring those services take
//               (scheduler.mjs StackSlots); without a key, none for that
//               set, and its scenarios are blocked naming it. With --names,
//               every stack takes its pool name from it, in order (the
//               plain stacks first, then one per set), and a --names too
//               short for them all blocks before anything is brought up;
//               else each takes the lowest free testing name Mason lists. Each stack is in the
//               sweep's release list from the moment its ledger is written,
//               before anything of it is made, so a stop at any point takes
//               it down
//   5 passes    at once: the droplet pass, the no-video, no-GPU browser
//               scenarios dealt longest first to N browser droplets
//               (browserDroplets.mjs); and the Mac pass, the scheduler
//               over Mason's devices, simulators where allowed and the Mac's
//               browser slots (scheduler.mjs). Both take their stack slots
//               from the same stacks. A run still going past its ceiling,
//               max(10 min, 3 × its manifest minutes) plus the device wait
//               once per role (harness.mjs runCeilingMs), is ended as a
//               harness error, what it held released and its stack's fault
//               cleared; a stack whose fault could not be cleared takes no
//               more items, and the sweep goes on
//   6 down      every stack, and every browser droplet with its key, in
//               finally, whatever happened: a sweep that ends before its
//               droplet pass (its Mac pass threw) stops that pass and
//               destroys its droplets itself. Stopped by a
//               signal, it starts no more runs, first lets go of what its
//               in-flight Mac runs hold (their device leases, created
//               devices and local browser daemons; for up to
//               RUN_RELEASE_GRACE_MS: each run releases the leases it
//               recorded, by id), asks Mason to let go of every lease
//               labelled with its runs' prefix and held by their principal
//               (mesh.mjs releaseLeasesByHolder), takes down its stacks and
//               droplets, then asks once more, for a lease a run was
//               granted meanwhile, logging each pass.
//               A stray error (an unhandled rejection or an uncaught
//               exception) never ends the sweep: from its start to the end
//               of this step it is the harness-error of the Mac
//               run(s) it came from (contain.mjs), which release what they
//               hold, and the sweep carries on
//               A sweep that fetched its own checkout (no --checkout)
//               removes it, by its own path, once it ends or is stopped;
//               its directory keeps sweep.log, ledger.json, summary.json
//               and each run's directory
//   7 summary   one row per item, every status counted once, and the Mason
//               shortfalls totalled by tool or capability with the count
//               of scenarios that met each (shortfalls.mjs), in
//               summary.json's `shortfalls` and as sweep.log's last section
//
// The sweep's directory holds sweep.log, ledger.json (every droplet it made:
// its stacks and its browser droplets), each run's directory and
// summary.json. Exit 0 when every item passed, 1 otherwise.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  APP_VARIANTS,
  isVariantKind,
  variantRequest,
  variantRun
} from '../appVariants.mjs'
import {
  BROWSER_SIZE,
  BROWSER_TAG,
  CHAT_CRYPTO,
  runDropletPass
} from '../browserDroplets.mjs'
import {
  buildBranchOf,
  buildSlot,
  buildsOf,
  obtainBuild,
  obtainOnce,
  roleInstalls,
  UNDER_WAY
} from '../buildRuns.mjs'
import { applyFlags, loadConfig, REPOSITORY } from '../config.mjs'
import { Containment } from '../contain.mjs'
import { checkAccept, stageOf } from '../goldens.mjs'
import { appsOf, runItem, slugOf } from '../harness.mjs'
import { HeldReleases, RUN_RELEASE_GRACE_MS } from '../held.mjs'
import { HUB_OUTAGE_MS, rideOutHubOutage } from '../hubOutage.mjs'
import { harnessVersionOf, loadMasonClient } from '../load.mjs'
import {
  buildKeyOf,
  connectTarget,
  devicesUrl,
  masonTarget,
  readyLocalDaemon,
  runMasonHomes
} from '../mason.mjs'
import { destroyLabelled, masonFor } from '../mason/machines.mjs'
import { execFile } from '../mason/remote.mjs'
import { excludedSet, releaseLeasesByHolder } from '../mesh.mjs'
import { EXIT_CODES } from '../run.mjs'
import { Blocked, readSecrets, redact, remember } from '../secrets.mjs'
import { gapShortfalls, shortfallTotals, totalLines } from '../shortfalls.mjs'
import { LABEL_MAX, labelFromBranch, labelOf } from '../stacks/names.mjs'
import {
  BROUGHT_UP,
  broughtUpWith,
  contextOf,
  down,
  keyedServices,
  POOL,
  SERVICE_SECRETS,
  serviceSecrets,
  SIZE,
  stopStackComingUp,
  up
} from '../stacks/pool.mjs'
import {
  fetchTestingSecrets,
  FIXTURE_SECRETS,
  neededSecrets
} from '../testingSecrets.mjs'
import {
  dealLongestFirst,
  itemsOf,
  keyOf,
  readDurations,
  readManifest,
  writeDurations
} from './items.mjs'
import {
  DeviceQuarantine,
  runMacPass,
  StackSlots,
  summarize
} from './scheduler.mjs'

const RUNNER_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
/** A reason's first line, for a one-line row: summary.json keeps it whole. */
export const firstLine = text => String(text).split('\n')[0].slice(0, 300)

/** How far apart the sweep's stacks start, so their pool claims never cross. */
export const STACK_STAGGER_MS = 45_000
/** How long a stopped sweep waits for a stack still being made to stop, before taking it down from its ledger, and again after. */
export const STACK_STOP_GRACE_MS = 120_000
/** Browser droplets an earlier sweep left behind are destroyed once this old. */
export const LEFTOVER_MS = 12 * 60 * 60 * 1000
/** How long a sweep that ends before its droplet pass lets that pass end, once its droplets are destroyed, before destroying again what a create left. */
export const DROPLET_PASS_GRACE_MS = 60_000

/** How long a stopped sweep waits for its runs to let go of what they hold before it asks Mason to (held.mjs). */
export { RUN_RELEASE_GRACE_MS }

const stampNow = date =>
  date.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')

/** npm ci, three tries with a backoff. */
async function installed(exec, cwd, { sleep, say }) {
  for (let attempt = 1; ; attempt++) {
    const ran = await exec(
      'npm',
      ['ci', '--no-audit', '--no-fund', '--loglevel=error'],
      { cwd }
    )
    if (ran.code === 0) return
    if (attempt === 3)
      throw new Error(
        `npm ci in ${cwd} failed three times: ${ran.stderr.trim().split('\n').slice(-3).join(' | ')}`
      )
    say(`npm ci in ${cwd} failed (try ${attempt}); again in ${attempt * 20} s`)
    await sleep(attempt * 20_000)
  }
}

/** The checkout the sweep reads its specs from, its branch and its commit. */
async function checkoutFor(options, { exec, dir, sleep, say }) {
  const git = async (cwd, args) => {
    const ran = await exec('git', ['-C', cwd, ...args])
    if (ran.code !== 0)
      throw new Error(`git ${args.join(' ')} failed: ${ran.stderr.trim()}`)
    return ran.stdout.trim()
  }
  if (options.checkout != null) {
    const checkout = resolve(options.checkout)
    const branch = await git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (options.ref != null && options.ref !== branch)
      throw new Blocked(
        `--checkout ${checkout} is at ${branch}, not --ref ${options.ref}`
      )
    return {
      checkout,
      branch,
      commit: await git(checkout, ['rev-parse', 'HEAD'])
    }
  }
  if (options.ref == null)
    throw new Blocked(
      'sweep takes --ref <teamstation branch> or --checkout <ts>'
    )
  const checkout = join(dir, 'teamstation')
  mkdirSync(checkout, { recursive: true })
  await git(checkout, ['init', '-q'])
  say(`fetching TeamStation ${options.ref}`)
  await git(checkout, ['fetch', '-q', '--depth', '1', REPOSITORY, options.ref])
  await git(checkout, ['checkout', '-q', 'FETCH_HEAD'])
  await installed(exec, checkout, { sleep, say })
  // The chat crypto Node addon, which the chat specs load and npm ci does not build; a ref from before it has none.
  if (existsSync(join(checkout, CHAT_CRYPTO))) {
    say('building the chat crypto addon')
    const built = await exec('node', [CHAT_CRYPTO, 'node'], { cwd: checkout })
    if (built.code !== 0)
      throw new Error(
        `building the chat crypto addon failed: ${built.stderr.trim().split('\n').slice(-3).join(' | ')}`
      )
  }
  return {
    checkout,
    branch: options.ref,
    commit: await git(checkout, ['rev-parse', 'HEAD'])
  }
}

/**
 * Each of K stacks' labels: the sweep's label alone for one, else the label
 * and `-s<n>`, so stacks brought up in the same second never share an id.
 */
export function stackLabels(label, count) {
  if (count <= 1) return [label]
  const base = labelOf(label)
    .slice(0, LABEL_MAX - 4)
    .replace(/-+$/, '')
  return Array.from({ length: count }, (_, i) =>
    base === '' ? `s${i + 1}` : `${base}-s${i + 1}`
  )
}

/**
 * The pool names `--names` gives the stacks, or none: each a pool name, once,
 * and at least as many as `--stacks`, which is at most the pool's thirty-two.
 * The stacks brought up with services take the names after the plain ones'
 * (stacksNeeded).
 */
export function stackNames(options) {
  const names = options.names ?? []
  if (options.stacks != null && options.stacks > POOL.length)
    throw new Blocked(
      `--stacks is at most ${POOL.length}, one stack per pool name, not ${options.stacks}`
    )
  for (const name of names)
    if (!POOL.includes(name))
      throw new Blocked(
        `--names takes pool names (${POOL[0]} … ${POOL.at(-1)}), not ${name}`
      )
  if (new Set(names).size !== names.length)
    throw new Blocked('--names gives a pool name twice')
  if (
    names.length > 0 &&
    options.stacks != null &&
    names.length < options.stacks
  )
    throw new Blocked(
      `--names gives ${names.length} name(s) for --stacks ${options.stacks}`
    )
  return names
}

/**
 * How many plain stacks a sweep brings up beside its one per set of services:
 * `--stacks`, else with `--names` the names the sets leave, else one; never
 * more than its plain items, and none without them. With `--names`, blocks
 * when it gives fewer names than plain stacks and sets together.
 */
export function stacksNeeded({ stacks, names = [], plainItems, serviced }) {
  const wanted =
    stacks ?? (names.length > 0 ? names.length - serviced.length : 1)
  const plain = plainItems === 0 ? 0 : Math.max(1, Math.min(wanted, plainItems))
  const count = plain + serviced.length
  if (names.length > 0 && names.length < count) {
    const sets = serviced.map(row => row.services.join(' and ')).join('; ')
    throw new Blocked(
      `--names gives ${names.length} name(s), and the sweep needs ${count}: ${plain} plain stack(s)${serviced.length === 0 ? '' : `, and one for each set of services its scenarios declare (${sets})`}; give ${count} names, or a lower --stacks`
    )
  }
  return { plain, count }
}

/** The command that names a stack's running services and counts its browser processes. */
export const SERVER_SIDE =
  "systemctl list-units --type=service --state=running --no-legend --plain | awk '{print $1}'; echo browsers=$(pgrep -c -i -f '[c]hrom|[f]irefox|[w]ebkit' || true)"

/** How long reading a stack's services may take: a stalled relay must not hold the stack's teardown. */
export const SERVER_SIDE_TIMEOUT_MS = 60_000

/**
 * The services running on a stack, and how many browser processes, read on
 * its Mason machine; `remoteFor(id)` is the machine's ssh. `mason` still
 * running after `timeoutMs` is ended, and that fails it, so the stack is
 * still taken down.
 */
export async function serverSide(
  remoteFor,
  handle,
  { timeoutMs = SERVER_SIDE_TIMEOUT_MS } = {}
) {
  if (handle.machine == null) throw new Error('the handle names no machine')
  const ran = await remoteFor(handle.machine).ssh(SERVER_SIDE, undefined, {
    timeoutMs
  })
  if (ran.code !== 0)
    throw new Error(`ssh answered ${ran.code}: ${String(ran.stderr).trim()}`)
  const lines = ran.stdout.trim().split('\n')
  const browsers = Number(
    /^browsers=(\d+)$/.exec(lines.at(-1) ?? '')?.[1] ?? NaN
  )
  return {
    units: lines
      .slice(0, -1)
      .filter(line => /^(teamstation|caddy|postgresql|valkey)/.test(line)),
    browsers
  }
}

/** How many seconds `claimSweepDir` steps on before it gives up. */
export const SWEEP_CLAIM_TRIES = 5

/**
 * The sweep's `e2e-sweep-<stamp>` directory with its ledger, `make(name,
 * stamp)`, written there as a new file, so the stamp is this sweep's alone:
 * two sweeps started in one second (the stamp's resolution) would otherwise
 * share a directory, a ledger, their runs' daemon names and the lease prefix
 * each releases. A directory whose ledger is already there is another
 * sweep's: the next second's is tried, SWEEP_CLAIM_TRIES times. A directory
 * the caller names (`--dir`) is theirs, and its ledger is written over.
 */
export async function claimSweepDir(given, runsDir, { now, sleep, make }) {
  for (let tries = 0; ; tries++) {
    const stamp = stampNow(now())
    const name = `e2e-sweep-${stamp.toLowerCase()}`
    const dir = resolve(given ?? join(runsDir, name))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const ledger = make(name, stamp)
    try {
      writeFileSync(
        join(dir, 'ledger.json'),
        `${JSON.stringify(ledger, null, 2)}\n`,
        { mode: 0o600, flag: given == null ? 'wx' : 'w' }
      )
      return { stamp, name, dir, ledger }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (tries + 1 >= SWEEP_CLAIM_TRIES)
      throw new Error(
        `no free sweep directory: ${dir} and the ${tries} before it are other sweeps'`
      )
    await sleep(1000 - (now().getTime() % 1000) + 5)
  }
}

/** Runs one sweep. `deps` holds the clients, as `runOne`'s does. Answers `{ code, summary, dir }`. */
export async function runSweep(options, deps = {}) {
  const env = deps.env ?? process.env
  const exec = deps.exec ?? execFile
  const now = () => deps.now?.() ?? new Date()
  const clock = deps.clock ?? (() => Date.now())
  const sleep =
    deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  // --allow-cloud, on the settings (deps.config's too).
  const config = applyFlags(deps.config ?? loadConfig({ env }), {
    allowCloud: options.allowCloud,
    addressPairLabel: options.addressLabel,
    seatCommand: options.seatCommand
  })
  // Its host and pid say whether it is still going: `reap` leaves the browser droplets of a sweep that is.
  const make = (name, stamp) => ({
    id: name,
    stamp,
    state: 'starting',
    host: deps.hostname ?? hostname(),
    pid: deps.pid ?? process.pid,
    createdAt: now().toISOString(),
    resources: { stacks: [], droplets: [] }
  })
  const { stamp, dir, ledger } = await claimSweepDir(
    options.dir,
    config.runsDir,
    { now, sleep, make }
  )
  const print = deps.print ?? (line => process.stdout.write(`${line}\n`))
  const say = line => {
    const text = redact(line)
    writeFileSync(join(dir, 'sweep.log'), `${text}\n`, { flag: 'a' })
    print(text)
  }
  const ledgerFile = join(dir, 'ledger.json')
  const save = () =>
    writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`, {
      mode: 0o600
    })
  const handles = {}
  // Each runs once: a signal's handler and the finally below may both reach it, and share the one taking down.
  const releases = []
  const releaseOnce = work => {
    let done
    releases.push(() => (done ??= work()))
  }
  // What the in-flight Mac runs hold, let go of at once when a signal stops the sweep.
  const held = deps.held ?? new HeldReleases()
  let items = []
  const rows = []
  // The Mason gaps the sweep itself met (its testing secrets' fetch), as shortfalls under the items they touch.
  const sweepGaps = []
  // The devices this sweep stops giving items, after setup failures in a row (scheduler.mjs); never kept past the sweep.
  const quarantine = new DeviceQuarantine({ say })
  // Stopped by a signal (^C, a kill), the sweep still takes down what it made: its stacks, its browser droplets and their key.
  const signals = deps.signals ?? process
  let machines
  let runTag
  let poolCtx
  // The sweep's hold on the process's Mason homes (readyLocalDaemon), taken once: let go of after everything else is down.
  let sweepLocal
  const stackDown = deps.stackDown ?? down
  let stopping = false
  // Set once the Mason target is known: what this sweep's runs still hold there, released by label and principal.
  let releaseOnHub
  // The TeamStation checkout a sweep fetched for itself (never --checkout's): node_modules and all, gigabytes a sweep.
  // It goes once the sweep ends, by its own path; sweep.log, ledger.json, summary.json and the runs' directories stay.
  const ownCheckout =
    options.checkout == null ? join(dir, 'teamstation') : undefined
  let checkoutRemoved = false
  const removeOwnCheckout = () => {
    if (ownCheckout == null || checkoutRemoved || !existsSync(ownCheckout))
      return
    checkoutRemoved = true
    try {
      rmSync(ownCheckout, { recursive: true, force: true })
      say(
        `removed this sweep's checkout ${ownCheckout}; the runs' directories, sweep.log, ledger.json and summary.json stay (a run's accepted goldens are in its result.json, runner.accepted)`
      )
    } catch (error) {
      say(
        `removing this sweep's checkout ${ownCheckout} failed: ${error.message}`
      )
    }
  }
  // Asks Mason to let go of every lease this sweep's runs still hold, saying what it let go of, or that none was left.
  const releaseLeftOnHub = async when => {
    if (releaseOnHub == null) return
    try {
      const { released, refused } = await releaseOnHub()
      for (const { device, label } of released)
        say(`released ${device}, which ${label} still held on Mason`)
      for (const { device, label, status } of refused)
        say(
          `Mason answered ${status} releasing ${device} (${label}); left as it is`
        )
      if (released.length === 0)
        say(`Mason: no lease of this sweep's runs left ${when}`)
    } catch (error) {
      say(`releasing this sweep's Mason leases failed: ${error.message}`)
    }
  }
  const onSignal = async signal => {
    if (stopping) return
    stopping = true
    say(
      `${signal}: the sweep stops, releasing its runs' devices and browsers, then taking down its stacks and browser droplets`
    )
    ledger.state = 'stopped'
    save()
    // A run's release that hangs (a hub call behind a step under way) keeps nothing else waiting past the grace.
    let letGo = false
    const runsLetGo = held.releaseAll().then(
      () => (letGo = true),
      error => {
        letGo = true
        say(`releasing a run's devices failed: ${error.message}`)
      }
    )
    await Promise.race([runsLetGo, sleep(RUN_RELEASE_GRACE_MS)])
    if (!letGo)
      say(
        `the runs did not let go of what they hold within ${RUN_RELEASE_GRACE_MS / 1000} s: Mason is asked to`
      )
    await releaseLeftOnHub('after the runs let go')
    // A stack still being made is in the list too, from the moment its ledger was written.
    await Promise.all(
      releases.map(
        async release =>
          await release().catch(error =>
            say(`taking down failed: ${error.message}`)
          )
      )
    )
    if (machines != null && runTag != null) {
      for (const gone of await destroyLabelled(machines, runTag).catch(
        () => []
      ))
        say(`destroyed ${gone}`)
    }
    // A lease a run was still waiting on (one taken with its attach answers only once the device is attached) may have been granted since.
    await releaseLeftOnHub('before the sweep exits')
    removeOwnCheckout()
    save()
    ;(deps.exit ?? process.exit)(130)
  }
  signals.on('SIGINT', onSignal)
  signals.on('SIGTERM', onSignal)
  // Stray errors, the Mac runs' or the sweep's own, until everything is down.
  const containment =
    deps.containment ?? new Containment({ proc: signals, say })
  const uncontain = containment.install()
  const record = row => {
    rows.push(row)
    say(
      `${row.status}\t${row.key}\t${row.placement ?? ''}${row.reason == null ? '' : `\t${firstLine(row.reason)}`}`
    )
  }
  try {
    say(
      `$ npm run e2e -- sweep${options.ref == null ? '' : ` --ref ${options.ref}`}${options.category == null ? '' : ` --category ${options.category}`}${(options.only ?? []).length === 0 ? '' : ` --only ${options.only.join(' ')}`}${options.stacks == null ? '' : ` --stacks ${options.stacks}`}${(options.names ?? []).length === 0 ? '' : ` --names ${options.names.join(' ')}`} --browser-droplets ${options.browserDroplets}${(options.excludeDevices ?? []).length === 0 ? '' : ` --exclude-devices ${options.excludeDevices.join(',')}`}${options.fault == null ? '' : ` --fault ${options.fault}`}${(options.acceptGoldens ?? []).length === 0 ? '' : ` --accept-goldens ${options.acceptGoldens.join(' ')}`}`
    )
    // The devices no run of this sweep leases: the settings' excludeDevices with --exclude-devices added.
    const excludeDevices = [
      ...excludedSet(config.excludeDevices, options.excludeDevices)
    ]
    say(
      excludeDevices.length === 0
        ? 'excluded devices: none'
        : `excluded devices (never leased): ${excludeDevices.join(', ')}`
    )
    // 1 the caller's secrets, before anything is asked of anyone
    const given =
      deps.secrets ??
      readSecrets(options.secretsFile, { readStdin: deps.readStdin })
    remember(given)
    // The Mason target the Mac pass's devices are on. Without one, the sweep goes on: the Mac pass blocks once it lists devices.
    let target
    let noTarget
    try {
      target = (deps.masonTarget ?? masonTarget)({ env })
    } catch (error) {
      if (!(error instanceof Blocked || error?.name === 'Blocked')) throw error
      noTarget = error
      say(`${error.message}; the Mac pass blocks once it lists devices`)
    }
    if (target != null)
      releaseOnHub = async () =>
        await (deps.releaseLeasesByHolder ?? releaseLeasesByHolder)({
          target,
          prefix: `e2e-run ${stamp}-m`,
          principal: held.principal,
          fetchFn: deps.fetchFn ?? fetch
        })
    const apps = appsOf(options.apps, config)
    const names = stackNames(options)

    // 2 the checkout, 3 the items
    const { checkout, branch, commit } = await (
      deps.checkoutFor ?? checkoutFor
    )(options, { exec, dir, sleep, say })
    const stage = options.stage ?? stageOf(branch)
    // --accept-goldens writes the sweep's own stage only, as a run's does: refused before anything is brought up.
    const acceptGoldens = options.acceptGoldens ?? []
    checkAccept(stage, { accept: acceptGoldens })
    // The checkout's harness version, read from its harness file: a version-2 checkout's streaming specs are left out.
    const harnessVersion = (deps.harnessVersionOf ?? harnessVersionOf)(checkout)
    items = itemsOf((deps.readManifest ?? readManifest)(checkout), {
      category: options.category,
      only: options.only ?? [],
      checkout,
      harnessVersion
    })
    const durations = readDurations(config.durations)
    const dropletCount = Math.max(0, options.browserDroplets ?? 0)
    const toDroplets =
      dropletCount === 0
        ? []
        : items.filter(item => item.placement === 'droplet')
    const toMac = items.filter(item => !toDroplets.includes(item))
    Object.assign(ledger, { ref: branch, commit, stage, items: items.length })
    // Every run's build ref: --build-ref, else the sweep's --ref, else --checkout's branch, else (a detached checkout) its commit.
    const buildRef =
      options.buildRef ??
      options.ref ??
      (branch == null || branch === '' || branch === 'HEAD' ? commit : branch)
    say(
      `TeamStation ${branch} at ${commit.slice(0, 7)} (${checkout}): ${items.length} item(s), ${toDroplets.length} for ${dropletCount} browser droplet(s), ${toMac.length} for the Mac`
    )
    if (items.length === 0) {
      ledger.state = 'done'
      save()
      return { code: 0, summary: sweepShortfalls(summarize([], [])), dir }
    }
    // 1 (again) the testing secrets every item needs, fetched once; a run whose secret Mason lacks blocks naming it.
    const secrets = await sweepSecrets(items, {
      given,
      target,
      noTarget,
      deps,
      config,
      say,
      onGap: (reason, touched) =>
        sweepGaps.push(
          ...touched.flatMap(item => gapShortfalls(reason, keyOf(item)))
        )
    })

    // 1 (again) each build the Mac's items install, obtained once from now on, beside the stacks, and awaited before the Mac pass.
    const { builds, requested: requestedBuilds } = sweepBuilds(toMac, {
      apps,
      harnessVersion,
      target,
      env,
      commit,
      buildRef,
      branch: buildBranchOf(options.buildRef, options.ref, branch),
      stateDir: config.stateDir,
      deps,
      sleep,
      clock,
      say
    })
    // One variant run per workflow, commit and params for the whole sweep (appVariants.mjs variantRun): two runs needing the same variant follow one request.
    const variantRuns = new Map()
    // The stack each item installing a per-stack kind runs on (keyOf → pool name): the first up that may take it, its run started for that stack alone.
    const homes = new Map()
    // Each variant run the Mac's items need at the commit (the bench, baseline and icon-fixture kinds), started now; a per-stack kind's once its stack is up.
    const variantOf = {
      items: toMac,
      commit,
      branch: buildBranchOf(options.buildRef, options.ref, branch),
      checkout,
      target,
      env,
      stateDir: config.stateDir,
      variantRuns,
      homes,
      deps,
      sleep,
      clock,
      say
    }
    const startedVariants = sweepVariants(variantOf)

    // One stack more for each set of keyed services (real-dictation, google-maps, real-model, real-push: a secret of the caller's each;
    // stream-publisher and rtmp-bench: a stack of their own) that items declare, when the caller supplied its secrets. Any other service
    // with no secret (stack-builds, log-collector) makes no stack of its own:
    // every stack of the sweep is brought up with each one an item declares (everyStack), so its scenarios spread over all of them.
    const setOf = item =>
      Object.keys(SERVICE_SECRETS)
        .filter(service => keyedServices(item.services).includes(service))
        .join(',')
    const everyStack = Object.keys(BROUGHT_UP).filter(
      service =>
        keyedServices([service]).length === 0 &&
        items.some(item => broughtUpWith(item.services).includes(service))
    )
    const serviced = []
    for (const set of new Set(items.map(setOf).filter(set => set !== ''))) {
      const services = set.split(',')
      try {
        serviced.push({ services, secrets: serviceSecrets(services, secrets) })
      } catch (error) {
        if (!(error instanceof Blocked)) throw error
        say(
          `no stack is brought up with ${services.join(', ')}: ${error.message}; the scenarios that declare it are blocked`
        )
      }
    }
    const servicedSets = new Set(serviced.map(row => row.services.join(',')))
    const plainItems = items.filter(item => !servicedSets.has(setOf(item)))
    // With --names, every stack's name is one of them, or nothing is brought up.
    const { plain, count } = stacksNeeded({
      stacks: options.stacks,
      names,
      plainItems: plainItems.length,
      serviced
    })

    // 4 the stacks
    runTag = `${BROWSER_TAG}-${stamp.toLowerCase()}`
    poolCtx = (deps.contextOf ?? contextOf)({
      mason: masonFor(env, deps.masonTarget ?? masonTarget),
      masonHomes: runMasonHomes({ scratch: dir, env }),
      ...(deps.poolDeps ?? {}),
      addressLabel: config.addressPairLabel,
      runsDir: config.runsDir,
      env,
      say,
      ownLive: true
    })
    // The browser machines are Mason test machines, made with the pool's client: the caller's Mason key.
    machines = deps.machines ?? poolCtx.machines
    // What an earlier sweep left: this key's browser machines older than a sweep.
    const left = await destroyLabelled(machines, BROWSER_TAG, {
      olderThan: new Date(now().getTime() - LEFTOVER_MS)
    }).catch(error => {
      say(
        `could not clear the browser machines an earlier sweep left: ${error.message}`
      )
      return []
    })
    if (left.length > 0)
      say(
        `destroyed browser machines an earlier sweep left: ${left.join(', ')}`
      )
    const label = options.label ?? labelFromBranch(branch)

    // 5a the droplet pass starts now: its droplets are made and set up while the stacks come up.
    const shares = dealLongestFirst(toDroplets, dropletCount, durations)
    let stacksReady
    let stacksFailed
    const ready = new Promise((resolve, reject) => {
      stacksReady = resolve
      stacksFailed = reject
    })
    ready.catch(() => undefined)
    // Aborted when the sweep ends before the droplet pass does.
    const stopDroplets = new AbortController()
    const dropletRun = (async () =>
      await (deps.runDropletPass ?? runDropletPass)(shares, {
        machines,
        // The pool's remote(): the relay is asked with the key the browser machines are made with.
        remoteFor: deps.remoteFor ?? poolCtx.remoteFor,
        exec,
        ready,
        secrets,
        apps,
        ref: commit,
        buildRef,
        stage,
        // As the Mac's runs take them; a droplet's detect rows go to this machine's ledger, its accepted pins into the sweep's checkout.
        fault: options.fault,
        acceptGoldens,
        faultLedger: config.ledger,
        checkout,
        size: options.browserSize ?? BROWSER_SIZE,
        runTag,
        label,
        stamp,
        dir: join(dir, 'droplets'),
        devopsRoot: deps.devopsRoot ?? RUNNER_ROOT,
        ledger,
        save,
        say,
        aiBudgetUsd: config.aiBudgetUsd,
        onResult: record,
        sleep,
        clock,
        fetchFn: deps.fetchFn,
        signal: stopDroplets.signal
      }))()
    // Settled here, and its failure thrown below, so it is never unheard while the stacks come up.
    const dropletDone = dropletRun.then(
      value => ({ value }),
      error => ({ error })
    )
    const afterDroplets = async () => {
      const { value, error } = await dropletDone
      if (error != null) throw error
      return value
    }
    // The pass destroys its droplets and key in its own finally when it ends. A sweep that ends first (the Mac pass
    // threw, or a signal) must not leave them to it: the process exits once the sweep returns, the pass still going.
    let dropletsEnded = false
    dropletDone.then(() => (dropletsEnded = true))
    releaseOnce(async () => {
      if (dropletsEnded) return
      stopDroplets.abort()
      const destroy = async why => {
        for (const gone of await destroyLabelled(machines, runTag).catch(
          error => {
            say(`destroying the browser machines failed: ${error.message}`)
            return []
          }
        )) {
          const row = ledger.resources.droplets.find(
            entry => entry.role === 'browser' && entry.id === gone
          )
          if (row != null) row.destroyed = true
          say(`destroyed ${row?.name ?? gone}, ${why}`)
        }
        save()
      }
      await destroy('as the sweep ended before its droplet pass')
      // The pass, its droplets gone, ends; a create that answers after the first look is caught by a second.
      await Promise.race([dropletDone, sleep(DROPLET_PASS_GRACE_MS)])
      if (!dropletsEnded) await destroy('left by a create that answered late')
    })

    // 4 the stacks
    say(
      `bringing ${count} pool stack(s) of ${commit.slice(0, 7)} up${label === '' ? '' : `, labelled ${label}`}${serviced.map(row => `, ${count === 1 ? 'it' : 'one'} with ${row.services.join(' and ')}`).join('')}`
    )
    let stacks
    try {
      const brought = await Promise.allSettled(
        stackLabels(label, count).map(async (stackLabel, index) => {
          // One claim at a time: two pool claims in the same moment can both see the name free.
          await sleep(index * STACK_STAGGER_MS)
          if (stopping)
            throw new Error('the sweep stopped before this stack was started')
          // With --names, every stack's name is its own of them: the plain stacks first, then one per set of services.
          const name = names.length > 0 ? names[index] : undefined
          const stopUp = new AbortController()
          let id
          let made
          let upDone = null
          let failed = false
          const rowOf = () =>
            ledger.resources.stacks.find(stack => stack.id === id)
          const takeDown = async () => {
            await stackDown(poolCtx, id)
            const row = rowOf()
            if (row != null) row.down = true
            save()
          }
          // In the release list from the moment its ledger is written, before its droplet is made.
          const registered = stackId => {
            if (id != null) return
            id = stackId
            ledger.resources.stacks.push({
              role: 'stack',
              id,
              state: 'creating'
            })
            save()
            releaseOnce(async () => {
              // Still being made: stopped at its next step, it takes down what it made; what its ledger names goes too (pool.mjs, a lone run's path as well).
              const outcome = await stopStackComingUp({
                abort: () => stopUp.abort(),
                settled: upDone,
                state: () => ({
                  made: made != null,
                  failedAlone: made == null && failed
                }),
                takeDown,
                waitMs: STACK_STOP_GRACE_MS,
                sleep,
                say,
                name: () => id
              })
              if (outcome !== 'made') return
              const { handle } = made
              const row = rowOf()
              // What ran on the stack, read before it goes: its services, and that no browser did.
              const seen = await serverSide(
                deps.remoteFor ?? poolCtx.remoteFor,
                handle
              ).catch(error => ({ error: error.message }))
              if (row != null) Object.assign(row, seen)
              say(
                `${handle.name} ran ${seen.units == null ? `(not read: ${seen.error})` : `${seen.units.join(', ')}; browser processes: ${seen.browsers}`}`
              )
              await takeDown()
              const droplet = ledger.resources.droplets.find(
                entry => entry.role === 'stack' && entry.stack === handle.name
              )
              if (droplet != null) droplet.destroyed = true
              save()
            })
          }
          const upping = (deps.stackUp ?? up)(poolCtx, {
            ref: commit,
            label: stackLabel,
            benchIp: options.benchIp,
            size: options.size ?? SIZE,
            ...(name == null ? {} : { name }),
            // The dev Space that holds e2e-fixtures/synthetic: --dev-space's, without which up makes nothing.
            devSpace: options.devSpace,
            ...(index < plain
              ? everyStack.length === 0
                ? {}
                : { services: everyStack }
              : {
                  ...serviced[index - plain],
                  services: [...serviced[index - plain].services, ...everyStack]
                }),
            signal: stopUp.signal,
            onLedger: registered
          })
          // Read before anything else hears the up answer, so a release waiting on it finds the handle.
          upDone = upping.then(
            file => {
              made = { handle: JSON.parse(readFileSync(file, 'utf8')), file }
              return 'up'
            },
            () => {
              failed = !stopUp.signal.aborted
              return 'failed'
            }
          )
          await upping
          await upDone
          if (made == null)
            throw new Error(`the handle of ${stackLabel} could not be read`)
          const { handle, file } = made
          registered(handle.id)
          Object.assign(rowOf(), {
            state: 'up',
            name: handle.name,
            machine: handle.machine,
            services: handle.services ?? []
          })
          ledger.resources.droplets.push({
            role: 'stack',
            id: handle.machine,
            name: handle.id,
            stack: handle.name
          })
          save()
          handles[handle.name] = { handle, file }
          startedVariants.push(
            ...sweepVariants({ ...variantOf, stack: handle })
          )
          return handle
        })
      )
      for (const failed of brought.filter(row => row.status === 'rejected'))
        say(
          `a stack did not come up: ${failed.reason instanceof Error ? failed.reason.message : String(failed.reason)}`
        )
      if (Object.keys(handles).length === 0) {
        // Every stack Blocked (a Mason gap, say): the sweep is Blocked naming them, and the droplet pass makes no machine more.
        const reasons = brought.map(row => row.reason)
        const why = `no stack came up: ${[...new Set(reasons.map(reason => (reason instanceof Error ? reason.message : String(reason))))].join('; ')}`
        throw reasons.length > 0 &&
          reasons.every(
            reason => reason instanceof Blocked || reason?.name === 'Blocked'
          )
          ? new Blocked(why)
          : new Error(why)
      }
      stacks = new StackSlots(
        Object.values(handles).map(({ handle, file }) => ({
          name: handle.name,
          services: handle.services ?? [],
          file
        })),
        config.stackSlots ?? 3,
        { homes }
      )
      stacksReady({
        stacks,
        handles: Object.fromEntries(
          Object.entries(handles).map(([pool, { handle }]) => [pool, handle])
        )
      })
    } catch (error) {
      // The droplets end, and are destroyed, before the sweep does: a pass told the stacks failed makes no machine more.
      stacksFailed(error)
      await dropletDone
      // Blocked: the Mac's items never start; each carries the sweep's reason, so its gap is totalled.
      if (error instanceof Blocked)
        for (const item of toMac)
          if (!rows.some(row => row.key === keyOf(item)))
            record({
              key: keyOf(item),
              id: item.id,
              surface: item.surface,
              status: 'blocked',
              reason: error.message,
              placement: 'mac',
              code: EXIT_CODES.blocked,
              seconds: 0
            })
      throw error
    }
    ledger.state = 'running'
    save()

    // 5b the Mac pass, beside the droplet pass
    // The sweep's own Mason client, for the scheduler's listings. A target away for a while (it restarts, or a node
    // relinks) is ridden out: re-connected and asked again for up to HUB_OUTAGE_MS, then the sweep stops as before.
    let controller
    releaseOnce(async () => await controller?.close())
    const listDevices = async () =>
      await rideOutHubOutage(
        async () => {
          if (controller == null) {
            if (target == null) throw noTarget
            const { Mason } = (deps.loadMasonClient ?? loadMasonClient)()
            // The sweep's Mason homes, which its runs share, before the client connects: never ~/.mason.
            sweepLocal ??= await (
              deps.readyLocalDaemon ??
              deps.run?.readyLocalDaemon ??
              readyLocalDaemon
            )({ env, scratch: dir, stateDir: config.stateDir, say })
            controller = await (deps.connectTarget ?? connectTarget)({
              Mason,
              target,
              home: sweepLocal.home,
              say,
              ride: false
            })
          }
          return await controller.devices()
        },
        {
          what: `listing the devices of ${target == null ? 'no Mason target' : devicesUrl(target.origin)}`,
          // A fresh client on the next try: the one it had holds no lease, so closing it lets go of nothing.
          reconnect: async () => {
            const old = controller
            controller = undefined
            await old?.close().catch(() => undefined)
          },
          say,
          sleep,
          clock,
          limitMs: HUB_OUTAGE_MS
        }
      )
    // Every build the Mac's runs install, before the first of them leases a device: a run never holds one idle while Mason builds.
    for (const [slot, outcome] of await settledBuilds(builds))
      say(
        outcome.status === 'fulfilled'
          ? `build ${slot}: Mason build ${outcome.value.id}`
          : `build ${slot}: ${outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)}; the runs that install it block on it`
      )
    // And every variant run they need, so no run follows a cold Mason build inside its ceiling: until its platform's build is listed, or it ends (a run still building its other platform is not waited for).
    for (const { what, platform, outcome } of await settledVariants(
      startedVariants
    ))
      say(
        outcome.status === 'fulfilled'
          ? `variant ${what}: ${outcome.value.status}${UNDER_WAY.has(outcome.value.status) ? `, its ${platform} build published; its other platform's stages are not waited for` : ''}`
          : `variant ${what}: ${outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)}; the runs that install it block on it`
      )
    let n = 0
    const maxDevices = options.maxDevices ?? config.maxDevices ?? {}
    const macPass = async () =>
      await runMacPass(toMac, {
        start: async (item, { stack, assigned, avoid, quarantined = [] }) => {
          // A stopped sweep starts no run: a lease taken now would outlive it.
          if (stopping)
            return {
              key: `${item.id}@${item.surface}`,
              id: item.id,
              surface: item.surface,
              status: 'blocked',
              reason: 'the sweep was stopped before this item began',
              placement: 'mac',
              code: EXIT_CODES.blocked,
              seconds: 0
            }
          const index = ++n
          // A device quarantined this sweep is, for its later runs, as though excluded.
          return await runItem(item, {
            checkout,
            apps,
            secrets,
            stackHandle: stack.file,
            masonScratch: dir,
            assigned,
            avoid,
            maxDevices,
            excludeDevices: [...new Set([...excludeDevices, ...quarantined])],
            runDir: join(dir, 'runs', `${index}-${slugOf(item)}`),
            runId: `${stamp}-m${index}`,
            label,
            stage,
            fault: options.fault,
            acceptGoldens,
            buildRef,
            config,
            deps: {
              runOne: deps.runOne,
              ...(deps.placement == null ? {} : { placement: deps.placement }),
              run: {
                ...(deps.run ?? {}),
                held,
                containment,
                builds,
                requestedBuilds,
                variantRuns
              }
            },
            clock,
            stackName: stack.name,
            say,
            ceilingSleep: deps.ceilingSleep,
            fetchFn: deps.fetchFn
          })
        },
        listDevices,
        stacks,
        browserSlots: options.browserSlots ?? config.browserSlots,
        simulatorSlots: config.simulatorSlots ?? 2,
        maxDevices,
        excluded: excludedSet(excludeDevices),
        quarantine,
        allowCloud: config.allowCloud === true || config.allowCloud === 'only',
        cloudOnly: config.allowCloud === 'only',
        cloudSlots: CLOUD_SLOTS,
        durations,
        pollMs: deps.pollMs ?? 30_000,
        sleep,
        say,
        onResult: record
      })
    await Promise.all([afterDroplets(), macPass()])
    writeDurations(config.durations, rows)
    ledger.state = 'done'
  } catch (error) {
    const blocked = error instanceof Blocked || error?.name === 'Blocked'
    say(
      `${blocked ? 'blocked' : 'the sweep stopped'}: ${error instanceof Error ? error.message : String(error)}`
    )
    ledger.state = blocked ? 'blocked' : 'stopped'
    if (!blocked)
      ledger.error = error instanceof Error ? error.message : String(error)
  } finally {
    signals.off('SIGINT', onSignal)
    signals.off('SIGTERM', onSignal)
    // 6 every stack down, whatever happened
    await Promise.all(
      releases.reverse().map(async release => {
        try {
          await release()
        } catch (error) {
          say(`taking down failed: ${error.message}`)
        }
      })
    )
    sweepLocal?.release?.()
    uncontain()
    removeOwnCheckout()
    save()
  }

  // 7 one summary
  const summary = sweepShortfalls(
    summarize(items, rows, { quarantined: quarantine.entries() }),
    sweepGaps
  )
  writeFileSync(
    join(dir, 'summary.json'),
    `${redact(JSON.stringify(summary, null, 2))}\n`
  )
  say(
    `summary: ${summary.total} item(s): ${
      Object.entries(summary.counts)
        .map(([status, total]) => `${total} ${status}`)
        .join(', ') || 'none'
    }`
  )
  for (const row of summary.rows)
    say(
      `  ${row.status}\t${row.key}\t${row.placement ?? ''}${row.stack == null ? '' : `\t${row.stack}`}${row.reason == null ? '' : `\t${firstLine(row.reason)}`}`
    )
  for (const entry of summary.quarantined ?? [])
    say(`  quarantined\t${entry.device}\t${entry.phase}\t${entry.reason}`)
  for (const line of totalLines(summary.shortfalls)) say(line)
  say(`the sweep's directory: ${dir}`)
  const passed = summary.rows.every(row =>
    ['passed', 'passed-degraded'].includes(row.status)
  )
  const code = ['blocked'].includes(ledger.state)
    ? 2
    : ledger.state === 'stopped'
      ? 3
      : passed
        ? 0
        : 1
  return { code, summary, dir }
}

/**
 * The summary with its Mason shortfalls: every row's (its run's
 * runner.shortfalls, and its Blocked mason-gap: reason's), each under the
 * row's key, totalled by tool or capability.
 */
export function sweepShortfalls(summary, sweepGaps = []) {
  const rows = summary.rows.flatMap(row =>
    [
      ...(Array.isArray(row.shortfalls) ? row.shortfalls : []),
      ...gapShortfalls(row.reason)
    ].map(shortfall => ({ ...shortfall, scenario: row.key }))
  )
  return { ...summary, shortfalls: shortfallTotals([...rows, ...sweepGaps]) }
}

/** K pool stacks and N browser droplets, when the command line names neither. */
export const sweepDefaults = { stacks: 2, browserDroplets: 2 }

/** How many cloud phones a sweep's Mac pass holds at once. */
export const CLOUD_SLOTS = 2

/**
 * The caller's secrets with the testing secrets the sweep's items need
 * fetched from Mason, once: each name only where Mason has it, so one it
 * lacks blocks only the runs that need it, at their own fetch. A fixture
 * secret (the director take) is downloaded once here, before any run starts,
 * and handed to the runs as its path, so concurrent runs never each stream
 * it; one that cannot be had is said, and each run that declares it fetches
 * it itself (and blocks or fails on its own). Without a Mason target, or when
 * Mason holds no testing secrets for the runner, the sweep goes on with what
 * the caller handed over and says so.
 */
export async function sweepSecrets(
  items,
  {
    given,
    target,
    noTarget,
    deps = {},
    config,
    say = () => {},
    onGap = () => {}
  }
) {
  const names = new Set()
  const touched = []
  const declaring = new Map()
  for (const item of items) {
    const { names: needed, optional } = neededSecrets({
      file: item.file,
      secrets: item.secrets,
      services: item.services,
      fixtures: item.fixtures,
      roles: item.roles,
      browser:
        item.browser ?? (item.surface === 'web-chromium' ? {} : undefined)
    })
    const missing = [...needed, ...optional].filter(name => given[name] == null)
    for (const name of missing) names.add(name)
    if (missing.length > 0) touched.push(item)
    for (const name of missing.filter(isFixture))
      declaring.set(name, [...(declaring.get(name) ?? []), item])
  }
  if (names.size === 0) return { ...given }
  if (target == null) {
    say(
      `testing secrets not fetched (${[...names].join(', ')}): ${noTarget?.message ?? 'no Mason target'}`
    )
    return { ...given }
  }
  const fetchSecrets = deps.fetchTestingSecrets ?? fetchTestingSecrets
  let secrets
  try {
    const optional = [...names].filter(name => !isFixture(name))
    secrets = {
      ...given,
      ...(optional.length === 0
        ? {}
        : await fetchSecrets({
            target,
            optional,
            fetchFn: deps.fetchFn,
            stateDir: config.stateDir,
            testingSpace: config.testingSpace,
            space: deps.spaceClient,
            say
          }))
    }
  } catch (error) {
    if (!(error instanceof Blocked || error?.name === 'Blocked')) throw error
    say(
      `testing secrets not fetched: ${error.message}; the runs that need them block`
    )
    onGap(error.message, touched)
    return { ...given }
  }
  // Each fixture once, before the runs: its path is handed over, so a run's own fetch finds it given.
  for (const [name, declared] of declaring) {
    try {
      Object.assign(
        secrets,
        await fetchSecrets({
          target,
          names: [name],
          ...(secrets.testingSpace == null
            ? {}
            : { spaceKey: secrets.testingSpace }),
          fetchFn: deps.fetchFn,
          stateDir: config.stateDir,
          testingSpace: config.testingSpace,
          space: deps.spaceClient,
          say
        })
      )
    } catch (error) {
      if (!(
        error instanceof Blocked ||
        error?.name === 'Blocked' ||
        error?.name === 'HarnessFault'
      ))
        throw error
      say(
        `fixture ${name} not fetched up front: ${error.message}; the ${declared.length} run(s) that declare it fetch it themselves`
      )
      onGap(error.message, declared)
    }
  }
  return secrets
}

/**
 * Each build `items` install (buildsOf, in `harnessVersion`'s app kinds), at `commit`, obtained once for the
 * whole sweep, as a run would (buildRuns.mjs obtainBuild: found, else
 * requested on `branch` and followed), started now: `{ builds, requested }`,
 * which every Mac run is handed, so no build is asked for twice and no run
 * waits on one with a device leased. Without a Mason target or the build
 * key, none is started: each run blocks on its own. `stateDir` is the
 * runner's state directory, whose variant-runs.json findBuild reads when
 * Mason refuses the key a run's read, as a lone run's lookup does.
 */
export function sweepBuilds(
  items,
  {
    apps,
    harnessVersion,
    target,
    env,
    commit,
    buildRef,
    branch,
    stateDir,
    deps = {},
    sleep,
    clock,
    say = () => {}
  }
) {
  const builds = new Map()
  const requested = new Map()
  const wanted = buildsOf(items, apps, { harnessVersion })
  const key = buildKeyOf(env)
  if (wanted.length === 0 || target == null || key == null)
    return { builds, requested }
  say(
    `builds: ${wanted.map(row => `${row.appId} (${row.platform})`).join(', ')} at ${commit.slice(0, 7)}, looked up on ${buildRef}, obtained once before the Mac pass`
  )
  for (const { appId, platform } of wanted) {
    obtainOnce(
      builds,
      buildSlot(commit, appId, platform),
      async () =>
        await (deps.obtainBuild ?? obtainBuild)(
          {
            origin: target.origin,
            key: key.key,
            appId,
            platform,
            refs: [buildRef],
            commit,
            stateDir,
            fetchFn: deps.fetchFn ?? fetch,
            say,
            sleep
          },
          {
            branch,
            keySource: key.source,
            requested,
            clock,
            ...(deps.run?.buildPollMs == null
              ? {}
              : { pollMs: deps.run.buildPollMs }),
            ...(deps.run?.buildWaitMs == null
              ? {}
              : { waitMs: deps.run.buildWaitMs })
          }
        )
    )
  }
  return { builds, requested }
}

/**
 * Starts each variant run (appVariants.mjs) `items`' device roles install
 * (buildRuns.mjs roleInstalls: the scenario's installs, else its apps), into
 * `variantRuns`, the map every Mac run follows its variant runs in, so a run
 * finds its variant's run started, and its platform's build published (or
 * the run ended), before the Mac pass and never waits on a cold Mason build
 * inside its ceiling; a run still building its other platform (an Android
 * stage waiting for a machine) is not waited for. Without `stack`, the kinds
 * made at `commit` (bench, baseline, icon fixture); with a stack's handle, the
 * per-stack kinds of the items that have no home yet and that stack may take
 * (its keyed services cover theirs, as StackSlots.tryTake chooses), at the
 * stack's commit with its host as the seat: the stack becomes each one's home
 * in `homes` (keyOf → pool name), which StackSlots runs it on, so one run per
 * kind is started, on the first stack up, never one on every stack. Without a Mason target or the build key none is started: each
 * run blocks on its own. A kind whose request is Blocked (no pinned baseline,
 * master) is said and left to the run, which meets the same. Answers
 * `[{ what, platform, run }]`, each run's promise settled by its follower once its platform's build is listed.
 */
export function sweepVariants({
  items,
  stack,
  commit,
  branch,
  checkout,
  target,
  env,
  stateDir,
  variantRuns,
  homes = new Map(),
  deps = {},
  sleep,
  clock,
  say = () => {}
}) {
  const key = buildKeyOf(env)
  if (target == null || key == null) return []
  const perStack = kind => APP_VARIANTS[kind]?.stackSeat === true
  const takes = item =>
    stack == null ||
    (!homes.has(keyOf(item)) &&
      keyedServices(item.services ?? []).every(service =>
        (stack.services ?? []).includes(service)
      ))
  const kinds = new Set()
  const claimed = new Set()
  // Whether each item may be placed here is decided before any of its roles claims it: an item's roles share its home.
  const taken = new Map(items.map(item => [item, takes(item)]))
  for (const { item, kinds: installed } of roleInstalls(items)) {
    if (!taken.get(item)) continue
    const wanted = installed.filter(
      kind => isVariantKind(kind) && perStack(kind) === (stack != null)
    )
    for (const kind of wanted) kinds.add(kind)
    if (stack != null && wanted.length > 0) claimed.add(item)
  }
  for (const item of claimed) homes.set(keyOf(item), stack.name)
  const stackHost =
    stack?.origin == null ? undefined : new URL(stack.origin).host
  const at = stack?.commit ?? commit
  const started = []
  for (const kind of kinds) {
    const what = stack == null ? kind : `${kind} for ${stack.name}`
    let request
    try {
      request = variantRequest(kind, {
        commit: at,
        branch,
        stackHost,
        checkout
      })
    } catch (error) {
      if (!(error instanceof Blocked || error?.name === 'Blocked')) throw error
      say(
        `variant ${what}: not started (${error.message}); the runs that install it block on it`
      )
      continue
    }
    say(`variant ${what}: its Mason run started before the Mac pass`)
    const run = (deps.variantRun ?? variantRun)(request, {
      origin: target.origin,
      key: key.key,
      keySource: key.source,
      stateDir,
      fetchFn: deps.fetchFn ?? fetch,
      sleep,
      say,
      clock,
      requested: variantRuns,
      ...(deps.run?.buildPollMs == null
        ? {}
        : { pollMs: deps.run.buildPollMs }),
      ...(deps.run?.buildWaitMs == null ? {} : { waitMs: deps.run.buildWaitMs })
    })
    run.catch(() => undefined)
    started.push({ what, platform: request.platform, run })
  }
  return started
}

/** Each started variant run's name and how it settled. */
const settledVariants = async started => {
  const outcomes = await Promise.allSettled(started.map(row => row.run))
  return started.map((row, index) => ({
    what: row.what,
    platform: row.platform,
    outcome: outcomes[index]
  }))
}

/** Each build's slot and how it settled. */
const settledBuilds = async builds => {
  const slots = [...builds.keys()]
  const outcomes = await Promise.allSettled([...builds.values()])
  return slots.map((slot, index) => [slot, outcomes[index]])
}

/** Whether a secret name is a fixture (a testing Space object handed over as its path), not a Mason secret. */
const isFixture = name => Object.hasOwn(FIXTURE_SECRETS, name)
