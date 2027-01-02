// The sweep's scheduler. It starts, longest first, the next item whose
// every need can be met now: a slot on one of the sweep's stacks (all of a
// stack for an exclusive scenario), for each device role a free physical hub
// device (or, where the spec allows one, a simulator slot), and for a
// browser row a free browser slot (the browser rows that run at once, each
// leasing its browser from the Mason mesh). An item that must wait never holds
// back one behind it that can start. Whether a role could ever be met is
// judged against every device the sweep has seen on the mesh, held or not,
// so a device that drops out of one listing (an iPhone re-enumerating) only
// makes its items wait. An item whose roles that may not use a simulator no
// set of those devices could meet at once (no device of the need, or fewer
// than its roles of that need, such as two iPhones on a mesh of one) is
// blocked at once, without a runner call; one that waits on a device someone
// else holds runs, once nothing else is running, through the runner, which
// waits `deviceWaitMinutes` and then blocks naming the need. `maxDevices`
// caps how many physical devices of a class (`ios-phone`) the sweep holds at
// once: a role whose class is at its cap takes a simulator where the spec
// allows one, else waits, and an item needing more of a class than its cap
// is blocked at once, naming the cap (`device cap ios-phone=0`). With
// `simulatorSlots` 0 no role may take a simulator, whatever its spec says,
// so such a role is judged as one that may not. A device `excludeDevices`
// names (config.mjs, with --exclude-devices) is never set aside and never
// counts toward what the mesh has: a role whose every match is excluded is
// blocked at once, naming the excluded devices. A role short only because
// the mesh's devices of its class lack a feature no wait brings (one Mason
// lists: network-shaping, memory-profiling; or one set by hand: appearance,
// and tv-picture on a TV with a capture card) is
// blocked at once naming the gap, `mason-gap:<feature>` (capabilities.mjs masonGap), with no runner call.
//
// An item whose run a hub outage stopped mid-step (its row's `hubOutage`)
// runs again from its start, once, when `outageRetry` says that is safe;
// it waits in the queue like any other, so it starts again only once the
// hub lists its devices again (the sweep's listing rides the outage out).
// Otherwise its harness-error, naming the hub, is its row, and the sweep
// goes on.
//
// A device whose runs end QUARANTINE_AFTER times in a row in a harness-error
// at device setup (the run's `setupFailed` naming it: lease, attach,
// installApp, clearState, the server link, launch) is quarantined for the
// rest of the sweep: it gets no more items, as though excluded, and an item
// whose every match is quarantined is blocked naming the devices and their
// last error. A run that gets the device through setup (a pass, or the
// scenario's own failure) resets its count. The quarantine lives only as
// long as the sweep; excludeDevices is the durable form.
//
// A run past its ceiling (harness.mjs runCeilingMs) is ended as a harness
// error. When the fault it may have left on its stack could not be cleared
// (its row's `stackTainted`), the pass retires that stack before freeing
// the run's slot: it takes no more items. Once every stack of the sweep is
// retired, the items still pending end as harness errors naming that, and
// the pass ends once its running runs do.
import {
  capabilitiesOf,
  describeNeed,
  masonGap,
  matches,
  needOf
} from '../capabilities.mjs'
import { CLOUD_CLASSES, CLOUD_LACKS_FEATURES } from '../cloud.mjs'
import { candidates, isExcluded, isPhysical, nodeOf } from '../mesh.mjs'
import {
  browserCandidates,
  browserGap,
  featuresFor,
  isBrowser
} from '../meshBrowsers.mjs'
import { keyedServices } from '../stacks/pool.mjs'
import { browserNeedOf, keyOf, leasesBrowser, longestFirst } from './items.mjs'

/** What `assigned` holds for a role the scheduler gave a simulator. */
export const SIMULATOR = 'simulator'

/** A role the sweep sends to a cloud phone (allowCloud "only"): the run leases one itself. */
export const CLOUD = 'cloud'

/** Whether a cloud phone can take the role: a class Device Farm offers, and no declared feature it lacks. */
export function cloudable(role) {
  const need = needOf(role.needs)
  return (
    CLOUD_CLASSES.includes(need.class) &&
    !need.features.some(feature => CLOUD_LACKS_FEATURES.includes(feature))
  )
}

