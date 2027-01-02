// One scenario of one TeamStation test file, from procurement to release:
//
//   1 import     the checkout's spec and harness entry (load.mjs)
//   2 needs      the harness's normalizedNeeds(spec) for the surface, read
//                again with the chosen scenario (normalizedNeeds(spec,
//                scenario)), which adds the scenario's own needs
//                (network-shaping, appearance, tv-picture,
//                memory-profiling) to its device roles
//   3 check      the caller's secrets and app ids, before anything is asked;
//                then the testing secrets the scenario needs that the
//                caller did not hand over, fetched by name from Mason's
//                teamstation-e2e project (testingSecrets.mjs)
//   4 goldens    the pins under the scenario's prefix, from the testing Space
//   5 client     the packed Mason client (load.mjs), connected to the Mason
//                target (mason.mjs: MASON_API_KEY and MASON_URL, else
//                mason login's config) at <origin>/api/v2/test-devices when
//                the surface has a device role (a client that cannot reach
//                a target yet is Blocked mason-gap:js-client-target); the
//                roles no simulator can serve checked together against the
//                mesh's listing, so a Mason feature it lacks
//                (mason-gap:<feature>, capabilities.mjs masonGap) blocks
//                before any stack or lease; each lease the caller holds
//                (--lease, callerLeases.mjs) checked with its device, against
//                the one listing; watched for a hub outage
//                (hubOutage.mjs): a call safe to
//                send again rides one out for up to five minutes; a step
//                the outage stopped mid-way makes the run a harness-error
//                naming the hub, which a sweep may run again from its start
//   6 stack      the one --stack names, or a pool stack brought up for the
//                run, with the services a stack is brought up with that the
//                spec declares (real-dictation, on the caller's speech and anthropic keys;
//                google-maps, on the caller's googleMaps key; or both);
//                its dump worlds restored and migrated. A run that makes
//                its own stack and needs a device makes it within step 7,
//                once its builds are obtained and its devices leased, so
//                one that gets no device makes none; not when an app is
//                built for the stack, or --allow-cloud may lease a phone
//                that bills by the minute
//   7 devices    per role the device its caller holds a lease on (--lease),
//                checked again and driven under that lease, which the run
//                never renews or releases, else
//                a free physical device on a Mason node, else a simulator where
//                the spec allows one, else a cloud phone where the machine
//                allows them and the spec needs nothing a cloud phone lacks
//                (cloud.mjs, --allow-cloud; first, with allowCloud "only"),
//                else wait and block; the Mason build
//                made at the stack's commit (else the checkout's; with
//                --app-at-build-ref, the one --build-ref names), looked up
//                on the refs --build-ref and the checkout's branch give
//                (buildRefs.mjs, asked once the stack's handle is read),
//                found with the build key (MASON_BUILD_API_KEY) alone; with
//                none at that commit, a build run requested, followed to its
//                end and its build taken (buildRuns.mjs),
//                installed (after an uninstall when Android refuses it as a
//                downgrade), then clearState, the server link, killApp and
//                launchApp: a fresh launch on the stack (a failed killApp or
//                launchApp tried once more after a re-attach; no clearState
//                on a cloud phone, which is fresh); a cloud phone's
//                platformInfo says cloud to the harness, which labels it so
//   8 browser    a browser row's first browser, leased from the Mason
//                mesh by the features its need names (meshBrowsers.mjs):
//                Blocked runner:needs-mason-browser:<features> when no free
//                browser carries them; the harness leases any further one
//                from the same pool, and every lease goes at the end. The
//                run's daemon home and pinned binary are still readied (the
//                harness is handed both)
//   9 run        the handover (handover.mjs: handover.json and the
//                environment, the tools of tools.mjs by path), then
//                harness.runScenario(spec, scenario, handoff, { maestro }),
//                in a scope of its own (contain.mjs): a rejection nothing
//                awaited or a throw from a timer, anywhere in the run, is
//                the run's harness-error, at once, and never ends the
//                process; its stack calls go through a fetch a sweep cuts
//                off when it abandons the run at its ceiling (abandonable).
//                When it, or a setup step, does not pass and a caller's
//                lease has ended since the run took it, the run is Blocked
//                naming that lease
//  10 release    a cloud phone as soon as the scenario ends, its device
//                minutes and the trial minutes left in run.log and
//                result.json's runner.cloud; then leases (a device under its
//                caller's lease is detached, its lease left), created devices, the browser daemon and its
//                profiles, the stack the run brought up (from the moment its
//                ledger is written: one still coming up is stopped, and
//                what its ledger names taken down): all in finally, or
//                at once when a signal stops the sweep that holds the run,
//                or the lone run itself (cli.mjs: result.json is then
//                Blocked `stopped by <signal>`)
//  11 report     result.json, goldens accepted, the fault ledger, the exit;
//                the Mason shortfalls (shortfalls.mjs: those the scenario's
//                needs derive, those the harness met, and a Blocked
//                mason-gap: reason's) in result.json's runner.shortfalls and
//                as run.log's last section
//
// A harness-error before the scenario began that was not the hub's names
// its setup step in result.json's runner.setupFailed: { phase, role,
// device }, the phase one of prepare, lease, attach, build, installApp,
// clearState, serverLink, launch, browser or handoff, and the device the
// physical device it was on (none for a step that is no device's, or for a
// simulator made for the run). A sweep quarantines a device that keeps
// failing there (sweep/scheduler.mjs).
//
// Every client (Mason's, DigitalOcean, the Space, the clock) comes
// in through `deps`. The settings are config.mjs's committed defaults with
// the command line's flags; no file is read. No secret reaches a log, the run directory or
// result.json, and the test sees only the secrets its spec declares.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { hostname } from 'node:os'
import { join, relative, resolve } from 'node:path'

import {
  appKindFor,
  appsFor,
  installBuild,
  pointAtStack,
  variantGap
} from './apps.mjs'
import {
  APP_VARIANTS,
  buildOfRun,
  isVariantKind,
  variantBuild,
  variantFor,
  variantRequest,
  variantRun
} from './appVariants.mjs'
import { refsSaid, resolveAppBuild } from './buildRefs.mjs'
import {
  BUILD_SEAT,
  BUILD_WORKFLOW,
  buildSlot,
  obtainBuild,
  obtainOnce
} from './buildRuns.mjs'
import { CallerLeases, leasesByRole, leaseValue } from './callerLeases.mjs'
import {
  capabilitiesOf,
  describeNeed,
  MASON_FEATURES,
  masonGap,
  needOf,
  platformOf
} from './capabilities.mjs'
import { cloudRefusal, leaseCloud, scanSource } from './cloud.mjs'
import { applyFlags, loadConfig } from './config.mjs'
import { Containment } from './contain.mjs'
import { createFallback } from './fallback.mjs'
import {
  acceptGoldens,
  checkAccept,
  goldenRows,
  isMeshPin,
  noMeshPinNote,
  pinsForRow,
  pinsUnder,
  prefetch,
  readSuite,
  scenarioPrefix,
  spaceClient,
  stageOf
} from './goldens.mjs'
import {
  handoverEnv,
  scopedEnv,
  TARGET_VARS,
  writeHandover
} from './handover.mjs'
import { ABANDONED, RELEASE_TIMEOUT_MS } from './held.mjs'
import { HubWatch } from './hubOutage.mjs'
import { loadCheckout, loadMasonClient, MASON_CLIENT } from './load.mjs'
import {
  connectTarget,
  devicesUrl,
  masonTarget,
  readyLocalDaemon,
  requireBuildKey
} from './mason.mjs'
import { masonFor } from './mason/machines.mjs'
import { execFile, versionRefusal } from './mason/remote.mjs'
import {
  allMatchesExcluded,
  candidates,
  excludedSet,
  hubsOf,
  isPhysical,
  leaseFirstFree,
  webcamCropOf,
  webcamGap
} from './mesh.mjs'
import {
  browserGap,
  browserPool,
  featuresFor,
  GOLDEN_CHROMIUM_BUILD,
  goldenNeed,
  takesGpuBrowser
} from './meshBrowsers.mjs'
import { requirePushed } from './pushed.mjs'
import {
  Blocked,
  declaredSecrets,
  HarnessFault,
  readSecrets,
  redact,
  remember,
  spaceKeyOf
} from './secrets.mjs'
import {
  dedupeShortfalls,
  gapShortfalls,
  preflightShortfalls,
  shortfallLines
} from './shortfalls.mjs'
import { testingSpace } from './site.mjs'
import { labelFromBranch } from './stacks/names.mjs'
import {
  broughtUpWith,
  contextOf,
  devSpaceFrom,
  down,
  filesOf,
  readLedgers,
  serviceSecrets,
  SIZE,
  stackImageReady,
  stopStackComingUp,
  up
} from './stacks/pool.mjs'
import { dumpWorlds, restoreWorlds } from './stacks/restore.mjs'
import { neededSecrets, testingSecretsFor } from './testingSecrets.mjs'
import { toolPaths } from './tools.mjs'
import { waitForDevice } from './wait.mjs'

/**
 * The scenario's installs, by role: the spec's `installs[scenario]`
 * (`{ <role>: [<first kind>] }` or `{ <role>: [<first kind>, <second kind>] }`,
 * kinds without the platform suffix), else none. A role with one kind installs
 * it first and keeps no second install. Anything else is a harness fault
 * naming it.
 */
export function installsOf(installs, scenario) {
  const named = installs?.[scenario]
  if (named == null) return {}
  if (typeof named !== 'object' || Array.isArray(named))
    throw new HarnessFault(
      `the spec's installs for ${scenario} is not an object of roles`
    )
  for (const [role, kinds] of Object.entries(named)) {
    if (
      !Array.isArray(kinds) ||
      (kinds.length !== 1 && kinds.length !== 2) ||
      kinds.some(
        kind =>
          typeof kind !== 'string' ||
          kind === '' ||
          /-(ios|android)$/.test(kind)
      )
    ) {
      throw new HarnessFault(
        `the spec's installs for ${scenario} gives the ${role} role ${JSON.stringify(kinds)}: one or two kinds, without the platform suffix`
      )
    }
  }
  return named
}

/** A status's exit code, as TeamStation's result.ts gives it. */
export const EXIT_CODES = {
  passed: 0,
  'passed-degraded': 0,
  failed: 1,
  quarantined: 1,
  blocked: 2,
  'harness-error': 3,
  'needs-review': 4,
  unbaselined: 4
}

const stampNow = date =>
  date.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')

/** A run's id when none is given: its start, and the process's pid, unique among one process's runs (a sweep's). */
/**
 * How long a lone run's stop waits for a stack still coming up to stop at
 * its next step before it takes down what the stack's ledger names: well
 * inside the stop's own grace (held.mjs RUN_RELEASE_GRACE_MS).
 */
export const STACK_STOP_WAIT_MS = 30_000
/** How long a run holds its devices for a stack that is not up yet, before it lets them go and blocks: a stack whose image is there is up in about 12 minutes, 18 at the slowest. Restoring a scenario's dump worlds comes after it and is not in it. */
export const STACK_UP_HELD_MS = 30 * 60_000

export const newRunId = (date = new Date(), pid = process.pid) =>
  `${stampNow(date)}-${pid}`

