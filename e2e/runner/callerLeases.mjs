// The leases a run's caller holds, given to `run` as `--lease
// [<role>=]<lease id>:<device id>@<node>`, once per device role. The run
// drives each named role's device under the caller's lease, and never renews
// or releases it: a caller that runs one test after another on one phone
// holds it throughout, so no other holder can take it between two runs.
//
// The Mason client's `claim` reads a lease and its device and changes
// nothing on Mason, but the client then counts the lease as its own, and its
// `close()` releases every handle it counts. So each claimed handle is given
// a `release` that ends nothing as soon as the claim answers (`claim`
// below), and the run closes its client only once no claim is in flight
// (`settled`).
//
// The lease outlives the run's use of the device, so Mason would go on
// taking calls under it. The run and its scenario therefore reach the
// device through a fenced client (`fence`), and once the run lets go of the
// device (`letGo`) nothing in this process attaches to it or drives it.
import { describeNeed, matches } from './capabilities.mjs'
import { isQualifiedId } from './config.mjs'
import { isExcluded, isPhysical, webcamGap } from './mesh.mjs'
import { Blocked } from './secrets.mjs'

/** A `--lease` value as the command line spells it. */
export const leaseValue = ({ role, lease, device }) =>
  `${role == null ? '' : `${role}=`}${lease}:${device}`

/**
 * The `--lease` values, `[<role>=]<lease id>:<device id>@<node>`, as
 * `[{ role?, lease, device }]`. The role is the text before the first `=`
 * when that comes before the first `:`; the lease id ends at the first `:`
 * after it, so a device id may hold `:` and `=` itself. A malformed value,
 * and a lease or a device given twice, are Blocked.
 */
export function parseLeases(values = []) {
  const leases = values.map(value => {
    const equals = value.indexOf('=')
    const colon = value.indexOf(':')
    const named = equals >= 0 && (colon < 0 || equals < colon)
    const rest = named ? value.slice(equals + 1) : value
    const at = rest.indexOf(':')
    const lease = rest.slice(0, Math.max(at, 0))
    const device = rest.slice(at + 1)
    if (
      (named && equals === 0) ||
      !/^\S+$/.test(lease) ||
      !isQualifiedId(device)
    )
      throw new Blocked(
        `--lease takes [<role>=]<lease id>:<device id>@<node>, not ${value}`
      )
    return { ...(named ? { role: value.slice(0, equals) } : {}), lease, device }
  })
  for (const [what, key] of [
    ['lease', 'lease'],
    ['device', 'device']
  ]) {
    const seen = new Set()
    for (const row of leases) {
      if (seen.has(row[key]))
        throw new Blocked(`--lease names the ${what} ${row[key]} twice`)
      seen.add(row[key])
    }
  }
  return leases
}

/**
 * The parsed leases by device role: `role` to `{ lease, device }`. `roles`
 * are the names of the surface's device roles; a value without a role is the
 * only role's. A role the surface does not have, one given twice, none on a
 * surface with several, and any lease on a surface with no device role are
 * Blocked, each naming the surface's roles.
 */
export function leasesByRole(leases, roles, surface) {
  const byRole = new Map()
  const has = `${surface} has the device role${roles.length === 1 ? '' : 's'} ${roles.join(', ')}`
  for (const given of leases) {
    const value = leaseValue(given)
    if (roles.length === 0)
      throw new Blocked(`--lease ${value}: ${surface} has no device role`)
    if (given.role == null && roles.length > 1)
      throw new Blocked(
        `--lease ${value} names no role, and ${has}: give it as <role>=${value}`
      )
    const role = given.role ?? roles[0]
    if (!roles.includes(role))
      throw new Blocked(`--lease ${value}: no role ${role}; ${has}`)
    if (byRole.has(role))
      throw new Blocked(`--lease names the role ${role} twice; ${has}`)
    byRole.set(role, { lease: given.lease, device: given.device })
  }
  return byRole
}

const messageOf = error =>
  error instanceof Error ? error.message : String(error)

/** What a claim's or a detach's error code says of the caller's lease; any other error is not the lease's. */
const REFUSALS = {
  LEASE_EXPIRED: 'the lease is no longer live: it has ended, or is unknown',
  LEASE_NOT_STARTED: 'the lease has not started',
  DEVICE_NOT_FOUND: "the lease's device cannot be found"
}

/** How far this machine's clock may be ahead of Mason's, as the Mason client allows. */
const CLOCK_SKEW_MS = 60_000