/** Why the items still waiting for a stack end, once every stack of the sweep is retired. */
export const ALL_RETIRED =
  'every stack of the sweep was retired after a run past its ceiling'

/**
 * The sweep's stacks, each shared by up to `perStack` scenarios at once, or
 * held whole by an exclusive one. A stack `retire`d (a run past its ceiling
 * left a fault on it that could not be cleared) takes no more items.
 */
export class StackSlots {
  /** `homes` (keyOf → stack name): the stack an item's per-stack variant run was started for (sweep.mjs sweepVariants). */
  constructor(stacks, perStack = 3, { homes = new Map() } = {}) {
    this.stacks = stacks.map(stack => ({
      ...stack,
      users: 0,
      exclusive: false,
      retired: false
    }))
    this.perStack = Math.max(1, perStack)
    this.homes = homes
    this.waiting = []
    this.retireListeners = new Set()
  }

  /** Calls `listener` each time a stack is retired (the Mac pass's loop, to notice at once); answers its removal. */
  onRetire(listener) {
    this.retireListeners.add(listener)
    return () => this.retireListeners.delete(listener)
  }

  /** Retires the stack (the slot's `stack`, or one of the same name): no item takes it again. Wakes the waiters and the retire listeners. */
  retire(stack) {
    const found = this.stacks.find(
      one => one === stack || one.name === stack?.name
    )
    if (found == null || found.retired) return
    found.retired = true
    for (const wake of this.waiting.splice(0)) wake()
    for (const listener of [...this.retireListeners]) listener()
  }

  /** Whether no stack is left to take an item. */
  get allRetired() {
    return this.stacks.every(stack => stack.retired)
  }

  /**
   * A slot for the item now, or undefined. Stacks that supply its services
   * come first, then the least used. A service a stack is brought up with
   * (real-dictation, google-maps) is required, not preferred: while a stack
   * of the sweep has every one the item declares, only such a stack serves
   * it, and the item waits for one; with none, any stack does, and the
   * runner blocks naming it. A stack brought up with a service the item does
   * not declare is its last choice, so an item declaring one service takes
   * the stack brought up with that one alone before one brought up with
   * both. Only keyed services (pool.mjs keyedServices: a secret's, or
   * stream-publisher's and rtmp-bench's own stack) choose: a sweep brings
   * every one of its stacks up with the other services, which need no secret
   * (stack-builds, log-collector, viewport-probe), so those choose nothing.
   * An item with a home (its per-stack app built for that stack alone) takes
   * only its home while it is live, and waits for it; once it is retired, any
   * eligible one.
   */
  tryTake(item) {
    const wanted = item.services ?? []
    const has = stack =>
      keyedServices(wanted).every(service =>
        (stack.services ?? []).includes(service)
      )
    const live = this.stacks.filter(stack => !stack.retired)
    const home = live.find(stack => stack.name === this.homes.get(keyOf(item)))
    const eligible =
      home != null ? [home] : live.some(has) ? live.filter(has) : live
    const fits = eligible.filter(
      stack =>
        !stack.exclusive &&
        (item.exclusive ? stack.users === 0 : stack.users < this.perStack)
    )
    const supplies = stack =>
      wanted.every(service => (stack.services ?? []).includes(service))
    const spare = stack =>
      keyedServices(stack.services).every(service => wanted.includes(service))
    const stack = fits.sort(
      (a, b) =>
        Number(supplies(b)) - Number(supplies(a)) ||
        Number(spare(b)) - Number(spare(a)) ||
        a.users - b.users
    )[0]
    if (stack == null) return undefined
    stack.users++
    if (item.exclusive) stack.exclusive = true
    let given = false
    return {
      stack,
      release: () => {
        if (given) return
        given = true
        stack.users--
        if (item.exclusive) stack.exclusive = false
        for (const wake of this.waiting.splice(0)) wake()
      }
    }
  }

  /** A slot for the item, waiting until one is free; throws ALL_RETIRED once no stack is left. */
  async take(item) {
    for (;;) {
      if (this.allRetired) throw new Error(ALL_RETIRED)
      const slot = this.tryTake(item)
      if (slot != null) return slot
      await new Promise(resolve => this.waiting.push(resolve))
    }
  }
}

/**
 * Why the roles that may not use a simulator could never be met at once by
 * the mesh's physical devices (`mesh`, each its own), or undefined when they
 * could. Devices `excluded` names do not count, and a role short of devices
 * because of them names them.
 */