/** The checkout's branch, and its commit. */
async function gitInfo(exec, checkout) {
  const branch = (
    await exec('git', ['-C', checkout, 'rev-parse', '--abbrev-ref', 'HEAD'])
  ).stdout.trim()
  const commit = (
    await exec('git', ['-C', checkout, 'rev-parse', 'HEAD'])
  ).stdout.trim()
  return {
    branch: branch === '' || branch === 'HEAD' ? undefined : branch,
    commit
  }
}

/**
 * The stack handle `--stack` names: a stack id, or a pool name (`<pool name>`)
 * whose stack is up on this machine. Blocks when there is none.
 */
export function findStack(
  dirs,
  named,
  readHandle = file => JSON.parse(readFileSync(file, 'utf8'))
) {
  const ledgers = readLedgers(dirs).filter(ledger => ledger?.state === 'up')
  const ledger = ledgers
    .filter(
      row =>
        row.id === named ||
        (row.resources?.machine?.pool ?? row.resources?.droplet?.pool) === named
    )
    .sort((a, b) => String(a.stamp).localeCompare(String(b.stamp)))
    .at(-1)
  if (ledger == null)
    throw new Blocked(`no stack ${named} is up on this machine`)
  const file = filesOf(dirs, ledger.id).handle
  if (!existsSync(file))
    throw new Blocked(`stack ${ledger.id} has no handle at ${file}`)
  return readHandle(file)
}

/** The handoff's stack, from a stack handle; the harness reads the rest of it from the handle's file (`stack.handle`, added by the caller). */
export function stackOfHandle(handle) {
  return {
    kind: 'isolated',
    origin: handle.origin,
    ...(handle.faults == null
      ? {}
      : { control: { url: handle.faults.url, token: handle.faults.token } }),
    services: Array.isArray(handle.services) ? handle.services : [],
    ...(handle.pagesOrigin == null ? {} : { pagesOrigin: handle.pagesOrigin })
  }
}

/**
 * The handoff's shape, as `Handoff` in TeamStation's harness.ts declares
 * it: the problems with it, none when it is well formed.
 */
export function handoffShapeProblems(handoff) {
  const problems = []
  const string = (value, name) => {
    if (typeof value !== 'string' || value === '')
      problems.push(`${name} is not a string`)
  }
  const object = value =>
    value != null && typeof value === 'object' && !Array.isArray(value)
  // The target's origin, or '' when the run has no device role.
  if (typeof handoff.target !== 'string')
    problems.push('target is not a string')
  string(handoff.surface, 'surface')
  string(handoff.runDir, 'runDir')
  for (const [role, device] of Object.entries(handoff.devices ?? {})) {
    string(device?.id, `devices.${role}.id`)
    string(device?.deviceClass, `devices.${role}.deviceClass`)
    if (typeof device?.real !== 'boolean')
      problems.push(`devices.${role}.real is not a boolean`)
    if (device?.cloud != null && typeof device.cloud !== 'boolean')
      problems.push(`devices.${role}.cloud is not a boolean`)
    if (device?.webcamCrop != null && !object(device.webcamCrop))
      problems.push(`devices.${role}.webcamCrop is not an object`)
  }
  for (const tool of ['ffmpeg', 'ffprobe', 'tesseract'])
    string(handoff.tools?.[tool], `tools.${tool}`)
  const settings = handoff.settings
  if (!object(settings)) problems.push('settings is not an object')
  else {
    // Absent when Mason holds no test mailbox: only a scenario that reads mail needs one.
    if (settings.mailbox != null) string(settings.mailbox, 'settings.mailbox')
    if (settings.seatCommand != null)
      string(settings.seatCommand, 'settings.seatCommand')
    string(settings.seatManifest, 'settings.seatManifest')
    if (!object(settings.seats))
      problems.push('settings.seats is not an object')
    if (
      typeof settings.judgeBudgetUsd !== 'number' ||
      settings.judgeBudgetUsd < 0
    )
      problems.push('settings.judgeBudgetUsd is not a number of dollars')
    if (settings.gogEnvFile != null)
      string(settings.gogEnvFile, 'settings.gogEnvFile')
    if (settings.webcam != null)
      string(settings.webcam.url, 'settings.webcam.url')
  }
  for (const [kind, id] of Object.entries(handoff.apps ?? {}))
    string(id, `apps.${kind}`)
  if (handoff.browser != null) {
    string(handoff.browser.device, 'browser.device')
    if (handoff.browser.placement !== 'mesh')
      problems.push('browser.placement is not mesh')
    if (!Array.isArray(handoff.browser.features))
      problems.push('browser.features is not a list')
  }
  if (!['isolated', 'none'].includes(handoff.stack?.kind))
    problems.push('stack.kind is neither isolated nor none')
  if (!Array.isArray(handoff.stack?.services))
    problems.push('stack.services is not a list')
  // The handle file's path; never its contents.
  if (handoff.stack?.handle != null)
    string(handoff.stack.handle, 'stack.handle')
  if (handoff.stack?.control != null) {
    string(handoff.stack.control.url, 'stack.control.url')
    string(handoff.stack.control.token, 'stack.control.token')
  }
  for (const [name, value] of Object.entries(handoff.secrets ?? {}))
    string(value, `secrets.${name}`)
  if (typeof handoff.aiBudgetUsd !== 'number' || handoff.aiBudgetUsd < 0)
    problems.push('aiBudgetUsd is not a number of dollars')
  if (handoff.fault != null) string(handoff.fault, 'fault')
  if (handoff.goldensDir != null) string(handoff.goldensDir, 'goldensDir')
  return problems
}

/** Why a run the sweep abandoned at its ceiling ends a harness-error, whenever it settles. */
export const ABANDONED_LATE =
  'the sweep abandoned this run past its ceiling; it settled after that, so it accepted no goldens and wrote no fault ledger row'

/**
 * The fetch a run's harness calls its stack with (TeamStation's control
 * routes: seeding, a fault, the Jev and pages stand-ins, its own finally's
 * clear), refused once `signal` (the run's `held.abandoned`) is aborted, and
 * cut short in flight when it is: a run the sweep abandoned at its ceiling
 * that wakes later cannot set a fault on, or seed, a stack another item now
 * holds.
 */
export function abandonable(fetchFn, signal) {
  if (signal == null) return fetchFn
  return async (url, init = {}) => {
    if (signal.aborted) throw new Error(ABANDONED)
    return await fetchFn(url, {
      ...init,
      signal:
        init.signal == null ? signal : AbortSignal.any([init.signal, signal])
    })
  }
}

/**
 * Who a run's leases say holds the device: the run, what it is for (its
 * sweep's label, else its branch's) and the machine, as
 * `e2e-run <run id> <label> @<host>`. It goes as the client's `holder`, which
 * Mason keeps as the lease's `label` (the lease's `holder` is the key's
 * principal). A person reading the listing can tell which lane and which
 * machine hold a device; `e2e-run <run id>` still starts it, which a stopped
 * run's or sweep's release by label matches (mesh.mjs releaseLeasesByHolder).
 */
export function leaseHolder({ runId, label, host }) {
  const machine = String(host ?? '').split('.')[0]
  return [
    `e2e-run ${runId}`,
    ...(label == null || label === '' ? [] : [label]),
    ...(machine === '' ? [] : [`@${machine}`])
  ].join(' ')
}

/** Whether an attach failed because another session has the device attached, which the runner never undoes. */
export const attachedElsewhere = error =>
  /already in use|attached by another|already attached/i.test(
    error instanceof Error ? error.message : String(error ?? '')
  )

/** Attaches the leased device; one another session holds attached blocks the run, naming it. */
export async function attachLeased(maestro, options) {
  try {
    return await maestro.attach(options)
  } catch (error) {
    if (attachedElsewhere(error))
      throw new Blocked(
        `device ${options.device} is attached by another session`
      )
    throw error
  }
}

/**
 * Attaches the leased device afresh: its driver session (an iPhone's
 * WebDriverAgent) is detached, whatever that answers, as an attach to a
 * device still attached keeps the session it has; the lease stays.
 */
export async function reattachLeased(maestro, attached, options) {
  await attached.detach().catch(() => undefined)
  return await attachLeased(maestro, options)
}

/**
 * A cloud phone's platform, as its platformInfo names it to the harness:
 * `android-cloud`, `ios-cloud`, and never a simulator. The harness labels a
 * device by it (TeamStation's deviceClassOf: `android-cloud-device-1080x2400-14`),
 * in result.json and in its golden keys; Device Farm's Pixels report
 * themselves as emulators, which labelled them `android-simulator-…`.
 */
export const cloudPlatformInfo = info =>
  info == null || typeof info !== 'object'
    ? info
    : {
        ...info,
        platform: `${String(info.platform ?? 'unknown').replace(/-cloud$/, '')}-cloud`,
        isSimulator: false
      }

/** A device's webcam crop (mesh.mjs), which a `bench-webcam` role's device needs. */
export { webcamCropOf }

/** The device id without its hub, `<id>` of `<id>@<hub>`. */
const bareId = id => String(id ?? '').split('@')[0]

/**
 * The hub client the harness is handed: a device handle it attaches for a
 * cloud phone of `cloudIds` answers platformInfo with cloudPlatformInfo;
 * every other call goes to `client` as it is.
 */
export function cloudLabelled(client, cloudIds) {
  const ids = new Set([...cloudIds].map(bareId))
  const handleOf = handle =>
    handle == null || typeof handle !== 'object'
      ? handle
      : new Proxy(handle, {
          get: (object, prop) => {
            const value = Reflect.get(object, prop, object)
            if (prop === 'platformInfo' && typeof value === 'function')
              return async (...args) =>
                cloudPlatformInfo(await value.apply(object, args))
            return typeof value === 'function' ? value.bind(object) : value
          }
        })
  return new Proxy(client, {
    get: (object, prop) => {
      const value = Reflect.get(object, prop, object)
      if (prop === 'attach' && typeof value === 'function') {
        return async (options, ...rest) => {
          const handle = await value.call(object, options, ...rest)
          return ids.has(bareId(options?.device)) ? handleOf(handle) : handle
        }
      }
      return typeof value === 'function' ? value.bind(object) : value
    }
  })
}

/** How the settings allow cloud phones (`--allow-cloud`): not at all, after the mesh (`true`), or first (`"only"`). */
export function cloudMode(config) {
  if (config.allowCloud === true) return 'fallback'
  if (config.allowCloud === 'only') return 'only'
  return undefined
}

/** A function that runs `fn` once it has succeeded: later calls answer that success; a failure lets the next call try again. */
export function once(fn) {
  let pending
  return () => {
    pending ??= fn().catch(error => {
      pending = undefined
      throw error
    })
    return pending
  }
}

/**
 * Procures one role's device: physical first, a simulator only where
 * allowed, then a cloud phone where --allow-cloud allows one and the role
 * needs nothing a cloud phone lacks (with allowCloud "only", a
 * cloud phone first), else wait and block. `assigned` is the device a sweep's
 * scheduler set aside for the role, taken when it is still free. A device
 * another holder leases between the listing and this lease (DEVICE_IN_USE)
 * is passed over for the next free match, else the role goes on as though
 * none had been free at the listing: a simulator where allowed, else the
 * wait. Every device tried meets the role's needs, so of its class, which
 * keeps the run within the sweep's maxDevices. A class at its cap
 * (`maxDevices`, the physical devices of the class this run already holds
 * counted in `holding`; a cap of 0 is always reached) takes no physical or
 * cloud device: a simulator where one may be made, else the role is
 * blocked at once naming the cap. A simulator may be made only where the
 * spec allows one and `simulatorSlots` is above 0. A device `excluded`
 * names (excludeDevices) is never listed, leased or waited for: a role whose
 * every matching physical device is excluded, with no simulator or cloud
 * phone to take, is blocked at once naming them. The devices the caller
 * holds for other roles (`reserved`) count for nothing here.
 */
