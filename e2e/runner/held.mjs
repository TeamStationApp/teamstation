// What the runs in flight in this process hold, so a signal can let go of
// it before the process exits: a sweep's Mac runs (sweep/sweep.mjs), or a
// lone `run` (cli.mjs). Each run adds its own release (run.mjs runOne).

/** How long a stopped sweep or run waits for its runs to let go of what they hold before Mason is asked to. */
export const RUN_RELEASE_GRACE_MS = 60_000

/** How long a stopped lone run lets a stack teardown already under way go on past RUN_RELEASE_GRACE_MS before it exits. */
export const STACK_TEARDOWN_GRACE_MS = 15 * 60_000

/**
 * How long a run waits for the hub to answer the releases of what it held
 * before it goes on: a sweep's run past its ceiling, which usually hangs
 * because the hub stopped answering, and a lone run whose stack is still to
 * be taken down. The releases stay under way; a sweep's end also releases by
 * holder any lease still held.
 */
export const RELEASE_TIMEOUT_MS = 120_000

/** The exit code of a lone run a signal stopped: 128 and the signal's number. */
// SIGHUP too: a closed terminal or tmux session, which npm run e2e relays.
export const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }

/**
 * A repeat of the signal that stopped a run within this window is the same
 * stop, not a second one: a terminal's Ctrl-C reaches the whole foreground
 * process group, so `npm run e2e -- run` gets SIGINT from the terminal and
 * again from npm, which passes it on, milliseconds apart.
 */
export const SIGNAL_REPEAT_WINDOW_MS = 1_000

/** The share of a run's ceiling its finished hub ride-outs must have taken, together, to explain its reaching the ceiling (HeldReleases outageAt). */
export const OUTAGE_SHARE = 0.1

/** Why an abandoned run's stack call is refused. */
export const ABANDONED =
  "the sweep abandoned this run past its ceiling; its stack is no longer the run's to call"

/**
 * The releases of the runs in flight in this process, so a sweep stopped by
 * a signal can let go of every lease, created device and browser daemon
 * they hold before it exits. A run adds its own (`add` answers its removal);
 * `releaseAll` runs every one still held, each once, and marks the registry
 * `stopped`: a run that begins after it blocks at once, and one whose lease
 * the hub grants after it (a lease taken with its attach answers only once
 * the device is attached) lets go of it at once and blocks.
 */
export class HeldReleases {
  constructor({ parent } = {}) {
    // A sweep's registry, for a run's own (harness.mjs runItem): the principal a run learns is the sweep's too.
    this.parent = parent
    // The principal Mason holds this registry's runs' leases under (notePrincipal): a release by label matches only its leases.
    this.principal = undefined
    this.held = new Set()
    // Teardowns under way (noteTeardown), which a stop lets finish past its grace: undefined for a stack being taken down, else what is waited for, in words.
    this.teardowns = new Map()
    // Set once releaseAll has run: the sweep is stopping, and a run starts or keeps no lease.
    this.stopped = false
    // Aborted once the sweep abandons the run past its ceiling (harness.mjs runItem): its stack calls are refused, and those in flight cut (abandonable).
    this.abandoned = new AbortController()
    // The hub outages the run rode out (noteOutage), each with how long its ride-out took (`ms`, unset while it lasts): one may explain a run past its ceiling (outageAt).
    this.outages = []
    // Where the run is (enter): `setup`, `restore` (a dump world restored over the stack's ssh) or `scenario`.
    this.phase = 'setup'
  }

  /** Records the principal a granted lease is held under, here and in the sweep's registry, the first one each sees. */
  notePrincipal(principal) {
    if (typeof principal !== 'string') return
    this.principal ??= principal
    this.parent?.notePrincipal(principal)
  }

  /**
   * Records a teardown under way (a stack's, or a release registered after
   * the stop), here and in the sweep's registry. `what` says, for the log,
   * what is waited for when that is no stack teardown.
   */
  noteTeardown(work, what) {
    const settled = Promise.resolve(work).then(
      () => undefined,
      () => undefined
    )
    this.teardowns.set(settled, what)
    settled.then(() => this.teardowns.delete(settled))
    this.parent?.noteTeardown(work, what)
  }

  /** Answers once every teardown under way, and any noted while waiting, has ended, or after `limitMs` (`sleep`); true when they all ended. */
  async teardownsDone({ sleep, limitMs }) {
    let late = false
    const limit = sleep(limitMs).then(() => (late = true))
    const lateNow = () => late
    while (this.teardowns.size > 0 && !lateNow())
      await Promise.race([Promise.all([...this.teardowns.keys()]), limit])
    return this.teardowns.size === 0
  }

  /** Records the run entering `phase`: what a row past its ceiling names it was doing when it was abandoned. */
  enter(phase) {
    this.phase = phase
  }

  /**
   * Records a hub outage the run began to ride out (`{ code, call }`), and
   * answers what to tell once its ride-out ends, with how long it took
   * (`{ ms }`).
   */
  noteOutage({ code, call }) {
    const outage = { code, call, ms: undefined }
    this.outages.push(outage)
    return ({ ms }) => {
      outage.ms = ms
    }
  }

  /**
   * The hub outage that could explain the run reaching its ceiling of
   * `ceilingMs`, as its row's `hubOutage` (`{ code, call, during }`): one
   * still being ridden out, else, when the ride-outs together took at least
   * OUTAGE_SHARE of the ceiling, the longest of them. A short blip the run
   * recovered from does not explain it. `during` is the phase the run was in
   * when the sweep abandoned it (enter), not when the outage happened: an
   * exclusive run abandoned mid-scenario is not run again (scheduler.mjs
   * outageRetry). Undefined when none could.
   */
  outageAt(ceilingMs) {
    const riding = this.outages.find(outage => outage.ms == null)
    const ridden = this.outages.reduce(
      (sum, outage) => sum + (outage.ms ?? 0),
      0
    )
    const longest = [...this.outages].sort(
      (a, b) => (b.ms ?? 0) - (a.ms ?? 0)
    )[0]
    const outage =
      riding ?? (ridden >= OUTAGE_SHARE * ceilingMs ? longest : undefined)
    return outage == null
      ? undefined
      : { code: outage.code, call: outage.call, during: this.phase }
  }

  /** Abandons the run: from now on it reaches its stack no more. */
  abandon() {
    this.abandoned.abort(new Error(ABANDONED))
  }

  add(release) {
    this.held.add(release)
    return () => this.held.delete(release)
  }

  async releaseAll() {
    this.stopped = true
    const held = [...this.held]
    this.held.clear()
    await Promise.all(held.map(async release => await release()))
  }
}