export function neverMet(
  roles,
  mesh,
  hubs,
  maxDevices = {},
  simulatorSlots,
  excluded
) {
  const all = mesh
  mesh = all.filter(device => !isExcluded(device, excluded))
  const noSlots = simulatorSlots != null && simulatorSlots <= 0
  const physical = roles.filter(role => role.simulator !== 'allowed' || noSlots)
  // What a role that would have taken a simulator lacks.
  const also = role =>
    role.simulator === 'allowed'
      ? ', and no simulator slots (simulatorSlots 0)'
      : ''
  for (const role of physical) {
    const { class: deviceClass } = needOf(role.needs)
    const cap = maxDevices[deviceClass]
    const wanted = physical.filter(
      other => needOf(other.needs).class === deviceClass
    ).length
    if (cap != null && wanted > cap)
      return `device cap ${deviceClass}=${cap}: needs ${wanted} physical ${deviceClass} at once${also(role)}`
  }
  // A Mason feature the mesh lacks is its own reason, before the count; excluded devices count toward it.
  const gap = masonGap(physical, all, hubs, also)
  if (gap != null) return gap
  const fits = role => mesh.filter(device => matches(device, role.needs))
  const assign = (index, used) =>
    index === physical.length ||
    fits(physical[index]).some(
      device =>
        !used.has(device.id) && assign(index + 1, new Set([...used, device.id]))
    )
  if (assign(0, new Set())) return undefined
  for (const role of physical) {
    const need = describeNeed(role.needs)
    const count = fits(role).length
    const wanted = physical.filter(
      other => describeNeed(other.needs) === need
    ).length
    const out = all
      .filter(
        device => isExcluded(device, excluded) && matches(device, role.needs)
      )
      .map(device => device.id)
    if (count === 0 && out.length > 0)
      return `no physical ${need} that is not excluded: the mesh's matching ${need} devices are excluded: ${out.join(', ')} (excludeDevices; asked: ${hubs})${also(role)}`
    if (count === 0)
      return `no physical ${need} on the mesh (asked: ${hubs})${also(role)}`
    if (count < wanted)
      return `needs ${wanted} physical ${need} at once; the mesh has ${count} (asked: ${hubs})${out.length === 0 ? '' : `, besides the excluded ${out.join(', ')} (excludeDevices)`}${also(role)}`
  }
  return `no set of physical devices on the mesh meets every role at once (asked: ${hubs})`
}

/** How many runs in a row a device fails at device setup before the sweep stops giving it items. */
export const QUARANTINE_AFTER = 2

/** A reason's first line. */
const firstLine = text => String(text ?? '').split('\n')[0]

/**
 * The sweep's device quarantine: each device's run of setup failures in a
 * row, and the devices it has quarantined, each with its last error.
 */
export class DeviceQuarantine {
  constructor({ after = QUARANTINE_AFTER, say = () => {} } = {}) {
    this.after = after
    this.say = say
    this.strikes = new Map()
    this.quarantined = new Map()
  }

  /**
   * Counts a run's row against the devices it was given (`assigned`, the
   * scheduler's): a setup failure naming a device counts against it; a
   * run that got through setup without a hub outage resets every device it
   * was given. A blocked run, or a setup failure naming no device (the
   * stack, the build, the hub), counts for none.
   */
  record(row, assigned = {}) {
    // A run ended at its ceiling says nothing of its devices' setup.
    if (row == null || row.ceiling === true) return
    const failed = row.setupFailed
    if (failed != null) {
      if (failed.device == null || row.status !== 'harness-error') return
      const id = String(failed.device)
      const strikes = (this.strikes.get(id) ?? 0) + 1
      this.strikes.set(id, strikes)
      if (strikes >= this.after && !this.quarantined.has(id)) {
        const entry = {
          device: id,
          phase: failed.phase,
          reason: firstLine(row.reason),
          strikes,
          key: row.key
        }
        this.quarantined.set(id, entry)
        this.say(
          `quarantine ${id}: ${strikes} runs in a row failed at device setup (${failed.phase}); it gets no more items this sweep: ${entry.reason}`
        )
      }
      return
    }
    if (row.status === 'blocked' || row.hubOutage?.during === 'setup') return
    for (const id of Object.values(assigned))
      if (id !== SIMULATOR) this.strikes.delete(String(id))
  }

