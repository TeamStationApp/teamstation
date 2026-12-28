// Devices across Mason's nodes: listed through the Mason target the runner
// is connected to (mason.mjs, `<origin>/api/v2/test-devices`), matched
// against each role by TeamStation's capabilities (capabilities.mjs),
// physical first. Every id is qualified, `<id>@<node>`. Among equals, the
// device on the node with fewer active leases wins. A held device (leased,
// attached or busy) is skipped. A device another holder leases between the
// listing and this lease (DEVICE_IN_USE) is passed over for the next match.
// A lease is renewed at two thirds of its window until it is released; one
// the run's caller holds (callerLeases.mjs) is neither renewed nor released. The
// calls and their error codes are maestro-d's, as the Mason client keeps
// them. A browser whose memory a scenario reads is leased for port
// forwarding and carries a DevTools forward (devtoolsForwards).
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BENCH_WEBCAM, matches } from './capabilities.mjs'
import { rideOutHubOutage } from './hubOutage.mjs'
import { devicesUrl, installedMason, masonCliEnv } from './mason.mjs'
import { execFile } from './mason/remote.mjs'
import { Blocked } from './secrets.mjs'

/** A device a person holds in their hand: a phone, a tablet or a TV, not a simulator or emulator. */
export const isPhysical = device =>
  device.kind === 'device' || device.kind === 'tv'

/** The node a device is on: the part of its id after `@`, else the node Mason lists it on (`hub`). */
export const nodeOf = device =>
  String(device.id).includes('@')
    ? String(device.id).split('@').at(-1)
    : (device.hub ?? 'local')

/**
 * The device ids `excludeDevices` names, as one set: the settings' list
 * (config.mjs) with the command line's `--exclude-devices` added. Each is
 * qualified, `<id>@<node>`, as Mason lists it.
 */
export function excludedSet(...lists) {
  return new Set(lists.flatMap(list => list ?? []).map(String))
}

/** Whether `excluded` (excludedSet) names the device: by its listed id, or by its node's own id qualified with the node. */
export const isExcluded = (device, excluded) =>
  excluded != null &&
  excluded.size > 0 &&
  (excluded.has(String(device.id)) ||
    (device.localId != null &&
      excluded.has(`${device.localId}@${nodeOf(device)}`)))

/**
 * The devices of the mesh that meet the role's needs, held or free, but
 * every one of them excluded: their ids, or undefined when the mesh has a
 * match that is not excluded, or no match at all.
 */
export function allMatchesExcluded(
  devices,
  needs,
  excluded,
  { allowCloud = false } = {}
) {
  if (excluded == null || excluded.size === 0) return undefined
  const matching = devices.filter(
    device =>
      isPhysical(device) &&
      (allowCloud || device.location !== 'cloud') &&
      matches(device, needs)
  )
  if (
    matching.length === 0 ||
    matching.some(device => !isExcluded(device, excluded))
  )
    return undefined
  return [...new Set(matching.map(device => String(device.id)))].sort()
}

/** Whether a lease could take the device now. */
export const isFree = device =>
  device.ready !== false &&
  device.lease == null &&
  device.attached !== true &&
  device.busy !== true &&
  device.available !== false

/** How many devices each node has leased right now. */
export function leasesByHub(devices) {
  const counts = new Map()
  for (const device of devices) {
    const hub = nodeOf(device)
    counts.set(hub, (counts.get(hub) ?? 0) + (device.lease == null ? 0 : 1))
  }
  return counts
}

/** A device's webcam crop, from Mason's listing (`webcamCrop`, or under `capabilities`); none when it lists none. */
export function webcamCropOf(device) {
  const crop = device?.webcamCrop ?? device?.capabilities?.webcamCrop
  return crop != null && typeof crop === 'object' && !Array.isArray(crop)
    ? crop
    : undefined
}

/** Why `device` cannot serve a `bench-webcam` role, or undefined: Mason lists no webcam crop for it. */
export const webcamGap = ({ role, needs }, device) =>
  (needs ?? []).includes(BENCH_WEBCAM) && webcamCropOf(device) == null
    ? `mason-gap:webcam-crops: Mason lists no webcam crop for ${device.id}, which the ${role} role's bench-webcam needs`
    : undefined

