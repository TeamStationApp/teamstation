// Riding out a short hub outage. The Mason target restarts for an upgrade,
// or a node's link drops and relinks: for a while every call through it
// rejects with the Mason client's MasonError, code DAEMON_UNAVAILABLE (the
// target did not answer) or PEER_UNAVAILABLE (it answered, but the device's
// node is not linked to it). The codes are maestro-d's, as the client keeps
// them. A call that is safe to send again is then retried,
// after one line said, a re-connect and a backoff, for up to
// HUB_OUTAGE_MS; past that it fails as it would have at once. No other
// error code is ever retried.
//
// A call that is not safe to send again (a step: a tap, a launch, a flow)
// is never resent: the hub may have run it before it went away. Its outage
// is recorded instead (`HubWatch`), so the run can name the hub as the
// reason its scenario stopped, and the sweep can decide whether the whole
// scenario may run again from its start (scheduler.mjs).

/** How long a call rides out a hub outage before it fails as it would have at once. */
export const HUB_OUTAGE_MS = 5 * 60 * 1000

/** The waits between tries: 2 s, doubling, at most 30 s. */
export const HUB_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000]

/** The Mason client's codes for a hub that is away for a while, and back once it restarts or relinks. */
export const HUB_OUTAGE_CODES = new Set([
  'DAEMON_UNAVAILABLE',
  'PEER_UNAVAILABLE'
])

/** The outage code of a Mason client's rejection, or undefined for any other error. */
export const hubOutageOf = error =>
  error != null && HUB_OUTAGE_CODES.has(error.code) ? error.code : undefined

/** The real wait between tries: a timer, so a caller that passes no `sleep` still backs off. */
export const hubSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const messageOf = error =>
  error instanceof Error ? error.message : String(error)

/**
 * Runs `once`; while it rejects with a hub outage, says one line, calls
 * `reconnect` (an outage there is the same outage) and runs it again after
 * the next backoff, until `limitMs` has gone by (by `clock`, or by the waits
 * slept, whichever is further). Then the last outage error is thrown, as
 * `once` would have thrown it. Any other error is thrown at once.
 * `onRide({ code, what })` is told when it begins to ride one out; what it
 * answers, if a function, is told how long the ride-out took (`{ ms }`)
 * once it ends, whether the call then answered or failed.
 */
export async function rideOutHubOutage(
  once,
  {
    what = 'a hub call',
    reconnect,
    say = () => {},
    sleep = hubSleep,
    clock = () => Date.now(),
    limitMs = HUB_OUTAGE_MS,
    delays = HUB_BACKOFF_MS,
    onRide = () => {}
  } = {}
) {
  let started
  let waited = 0
  let rode
  const over = () =>
    typeof rode === 'function'
      ? rode({ ms: Math.max(clock() - started, waited) })
      : undefined
  for (let attempt = 0; ; attempt++) {
    try {
      const answer = await once()
      over()
      return answer
    } catch (error) {
      const code = hubOutageOf(error)
      if (code == null) {
        over()
        throw error
      }
      started ??= clock()
      if (Math.max(clock() - started, waited) >= limitMs) {
        over()
        throw error
      }
      if (attempt === 0) {
        say(
          `${what}: the hub is away (${code}: ${messageOf(error)}); re-connecting and retrying for up to ${Math.round(limitMs / 60_000)} min`
        )
        rode = onRide({ code, what })
      }
      const wait = Math.min(
        delays[Math.min(attempt, delays.length - 1)],
        limitMs - waited
      )
      await sleep(wait)
      waited += wait
      if (reconnect != null) {
        try {
          await reconnect()
        } catch (reconnectError) {
          if (hubOutageOf(reconnectError) == null) {
            over()
            throw reconnectError
          }
        }
      }
    }
  }
}

/**
 * The hub client's calls that are safe to send again: they read, or they
 * take or let go of what the caller already asked for (an attach, a
 * release). A claim only reads a lease and its device. A lease is one unless it is a cloud lease, which
 * launches a billed phone each time it is sent.
 */