  has(id) {
    return this.quarantined.has(String(id))
  }

  /** The quarantined devices' ids. */
  ids() {
    return [...this.quarantined.keys()]
  }

  /** The quarantined devices, for the sweep's summary. */
  entries() {
    return [...this.quarantined.values()]
  }
}

/**
 * What the item's device roles need of the mesh right now: the device set
 * aside for each role (`assigned`), how many simulators it would make, or
 * why it waits, or why it never could run. `seen` are the devices the sweep
 * has seen on earlier listings, which still count toward what the mesh has.
 * `excluded` (excludeDevices) are never set aside and never count.
 */
export function devicesFor(
  item,
  devices,
  {
    reserved = new Set(),
    allowCloud = false,
    cloudOnly = false,
    cloudSlots = Infinity,
    cloudFree = Infinity,
    simulatorsFree = 0,
    simulatorSlots,
    seen = [],
    maxDevices = {},
    held = {},
    excluded,
    quarantine
  } = {}
) {
  // With allowCloud "only", every role a cloud phone can take goes to one; the rest are met here as before.
  const toCloud = cloudOnly ? item.roles.filter(cloudable) : []
  const roles = item.roles.filter(role => !toCloud.includes(role))
  if (toCloud.length > cloudSlots)
    return {
      never: `needs ${toCloud.length} cloud phones at once (cloudSlots ${cloudSlots})`
    }
  const mesh = [
    ...new Map(
      [...seen, ...devices]
        .filter(
          device =>
            isPhysical(device) && (allowCloud || device.location !== 'cloud')
        )
        .map(device => [device.id, device])
    ).values()
  ]
  const hubs = [...new Set([...seen, ...devices].map(nodeOf))].join(', ')
  const never = neverMet(
    roles,
    mesh,
    hubs,
    maxDevices,
    simulatorSlots,
    excluded
  )
  const noSlots = simulatorSlots != null && simulatorSlots <= 0
  if (never != null) return { never }
  // The devices quarantined this sweep are, for the rest of it, as though excluded.
  const out = quarantine?.ids() ?? []
  if (out.length > 0) {
    const shut = new Set([...(excluded ?? []), ...out])
    if (neverMet(roles, mesh, hubs, maxDevices, simulatorSlots, shut) != null) {
      const physical = roles.filter(
        role => role.simulator !== 'allowed' || noSlots
      )
      const named = mesh.filter(
        device =>
          quarantine.has(device.id) &&
          physical.some(role => matches(device, role.needs))
      )
      return {
        never: `the only matching devices were quarantined this sweep: ${named.map(device => `${device.id} (${quarantine.quarantined.get(String(device.id)).reason})`).join(', ')}`
      }
    }
    excluded = shut
  }
  const assigned = {}
  const taken = new Set(reserved)
  // Physical devices of each class the sweep holds, with this item's so far.
  const holding = { ...held }
  let simulators = 0
  if (toCloud.length > cloudFree)
    return { wait: 'no cloud phone slot is free (cloudSlots)', cloud: true }
  for (const role of toCloud) assigned[role.role] = CLOUD
  for (const role of roles) {
    const { class: deviceClass } = needOf(role.needs)
    const cap = maxDevices[deviceClass]
    const atCap = cap != null && (holding[deviceClass] ?? 0) >= cap
    const found = atCap
      ? undefined
      : candidates(devices, role.needs, { allowCloud, taken, excluded })[0]
    if (found != null) {
      assigned[role.role] = found.id
      taken.add(found.id)
      holding[deviceClass] = (holding[deviceClass] ?? 0) + 1
      continue
    }
    if (role.simulator === 'allowed' && !noSlots) {
      // The runner goes straight to a simulator: no physical one is free for this role.
      assigned[role.role] = SIMULATOR
      simulators++
      continue
    }
    if (atCap)
      return {
        wait: `${role.role}: the sweep holds its ${cap} ${deviceClass} (maxDevices)${noSlots && role.simulator === 'allowed' ? ', and no simulator slots' : ''}`
      }
    return {
      wait: `${role.role}: every physical ${describeNeed(role.needs)} is held`
    }
  }
  if (simulators > simulatorsFree) return { wait: 'no simulator slot is free' }
  return {
    assigned,
    simulators,
    ...(toCloud.length === 0 ? {} : { clouds: toCloud.length })
  }
}

