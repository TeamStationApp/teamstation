// The regular caller of the runner: the caller's secrets and app ids into
// one runner call per scenario. The app ids are the caller's `--app`
// values, else this machine's `config.apps`; the secrets are the caller's
// file or stdin, read once. On the Mac a call is `runOne` in this process;
// on a browser droplet it is the same command line, run there over ssh with
// the secrets on its stdin (browserDroplets.mjs).
//
// A sweep's run has a wall-clock ceiling (runCeilingMs): a run still going
// past it is ended as a harness error, what it held is released, the fault
// it may have left set on its stack is cleared (clearStackFault), and the
// sweep goes on. A stack whose fault (or, for an exclusive item, its
// stand-ins) could not be put back is retired: it takes no more of the
// sweep's items (scheduler.mjs StackSlots.retire).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { placementHere } from './browsers.mjs'
import { DEFAULTS } from './config.mjs'
import { HeldReleases } from './held.mjs'
import { EXIT_CODES, runOne } from './run.mjs'
import { Blocked } from './secrets.mjs'
import { leasesBrowser } from './sweep/items.mjs'

/** A run's floor, in minutes, however short its manifest says it is. */
export const CEILING_FLOOR_MINUTES = 10

/** How many times its manifest minutes a run may take. */
export const CEILING_FACTOR = 3

/**
 * How long a run past its ceiling may take to let go of what it held: a run
 * usually hangs because the hub stopped answering, and its releases to that
 * hub may hang too. Past it the sweep goes on; the hub release at the
 * sweep's end lets go of any lease still held by the run's holder.
 */
export const RELEASE_TIMEOUT_MS = 120_000

/** How long a clear of a stack's fault may take. */
export const FAULT_CLEAR_TIMEOUT_MS = 15_000

/**
 * A sweep run's wall-clock ceiling: max(10 min, 3 × its manifest minutes),
 * plus `waitMinutes`, the device waits its roles may sit through one after
 * another (`deviceWaitMinutes` once per role, and once for a browser row's
 * Mason browser), so a run still waiting for a busy device or browser ends
 * Blocked by that wait, never at the ceiling.
 */
export const runCeilingMs = (minutes, waitMinutes = 0) =>
  (Math.max(CEILING_FLOOR_MINUTES, CEILING_FACTOR * (minutes ?? 1)) +
    waitMinutes) *
  60_000

/** The device wait an item's ceiling allows: `deviceWaitMinutes` once per device role, and once for the Mason browser its run leases. */
export const deviceWaitOf = (item, config = {}) => ({
  roles: (item.roles ?? []).length + (leasesBrowser(item) ? 1 : 0),
  minutes: config?.deviceWaitMinutes ?? DEFAULTS.deviceWaitMinutes
})

/**
 * Why a run past its ceiling ended, `where` naming the droplet when it ran
 * on one: the ceiling, and how it was reached.
 */
export function ceilingReason(
  item,
  { roles = 0, minutes: waitMinutes = 0 } = {},
  where = ''
) {
  const ceiling = runCeilingMs(item.minutes, roles * waitMinutes) / 60_000
  const wait =
    roles === 0 ? '' : ` + ${roles} × the ${waitMinutes} min device wait`
  return `ran past its ceiling of ${ceiling} min (max(${CEILING_FLOOR_MINUTES} min, ${CEILING_FACTOR} × the manifest's ${item.minutes ?? 1} min)${wait})${where === '' ? '' : ` on ${where}`}; the sweep ended it and released what it held`
}

/** What a row past its ceiling adds to its reason when its stack's fault stayed set. */
export const taintedReason = stack =>
  `; the stack's fault could not be cleared, so ${stack} takes no more items`

/** What a row past its ceiling adds to its reason when the run was restoring a dump world on its stack. */
export const restoringReason = stack =>
  `; it was restoring a dump world, which may still write over ${stack}, so ${stack} takes no more items`

/** The stand-ins an exclusive scenario scripts on its stack's fault server, each reset by an empty script. */
export const STAND_INS = ['jev', 'pages']