/**
 * The free physical devices that meet the role's needs, best first: on the
 * node with the fewest active leases, then by id. Cloud devices only when
 * the machine allows them. `taken` are ids another role of this run holds;
 * `excluded` (excludedSet) are never candidates. For a `bench-webcam` role,
 * the devices Mason lists a webcam crop for are the only candidates while
 * any is free; with none free, every match is, and the run that leases one
 * is Blocked `mason-gap:webcam-crops` (run.mjs).
 */
export function candidates(
  devices,
  needs,
  { allowCloud = false, taken = new Set(), excluded } = {}
) {
  const counts = leasesByHub(devices)
  const free = devices
    .filter(
      device =>
        isPhysical(device) &&
        isFree(device) &&
        !taken.has(device.id) &&
        !isExcluded(device, excluded)
    )
    .filter(device => allowCloud || device.location !== 'cloud')
    .filter(device => matches(device, needs))
    .sort(
      (a, b) =>
        (counts.get(nodeOf(a)) ?? 0) - (counts.get(nodeOf(b)) ?? 0) ||
        String(a.id).localeCompare(String(b.id))
    )
  if (!(needs ?? []).includes(BENCH_WEBCAM)) return free
  const cropped = free.filter(device => webcamCropOf(device) != null)
  return cropped.length > 0 ? cropped : free
}

/** The nodes, by name: the one asked and its linked peers, else those the listing names. */
export async function hubsOf(maestro, devices = []) {
  try {
    const status = await maestro.hubStatus()
    const peers = (status.peers ?? [])
      .filter(peer => peer.state === 'linked' && peer.name != null)
      .map(peer => peer.name)
    return [status.name, ...peers]
  } catch {
    return [...new Set(devices.map(nodeOf))]
  }
}

/**
 * Takes a lease on the device (no attach yet) and keeps it renewed. With
 * `forwards` (devtoolsForwards) the lease is one that may forward ports.
 */
export async function leaseDevice(
  maestro,
  device,
  { ttlSec, holder, timers = globalThis, forwards } = {}
) {
  const handle =
    forwards == null
      ? await maestro.lease({
          device: device.id,
          ttlSec,
          holder,
          attach: false
        })
      : await forwards.lease(maestro, device, { ttlSec, holder })
  const renewal = renewEvery(handle, ttlSec, timers)
  return {
    handle,
    device,
    release: async () => {
      renewal.stop()
      await handle.release()
    }
  }
}

/** Whether a lease failed because another holder took the device first: DEVICE_IN_USE, as the Mason client's MasonError carries it in `code`. */
export const leasedElsewhere = error => error?.code === 'DEVICE_IN_USE'

/**
 * Leases the first of `devices` (best first, from one listing) the hub
 * still gives. One another holder leased since that listing is passed over,
 * naming it, for the next; any other failure is thrown. One `excluded`
 * names is never leased. Answers undefined when another holder took every
 * one.
 */
export async function leaseFirstFree(
  maestro,
  devices,
  {
    ttlSec,
    holder,
    timers,
    say = () => {},
    role = 'device',
    excluded,
    forwards
  } = {}
) {
  for (const device of devices) {
    if (isExcluded(device, excluded)) continue
    try {
      return await leaseDevice(maestro, device, {
        ttlSec,
        holder,
        timers,
        forwards
      })
    } catch (error) {
      if (!leasedElsewhere(error)) throw error
      say(
        `${role}: ${device.id} was leased by another holder after the listing (DEVICE_IN_USE); trying the next free match`
      )
    }
  }
  return undefined
}

/** The Blocked reason's prefix for a browser whose memory cannot be read (e2e/core/masonGap.ts CHROME_MEMORY_GAP). */
export const MEMORY_GAP = 'mason-gap:browser-memory'

/** How long one `mason forward` call may take: an add waits for the node to attach the forward. */
const FORWARD_TIMEOUT_MS = 60_000

