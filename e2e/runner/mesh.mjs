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
// them.
import { BENCH_WEBCAM, matches } from './capabilities.mjs'
import { devicesUrl } from './mason.mjs'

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

/** Takes a lease on the device (no attach yet) and keeps it renewed. */
export async function leaseDevice(
  maestro,
  device,
  { ttlSec, holder, timers = globalThis } = {}
) {
  const handle = await maestro.lease({
    device: device.id,
    ttlSec,
    holder,
    attach: false
  })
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
  { ttlSec, holder, timers, say = () => {}, role = 'device', excluded } = {}
) {
  for (const device of devices) {
    if (isExcluded(device, excluded)) continue
    try {
      return await leaseDevice(maestro, device, { ttlSec, holder, timers })
    } catch (error) {
      if (!leasedElsewhere(error)) throw error
      say(
        `${role}: ${device.id} was leased by another holder after the listing (DEVICE_IN_USE); trying the next free match`
      )
    }
  }
  return undefined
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