/** How long the run's end, or a stop, waits for an attach still unanswered, from when the run let go of its device. */
export const OPENING_LIMIT_MS = 5 * 60_000

/**
 * What a run knows of the leases its caller holds. `maestro` is the run's
 * Mason client (HubWatch's), which may be set once it is made over the
 * fenced one; `byRole` is leasesByRole's map and `excluded` the devices the
 * run may not use (mesh.mjs excludedSet). `stopped` says whether a signal
 * stopped the run, and `late` is given the work a device let go of still
 * needs (an attach to be answered, then detached, or `openingLimitMs` to
 * pass), and what it is, in words.
 */
export class CallerLeases {
  constructor({
    maestro,
    byRole,
    excluded,
    clock = () => Date.now(),
    say = () => {},
    stopped = () => false,
    late = () => {},
    openingLimitMs = OPENING_LIMIT_MS
  }) {
    this.maestro = maestro
    this.byRole = byRole
    this.excluded = excluded
    this.clock = clock
    this.say = say
    this.stopped = stopped
    this.late = late
    this.openingLimitMs = openingLimitMs
    // When the waits for unanswered attaches end, by the clock: set by the first of them (`answered`).
    this.openingEnds = undefined
    // Each checked role's device as the run's one listing had it.
    this.records = new Map()
    // Each taken role's lease as Mason gave it when the run took it.
    this.taken = new Map()
    this.claims = new Set()
    // Aborted, by role, once the run has let go of the role's device: it cuts every call of the device's handles.
    this.gone = new Map(
      [...byRole.keys()].map(role => [role, new AbortController()])
    )
    // The attaches not answered yet, each with its role.
    this.opening = new Map()
  }

  /** The ids of the devices the caller holds: no other role may get one. */
  get devices() {
    return new Set([...this.byRole.values()].map(held => held.device))
  }

  /** The role's lease and device, as every refusal names them. */
  named(role) {
    return `--lease ${leaseValue({ role, ...this.byRole.get(role) })}`
  }

  /**
   * Reads the lease and its device (`GET leases/<id>`, `GET devices/<id>`)
   * and answers the device's handle, whose `release` ends nothing: the
   * client's `close()` calls it on every handle it counts.
   */
  claim(lease) {
    const claiming = this.maestro
      .claim(lease, { attach: false })
      .then(handle => {
        handle.release = async () => ({})
        return handle
      })
    const over = claiming.then(
      () => undefined,
      () => undefined
    )
    this.claims.add(over)
    over.then(() => this.claims.delete(over))
    return claiming
  }

  /** Why a call that would reach the role's device after the run let go of it is refused. */
  refusedSince(role) {
    return new Blocked(
      `${this.stopped() ? 'stopped by a signal: ' : ''}the run has let go of ${this.byRole.get(role).device}, which is its caller's`
    )
  }

  /**
   * `client` as the run and its scenario may use it. A call naming a device
   * the caller holds (its id, its handle, or options with its `device`) is
   * refused once the run has let go of that device, and a handle an attach
   * answered sends nothing from then on, its own re-attach included. Every
   * other call is the client's.
   */
  fence(client) {
    return new Proxy(client, {
      get: (target, name) => {
        const value = Reflect.get(target, name, target)
        if (typeof value !== 'function') return value
        return (...args) => {
          const role = this.roleOf(args[0])
          const send = () => value.apply(target, args)
          if (role == null) return send()
          if (name === 'attach') return this.attach(role, send)
          return this.gone.get(role).signal.aborted
            ? Promise.reject(this.refusedSince(role))
            : send()
        }
      }
    })
  }

  /** The role whose device a client call's first argument names, if any. */
  roleOf(named) {
    const id = typeof named === 'string' ? named : (named?.device ?? named?.id)
    return [...this.byRole].find(([, { device }]) => device === id)?.[0]
  }

  /**
   * An attach to the role's device. The handle's requests are cut once the
   * run lets go of the device. The client attaches again by itself on a
   * device whose session was closed (`reattach`): that goes through `open`
   * too, without the cut, as one cut mid-way could still open a session.
   */
  async attach(role, send) {
    const handle = await this.open(role, send)
    const { signal } = this.gone.get(role)
    handle.signal =
      handle.signal == null ? signal : AbortSignal.any([handle.signal, signal])
    const { reattach } = handle
    if (reattach != null)
      handle.reattach = async base =>
        await this.open(role, async () => await reattach(base))
    return handle
  }