/** How many times an item a hub outage stopped mid-step runs again. */
export const HUB_OUTAGE_RETRIES = 1

/**
 * Why the item may run again from its start after a hub outage stopped its
 * run mid-step (`row.hubOutage`), or undefined when it may not. A run again
 * is a fresh run: new leases, the app's state cleared and relaunched, the
 * dump worlds restored, the fixtures seeded anew. An outage before the
 * scenario began (during the runner's own setup) left nothing of the
 * scenario behind. One during the scenario left what its steps did so far
 * on the stack: a shared scenario already runs beside others' data, but an
 * exclusive one holds the stack whole because it changes the stack as a
 * whole, which a half run may have left changed, so it is not run again.
 */
export function outageRetry(item, row, tries = 0) {
  const outage = row?.hubOutage
  if (outage == null || tries >= HUB_OUTAGE_RETRIES) return undefined
  if (outage.during === 'scenario' && item.exclusive) return undefined
  return `the hub was away (${outage.code}) during ${outage.call}, ${outage.during === 'scenario' ? 'mid-scenario' : 'before the scenario began'}`
}

/**
 * Runs the Mac pass: every item, longest first, each as soon as it can
 * start. `start(item, { stack, assigned, browser, onBrowser })` makes the
 * runner call and answers the item's row (`browser` is the mesh browser the
 * pass claimed for a browser row, which the run tries first; its
 * `onBrowser(id)` moves the claim onto the browser the run leased, and
 * `claimedElsewhere()` names the browsers other rows have claimed, which
 * its fallback leaves alone);
 * `listDevices()` is the mesh's listing. Answers every item's row.
 */