/** The error a Mason REST answer carries, with its code, as the Mason client throws one. */
async function answerError(answer, what) {
  const body = await answer.json().catch(() => undefined)
  const { code, message } = body?.error ?? {}
  return Object.assign(
    new Error(`${what}: ${message ?? `HTTP ${answer.status}`}`),
    { code: code ?? `HTTP_${answer.status}` }
  )
}

/**
 * The DevTools forwards of a run's leased browsers, on the Mason `target`
 * the run is connected to: a loopback address on this machine whose
 * `/json/list` lists the leased browser's pages (e2e/core/devtoolsForward.ts
 * reads it).
 * - `gap()` answers why this machine's `mason` cannot forward toward a
 *   device, or undefined. It leases nothing.
 * - `lease(maestro, device, …)` answers the device's handle on a lease
 *   granted with `require: ["portForward"]`, without which Mason refuses a
 *   forward. The Mason client's `lease` sends no `require`, so the grant is
 *   asked over REST, and the client then takes it by its id (`claim`).
 * - `open(device, lease)` makes the forward and answers `{ address, close }`.
 *
 * A Mason that refuses the lease's requirement or the forward is Blocked
 * MEMORY_GAP with Mason's own words. `mason` runs with the run's Mason
 * `homes`, but a HOME of its own in the system's temporary directory: its
 * broker listens on a Unix socket under HOME, whose path may be 103 bytes
 * long, which a run directory's can pass. The broker drops a forward whose
 * owner, this process, has exited.
 */