  /** Sends an attach (`send`), noted while it is unanswered; refused once the run has let go of the role's device. */
  async open(role, send) {
    if (this.gone.get(role).signal.aborted) throw this.refusedSince(role)
    const opening = this.opened(role, send)
    const over = opening.then(
      () => undefined,
      () => undefined
    )
    this.opening.set(over, role)
    over.then(() => this.opening.delete(over))
    return await opening
  }

  /** The attach's answer; one that comes after the run let go of the device is detached and refused. */
  async opened(role, send) {
    const [sent] = await Promise.allSettled([send()])
    if (this.gone.get(role).signal.aborted) {
      try {
        await this.leave(role)
      } catch (error) {
        this.say(
          `could not detach ${this.byRole.get(role).device}: ${messageOf(error)}`
        )
      }
      throw this.refusedSince(role)
    }
    if (sent.status === 'rejected') throw sent.reason
    return sent.value
  }

  /**
   * Waits for `attaches` (entries of `opening`) to be answered. Every such
   * wait ends `openingLimitMs` after the first one began, so a stop's waits
   * never add up. An attach unanswered by then is said, once, and waited for
   * no more.
   */
  async answered(attaches) {
    if (attaches.length === 0) return
    this.openingEnds ??= this.clock() + this.openingLimitMs
    let timer
    const limit = new Promise(resolve => {
      timer = setTimeout(resolve, Math.max(this.openingEnds - this.clock(), 0))
    })
    await Promise.race([Promise.all(attaches.map(([over]) => over)), limit])
    clearTimeout(timer)
    for (const [over, role] of attaches)
      if (this.opening.delete(over))
        this.say(
          `an attach to ${this.byRole.get(role).device} was not answered in time: its session may be left open`
        )
  }

  /** Resolves once the client may be closed: no attach is waited for (`answered`) and no claim is in flight. */
  async settled() {
    await this.answered([...this.opening])
    while (this.claims.size > 0) await Promise.all([...this.claims])
  }

  /** Whether a claimed lease is still in force: active, as Mason says, and not past its end by more than the clocks may differ. */
  isLive(lease) {
    return (
      lease.state === 'active' &&
      !(Date.parse(lease.expiresAt) + CLOCK_SKEW_MS <= this.clock())
    )
  }

  /** The error as the refusal it stands for, else as it is. */
  refusal(role, error) {
    const why = REFUSALS[error?.code]
    return why == null
      ? error
      : new Blocked(`${this.named(role)}: ${why} (${messageOf(error)})`)
  }

  /** Claims the role's lease; one that is not live, or is another device's, is Blocked. */
  async claimLive(role) {
    const { lease, device } = this.byRole.get(role)
    let handle
    try {
      handle = await this.claim(lease)
    } catch (error) {
      throw this.refusal(role, error)
    }
    const held = handle.lease
    if (!this.isLive(held))
      throw new Blocked(
        Date.parse(held.expiresAt) <= this.clock()
          ? `${this.named(role)}: the lease is no longer live: it ended at ${held.expiresAt}`
          : `${this.named(role)}: the lease is not active but ${held.state}; it was to end at ${held.expiresAt}`
      )
    if (held.device !== device)
      throw new Blocked(
        `${this.named(role)}: the lease is on ${held.device}, not on ${device}`
      )
    return handle
  }

  /** Refuses the role's device when `device`, Mason's record of it, says it is not ready. */
  requireReady(role, device) {
    if (device?.ready === false)
      throw new Blocked(
        `${this.named(role)}: ${this.byRole.get(role).device} is not ready, so it cannot be attached`
      )
  }

  /**
   * Closes the device's open session, if any, under the lease, so the run's
   * attach opens its own: an attach to an attached device keeps the session
   * it has. The lease stays.
   */
  async closeSession(role, handle) {
    try {
      await handle.detach()
    } catch (error) {
      if (error?.code === 'DEVICE_NOT_ATTACHED') return
      if (error?.code === 'FORBIDDEN')
        throw new Blocked(
          `${this.named(role)}: the lease is held under another Mason key than the runner's (${messageOf(error)})`
        )
      throw this.refusal(role, error)
    }
  }