async function procureRole(
  maestro,
  role,
  {
    config,
    run,
    taken,
    holder,
    say,
    sleep,
    clock,
    assigned,
    specFile,
    checkout,
    waitMinutes,
    maxDevices = {},
    holding = {},
    excluded,
    reserved = new Set()
  }
) {
  const ttlSec = config.leaseSeconds
  const deviceClass = needOf(role.needs).class
  const cap = maxDevices[deviceClass]
  const capped = cap != null && (holding[deviceClass] ?? 0) >= cap
  const noSlots = (config.simulatorSlots ?? 2) <= 0
  const maySimulate = role.simulator === 'allowed' && !noSlots
  const noSimulator =
    role.simulator !== 'allowed'
      ? 'the spec allows no simulator'
      : 'no simulator slots (simulatorSlots 0)'
  const fallback = async () =>
    await createFallback(maestro, {
      role: role.role,
      needs: role.needs,
      run,
      hubs: await hubsOf(maestro, await maestro.devices()),
      ttlSec,
      holder,
      say
    })
  if (assigned === 'simulator' && maySimulate) {
    // The sweep found no free physical device for the role and gave it a simulator slot.
    return await fallback()
  }
  if (capped) {
    if (maySimulate) return await fallback()
    throw new Blocked(
      `device cap ${deviceClass}=${cap}${cap === 0 ? '' : ' reached'}, and ${noSimulator}`
    )
  }
  const mode = cloudMode(config)
  let cloud = async () => undefined
  let refusal
  if (mode != null) {
    let steps
    try {
      steps = scanSource(specFile, {
        checkout,
        platform: platformOf(needOf(role.needs).class)?.platform
      })
    } catch (error) {
      steps = error
    }
    refusal = cloudRefusal(role.needs, steps)
    if (refusal != null) say(`${role.role}: no cloud phone: ${refusal}`)
    else
      cloud = async () =>
        await leaseCloud(maestro, role.needs, {
          ttlSec,
          holder,
          say,
          role: role.role
        })
  }
  const list = async () =>
    candidates(await maestro.devices(), role.needs, {
      allowCloud: config.allowCloud === true,
      taken,
      excluded
    })
  const lease = async devices =>
    await leaseFirstFree(maestro, devices, {
      ttlSec,
      holder,
      say,
      role: role.role,
      excluded
    })
  const take = async () => await lease(await list())
  // 'cloud': the sweep sent the role to a cloud phone (allowCloud "only"), which `cloud` leases below.
  if (assigned != null && assigned !== 'simulator' && assigned !== 'cloud') {
    const set = (await list()).find(device => device.id === assigned)
    const leased = set == null ? undefined : await lease([set])
    if (leased != null) return leased
    say(
      `${role.role}: ${assigned}, set aside by the sweep, is no longer free${excluded?.has(assigned) ? ' (it is excluded)' : ''}; looking again`
    )
  }
  if (mode === 'only') {
    // "only" takes no physical device at all: a role a cloud phone cannot take, or no cloud phone free, blocks.
    if (refusal != null)
      throw new Blocked(
        `no cloud phone: ${refusal}; allowCloud "only" takes no physical device`
      )
    const first = await cloud()
    if (first != null) return first
    throw new Blocked(
      `no cloud ${describeNeed(role.needs)} free; allowCloud "only" takes no physical device`
    )
  }
  const physical = await take()
  if (physical != null) return physical
  const all = await maestro.devices()
  // The caller's devices serve their own roles alone: none makes up for what the rest of the mesh lacks. Their nodes are asked like any other.
  const listed = all.filter(device => !reserved.has(device.id))
  const hubs = async () => await hubsOf(maestro, all)
  if (maySimulate) {
    return await createFallback(maestro, {
      role: role.role,
      needs: role.needs,
      run,
      hubs: await hubs(),
      ttlSec,
      holder,
      say
    })
  }
  if (mode === 'fallback') {
    const leased = await cloud()
    if (leased != null) return leased
  }
  const also = role.simulator === 'allowed' ? `, and ${noSimulator}` : ''
  // No free device will ever come when every match the mesh has is excluded.
  const out = allMatchesExcluded(listed, role.needs, excluded, {
    allowCloud: config.allowCloud === true
  })
  if (out != null)
    throw new Blocked(
      `no physical ${describeNeed(role.needs)} that is not excluded: the mesh's matching ${describeNeed(role.needs)} devices are excluded: ${out.join(', ')} (excludeDevices; asked: ${(await hubs()).join(', ')})${also}`
    )
  // A Mason feature no device of the class has: no wait brings one.
  const gap = masonGap(
    [role],
    meshOf(listed, config),
    (await hubs()).join(', '),
    () => also
  )
  if (gap != null) throw new Blocked(gap)
  const shut =
    excluded == null || excluded.size === 0
      ? ''
      : ` (excluded: ${[...excluded].join(', ')})`
  return await waitForDevice(take, role.needs, {
    minutes: waitMinutes,
    clock,
    sleep,
    hubs,
    say,
    also: `${also}${shut}`
  })
}

/** The listing's physical devices a run may lease: cloud ones only where the machine allows them. */
const meshOf = (listed, config) =>
  listed.filter(
    device =>
      isPhysical(device) &&
      (config.allowCloud === true ||
        config.allowCloud === 'only' ||
        device.location !== 'cloud')
  )

/**
 * Why the run's device roles that no simulator can serve (the spec allows
 * none, or simulatorSlots is 0) could never be met because the mesh lacks a
 * Mason feature (masonGap), all roles at once, or undefined. The mesh is
 * listed only when such a role needs one, and not when the caller hands its
 * listing in (`listing`).
 */
export async function meshGap(maestro, roles, config, listing) {
  const noSlots = (config.simulatorSlots ?? 2) <= 0
  const physical = roles.filter(role => role.simulator !== 'allowed' || noSlots)
  if (
    !physical.some(role =>
      needOf(role.needs).features.some(feature =>
        MASON_FEATURES.includes(feature)
      )
    )
  )
    return undefined
  const listed = listing ?? (await maestro.devices())
  const also = role =>
    role.simulator === 'allowed'
      ? ', and no simulator slots (simulatorSlots 0)'
      : ''
  return masonGap(
    physical,
    meshOf(listed, config),
    (await hubsOf(maestro, listed)).join(', '),
    also
  )
}

/**
 * Runs one scenario and answers `{ code, result, runDir }`. `options` is the
 * command line's; `deps` holds the clients. A sweep hands its own
 * containment in (`deps.containment`), installed for the whole sweep; a
 * lone run installs one of its own for as long as it runs.
 */
export async function runOne(options, deps = {}) {
  const containment =
    deps.containment ??
    new Containment({
      proc: deps.process ?? process,
      say: deps.print ?? (line => process.stderr.write(`${redact(line)}\n`))
    })
  const uninstall = containment.install()
  try {
    return await containment.within(
      options.runId ?? options.file,
      async () => await runScoped(options, deps, containment)
    )
  } finally {
    uninstall()
  }
}