export async function runMacPass(
  items,
  {
    start,
    listDevices,
    stacks,
    browserSlots = 2,
    simulatorSlots = 2,
    allowCloud = false,
    cloudOnly = false,
    cloudSlots = 2,
    maxDevices = {},
    excluded,
    quarantine,
    durations = {},
    pollMs = 30_000,
    sleep,
    say = () => {},
    onResult = () => {}
  }
) {
  quarantine ??= new DeviceQuarantine({ say })
  const pending = longestFirst(items, durations)
  const results = []
  const running = new Set()
  const reserved = new Set()
  // The class of each reserved device, for maxDevices.
  const classOf = new Map()
  // Every device the mesh has listed during the sweep, by id: what it has, even while one drops out of a listing.
  const seen = new Map()
  let browsers = 0
  let simulators = 0
  let clouds = 0
  // Items waiting only for a cloud phone slot: the wait-fallback never launches them.
  const cloudWaiting = new Set()
  // How many times each item has run again after a hub outage.
  const outageTries = new Map()
  let wake
  let woken = new Promise(resolve => (wake = resolve))
  const nudge = () => {
    wake()
    woken = new Promise(resolve => (wake = resolve))
  }
  const finish = row => {
    results.push(row)
    onResult(row)
  }
  const launch = (
    item,
    {
      slot,
      assigned = {},
      simulatorsUsed = 0,
      cloudsUsed = 0,
      browser = false,
      browserId
    }
  ) => {
    // What the other runs hold, which this one must leave alone.
    const avoid = [...reserved]
    const devicesOf = Object.values(assigned).filter(
      id => id !== SIMULATOR && id !== CLOUD
    )
    devicesOf.forEach(id => {
      reserved.add(id)
      classOf.set(id, capabilitiesOf(seen.get(id))?.class)
    })
    simulators += simulatorsUsed
    clouds += cloudsUsed
    if (browser) browsers++
    say(
      `start ${keyOf(item)} on ${slot.stack.name}${Object.keys(assigned).length === 0 ? '' : ` with ${Object.values(assigned).join(', ')}`}`
    )
    const key = keyOf(item)
    let ended = false
    // A browser row waits for its browser until its run reports one, even one started without a claim (the wait fallback).
    if (browser) awaiting.set(key, browserNeedOf(item))
    // The row's run names the browser its first lease took: the claim moves onto it, off any other.
    const onBrowser = id => {
      if (ended) return
      awaiting.delete(key)
      for (const [kept, owner] of keptFor)
        if (owner === key) keptFor.delete(kept)
      for (const [claim, owner] of claimed)
        if (owner === key && claim !== id) claimed.delete(claim)
      claimed.set(id, key)
      nudge()
    }
    // The browsers other rows of the pass have claimed, read when the run leases: its fallback leaves them alone.
    // A browser kept for another starved row counts as that row's too.
    const claimedElsewhere = () =>
      [...claimed, ...keptFor]
        .filter(([, owner]) => owner !== key)
        .map(([id]) => id)
    const run = (async () => {
      try {
        const row = await start(item, {
          stack: slot.stack,
          assigned,
          avoid,
          quarantined: quarantine.ids(),
          ...(browser
            ? {
                ...(browserId == null ? {} : { browser: browserId }),
                onBrowser,
                claimedElsewhere
              }
            : {})
        })
        // A run past its ceiling whose stack's fault stayed set: the stack is retired before its slot is freed.
        if (row?.stackTainted === true) {
          stacks.retire(slot.stack)
          say(
            `retired ${slot.stack.name}: ${keyOf(item)} ran past its ceiling and the stack's fault could not be cleared; it takes no more items`
          )
        }
        quarantine.record(row, assigned)
        const tries = outageTries.get(item) ?? 0
        const again = outageRetry(item, row, tries)
        if (again != null) {
          outageTries.set(item, tries + 1)
          say(
            `retry ${keyOf(item)}: ${again}; it runs again from its start once the hub lists its devices`
          )
          pending.unshift(item)
        } else finish(tries === 0 ? row : { ...row, hubRetries: tries })
      } catch (error) {
        finish({
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'harness-error',
          reason: error instanceof Error ? error.message : String(error),
          placement: 'mac'
        })
      } finally {
        slot.release()
        devicesOf.forEach(id => {
          reserved.delete(id)
          classOf.delete(id)
        })
        simulators -= simulatorsUsed
        clouds -= cloudsUsed
        if (browser) browsers--
        ended = true
        awaiting.delete(key)
        for (const [id, owner] of keptFor) if (owner === key) keptFor.delete(id)
        for (const [id, owner] of claimed) if (owner === key) claimed.delete(id)
        running.delete(run)
        nudge()
      }
    })()
    running.add(run)
  }
  // The mesh browsers the pass has started a row for, by id, each naming its row: a row leases its browser
  // only after its stack setup, so the claim lasts until the listing shows the browser leased or the row ends.
  // A browser briefly not ready, attached or busy keeps its claim; the row's run moves it (onBrowser).
  const claimed = new Map()
  // The browser rows started that have not yet said which browser they leased (onBrowser), each with its need.
  const awaiting = new Map()
  // The free browser kept for each starved row, by id, naming the row (refreshed by each listing): other rows' runs pass over it.
  const keptFor = new Map()
  // A stack the droplet pass retires wakes the loop at once, not after pollMs. (A pass that throws leaves a listener that only wakes nothing.)
  const offRetire = stacks.onRetire?.(nudge)
  while (pending.length > 0 || running.size > 0) {
    // No stack left: what still waits ends now, and the pass ends once the runs still going do.
    if (stacks.allRetired && pending.length > 0) {
      for (const item of pending.splice(0))
        finish({
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'harness-error',
          reason: ALL_RETIRED,
          placement: 'mac',
          seconds: 0
        })
      if (running.size === 0) break
    }
    let started = 0
    const devices = pending.some(
      item => item.roles.length > 0 || leasesBrowser(item)
    )
      ? await listDevices()
      : []
    for (const device of devices) seen.set(device.id, device)
    // A claimed browser the listing shows leased is now held by its holder: the listing guards it.
    for (const device of devices)
      if (isBrowser(device) && device.lease != null) claimed.delete(device.id)
    // A started row that lost its claimed browser (another holder leased it) and has leased none yet waits for one:
    // the free browser it would lease is kept for it, and other rows start on the rest.
    const owners = new Set(claimed.values())
    const kept = new Set(claimed.keys())
    keptFor.clear()
    for (const [key, need] of awaiting) {
      if (owners.has(key)) continue
      const best = browserCandidates(devices, featuresFor(need), {
        taken: kept,
        excluded,
        build: need.build
      })[0]
      if (best == null) continue
      kept.add(best.id)
      keptFor.set(best.id, key)
    }
    for (const item of [...pending]) {
      const drop = () => pending.splice(pending.indexOf(item), 1)
      if (item.manual) {
        drop()
        finish({
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'blocked',
          reason: 'manual: a person must act',
          placement: 'mac',
          seconds: 0
        })
        continue
      }
      const held = {}
      for (const deviceClass of classOf.values())
        if (deviceClass != null)
          held[deviceClass] = (held[deviceClass] ?? 0) + 1
      const need = devicesFor(item, devices, {
        reserved,
        allowCloud,
        cloudOnly,
        cloudSlots,
        cloudFree: cloudSlots - clouds,
        simulatorsFree: simulatorSlots - simulators,
        simulatorSlots,
        seen: [...seen.values()],
        maxDevices,
        held,
        excluded,
        quarantine
      })
      if (need.never != null) {
        drop()
        finish({
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'blocked',
          reason: need.never,
          placement: 'mac',
          seconds: 0
        })
        continue
      }
      if (need.wait != null) {
        // A run launched without its cloud slot would lease its own cloud phones, past cloudSlots.
        if (need.cloud === true) cloudWaiting.add(item)
        else cloudWaiting.delete(item)
        continue
      }
      cloudWaiting.delete(item)
      const browser = leasesBrowser(item)
      if (browser && browserSlots <= 0) {
        // No browser slot at all (--browser-slots 0, cloud mode): no browser row runs in this sweep.
        drop()
        finish({
          key: keyOf(item),
          id: item.id,
          surface: item.surface,
          status: 'blocked',
          reason:
            'needs a Mason mesh browser, and the sweep has no browser slots (--browser-slots 0)',
          placement: 'mac',
          seconds: 0
        })
        continue
      }
      if (browser && browsers >= browserSlots) continue
      let browserId
      // A browser row starts once the mesh lists a free browser it can lease, so it never waits holding a stack slot.
      // A listing that shows no browser at all is the runner's to judge.
      if (browser && devices.some(isBrowser)) {
        const never = browserGap([...seen.values()], browserNeedOf(item), {
          excluded
        })
        if (never != null) {
          drop()
          finish({
            key: keyOf(item),
            id: item.id,
            surface: item.surface,
            status: 'blocked',
            reason: never,
            placement: 'mac',
            seconds: 0
          })
          continue
        }
        browserId = browserCandidates(
          devices,
          featuresFor(browserNeedOf(item)),
          {
            taken: kept,
            excluded,
            build: browserNeedOf(item).build
          }
        )[0]?.id
        if (browserId == null) continue
      }
      const slot = stacks.tryTake(item)
      if (slot == null) continue
      if (browserId != null) {
        claimed.set(browserId, keyOf(item))
        kept.add(browserId)
      }
      drop()
      launch(item, {
        slot,
        assigned: need.assigned,
        simulatorsUsed: need.simulators,
        cloudsUsed: need.clouds ?? 0,
        browser,
        browserId
      })
      started++
    }
    if (pending.length === 0 && running.size === 0) break
    if (started === 0 && running.size === 0) {
      // Everything left waits on devices other people hold: the runner waits for them, and blocks.
      const item = pending.find(one => !cloudWaiting.has(one))
      const slot = item == null ? undefined : stacks.tryTake(item)
      if (slot != null) {
        pending.splice(pending.indexOf(item), 1)
        say(`${keyOf(item)} waits on a held device: the runner waits for it`)
        launch(item, { slot, browser: leasesBrowser(item) })
        continue
      }
    }
    await Promise.race([woken, sleep(pollMs)])
  }
  offRetire?.()
  return results
}

/** Every status once per item: the counts, and the rows in the items' order. An item with no row is `not-run`. The devices the sweep quarantined, when it did. */
export function summarize(items, rows, { quarantined = [] } = {}) {
  const byKey = new Map()
  for (const row of rows) byKey.set(row.key, row)
  const ordered = items.map(
    item =>
      byKey.get(keyOf(item)) ?? {
        key: keyOf(item),
        id: item.id,
        surface: item.surface,
        status: 'not-run',
        placement: item.placement
      }
  )
  const counts = {}
  for (const row of ordered) counts[row.status] = (counts[row.status] ?? 0) + 1
  return {
    counts,
    rows: ordered,
    total: ordered.length,
    ...(quarantined.length === 0 ? {} : { quarantined })
  }
}