const RESENDABLE = new Set([
  'status',
  'ping',
  'devices',
  'device',
  'hubStatus',
  'catalog',
  'attach',
  'lease',
  'claim',
  'screenshot',
  'hierarchy',
  'hierarchyRaw',
  'state',
  'platformInfo',
  'vars',
  'artifacts',
  'artifact',
  'refresh',
  'detach',
  'release'
])
const resendable = (name, args) =>
  RESENDABLE.has(name) && !(name === 'lease' && args[0]?.cloud != null)

/** Calls left as they are: a lease's renewal, which its timer tries again on its own (mesh.mjs renewEvery), and which is no step of the scenario. */
const UNWATCHED = new Set(['renew', 'close'])

/** The calls whose answer is a device handle, which is watched as its client is. */
const HANDLES = new Set(['attach', 'lease', 'claim'])

/**
 * A run's watch on its hub client: `client` is the client (and every device
 * handle it answers) riding out an outage on the calls safe to send again,
 * and recording `escaped`, the first outage that reached the caller: one
 * that outlasted HUB_OUTAGE_MS, or one on a call that is never resent.
 */
export class HubWatch {
  constructor(
    client,
    {
      say = () => {},
      sleep,
      clock = () => Date.now(),
      limitMs = HUB_OUTAGE_MS,
      delays = HUB_BACKOFF_MS,
      onRide
    } = {}
  ) {
    this.escaped = undefined
    // Once a call has ridden out the whole of HUB_OUTAGE_MS, the next fail at once: the run is ending, and its releases must not wait that long again.
    this.gaveUp = false
    // onRide: told each time a call begins to ride an outage out (rideOutHubOutage).
    this.options = {
      say,
      sleep,
      clock,
      limitMs,
      delays,
      ...(onRide == null ? {} : { onRide })
    }
    this.base = client
    this.client = this.watch(client, 'the hub')
  }

  /** A proxy of `target` whose async calls ride out, or record, a hub outage. */
  watch(target, label) {
    return new Proxy(target, {
      get: (object, prop) => {
        const value = Reflect.get(object, prop, object)
        if (
          typeof value !== 'function' ||
          typeof prop !== 'string' ||
          prop === 'constructor'
        )
          return value
        if (UNWATCHED.has(prop)) return value.bind(object)
        return (...args) => this.call(object, value, prop, args, label)
      }
    })
  }

  call(object, method, name, args, label) {
    const send = () => method.apply(object, args)
    const first = send()
    // A call that answers at once (an events() iterable, a getter-like method) is passed through.
    if (first == null || typeof first.then !== 'function') return first
    let tried = false
    const once = async () => {
      if (!tried) {
        tried = true
        return await first
      }
      return await send()
    }
    const ride =
      resendable(name, args) && !this.gaveUp
        ? rideOutHubOutage(once, {
            ...this.options,
            what: `${label} ${name}`,
            reconnect:
              typeof this.base.status === 'function'
                ? async () => await this.base.status()
                : undefined
          })
        : once()
    return ride.then(
      answer =>
        HANDLES.has(name) && answer != null && typeof answer === 'object'
          ? this.watch(
              answer,
              `${label} device ${answer.id ?? args[0]?.device ?? ''}`.trim()
            )
          : answer,
      error => {
        const code = hubOutageOf(error)
        if (code != null) {
          const resent = resendable(name, args)
          if (resent) this.gaveUp = true
          this.escaped ??= {
            code,
            call: `${label} ${name}`,
            message: messageOf(error),
            resent
          }
        }
        throw error
      }
    )
  }

  /**
   * The outage that stopped a step mid-way, for the sweep to judge whether
   * the scenario may run again from its start; undefined when none did, or
   * when the hub stayed away past HUB_OUTAGE_MS (which fails as it would
   * have at once).
   */
  midStep(during) {
    const escaped = this.escaped
    if (escaped == null || escaped.resent) return undefined
    return { code: escaped.code, call: escaped.call, during }
  }

  /** Why a scenario stopped, naming the hub outage that reached it. */
  reason(original) {
    const escaped = this.escaped
    if (escaped == null) return original
    const how = escaped.resent
      ? `still away after ${Math.round(this.options.limitMs / 60_000)} min`
      : 'away mid-step, which is not sent again'
    return `the hub was away (${escaped.code}) during ${escaped.call}, ${how}: ${escaped.message}${original == null || original === escaped.message ? '' : `; the scenario: ${original}`}`
  }
}