  /**
   * The early check of every named role, before a stack is made: its lease,
   * then its device against `listed`, a listing taken before any claim (the
   * client asks once per lease it counts). Once all of them pass, each
   * device is detached, attached or not: Mason lets any key that may read
   * devices read a lease, and only the detach is refused for a lease another
   * key holds. `roles` are the surface's device roles, with their needs.
   */
  async check(roles, listed) {
    const claimed = []
    for (const { role, needs } of roles) {
      if (!this.byRole.has(role)) continue
      const handle = await this.claimLive(role)
      const { device: id } = this.byRole.get(role)
      const refuse = why => {
        throw new Blocked(`${this.named(role)}: ${why}`)
      }
      const device = listed.find(row => row.id === id)
      if (device == null) refuse(`Mason lists no device ${id}`)
      if (isExcluded(device, this.excluded))
        refuse(`${id} is excluded (excludeDevices)`)
      if (!isPhysical(device) || device.location === 'cloud')
        refuse(
          `${id} is a ${device.location === 'cloud' ? 'cloud phone' : device.kind}; --lease takes a physical phone, tablet or TV`
        )
      if (!matches(device, needs))
        refuse(`${id} is no ${describeNeed(needs)}, which the role needs`)
      this.requireReady(role, device)
      const noCrop = webcamGap({ role, needs }, device)
      if (noCrop != null) throw new Blocked(noCrop)
      this.records.set(role, device)
      claimed.push([role, handle])
    }
    for (const [role, handle] of claimed) await this.closeSession(role, handle)
  }

  /**
   * The role's device, in the shape procureRole answers, once its lease, and
   * that the device is ready, are checked again (the stack and the build may
   * have taken many minutes) and a session opened since is closed. It lists
   * nothing: the claim says whether the device is ready, and the record
   * answered is the one `check` kept. `callerLease` is the lease as Mason
   * gave it; `release` lets go of the device and leaves the lease.
   */
  async take(role) {
    const handle = await this.claimLive(role)
    this.requireReady(role, handle.info)
    if (handle.info?.attached === true) await this.closeSession(role, handle)
    this.taken.set(role, handle.lease)
    return {
      handle,
      device: this.records.get(role),
      callerLease: handle.lease,
      release: async () => await this.letGo(role)
    }
  }

  /**
   * Why a run that did not pass may have stopped: the first taken lease that
   * is no longer live, in words, else undefined. The caller may have renewed
   * its lease since, so the end it had when it was taken is given as that,
   * whether it ran out or was released early. A lease that cannot be read is
   * said, and taken for live.
   */
  async ended() {
    for (const [role, { expiresAt }] of this.taken) {
      const { lease, device } = this.byRole.get(role)
      const over = `the caller's lease ${lease} on ${device} (role ${role}) is no longer live (when the run took it, it was to end at ${expiresAt})`
      try {
        const handle = await this.claim(lease)
        if (!this.isLive(handle.lease)) return over
      } catch (error) {
        if (error?.code === 'LEASE_EXPIRED') return over
        this.say(
          `could not check whether the caller's lease ${lease} on ${device} is still live: ${messageOf(error)}`
        )
      }
    }
    return undefined
  }

  /**
   * The end of the run's use of the device: from now on nothing the run or
   * its scenario calls reaches it, and it is left detached (`leave`): now, or
   * once an attach still unanswered is answered, waited for to its limit.
   */
  async letGo(role) {
    this.gone.get(role).abort()
    const opening = [...this.opening].filter(([, of]) => of === role)
    if (opening.length === 0) return await this.leave(role)
    const { device } = this.byRole.get(role)
    this.say(
      `${device} is still being attached: it is detached once that is answered`
    )
    this.late(
      this.answered(opening),
      `an attach to ${device} is not answered yet: waiting for it, up to ${this.openingLimitMs / 60_000} min from when the run let go of the device`
    )
  }

  /**
   * Closes the device's session and leaves the lease. The lease is read
   * again first, which also puts it back on the client's requests should an
   * earlier LEASE_EXPIRED have dropped it: a detach never goes without the
   * lease. Once the lease is no longer live nothing is sent, as the device
   * may be another holder's by then.
   */
  async leave(role) {
    const { lease, device } = this.byRole.get(role)
    const over = () =>
      this.say(
        `the caller's lease ${lease} is no longer live; ${device} is left as it is`
      )
    const unattached = () =>
      this.say(
        `${device} is not attached; the caller's lease ${lease} is left as it is`
      )
    try {
      const handle = await this.claim(lease)
      if (!this.isLive(handle.lease)) return over()
      if (handle.info?.attached !== true) return unattached()
      await handle.detach()
    } catch (error) {
      if (error?.code === 'LEASE_EXPIRED') return over()
      if (error?.code === 'DEVICE_NOT_ATTACHED') return unattached()
      throw error
    }
    this.say(`detached ${device}; the caller's lease ${lease} is left as it is`)
  }
}