async function runScoped(options, deps, containment) {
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
  // Unique among the runs of one process (a sweep's): its holder, its daemon's name and its simulators' names.
  const runId = options.runId ?? newRunId(now())
  const runDir = resolve(options.runDir ?? join(config.runsDir, `run-${runId}`))
  mkdirSync(runDir, { recursive: true })
  const logFile = join(runDir, 'run.log')
  const print = deps.print ?? (line => process.stdout.write(`${line}\n`))
  const say = line => {
    const text = redact(line)
    appendFileSync(logFile, `${text}\n`)
    print(text)
  }
  const pending = []
  // Each release runs once, LIFO, in one drain at a time: finally's and a signal's (`deps.held`) are the same drain,
  // so neither answers while the other still has a release in flight.
  let draining
  const drain = async () => {
    while (pending.length > 0) {
      try {
        await pending.pop()()
      } catch (error) {
        say(`release failed: ${error.message}`)
      }
    }
  }
  const releaseAll = () =>
    (draining ??= drain().finally(() => {
      draining = undefined
    }))
  // A release registered once the run is stopped (a step that was under way when the signal came) runs at once,
  // and the stop waits for it (HeldReleases noteTeardown): the signal's drain may already have ended.
  const releases = {
    push: release => {
      pending.push(release)
      if (deps.held?.stopped === true) deps.held.noteTeardown?.(releaseAll())
    }
  }
  const unhold = deps.held?.add(releaseAll)
  // Cloud phones, released as soon as the scenario ends, and what each used.
  const cloudReleases = []
  const cloudUsed = []
  // The goldens this run accepted, in result.json's runner.accepted: a sweep writes a browser droplet's pins into its own checkout.
  let accepted = []
  let result
  let scenarioId = options.file
  let surface = options.surface
  let placement
  // The row's first browser, by its mesh id and the features it was leased by: result.json's runner.browser.
  let browserUsed
  // Where the row's browser ran, for result.json's runner.
  const ranOn = () => ({
    ...(placement == null ? {} : { placement }),
    ...(browserUsed == null ? {} : { browser: browserUsed })
  })
  // The run's watch on its hub client, and the outage that stopped a step of it mid-way.
  let watch
  let hubOutage
  // Whether the scenario ended on a host's refusal of the installed mason's version.
  let refusedVersion = false
  // The leases the caller holds, once the run has a client to read them with, and which of them ended under the run, in words.
  let callerLeases
  let leaseEnded
  // Asked after a scenario or a setup step that did not pass, unless a hub outage, a stop or the sweep's ceiling already says why.
  const endedLease = async () =>
    watch?.escaped != null || stopped() || abandoned()
      ? undefined
      : await callerLeases?.ended()
  // What stopped is the scenario, or the setup step the run was at.
  const endedReason = reason =>
    `${leaseEnded}${reason == null ? '' : `; ${phase === 'setup' ? `the setup step ${step.phase}` : 'the scenario'}: ${reason}`}`
  let phase = 'setup'
  // The setup step under way, and the device (with its role) it is on: what a setup harness-error names (runner.setupFailed).
  let step = { phase: 'prepare' }
  let setupFailed
  // The Mason shortfalls the scenario's needs derive, once they are known (shortfalls.mjs).
  let preflight = []
  // The run's own report, once written: its exit code, and whether it was written before a signal stopped the run.
  let reported = null
  // The run's outcomes beside a result: its cloud phones' usage, the goldens it accepted, and the Mason shortfalls,
  // the needs' (preflight), the harness's own (result.shortfalls) and a Blocked mason-gap: reason's.
  const outcomesOf = res => {
    const shortfalls = dedupeShortfalls([
      ...preflight,
      ...(Array.isArray(res?.shortfalls) ? res.shortfalls : []).map(row => ({
        scenario: scenarioId,
        ...row
      })),
      ...gapShortfalls(res?.reason, scenarioId)
    ])
    return {
      ...(masonUsed == null ? {} : { mason: masonUsed }),
      ...(appUsed == null ? {} : { app: appUsed }),
      ...(cloudUsed.length === 0 ? {} : { cloud: cloudUsed }),
      ...(accepted.length === 0 ? {} : { accepted }),
      shortfalls
    }
  }
  const finish = (status, reason) => {
    result = {
      scenario: scenarioId,
      surface: surface ?? '',
      status,
      ...(reason == null ? {} : { reason }),
      runner: {
        runDir,
        ...ranOn(),
        ...(hubOutage == null ? {} : { hubOutage }),
        ...(setupFailed == null ? {} : { setupFailed })
      }
    }
    writeFileSync(
      join(runDir, 'result.json'),
      `${redact(JSON.stringify(result, null, 2))}\n`
    )
    return result
  }
  // A stopped sweep's or lone run's registry: what the run holds is let go of now, and it takes nothing more.
  const stopped = () => deps.held?.stopped === true
  // A run the sweep abandoned at its ceiling: its row is the sweep's, so it accepts no goldens, writes no ledger row and ends a harness-error that says so.
  const abandoned = () => deps.held?.abandoned?.signal.aborted === true
  // The Mason client and binary the run uses, once it has them: named in result.json (`runner.mason`).
  let masonUsed
  // The commits the app is built at and the server runs, once a device role installs an app: in result.json (`runner.app`), since --app-at-build-ref may set them apart.
  let appUsed
  // The Mason target, once a device role needs one.
  let target
  // The target the scenario is handed (MASON_URL, MASON_API_KEY): the device roles', else a pool stack's.
  let handedTarget
  // The leases the caller holds (--lease), by device role, once the surface's needs are read.
  let leasedByCaller = new Map()
  // A lone run's stop (cli.mjs), once its releases are done: a report the run wrote before the signal is left as it is,
  // and its exit code answered; else result.json, as it stands, is made Blocked `stopped by <signal>`, its outcomes kept.
  const stoppedBy = signal => {
    if (reported?.beforeStop === true) return reported.code
    const resultFile = join(runDir, 'result.json')
    let base = result
    if (existsSync(resultFile)) {
      try {
        base = JSON.parse(readFileSync(resultFile, 'utf8'))
      } catch {
        // A result.json that is not JSON gives way to the stop's.
      }
    }
    base =
      base != null && typeof base === 'object' && !Array.isArray(base)
        ? base
        : {}
    const outcomes = outcomesOf(base)
    const shortfalls = dedupeShortfalls([
      ...(Array.isArray(base.runner?.shortfalls) ? base.runner.shortfalls : []),
      ...outcomes.shortfalls
    ])
    result = {
      scenario: scenarioId,
      surface: surface ?? '',
      ...base,
      status: 'blocked',
      reason: `stopped by ${signal}`,
      runner: {
        ...(base.runner ?? {}),
        runDir,
        ...ranOn(),
        ...(hubOutage == null ? {} : { hubOutage }),
        ...(setupFailed == null ? {} : { setupFailed }),
        ...outcomes,
        shortfalls
      }
    }
    writeFileSync(resultFile, `${redact(JSON.stringify(result, null, 2))}\n`)
    for (const line of shortfallLines(shortfalls)) say(line)
    return undefined
  }
  // What a lone run's signal handler needs (cli.mjs): the run's id and target, for the release by label, and its stop.
  deps.onRun?.({
    runId,
    runDir,
    get target() {
      return target
    },
    // The ids of the leases the run's caller holds, which no stop releases.
    get callerLeases() {
      return new Set([...leasedByCaller.values()].map(({ lease }) => lease))
    },
    // The scenario and surface once the spec has resolved them, for a drained run's result.json (cli.mjs exitOnDrain).
    get scenario() {
      return scenarioId
    },
    get surface() {
      return surface
    },
    stopped: stoppedBy
  })
  try {
    if (stopped())
      throw new Blocked('stopped by a signal before this run began')
    say(
      `$ npm run e2e -- run ${options.file}${options.scenario == null ? '' : ` --scenario ${options.scenario}`}${options.surface == null ? '' : ` --surface ${options.surface}`}${options.stack == null ? '' : ` --stack ${options.stack}`}${options.stackHandle == null ? '' : ' --stack-handle <file>'}${options.buildRef == null ? '' : ` --build-ref ${options.buildRef}`}${options.appAtBuildRef === true ? ' --app-at-build-ref' : ''}${options.fault == null ? '' : ` --fault ${options.fault}`}${(options.leases ?? []).map(lease => ` --lease ${leaseValue(lease)}`).join('')}`
    )
    if (options.stack != null && options.stackHandle != null)
      throw new Blocked('give --stack or --stack-handle, not both')
    // 3 (first): what the caller handed over on stdin, before anything is asked of anyone. The testing
    // secrets, and the Mason target they, the stack's machines and a device role come from, are resolved
    // once the spec is read.
    const given =
      deps.secrets ??
      readSecrets(options.secretsFile, { readStdin: deps.readStdin })
    remember(given)

    // 1 import
    // The checkout the runner is in (deps.checkout names another, for the runner's own tests).
    const loaded = (deps.loadCheckout ?? loadCheckout)(options.file, {
      ...(deps.checkout == null ? {} : { checkout: deps.checkout }),
      ...(options.harness == null ? {} : { harness: resolve(options.harness) })
    })
    const { checkout, spec, harness } = loaded
    const specPath = relative(checkout, resolve(options.file))
    say(`import ${specPath} from ${checkout}: ${spec.id}`)
    let needs = harness.normalizedNeeds(spec)
    surface =
      options.surface ??
      (Object.keys(needs.surfaces).length === 1
        ? Object.keys(needs.surfaces)[0]
        : undefined)
    if (surface == null || needs.surfaces[surface] == null)
      throw new HarnessFault(
        `${spec.id} runs on ${Object.keys(needs.surfaces).join(', ')}; name one with --surface`
      )
    let surfaceNeeds = needs.surfaces[surface]
    if (needs.manual) throw new Blocked('manual: a person must act')
    const scenario =
      options.scenario ??
      (needs.scenarios.length === 1 ? needs.scenarios[0] : undefined)
    if (scenario == null || !needs.scenarios.includes(scenario))
      throw new HarnessFault(
        `${spec.id} has the scenarios ${needs.scenarios.join(', ')}; name one with --scenario`
      )
    scenarioId = `${spec.id}#${scenario}`
    // The chosen scenario's needs: its own features on every device role. An older checkout's one-argument normalizedNeeds ignores the scenario.
    needs = harness.normalizedNeeds(spec, scenario)
    surfaceNeeds = needs.surfaces[surface]
    // A spec's scenarioOn keeps a scenario to some of the spec's surfaces.
    if (surfaceNeeds == null)
      throw new HarnessFault(
        `${scenarioId} runs on ${Object.keys(needs.surfaces).join(', ')}, not ${surface}; name one of those with --surface`
      )
    leasedByCaller = leasesByRole(
      options.leases ?? [],
      surfaceNeeds.devices.map(({ role }) => role),
      surface
    )
    // The Mason shortfalls the needs derive, before the testing secrets: a run Blocked fetching them still reports its stack's and tools' rows.
    preflight = preflightShortfalls(
      {
        file: specPath,
        stack: needs.stack,
        fixtures: needs.fixtures ?? [],
        roles: surfaceNeeds.devices,
        browser: surfaceNeeds.browser,
        dumps: dumpWorlds(checkout, needs.fixtures ?? []).length
      },
      { scenario: scenarioId, platform: deps.platform ?? process.platform }
    )
    // A spec whose app kinds name a build variant (a Mason build made with a parameter) is Blocked before anything is asked of Mason or the caller: the runner cannot yet ask Mason for a build made with a parameter.
    const variant = variantGap(needs.apps)
    if (variant != null) throw new Blocked(variant)
    // A browser row's browsers are the Mason mesh's (step 8).
    const wantsBrowser =
      surfaceNeeds.browser != null || surface === 'web-chromium'
    // The Mason target, for a device role or a browser: its devices, its browsers and its builds. A surface with neither needs no target.
    target =
      surfaceNeeds.devices.length === 0 && !wantsBrowser
        ? undefined
        : (deps.masonTarget ?? masonTarget)({ env })
    // A pool stack's machine is reached by `mason ssh` (its rigs): such a run is handed the target too, when one resolves.
    if (target == null && needs.stack === 'isolated') {
      try {
        handedTarget = (deps.masonTarget ?? masonTarget)({ env })
      } catch (error) {
        if (!(error instanceof Blocked || error?.name === 'Blocked'))
          throw error
      }
    } else handedTarget = target
    // 3 the testing secrets the scenario needs that the caller did not hand over, from Mason by name.
    const wanted = neededSecrets({
      file: specPath,
      secrets: needs.secrets,
      services: needs.services,
      fixtures: needs.fixtures,
      roles: surfaceNeeds.devices,
      browser: surfaceNeeds.browser
    })
    // A pool stack this run brings up reads its dev Space from Mason's DEV_SPACE when --dev-space is not given.
    if (
      needs.stack === 'isolated' &&
      options.stack == null &&
      options.stackHandle == null &&
      options.devSpace == null
    )
      wanted.names = [...wanted.names, 'devSpace']
    const secrets = await (deps.testingSecretsFor ?? testingSecretsFor)({
      given,
      ...wanted,
      resolveTarget: () => target ?? (deps.masonTarget ?? masonTarget)({ env }),
      fetchFn: deps.fetchFn,
      stateDir: config.stateDir,
      testingSpace: testingSpace(),
      space: deps.spaceClient,
      say
    })

    // 3 the app ids and the declared secrets, which are the spec's, whichever scenario runs: the kinds the surface
    // and its device roles run (appsFor), a variant kind's from appVariants.mjs when --app does not name it.
    // A role's kinds end in its build platform's suffix: an Apple TV's `tvos`.
    const suffixOf = platform => platform?.builds
    const roleSuffix = role => {
      try {
        return suffixOf(platformOf(needOf(role.needs).class))
      } catch {
        return undefined
      }
    }
    const idOf = kind => options.apps?.[kind] ?? APP_VARIANTS[kind]?.appId
    const apps = {}
    for (const kind of appsFor(
      needs.apps,
      surface,
      surfaceNeeds.devices.map(roleSuffix)
    )) {
      const id = idOf(kind)
      if (id == null) throw new Blocked(`no app id for ${kind}`)
      apps[kind] = id
    }
    // The scenario's installs, by role (the spec's installs): the first kind installed, the second, if any, handed to the harness's installer.
    const installs = installsOf(spec.installs, scenario)
    for (const role of surfaceNeeds.devices) {
      const suffix = roleSuffix(role)
      for (const kind of suffix == null ? [] : (installs[role.role] ?? [])) {
        const full = `${kind}-${suffix}`
        const id = idOf(full)
        if (id == null) throw new Blocked(`no app id for ${full}`)
        apps[full] ??= id
      }
    }
    // The kind a role installs first: its installs' first, else the one kind of its suffix among the spec's (appKindFor).
    const kindOf = (role, suffix) =>
      suffix != null && installs[role] != null
        ? `${installs[role][0]}-${suffix}`
        : appKindFor(needs.apps, suffix)
    // The build key, before anything is asked, when a device role installs an app: builds are found, requested and downloaded with it alone, never the target's key.
    const buildKey = surfaceNeeds.devices.some(
      role => kindOf(role.role, roleSuffix(role)) != null
    )
      ? requireBuildKey(env)
      : undefined
    // The build run requested for each commit, which every role of the run follows (a sweep's, which all its runs share).
    const requestedBuilds = deps.requestedBuilds ?? new Map()
    // Each (commit, app, platform) build, obtained once and before any lease: a sweep's, which it obtained before its Mac pass, else the run's own.
    const builds = deps.builds ?? new Map()
    // A service a stack is brought up with needs the caller's secret for it (real-dictation, speech and anthropic; google-maps, googleMaps), on any stack.
    const stackSecrets = serviceSecrets(needs.services, secrets)
    const handed = declaredSecrets(secrets, needs.secrets)
    const { branch, commit } = await gitInfo(exec, checkout)
    // A pool stack of its own deploys HEAD from GitHub: refused before anything is made when HEAD is not pushed.
    if (
      options.stackHandle == null &&
      options.stack == null &&
      needs.stack === 'isolated'
    )
      await requirePushed(exec, checkout, commit)
    const stage = options.stage ?? stageOf(branch ?? 'detached')
    checkAccept(stage, { accept: options.acceptGoldens ?? [] })

    // 4 goldens, before any procurement
    const space = (deps.spaceClient ?? spaceClient)({
      key: spaceKeyOf(secrets.testingSpace),
      space: testingSpace()
    })
    const suite = readSuite(checkout)
    const prefix = scenarioPrefix(spec.id, scenario)
    const goldensDir = join(runDir, 'goldens-in')
    // Only the pins this row can compare against: its own surface, and for a mesh browser the mesh class at the golden build, of the row's GPU class (-gpu exactly when its need has features, as the lease serves it), or the nearest older build's for a screen with none at that build. Another class's pin (a Mac's -mac, or the other GPU class's) is never fetched, so its missing object blocks no mesh row.
    const comparable = pinsForRow(
      pinsUnder(checkout, suite, prefix).map(pin => pin.goldenKey),
      {
        surface,
        meshBuild: wantsBrowser ? GOLDEN_CHROMIUM_BUILD : undefined,
        meshGpu: takesGpuBrowser(featuresFor(surfaceNeeds.browser))
      }
    )
    const { missing: unimported } = await prefetch(space, {
      checkout,
      suite,
      stage,
      prefix,
      dir: goldensDir,
      keep: goldenKey => comparable.has(goldenKey),
      say
    })
    // A mesh browser's class is known before any lease (only this surface's -mesh pins of the row's GPU class were wanted, each one a screen is compared with), so a missing one blocks here, before any stack or browser. A device class is known only once the harness reads the device: its compare is Blocked by the marker.
    const unimportedMesh = unimported.find(row => isMeshPin(row.goldenKey))
    if (unimportedMesh != null) throw new Blocked(unimportedMesh.reason)
    // A golden row's mesh browser runs the pinned Chromium build only: its need carries the build (meshBrowsers.mjs goldenNeed).
    const goldenRow =
      wantsBrowser &&
      goldenRows(checkout, { accept: options.acceptGoldens ?? [] })(scenarioId)
    const browserNeed = goldenRow
      ? goldenNeed(surfaceNeeds.browser)
      : surfaceNeeds.browser
    // Pins of other classes only (a Mac's, say): no mesh browser matches them, so the row says why it ends unbaselined.
    const noMeshPin =
      wantsBrowser && !goldenRow
        ? noMeshPinNote(checkout, suite, scenarioId)
        : null
    if (noMeshPin != null) say(noMeshPin)

    // 5 the Mason client, before any lease, connected to the target only when the surface has a device role.
    const { Mason, root, version } = (deps.loadMasonClient ?? loadMasonClient)()
    // The run's own Mason homes and the installed binary, before the client connects or any daemon starts (the target's leases,
    // the browser's daemon, the harness's and its children's): under the run's scratch (a sweep's, for a sweep's runs), never ~/.mason.
    const local = await (deps.readyLocalDaemon ?? readyLocalDaemon)({
      env,
      scratch: options.masonScratch ?? runDir,
      stateDir: config.stateDir,
      say
    })
    // The caller's own values go back once the run is done (LIFO: after its client and daemons are let go of).
    releases.push(async () => local.release?.())
    masonUsed = {
      client: { name: MASON_CLIENT, version, path: root },
      binary: { version: local.version, path: local.bin }
    }
    say(`Mason homes: ${local.homes.root} (MASON_DAEMON_HOME ${local.home})`)
    let maestro
    // The devices this run never uses: the settings' excludeDevices with the command line's (or the sweep's) added.
    const excluded = excludedSet(config.excludeDevices, options.excludeDevices)
    if (target == null)
      say(
        `Mason client ${MASON_CLIENT} ${version} from ${root}; the surface has no device role, so no Mason target is connected`
      )
    else {
      // A ride-out, and how long it took, is noted on the sweep's registry for the run: its row names it should the run reach its ceiling for it (HeldReleases outageAt).
      const onRide = ({ code, what }) =>
        deps.held?.noteOutage?.({ code, call: what })
      const connected = await (deps.connectTarget ?? connectTarget)({
        Mason,
        target,
        home: local.home,
        say,
        sleep,
        clock,
        onRide
      })
      releases.push(async () => await connected.close())
      if (leasedByCaller.size > 0)
        callerLeases = new CallerLeases({
          byRole: leasedByCaller,
          excluded,
          clock,
          say,
          stopped,
          openingLimitMs: deps.openingLimitMs,
          // A stop waits for it as for a teardown, naming it.
          late: (work, what) => deps.held?.noteTeardown?.(work, what)
        })
      // The caller's devices are fenced under the watch, so an attach it sends again after an outage is refused too.
      watch = new HubWatch(callerLeases?.fence(connected) ?? connected, {
        say,
        sleep,
        clock,
        onRide
      })
      maestro = watch.client
      say(
        `Mason client ${MASON_CLIENT} ${version} from ${root}, connected to ${devicesUrl(target.origin)} (${target.source})`
      )
      if (callerLeases != null) {
        callerLeases.maestro = maestro
        // Let go of just before the client: it closes with no claim or attach in flight, so it never releases a caller's lease.
        releases.push(async () => await callerLeases.settled())
      }
    }

    // The caller's leases, before any stack. The mesh is listed once, before they are claimed (the client asks once per lease it counts), for this and the checks below.
    let listing
    if (callerLeases != null) {
      listing = await maestro.devices()
      await callerLeases.check(surfaceNeeds.devices, listing)
    }
    // 5 (last): the roles no simulator can serve, checked together against the mesh, before any stack or lease.
    const gap = await meshGap(
      maestro,
      surfaceNeeds.devices.filter(({ role }) => !leasedByCaller.has(role)),
      config,
      // The devices the caller holds serve their own roles alone.
      listing?.filter(device => !callerLeases.devices.has(device.id))
    )
    if (gap != null) throw new Blocked(gap)
    // A browser row's browser too: none free that carries its features blocks it here, before a stack is made for it.
    if (wantsBrowser) {
      const noBrowser = browserGap(
        listing ?? (await maestro.devices()),
        browserNeed,
        { taken: new Set(options.avoid ?? []), excluded }
      )
      if (noBrowser != null) throw new Blocked(noBrowser)
    }

    // 6 the stack
    const poolCtx = contextOf({
      mason: masonFor(env, deps.masonTarget ?? masonTarget),
      ...(deps.machines == null ? {} : { machines: deps.machines }),
      masonHomes: local.homes,
      ...(deps.poolDeps ?? {}),
      addressLabel: config.addressPairLabel,
      // The certificate store's testing Space key: this run's, already fetched or handed over.
      ...(secrets.testingSpace == null
        ? {}
        : { testingSpaceKey: secrets.testingSpace }),
      env,
      say
    })
    let handle
    // The handle's file, which the handoff names (stack.handle).
    let handleFile
    if (options.stackHandle != null) {
      // The stack a sweep brought up and owns: its handle, given whole; the sweep checks it and takes it down.
      try {
        handleFile = resolve(options.stackHandle)
        handle = JSON.parse(readFileSync(handleFile, 'utf8'))
      } catch {
        throw new Blocked(`no stack handle at ${options.stackHandle}`)
      }
      say(
        `stack ${handle.id} (${handle.name}) at ${handle.origin}, from its handle`
      )
    } else if (options.stack != null) {
      handle = findStack(poolCtx.dirs, options.stack)
      handleFile = filesOf(poolCtx.dirs, handle.id).handle
      // Its Mason machine, which this key made: gone or ending, the stack is no more.
      if (handle.machine == null)
        throw new Blocked(
          `stack ${handle.id} is a DigitalOcean stack's handle; bring a stack up on Mason`
        )
      const machine = await poolCtx.machines.get(handle.machine)
      if (machine?.state !== 'ready')
        throw new Blocked(
          `stack ${handle.id}'s machine ${handle.machine} is ${machine?.state ?? "not this key's, or gone"}`
        )
      say(`stack ${handle.id} (${handle.name}) at ${handle.origin}`)
    }
    // The app build a device role installs (buildRefs.mjs): the sweep's answer, else asked once, before a stack, a build or a device is. The run's own stack deploys the checkout's commit.
    let appBuild = deps.appBuild
    if (buildKey != null) {
      const serverCommit = handle?.commit ?? commit
      appBuild ??= await resolveAppBuild({
        buildRef: options.buildRef,
        atBuildRef: options.appAtBuildRef,
        acceptGoldens: options.acceptGoldens,
        fault: options.fault,
        branch,
        checkoutCommit: commit,
        serverCommit,
        checkout,
        exec,
        say
      })
      appUsed = { commit: appBuild.commit, serverCommit }
      say(
        `builds: the server at ${serverCommit.slice(0, 7)}, the app at ${appBuild.commit.slice(0, 7)}, the checkout at ${commit.slice(0, 7)}, looked up on ${refsSaid(appBuild)}`
      )
    }
    // The releases of the devices the run holds, which a stack made after them goes behind (bringUp).
    const deviceReleases = []
    // Whether one of them is a physical device this run leased, which other runs wait for: not its caller's, nor a simulator made for it.
    let holdsShared = false
    // Waits so long for the hub to answer them and no longer: the stack's teardown comes after, and is not kept from it.
    const letDevicesGo = async () => {
      const waitMs = deps.deviceReleaseWaitMs ?? RELEASE_TIMEOUT_MS
      let timer
      const late = await Promise.race([
        Promise.all(
          deviceReleases.map(release =>
            release().catch(error =>
              say(`a device was not released: ${error.message}`)
            )
          )
        ).then(() => false),
        new Promise(resolve => {
          timer = setTimeout(() => resolve(true), waitMs)
        })
      ])
      clearTimeout(timer)
      if (late)
        say(
          `the hub did not answer a device's release in ${waitMs / 1000} s: going on without it`
        )
    }
    // Brings up the run's own pool stack.
    const bringUp = async () => {
      step = { phase: 'prepare' }
      const label = options.label ?? labelFromBranch(branch ?? '')
      const services = broughtUpWith(needs.services)
      say(
        `bringing a pool stack up for ${commit.slice(0, 7)}${label === '' ? '' : `, labelled ${label}`}${services.length === 0 ? '' : `, with ${services.join(', ')}`}`
      )
      if (stopped())
        throw new Blocked('stopped by a signal before its stack came up')
      // In the release list from the moment its ledger is written, before its droplet is made: a signal
      // during up aborts it (it takes down what it made at its next step), then takes down what its ledger names.
      const stopUp = new AbortController()
      let stackId
      // Settled once up answers: made, or failed (by itself, or stopped); a signal may come before up has returned its promise.
      let settleUp
      const upSettled = new Promise(resolve => (settleUp = resolve))
      let made = false
      let failedAlone = false
      // Set when the stop takes the stack down before up answered: an up that answers after that is taken down again, in finally.
      let letGo = false
      const takeDown = async () =>
        await (deps.stackDown ?? down)(poolCtx, stackId)
      const registered = id => {
        stackId ??= id
      }
      // In the release list before up starts, not once its ledger is written: a signal while up still reaps or
      // resolves the ref stops it too, and takes down whatever ledger it wrote by then. The path a sweep's stacks take too (pool.mjs).
      const releaseStack = async () => {
        const outcome = await stopStackComingUp({
          abort: () => stopUp.abort(),
          settled: upSettled,
          state: () => ({ made, failedAlone }),
          takeDown: async () =>
            stackId == null
              ? say(
                  'the stack was stopped before its ledger was written: nothing of it to take down'
                )
              : await takeDown(),
          waitMs: deps.stackStopWaitMs ?? STACK_STOP_WAIT_MS,
          sleep,
          say,
          name: () => stackId ?? 'the stack'
        })
        if (outcome === 'made') await takeDown()
        // An up that answers after that: taken down again in finally.
        if (outcome === 'late') letGo = true
      }
      // The devices leased before it are let go of first, since taking it down takes a while; each release runs once.
      const releaseAfterDevices = async () => {
        if (!made) stopUp.abort()
        await letDevicesGo()
        await releaseStack()
      }
      // A teardown under way from the stop's first moment, a hub slow to release a device included: a lone run's
      // stop lets it finish past its release grace (cli.mjs stopOnSignals), so the stack's machine is not left up.
      releases.push(async () => {
        const work = releaseAfterDevices()
        deps.held?.noteTeardown?.(work)
        await work
      })
      say(
        `dev Space: ${options.devSpace == null ? "Mason's DEV_SPACE" : '--dev-space'}`
      )
      // Devices other runs wait for are let go when the stack they are held for does not come up, and the up stopped at its next step.
      const heldMs = deps.stackUpHeldMs ?? STACK_UP_HELD_MS
      let heldTooLong = false
      let heldTimer
      if (holdsShared)
        heldTimer = setTimeout(() => {
          heldTooLong = true
          stopUp.abort()
          letDevicesGo()
        }, heldMs)
      const upping = (deps.stackUp ?? up)(poolCtx, {
        ref: commit,
        label,
        benchIp: options.benchIp,
        size: options.size ?? SIZE,
        devSpace,
        ...(services.length === 0 ? {} : { services, secrets: stackSecrets }),
        signal: stopUp.signal,
        // No device waits for an image to be made while another place has one.
        imageFirst: deviceReleases.length > 0,
        onLedger: registered,
        // A stack that fails is taken down by up itself, which takes minutes: no device waits for that, and it is that failure the run reports, not the limit.
        onFailed: async () => {
          clearTimeout(heldTimer)
          await letDevicesGo()
        }
      })
      upping.then(
        () => settleUp(((made = true), 'up')),
        () => settleUp(((failedAlone = !stopUp.signal.aborted), 'failed'))
      )
      const notUp = () =>
        new Blocked(
          `the stack was not up ${Math.round(heldMs / 60_000)} minutes after the run's devices were leased, so they were let go; bring one up first (stack up) and name it with --stack`
        )
      let file
      try {
        file = await upping
      } catch (error) {
        if (heldTooLong) throw notUp()
        if (stopUp.signal.aborted)
          throw new Blocked('stopped by a signal while its stack came up')
        throw error
      } finally {
        clearTimeout(heldTimer)
      }
      await upSettled
      handleFile = file
      handle = JSON.parse(readFileSync(file, 'utf8'))
      registered(handle.id)
      if (letGo) releases.push(takeDown)
      if (heldTooLong) throw notUp()
      if (stopped())
        throw new Blocked('stopped by a signal while its stack came up')
    }
    // The stack's services checked, and the scenario's worlds restored on it.
    const readyStack = async () => {
      if (handle == null) return
      for (const service of needs.services) {
        if (!(handle.services ?? []).includes(service))
          throw new Blocked(`the stack does not supply ${service}`)
      }
      // A run the sweep stopped or abandoned while it set up touches the stack no more.
      if (stopped())
        throw new Blocked(
          'the sweep was stopped before the run restored its worlds on the stack'
        )
      const worlds = dumpWorlds(checkout, needs.fixtures)
      if (worlds.length > 0 && handle.machine == null)
        throw new Blocked(
          `a dump world (${worlds.map(row => row.world).join(', ')}) is restored over the stack machine's ssh, and the handle names no machine`
        )
      // A run abandoned while it restores may still be writing over the stack: the sweep retires the stack (harness.mjs runItem), and the run restores no further world.
      deps.held?.enter?.('restore')
      await (deps.restoreWorlds ?? restoreWorlds)(handle, worlds, {
        exec: deps.poolDeps?.exec ?? exec,
        remoteFor: poolCtx.remoteFor,
        say,
        signal: deps.held?.abandoned?.signal
      })
      deps.held?.enter?.('setup')
    }
    // Phones are few and stacks are not: a run that makes its own stack and needs a device obtains its builds, then leases its
    // devices, and only then makes the stack, so one that gets no device makes none. The stack comes first when a role's app is
    // built for it (its seat is the stack's host), when a role may take a cloud phone, which bills from its lease, or when
    // its image has to be made, which takes longer than a device is held for (below, before the first lease).
    const ownStack =
      needs.stack === 'isolated' &&
      options.stackHandle == null &&
      options.stack == null
    // The dev Space that holds e2e-fixtures/synthetic: --dev-space's, else Mason's DEV_SPACE; without either, up makes nothing.
    // Read before any build or lease, which one that cannot be read would waste.
    const devSpace = ownStack
      ? devSpaceFrom(options.devSpace, secrets)
      : undefined
    const builtForStack = role => {
      const suffix = roleSuffix(role)
      const second = installs[role.role]?.[1]
      return [
        kindOf(role.role, suffix),
        second == null ? undefined : `${second}-${suffix}`
      ].some(kind => APP_VARIANTS[kind]?.stackSeat === true)
    }
    let stackLast =
      ownStack &&
      surfaceNeeds.devices.length > 0 &&
      (config.allowCloud ?? false) === false &&
      !surfaceNeeds.devices.some(builtForStack)
    if (!stackLast) {
      if (ownStack) await bringUp()
      await readyStack()
    }

    // 7 devices, each with its app: the Mason build made at exactly the app's commit (appBuild).
    // Found, else requested on a branch (never none) and followed, then downloaded, with the build key alone (MASON_BUILD_API_KEY); a run the key may not read is judged by the state directory's record of this runner's variant runs.
    const obtainFor = (appId, masonPlatform) =>
      obtainOnce(
        builds,
        buildSlot(appBuild.commit, appId, masonPlatform),
        async () => {
          const key = buildKey ?? requireBuildKey(env)
          return await obtainBuild(
            {
              origin: target.origin,
              key: key.key,
              appId,
              platform: masonPlatform,
              refs: appBuild.refs,
              commit: appBuild.commit,
              stateDir: config.stateDir,
              fetchFn: deps.fetchFn ?? fetch,
              say,
              sleep
            },
            {
              branches: appBuild.branches,
              noBranch: appBuild.noBranch,
              keySource: key.source,
              requested: requestedBuilds,
              clock,
              ...(deps.buildPollMs == null ? {} : { pollMs: deps.buildPollMs }),
              ...(deps.buildWaitMs == null ? {} : { waitMs: deps.buildWaitMs })
            }
          )
        }
      )
    // A variant kind's build (appVariants.mjs): its own run, found in the state directory or requested, followed, then its build by run and variant.
    const variantRuns = deps.variantRuns ?? new Map()
    const stackHost =
      handle?.origin == null ? undefined : new URL(handle.origin).host
    const variantOptions = () => {
      const key = buildKey ?? requireBuildKey(env)
      return {
        origin: target.origin,
        key: key.key,
        keySource: key.source,
        stateDir: config.stateDir,
        fetchFn: deps.fetchFn ?? fetch,
        sleep,
        say,
        clock,
        requested: variantRuns,
        ...(deps.buildPollMs == null ? {} : { pollMs: deps.buildPollMs }),
        ...(deps.buildWaitMs == null ? {} : { waitMs: deps.buildWaitMs })
      }
    }
    const requestOf = kind =>
      variantRequest(kind, {
        commit: appBuild.commit,
        branches: appBuild.branches,
        noBranch: appBuild.noBranch,
        stackHost,
        checkout
      })
    // The build of `kind` for the Mason platform and the device's variant: a variant kind's run's, else findBuild's (obtainFor).
    const obtainKind = async (kind, masonPlatform, variant = '') => {
      if (!isVariantKind(kind))
        return await obtainFor(apps[kind], masonPlatform)
      const run = await variantRun(requestOf(kind), variantOptions())
      return await buildOfRun(run, {
        ...variantOptions(),
        appId: apps[kind],
        platform: masonPlatform,
        variant
      })
    }
    // 7a each role's build, and its second install's, before any device is leased: a device is never held idle while Mason builds (a variant's run, its build taken once the device's variant is known).
    const wantedBuilds = []
    for (const role of surfaceNeeds.devices) {
      const platform = platformOf(needOf(role.needs).class)
      const kind = kindOf(role.role, suffixOf(platform))
      if (kind == null) continue
      wantedBuilds.push({
        role: role.role,
        build: isVariantKind(kind)
          ? variantRun(requestOf(kind), variantOptions())
          : obtainFor(apps[kind], platform.builds)
      })
    }
    // The second install's run, settled here too (7a), before any lease: the fresh run a second build not newer than the first needs is
    // requested and followed now, and only the device's variant of it is taken once the device is leased.
    // A run's builds share the number Mason stamps as it runs, so the first and second are compared by any build of their runs.
    const anyBuildOf = async (kind, masonPlatform) =>
      isVariantKind(kind)
        ? await buildOfRun(
            await variantRun(requestOf(kind), variantOptions()),
            {
              ...variantOptions(),
              appId: apps[kind],
              platform: masonPlatform,
              variant: null
            }
          )
        : await obtainFor(apps[kind], masonPlatform)
    // The fresh run's request: a variant's own, else the build workflow's default at the app's commit (variantRun refuses master and no branch).
    // Of its branches, the one `first` (the first install's build) was made on: Mason counts the develop app's numbers for each branch, so a run there is numbered above it, and one on another may not be.
    const freshRequestOf = (kind, masonPlatform, first) => {
      const request = isVariantKind(kind)
        ? requestOf(kind)
        : {
            kind,
            workflow: BUILD_WORKFLOW,
            params: { seat: BUILD_SEAT },
            commit: appBuild.commit,
            branches: appBuild.branches,
            noBranch: appBuild.noBranch
          }
      return {
        ...request,
        branches: request.branches.includes(first.branch)
          ? [first.branch]
          : request.branches,
        appId: apps[kind],
        platform: masonPlatform
      }
    }
    // Whether the second kind's build is a fresh run's: the one found is not newer than the first's (Android refuses an older one over it, INSTALL_FAILED_VERSION_DOWNGRADE).
    const secondPrepared = new Map()
    const prepareSecond = (kind, firstKind, masonPlatform) => {
      const slot = `${kind}|${firstKind}|${masonPlatform}`
      if (!secondPrepared.has(slot)) {
        const prepared = (async () => {
          const first = await anyBuildOf(firstKind, masonPlatform)
          const found = await anyBuildOf(kind, masonPlatform)
          if (Number(found.buildNumber) > Number(first.buildNumber))
            return { fresh: false }
          say(
            `${kind}: build ${found.id} (${found.buildNumber}) is not newer than the first install's ${first.id} (${first.buildNumber}); requesting a fresh run`
          )
          await variantRun(freshRequestOf(kind, masonPlatform, first), {
            ...variantOptions(),
            fresh: true
          })
          return { fresh: true }
        })()
        prepared.catch(() => undefined)
        secondPrepared.set(slot, prepared)
      }
      return secondPrepared.get(slot)
    }
    for (const role of surfaceNeeds.devices) {
      const platform = platformOf(needOf(role.needs).class)
      const kind = kindOf(role.role, suffixOf(platform))
      const pair = installs[role.role]
      if (kind != null && pair?.[1] != null)
        wantedBuilds.push({
          role: role.role,
          build: prepareSecond(
            `${pair[1]}-${suffixOf(platform)}`,
            kind,
            platform.builds
          )
        })
    }
    for (const wanted of wantedBuilds) {
      step = { phase: 'build', role: wanted.role }
      await wanted.build
    }
    if (wantedBuilds.length > 0 && stopped())
      throw new Blocked('stopped by a signal while its builds were obtained')
    // Each role's second install (the spec's installs), made by the harness's installer once the scenario asks.
    const secondInstalls = new Map()
    // The second kind's build for the device's variant, from the run settled before the lease; still not newer than the first, the run fails.
    const secondBuild = async ({
      kind,
      firstKind,
      first,
      masonPlatform,
      variant
    }) => {
      const { fresh } = await prepareSecond(kind, firstKind, masonPlatform)
      const build = fresh
        ? await variantBuild(freshRequestOf(kind, masonPlatform, first), {
            ...variantOptions(),
            fresh: true,
            variant
          })
        : await obtainKind(kind, masonPlatform, variant)
      if (!(Number(build.buildNumber) > Number(first.buildNumber)))
        throw new HarnessFault(
          `the second install's build ${build.id} of ${kind} (${build.buildNumber}) is not newer than the first's, ${first.id} (${first.buildNumber}): it would install as a downgrade, so nothing was installed`
        )
      return build
    }
    const holder = leaseHolder({
      runId,
      label: options.label ?? labelFromBranch(branch ?? ''),
      host: deps.hostname ?? hostname()
    })
    // Devices other runs of a sweep hold, which this run leaves alone, and the caller's, which only their own roles get.
    const taken = new Set([
      ...(options.avoid ?? []),
      ...(callerLeases?.devices ?? [])
    ])
    const devices = {}
    // The sweep's maxDevices (else the settings'), and the physical devices of each class this run holds.
    const maxDevices = options.maxDevices ?? config.maxDevices ?? {}
    if (excluded.size > 0)
      say(`excluded devices (never leased): ${[...excluded].join(', ')}`)
    const holding = {}
    // The cloud phones among them, which the harness is told are cloud.
    const cloudIds = []
    // Each role's device, held, before the first is attached.
    const procured = []
    if (
      stackLast &&
      !(await (deps.stackImageReady ?? stackImageReady)(poolCtx))
    ) {
      say('the stack comes first, and no device waits for it')
      stackLast = false
      await bringUp()
      await readyStack()
    }
    for (const role of surfaceNeeds.devices) {
      const byCaller = leasedByCaller.get(role.role)
      const set = byCaller?.device ?? options.assigned?.[role.role]
      step = {
        phase: 'lease',
        role: role.role,
        ...(set == null || set === 'simulator' ? {} : { device: set })
      }
      const leased =
        byCaller == null
          ? await procureRole(maestro, role, {
              config,
              run: runId,
              taken,
              holder,
              say,
              sleep,
              clock,
              assigned: options.assigned?.[role.role],
              specFile: resolve(options.file),
              checkout,
              // The longer wait is for a run that holds nothing, its caller's devices included: one it holds would wait with it.
              waitMinutes:
                stackLast && procured.length === 0 && leasedByCaller.size === 0
                  ? (config.deviceWaitBeforeStackMinutes ??
                    config.deviceWaitMinutes)
                  : config.deviceWaitMinutes,
              maxDevices,
              holding,
              excluded,
              reserved: callerLeases?.devices
            })
          : await callerLeases.take(role.role)
      const releaseRole = once(async () => {
        const answer = await leased.release()
        // A device under its caller's lease is detached, not released, and says so itself.
        if (byCaller != null) return
        say(`released ${leased.device.id}`)
        if (leased.cloud === true)
          cloudUsed.push({
            role: role.role,
            device: leased.device.id,
            ...(answer ?? {})
          })
      })
      releases.push(releaseRole)
      deviceReleases.push(releaseRole)
      if (leased.cloud === true) cloudReleases.push(releaseRole)
      // The key's principal holds every lease this run is granted: a release by label (mesh.mjs releaseLeasesByHolder) matches it.
      // A caller's lease is not the run's grant.
      if (byCaller == null)
        deps.held?.notePrincipal(leased.handle?.lease?.holder)
      // Stopped while the hub was granting it: it goes at once, in finally.
      if (stopped())
        throw new Blocked(
          `stopped by a signal while ${leased.device.id} was being ${byCaller == null ? 'leased' : 'made ready'}`
        )
      taken.add(leased.device.id)
      const deviceClass =
        capabilitiesOf(leased.device)?.class ?? needOf(role.needs).class
      const real = leased.created !== true
      if (real && byCaller == null) holdsShared = true
      if (real && leased.cloud !== true)
        holding[needOf(role.needs).class] =
          (holding[needOf(role.needs).class] ?? 0) + 1
      const how =
        leased.cloud === true ? 'cloud' : real ? 'physical' : 'created'
      say(
        `${role.role}: ${how} ${deviceClass} ${leased.device.id} ${byCaller == null ? 'leased' : `under the caller's lease ${byCaller.lease}, which ends ${leased.callerLease.expiresAt}`}${real ? '' : ' (no free physical device; the spec allows a simulator)'}`
      )
      // The bench webcam's crop of the device is a capability Mason lists; a device without one cannot be watched.
      // candidates offers a crop-less device only when no free one has a crop.
      const webcamCrop = webcamCropOf(leased.device)
      const noCrop = webcamGap(role, leased.device)
      if (noCrop != null) throw new Blocked(noCrop)
      devices[role.role] = {
        id: leased.device.id,
        deviceClass,
        real,
        ...(leased.cloud === true ? { cloud: true } : {}),
        ...(webcamCrop == null ? {} : { webcamCrop })
      }
      if (leased.cloud === true) cloudIds.push(leased.device.id)
      procured.push({ role, byCaller, leased, deviceClass, real })
    }
    if (stackLast) {
      await bringUp()
      await readyStack()
    }
    for (const { role, byCaller, leased, deviceClass, real } of procured) {
      // The stack, or a wait for another role's device, took minutes since the caller's lease was checked: it is checked
      // again before the device is sent anything.
      if (
        byCaller != null &&
        (stackLast || procured.some(other => other.byCaller == null))
      ) {
        step = {
          phase: 'lease',
          role: role.role,
          device: leased.device.id
        }
        await callerLeases.take(role.role)
      }
      // A created simulator is made for this run alone: a sweep has no later run to keep from it.
      const on = real
        ? { role: role.role, device: leased.device.id }
        : { role: role.role }
      const platform = platformOf(deviceClass)
      const kind = kindOf(role.role, suffixOf(platform))
      if (kind != null) {
        const appId = apps[kind]
        const attach = {
          device: leased.device.id,
          platform: platform.platform,
          appId
        }
        step = { phase: 'attach', ...on }
        const attached = await attachLeased(maestro, attach)
        // The build obtained before the lease (the leased device's platform is the role's); obtained now only should it differ.
        // A variant's build is the run's for the device's variant: an iOS simulator's is `simulator`.
        step = { phase: 'build', role: role.role }
        const variant = variantFor(platform.builds, leased.device, {
          created: !real
        })
        const build = await obtainKind(kind, platform.builds, variant)
        // The second install's build, newer than the first, before anything is installed.
        const pair = installs[role.role]
        const second =
          pair?.[1] == null
            ? undefined
            : await secondBuild({
                kind: `${pair[1]}-${suffixOf(platform)}`,
                firstKind: kind,
                first: build,
                masonPlatform: platform.builds,
                variant
              })
        step = { phase: 'installApp', ...on }
        // Under a caller's lease that has ended since, nothing is sent: the device may be another holder's by then.
        const reattach = async () => {
          if (byCaller != null) await callerLeases.claimLive(role.role)
          return await reattachLeased(maestro, attached, attach)
        }
        await installBuild(attached, build, {
          key: (buildKey ?? requireBuildKey(env)).key,
          appId,
          lease: leased.handle?.lease,
          say,
          sleep
        })
        let device = attached
        if (handle != null)
          device = await pointAtStack(attached, {
            appId,
            origin: handle.origin,
            builds: platform.builds,
            reattach,
            fresh: leased.cloud === true,
            onStep: name => (step = { phase: name, ...on }),
            say,
            sleep
          })
        if (second != null)
          secondInstalls.set(role.role, {
            kind: pair[1],
            fullKind: `${pair[1]}-${suffixOf(platform)}`,
            appId: apps[`${pair[1]}-${suffixOf(platform)}`],
            build: second,
            first: build,
            device,
            builds: platform.builds,
            lease: leased.handle?.lease,
            reattach
          })
      }
    }

    // 8 the row's first browser, from the mesh
    step = { phase: wantsBrowser ? 'browser' : 'handoff' }
    // The harness labels a cloud phone by its platformInfo, which says cloud.
    const labelled =
      maestro == null || cloudIds.length === 0
        ? maestro
        : cloudLabelled(maestro, cloudIds)
    let live = { maestro: labelled }
    let browser
    const daemonName = `e2e-run-${runId}`
    if (wantsBrowser) {
      // The mesh's browsers, leased for this row; the first now, so a row no browser can serve stops here.
      const pool = (deps.browserPool ?? browserPool)(maestro, browserNeed, {
        ttlSec: config.leaseSeconds,
        holder,
        excluded,
        taken,
        // A browser another holder has frees up: waited for as long as a device role waits.
        waitMinutes: config.deviceWaitMinutes,
        // The browser a sweep claimed for this row, tried first.
        ...(options.preferBrowser == null
          ? {}
          : { prefer: options.preferBrowser }),
        // The browsers the sweep claimed for its other rows: no lease of the run takes one.
        ...(options.claimedElsewhere == null
          ? {}
          : { claimedElsewhere: options.claimedElsewhere }),
        clock,
        sleep,
        say
      })
      // A pool closed by a stop refuses to lease, and gives back a lease it was granted while closing.
      releases.push(async () => await pool.close())
      const first = await pool.open()
      // The sweep moves the row's claim onto the browser it actually leased.
      options.onBrowser?.(first.id)
      if (stopped()) {
        await pool.close()
        throw new Blocked(
          `stopped by a signal while ${first.id} was being leased`
        )
      }
      // The key's principal holds the browser's lease too: a release by label matches it.
      deps.held?.notePrincipal(first.holder)
      browser = {
        placement: 'mesh',
        device: first.id,
        features: pool.features,
        version: first.version
      }
      placement = 'mesh'
      browserUsed = { device: first.id, features: pool.features }
      live = { maestro: labelled, browser: pool }
      if (options.keepScreens === true) {
        say(
          '--keep-screens keeps nothing for a Mason mesh browser: Mason keeps no assertVisible screens for a remote caller'
        )
      }
    }

    // The harness's installer, for a scenario with installs: the role's second build over its first, its data kept (TeamStation's ctx.installApp).
    if (secondInstalls.size > 0) {
      live = {
        ...live,
        installer: async (role, kind) => {
          const held = secondInstalls.get(role)
          if (held == null)
            throw new HarnessFault(
              `the runner holds no second install for the ${role} role (installs names ${[...secondInstalls.keys()].join(', ')})`
            )
          if (kind !== held.kind && kind !== held.fullKind)
            throw new HarnessFault(
              `the ${role} role's second install is ${held.kind}, not ${kind}`
            )
          await installBuild(held.device, held.build, {
            key: (buildKey ?? requireBuildKey(env)).key,
            appId: held.appId,
            lease: held.lease,
            keepData: true,
            installed: held.first,
            say,
            sleep
          })
          if (handle != null)
            held.device = await pointAtStack(held.device, {
              appId: held.appId,
              origin: handle.origin,
              builds: held.builds,
              reattach: held.reattach,
              keepData: true,
              say,
              sleep
            })
          return {
            appId: held.appId,
            build: {
              id: held.build.id,
              version: held.build.version,
              buildNumber: held.build.buildNumber
            }
          }
        }
      }
    }

    // 9 run: the handover, then the scenario
    step = { phase: 'handoff' }
    const tools = (deps.toolPaths ?? toolPaths)()
    const handover = writeHandover({
      runDir,
      target: handedTarget,
      tools,
      config,
      secrets,
      declared: needs.secrets
    })
    releases.push(async () => handover.remove())
    // The handover this checkout's harness reads: no version, the runner and the harness being the same tree; a pool stack names its handle's file.
    const handoff = {
      // The handed target's origin (never its key), or '' when the run needs no Mason client.
      target: handedTarget?.origin ?? '',
      surface,
      devices,
      apps,
      ...(browser == null ? {} : { browser }),
      stack:
        handle == null
          ? { kind: 'none', origin: '', services: [] }
          : { ...stackOfHandle(handle), handle: handleFile },
      secrets: handed,
      ...(options.fault == null ? {} : { fault: options.fault }),
      aiBudgetUsd: config.aiBudgetUsd,
      goldensDir,
      runDir,
      tools,
      settings: handover.handover.settings
    }
    const shape = handoffShapeProblems(handoff)
    if (shape.length > 0)
      throw new HarnessFault(`the handoff is malformed: ${shape.join('; ')}`)
    const problem = harness.handoffProblem(needs, handoff)
    if (problem != null) throw new Blocked(problem)
    if (stopped())
      throw new Blocked('the sweep was stopped before the scenario began')
    // The harness's environment for this run's scenario, and every process it starts, handed in `live.env`
    // (TeamStation's e2e/core/runScope.ts): never set in this process's own, which a sweep's concurrent runs share.
    const vars = handoverEnv({
      file: handover.file,
      tools,
      clientRoot: root,
      bin: local.bin,
      homes: local.homes,
      daemon: daemonName,
      target: handedTarget
    })
    live = { ...live, env: scopedEnv(vars, { clear: TARGET_VARS }) }
    say(`handover ${handover.file}: ${Object.keys(vars).join(', ')}`)
    say(`runScenario ${scenarioId} on ${surface}`)
    phase = 'scenario'
    deps.held?.enter?.('scenario')
    // A scenario that faults (contain.mjs) ends here, even if it never settles: its run releases what it holds.
    try {
      // Its stack calls go through the run's abandonable fetch: a sweep that abandons the run cuts it off from the stack.
      result = await containment.guard(
        harness.runScenario(spec, scenario, handoff, live, {
          fetchFn: abandonable(
            deps.stackFetch ?? fetch,
            deps.held?.abandoned?.signal
          )
        })
      )
    } finally {
      // A cloud phone bills by the minute: it goes as soon as the scenario ends, before goldens and the report.
      for (const release of cloudReleases) {
        try {
          await release()
        } catch (error) {
          say(
            `cloud release failed: ${error.message}; tried again at the end of the run`
          )
        }
      }
    }
    // Settled after the sweep abandoned it: whatever it answers is no one's (its stack calls were refused), and its goldens and ledger row with it.
    if (abandoned()) throw new HarnessFault(ABANDONED_LATE)
    // A scenario the hub's outage reached did not fail on its own: it is a harness-error naming the hub.
    if (
      watch?.escaped != null &&
      ['failed', 'quarantined', 'harness-error'].includes(result.status)
    ) {
      hubOutage = watch.midStep('scenario')
      result = {
        ...result,
        status: 'harness-error',
        reason: watch.reason(result.reason),
        runner: {
          ...(result.runner ?? {}),
          runDir,
          ...(hubOutage == null ? {} : { hubOutage })
        }
      }
    }
    // A rig's `mason ssh` that the host refused for its version did not fail the scenario: the setup did.
    if (
      ['failed', 'quarantined', 'harness-error'].includes(result.status) &&
      versionRefusal(result.reason) != null
    ) {
      refusedVersion = true
      result = { ...result, status: 'blocked' }
    }
    // Nor did one whose caller's lease ended under it.
    if (['failed', 'quarantined', 'harness-error'].includes(result.status)) {
      leaseEnded = await endedLease()
      if (leaseEnded != null)
        result = {
          ...result,
          status: 'blocked',
          reason: endedReason(result.reason)
        }
    }
    say(
      `${scenarioId}: ${result.status}${result.reason == null ? '' : `: ${result.reason}`}`
    )
    // Where the browser ran, beside what the harness wrote: the mesh, and the row's first browser with its features.
    if (placement != null)
      result = {
        ...result,
        runner: { ...(result.runner ?? {}), runDir, ...ranOn() }
      }

    // 11 report
    if (
      (options.acceptGoldens ?? []).length > 0 &&
      !['blocked', 'harness-error'].includes(result.status)
    ) {
      accepted = (
        await acceptGoldens(space, {
          checkout,
          suite,
          stage,
          prefix,
          runDir,
          goldensDir,
          result,
          accept: options.acceptGoldens,
          artifacts: options.artifacts,
          say
        })
      ).map(({ goldenKey, sha }) => ({ goldenKey, sha }))
    }
    if (
      options.fault != null &&
      result.detect != null &&
      !['blocked', 'harness-error'].includes(result.status)
    ) {
      mkdirSync(join(config.ledger, '..'), { recursive: true })
      appendFileSync(config.ledger, `${JSON.stringify(result.detect)}\n`)
      say(
        `fault ${options.fault}: ${result.detect.caught ? 'caught' : 'not caught'}; the row is in ${config.ledger}`
      )
    }
    // A stray error after the scenario settled still makes the run a harness-error.
    containment.check()
  } catch (error) {
    // An abandoned run's own end (refused stack calls, a stopped registry) is the sweep's ceiling, whatever it threw.
    const late = abandoned()
    const blocked =
      !late && (error instanceof Blocked || error?.name === 'Blocked')
    const fault =
      late || error instanceof HarnessFault || error?.name === 'HarnessFault'
    const outage = !late && !blocked && watch?.escaped != null
    if (outage) hubOutage = watch.midStep(phase)
    // Setup, or a scenario that threw: a caller's lease that ended is the reason. Once the scenario has settled, only one already found ended is.
    if (!blocked && result == null) leaseEnded = await endedLease()
    const lost = !late && !blocked && leaseEnded != null
    const status = blocked || lost ? 'blocked' : 'harness-error'
    // A setup step's own harness-error, not the hub's: the step, and the device it was on when it was a device's.
    if (status === 'harness-error' && phase === 'setup' && !outage && !late)
      setupFailed = step
    const message = error instanceof Error ? error.message : String(error)
    const reason = late
      ? ABANDONED_LATE
      : redact(
          lost
            ? endedReason(message)
            : outage && phase === 'scenario'
              ? watch.reason(message)
              : message
        )
    say(`${status}: ${reason}`)
    if (!blocked && !fault && error?.stack != null)
      appendFileSync(logFile, `${redact(error.stack)}\n`)
    finish(status, reason)
  } finally {
    await releaseAll()
    unhold?.()
  }
  let code =
    options.fault != null &&
    result.detect != null &&
    !['blocked', 'harness-error'].includes(result.status)
      ? result.detect.caught
        ? 0
        : 1
      : (EXIT_CODES[result.status] ?? 3)
  // The harness wrote result.json; the run's own outcomes wrote theirs. Neither holds a secret.
  const resultFile = join(runDir, 'result.json')
  const outcomes = outcomesOf(result)
  const { shortfalls } = outcomes
  result = {
    ...result,
    runner: { ...(result.runner ?? {}), runDir, ...outcomes }
  }
  if (existsSync(resultFile)) {
    const written = readFileSync(resultFile, 'utf8')
    let text = written
    // A hub outage's status and reason, a refused mason's or an ended caller's lease's, replace the harness's, which blamed the scenario.
    const outage =
      refusedVersion ||
      leaseEnded != null ||
      (watch?.escaped != null && result.status === 'harness-error')
        ? { status: result.status, reason: result.reason }
        : {}
    try {
      const parsed = JSON.parse(written)
      text = `${JSON.stringify({ ...parsed, ...outage, runner: { ...(parsed.runner ?? {}), runDir, ...ranOn(), ...outcomes, ...(hubOutage == null ? {} : { hubOutage }) } }, null, 2)}\n`
    } catch {
      // A result.json that is not JSON is kept as the harness wrote it.
    }
    writeFileSync(resultFile, redact(text))
  } else {
    // The scenario settled without writing its report: whatever it answered, the run is a harness error,
    // in the result runOne answers (a sweep's row) and in a result.json the runner writes in its place.
    say(
      `harness-error: the scenario ended without writing ${resultFile} (exit 3)`
    )
    code = 3
    result = {
      ...result,
      status: 'harness-error',
      reason:
        'the scenario ended without writing result.json; the runner wrote this one'
    }
    writeFileSync(resultFile, `${redact(JSON.stringify(result, null, 2))}\n`)
  }
  reported = { code, beforeStop: !stopped() }
  say(`result: ${resultFile} (exit ${code})`)
  // run.log ends with the Mason shortfalls.
  for (const line of shortfallLines(shortfalls)) say(line)
  return { code, result, runDir }
}