/**
 * Puts back what a run ended at its ceiling may have left set on its stack,
 * as its harness's own finally would have: the proxy fault (the sweep's
 * `--fault`, or an exclusive scenario's `ctx.stack.setFault`) cleared, as
 * TeamStation's faultControl does, with `PUT <faults.url>fault` and
 * `{ "fault": null }`; and for an `exclusive` item, which holds the stack
 * whole and may have scripted them, the Jev and pages stand-ins
 * (STAND_INS) reset with an empty script (`PUT <faults.url>jev {}`, `PUT
 * <faults.url>pages {}`; a 404, a fault server without that stand-in,
 * leaves nothing to reset). Each call carries the bearer token, read from
 * the stack's handle at `file`. A stack with no fault server has nothing
 * set: the harness sets a proxy fault only through one, and blocks before
 * setting it on a stack without one. Only an exclusive item, or any item
 * of a sweep with a `fault`, can have set one: for any other, a clear that
 * fails is only said. Answers undefined once put back (or when there is
 * nothing to, or nothing could have been set), else why it could not be.
 */
export async function clearStackFault({
  file,
  exclusive = false,
  fault,
  say = () => {},
  fetchFn = fetch,
  timeoutMs = FAULT_CLEAR_TIMEOUT_MS
}) {
  let handle
  try {
    handle = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return `its handle could not be read: ${error.message}`
  }
  const faults = handle?.faults
  if (faults?.url == null || faults.token == null) return undefined
  const base = faults.url.endsWith('/') ? faults.url : `${faults.url}/`
  const put = async (route, body, { absentOk = false } = {}) => {
    try {
      const reply = await fetchFn(`${base}${route}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${faults.token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (reply.ok || (absentOk && reply.status === 404)) return undefined
      return `PUT ${base}${route} answered ${reply.status}`
    } catch (error) {
      return `PUT ${base}${route}: ${error.message}`
    }
  }
  const failed = await put('fault', { fault: null })
  // A shared item in a sweep with no --fault could set none: a clear that fails then is only said, and the stack is kept.
  if (failed != null && !exclusive && fault == null) {
    say(
      `could not clear the fault on ${handle.name ?? file} (${failed}); the run could set none, so the stack is kept`
    )
    return undefined
  }
  if (failed != null) return failed
  if (exclusive) {
    for (const route of STAND_INS) {
      const why = await put(route, {}, { absentOk: true })
      if (why != null) return why
    }
  }
  say(
    `cleared the fault on ${handle.name ?? file}${exclusive ? ', and reset its Jev and pages stand-ins' : ''}`
  )
  return undefined
}

/** A timer that keeps no process alive: a run's ceiling outlives the run that finished under it. */
const ceilingTimer = ms =>
  new Promise(resolve => {
    setTimeout(resolve, ms).unref?.()
  })

/** What the race between a run and its ceiling answers when the ceiling comes first. */
const PAST = Symbol('past the ceiling')

/** The app ids a sweep's runs take: the caller's, else this machine's defaults. */
export function appsOf(given = {}, config = {}) {
  const apps = { ...(config.apps ?? {}), ...given }
  for (const [kind, id] of Object.entries(apps)) {
    if (typeof id !== 'string' || id === '')
      throw new Blocked(`the app id for ${kind} is not a string`)
  }
  return apps
}

/** A short, file-safe name for an item's run directory. */
export const slugOf = item =>
  `${item.id}@${item.surface}`
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

/**
 * The runner's command line for an item, against the stack whose handle is
 * at `stackHandle`, the secrets on stdin (`--secrets -`), looking its
 * Mason builds up on `buildRef` (the sweep's ref).
 */
export function runnerArgs(
  item,
  {
    checkout,
    apps,
    stackHandle,
    runDir,
    runId,
    stage,
    fault,
    acceptGoldens = [],
    buildRef
  }
) {
  return [
    'run',
    join(checkout, item.file),
    '--scenario',
    item.scenario,
    '--surface',
    item.surface,
    '--stack-handle',
    stackHandle,
    '--run-dir',
    runDir,
    '--run-id',
    runId,
    ...(stage == null ? [] : ['--stage', stage]),
    ...(buildRef == null ? [] : ['--build-ref', buildRef]),
    ...(fault == null ? [] : ['--fault', fault]),
    ...(acceptGoldens.length === 0
      ? []
      : ['--accept-goldens', ...acceptGoldens]),
    ...Object.entries(apps).flatMap(([kind, id]) => ['--app', `${kind}=${id}`]),
    '--secrets',
    '-'
  ]
}

/**
 * One runner call in this process: the item on the stack whose handle is at
 * `stackHandle`, with the devices the scheduler set aside (`assigned`, role
 * to device id, or `simulator`), and the mesh browser it claimed for a
 * browser row (`preferBrowser`, tried first; `onBrowser(id)` hears the
 * browser the run's first lease took; `claimedElsewhere()` names the
 * browsers other rows claimed, which its fallback leaves alone), leaving alone those other runs hold
 * (`avoid`), never leasing one the sweep excludes (`excludeDevices`), and
 * within the sweep's per-class caps (`maxDevices`), with the sweep's
 * `fault` and `acceptGoldens` as `run --fault` and `--accept-goldens` take
 * them, and its Mason builds looked up on `buildRef` (the sweep's ref).
 * Answers the sweep's row for it.
 *
 * The run has its own HeldReleases, registered on the sweep's
 * (`deps.run.held`), so a stopped sweep still releases it. Past its ceiling
 * (runCeilingMs, with `deviceWaitMinutes` once per role; `ceilingSleep`
 * waits it out) the run is abandoned: its stack calls are refused and those
 * in flight cut (run.mjs abandonable), its registry is released (its leases,
 * created devices, browser daemon and profiles go, and it takes nothing
 * more, within RELEASE_TIMEOUT_MS, which `releaseSleep` waits out, past
 * which the sweep goes on), its stack's fault is cleared, and its row is a
 * harness error naming the ceiling, `stackTainted` when that clear failed
 * or the run was restoring a dump world on the stack (which may still
 * finish over the next item's data), with a hub outage that could explain
 * the ceiling as its `hubOutage` (HeldReleases outageAt), so the sweep may
 * run it again.
 */
export async function runItem(
  item,
  {
    checkout,
    apps,
    secrets,
    stackHandle,
    masonScratch,
    assigned,
    preferBrowser,
    onBrowser,
    claimedElsewhere,
    avoid,
    maxDevices,
    excludeDevices,
    runDir,
    runId,
    label,
    stage,
    fault,
    acceptGoldens = [],
    buildRef,
    config,
    deps = {},
    clock = () => Date.now(),
    ceilingSleep = ceilingTimer,
    releaseSleep = ceilingTimer,
    releaseTimeoutMs = RELEASE_TIMEOUT_MS,
    say = () => {},
    fetchFn,
    stackName
  }
) {
  const started = clock()
  const key = `${item.id}@${item.surface}`
  const sweepHeld = deps.run?.held
  // The run's own registry; the principal its leases are granted under is the sweep's too, for the sweep's release by label.
  const own = new HeldReleases({ parent: sweepHeld })
  // A run that begins after the sweep stopped blocks at once, as with the sweep's own registry.
  if (sweepHeld?.stopped === true) own.stopped = true
  const unhold = sweepHeld?.add(async () => await own.releaseAll())
  const wait = deviceWaitOf(item, config)
  const ceilingMs = runCeilingMs(item.minutes, wait.roles * wait.minutes)
  const running = (deps.runOne ?? runOne)(
    {
      file: join(checkout, item.file),
      checkout,
      scenario: item.scenario,
      surface: item.surface,
      stackHandle,
      apps,
      runDir,
      runId,
      // The sweep's Mason homes, which its runs share as they share its process (mason.mjs readyLocalDaemon).
      ...(masonScratch == null ? {} : { masonScratch }),
      ...(label == null || label === '' ? {} : { label }),
      ...(buildRef == null ? {} : { buildRef }),
      ...(stage == null ? {} : { stage }),
      ...(fault == null ? {} : { fault }),
      ...(acceptGoldens.length === 0 ? {} : { acceptGoldens }),
      ...(assigned == null ? {} : { assigned }),
      ...(preferBrowser == null ? {} : { preferBrowser }),
      ...(onBrowser == null ? {} : { onBrowser }),
      ...(claimedElsewhere == null ? {} : { claimedElsewhere }),
      ...(avoid == null || avoid.length === 0 ? {} : { avoid }),
      ...(maxDevices == null || Object.keys(maxDevices).length === 0
        ? {}
        : { maxDevices }),
      ...(excludeDevices == null || excludeDevices.length === 0
        ? {}
        : { excludeDevices })
    },
    { ...deps.run, held: own, secrets, config, print: deps.print ?? (() => {}) }
  )
  let ran
  try {
    ran = await Promise.race([
      running,
      ceilingSleep(ceilingMs).then(() => PAST)
    ])
  } finally {
    unhold?.()
  }
  if (ran === PAST) {
    // Abandoned: its stack calls are refused from now on, and whatever it answers later is no one's.
    own.abandon()
    Promise.resolve(running).catch(() => undefined)
    const released = own.releaseAll().then(
      () => true,
      error => {
        say(
          `ceiling ${key}: releasing what the run held failed: ${error.message}`
        )
        return true
      }
    )
    const letGo = await Promise.race([
      released,
      releaseSleep(releaseTimeoutMs).then(() => false)
    ])
    let reason = ceilingReason(item, wait)
    if (!letGo) {
      say(
        `ceiling ${key}: letting go of what the run held did not finish within ${releaseTimeoutMs / 1000} s; the sweep goes on`
      )
      reason += `; letting go of what it held did not finish within ${releaseTimeoutMs / 1000} s`
    }
    say(
      `ceiling ${key}: ran past ${ceilingMs / 60_000} min; the sweep ended it and released what it held`
    )
    const why = await clearStackFault({
      file: stackHandle,
      exclusive: item.exclusive === true,
      fault,
      say,
      ...(fetchFn == null ? {} : { fetchFn })
    })
    // A run whose hub outage could explain its ceiling may have reached it only for that: the sweep judges whether it runs again (scheduler.mjs outageRetry).
    const hubOutage = own.outageAt(ceilingMs)
    if (hubOutage != null)
      reason += `; it rode out the hub being away (${hubOutage.code}) during ${hubOutage.call}`
    let stackTainted = false
    if (why != null) {
      stackTainted = true
      say(`ceiling ${key}: the stack's fault could not be cleared: ${why}`)
      reason += taintedReason(stackName ?? 'its stack')
    } else if (own.phase === 'restore') {
      // Its pg_restore over the stack's ssh may still finish over the next item's data.
      stackTainted = true
      say(
        `ceiling ${key}: abandoned while restoring a dump world on the stack, which it may still write over`
      )
      reason += restoringReason(stackName ?? 'its stack')
    }
    return {
      key,
      id: item.id,
      surface: item.surface,
      status: 'harness-error',
      reason,
      ceiling: true,
      ...(hubOutage == null ? {} : { hubOutage }),
      ...(stackTainted ? { stackTainted } : {}),
      placement: deps.placement ?? placementHere(),
      code: EXIT_CODES['harness-error'],
      seconds: (clock() - started) / 1000,
      runDir
    }
  }
  const { code, result } = ran
  return {
    key,
    id: item.id,
    surface: item.surface,
    status: result?.status ?? 'harness-error',
    ...(result?.reason == null ? {} : { reason: result.reason }),
    // A hub outage that stopped a step mid-way: the sweep judges whether the item runs again (scheduler.mjs).
    ...(result?.runner?.hubOutage == null
      ? {}
      : { hubOutage: result.runner.hubOutage }),
    // The Mason shortfalls the run met: the sweep totals them (sweep.mjs).
    ...(Array.isArray(result?.runner?.shortfalls) &&
    result.runner.shortfalls.length > 0
      ? { shortfalls: result.runner.shortfalls }
      : {}),
    // A harness-error at a setup step, and the device it was on: the sweep quarantines a device that keeps failing there (scheduler.mjs).
    ...(result?.runner?.setupFailed == null
      ? {}
      : { setupFailed: result.runner.setupFailed }),
    // Where it ran when the result does not say: this machine, whatever the item's placement was.
    placement: result?.runner?.placement ?? deps.placement ?? placementHere(),
    code,
    seconds: (clock() - started) / 1000,
    runDir
  }
}