export function devtoolsForwards({
  target,
  homes,
  exec = execFile,
  installed = installedMason,
  fetchFn = fetch,
  scratch = tmpdir(),
  ownerPid = process.pid,
  say = () => {},
  sleep,
  clock
}) {
  const leasesUrl = `${devicesUrl(target.origin)}/leases`
  const headers = {
    authorization: `Bearer ${target.key}`,
    'content-type': 'application/json'
  }
  const mason = async (args, home) =>
    await exec((await installed()).bin, ['forward', ...args], {
      timeoutMs: FORWARD_TIMEOUT_MS,
      env: {
        ...masonCliEnv(homes),
        ...(home == null ? {} : { HOME: home }),
        // The run's target alone: an empty name or pin is none.
        MASON_TARGET: '',
        MASON_PIN: '',
        MASON_URL: target.origin,
        MASON_API_KEY: target.key
      }
    })
  const said = ({ code, stdout, stderr }) =>
    `${stderr}${stdout}`.trim().slice(0, 500) || `exit ${code}`

  return {
    gap: async () => {
      const help = await mason(['--help'])
      return help.code === 0 && help.stdout.includes('--to-device')
        ? undefined
        : `${MEMORY_GAP}: the mason installed on this machine cannot forward toward a device (mason forward add has no --to-device), so a leased browser's memory cannot be read`
    },
    lease: async (maestro, device, { ttlSec, holder }) => {
      // One id for every try: Mason answers a repeated one with the lease it already granted.
      const requestId = randomUUID()
      const grant = async () => {
        const answer = await fetchFn(leasesUrl, {
          method: 'POST',
          headers: { ...headers, 'x-maestro-request-id': requestId },
          body: JSON.stringify({
            device: device.id,
            ttlSec,
            holder,
            require: ['portForward']
          }),
          signal: AbortSignal.timeout(60_000)
        }).catch(error => {
          throw Object.assign(
            new Error(`Mason did not answer the lease: ${error.message}`),
            { code: 'DAEMON_UNAVAILABLE' }
          )
        })
        if (!answer.ok)
          throw await answerError(answer, `leasing ${device.id} to forward`)
        return (await answer.json()).lease.id
      }
      let id
      try {
        id = await rideOutHubOutage(grant, {
          what: `the lease of ${device.id}`,
          say,
          sleep,
          clock
        })
      } catch (error) {
        if (error.code === 'CAPABILITY_UNAVAILABLE' || error.code === 'USAGE')
          throw new Blocked(`${MEMORY_GAP}: ${error.message} (${error.code})`)
        throw error
      }
      try {
        return await maestro.claim(id, { attach: false })
      } catch (error) {
        // No handle will release it.
        await fetchFn(`${leasesUrl}/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(30_000)
        }).catch(() => undefined)
        throw error
      }
    },
    open: async (device, lease) => {
      const home = mkdtempSync(join(scratch, 'mf-'))
      const forget = () => rmSync(home, { recursive: true, force: true })
      const remove = async id => {
        const removed = await mason(['rm', id, '--json'], home)
        if (removed.code !== 0)
          throw new Error(
            `the DevTools forward of ${device} was not removed: ${said(removed)}`
          )
        forget()
      }
      const added = await mason(
        [
          'add',
          '--device',
          device,
          '--lease',
          lease,
          '--to-device',
          'devtools',
          '--owner-pid',
          String(ownerPid),
          '--label',
          'devtools',
          '--json'
        ],
        home
      )
      let forward
      try {
        forward = added.code === 0 ? JSON.parse(added.stdout) : undefined
      } catch {
        // Read below as no forward.
      }
      if (
        forward?.direction !== 'toDevice' ||
        !/^127\.0\.0\.1:\d+$/.test(forward.localAddress ?? '')
      ) {
        if (forward?.forward != null)
          await remove(forward.forward).catch(error => say(error.message))
        else forget()
        throw new Blocked(
          `${MEMORY_GAP}: Mason made no DevTools forward to ${device}: ${said(added)}`
        )
      }
      return {
        address: forward.localAddress,
        close: async () => await remove(forward.forward)
      }
    }
  }
}

/** Renews the handle's lease at two thirds of its window, until stopped. */
export function renewEvery(handle, ttlSec, timers = globalThis) {
  const timer = timers.setInterval(
    () => {
      handle.renew({ ttlSec }).catch(() => undefined)
    },
    Math.max(1, Math.floor((ttlSec * 1000 * 2) / 3))
  )
  timer?.unref?.()
  return { stop: () => timers.clearInterval(timer) }
}

/**
 * Releases, on the Mason target, the leases a run left behind: every lease
 * whose `label` starts with `prefix` (the runner's holder text, which Mason
 * keeps as the lease's label, at most 64 characters) and, when `principal`
 * is known (the `holder` of a lease the run was granted, the key's
 * principal), whose `holder` is it. It is the fallback for a lease granted
 * while its call was still in flight, whose id the run never recorded: the
 * leases a run did record are released by id first. Needs no JS client:
 * `GET <devices>/leases`, then `DELETE <devices>/leases/<id>` with the
 * bearer key. 404 and 410 count as released; any other answer (another
 * principal's lease answers 403) is reported, not counted. The lease ids
 * in `keep` (the caller's own, `run --lease`) are never deleted, whatever
 * their label. Answers
 * `{ released, refused }`, each `{ device, label }` (`status` on a refusal).
 */
export async function releaseLeasesByHolder({
  target,
  prefix,
  principal,
  keep = new Set(),
  fetchFn = fetch
}) {
  const base = devicesUrl(target.origin)
  const headers = { authorization: `Bearer ${target.key}` }
  const listed = await fetchFn(`${base}/leases`, {
    headers,
    signal: AbortSignal.timeout(10_000)
  })
  if (!listed.ok)
    throw new Error(
      `Mason answered GET /api/v2/test-devices/leases with ${listed.status}`
    )
  const { leases = [] } = await listed.json()
  const released = []
  const refused = []
  for (const lease of leases) {
    if (typeof lease?.label !== 'string' || !lease.label.startsWith(prefix))
      continue
    if (principal != null && lease.holder !== principal) continue
    if (keep.has(lease.id)) continue
    const gone = await fetchFn(
      `${base}/leases/${encodeURIComponent(lease.id)}`,
      { method: 'DELETE', headers, signal: AbortSignal.timeout(30_000) }
    )
    // A lease that ended meanwhile is gone too.
    if (gone.ok || gone.status === 410 || gone.status === 404)
      released.push({ device: lease.device, label: lease.label })
    else
      refused.push({
        device: lease.device,
        label: lease.label,
        status: gone.status
      })
  }
  return { released, refused }
}
