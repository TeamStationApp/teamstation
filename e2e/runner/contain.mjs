// A scenario's stray errors: a rejection nothing awaited (a background
// promise the spec started and had not yet awaited when it failed), or a
// throw from a timer or an event handler. Node's default is to end the
// process on either, which would leave a sweep's stacks, droplets, leases
// and browser daemons up. While a Containment is installed, the process
// survives them instead:
//
//   - each scenario runs `within` its own scope (an AsyncLocalStorage
//     store), so a stray error is the scope's whose code raised it;
//   - an error raised outside any scope goes to every scope still running,
//     since it cannot be told apart; with none running it is only logged;
//   - an error from a scope that has ended (an abandoned scenario's
//     leftovers) is logged and goes to no one;
//   - a faulted scope's `guard` rejects at once with the error, even when
//     the scenario it guards never settles, so the run reports
//     `harness-error` and releases what it holds, and the sweep carries on.
import { AsyncLocalStorage } from 'node:async_hooks'

/** The process events a stray error arrives as. */
export const STRAY_EVENTS = ['unhandledRejection', 'uncaughtException']

/** A stray error a scenario raised, as its run reports it. */
export class StrayError extends Error {
  constructor(event, error) {
    const what =
      event === 'unhandledRejection'
        ? 'an unhandled rejection'
        : 'an uncaught exception'
    super(
      `${what} during the scenario: ${error instanceof Error ? error.message : String(error)}`
    )
    this.name = 'StrayError'
    this.event = event
    this.cause = error
    if (error instanceof Error && error.stack != null)
      this.stack = `${this.name}: ${this.message}\n${error.stack}`
  }
}

/** One scenario's scope: whether it has faulted, and a promise that rejects when it does. */
class Scope {
  constructor(label) {
    this.label = label
    this.error = undefined
    this.faulted = new Promise((_resolve, reject) => {
      this.reject = reject
    })
    // Read through guard and check; never an unhandled rejection of its own.
    this.faulted.catch(() => undefined)
  }

  fault(error) {
    if (this.error != null) return
    this.error = error
    this.reject(error)
  }
}

export class Containment {
  /** `proc` is where the stray events arrive (the process); `say` logs what reaches no running scope. */
  constructor({ proc = process, say = () => {} } = {}) {
    this.proc = proc
    this.say = say
    this.storage = new AsyncLocalStorage()
    this.running = new Set()
    this.installs = 0
    this.listeners = Object.fromEntries(
      STRAY_EVENTS.map(event => [event, error => this.stray(event, error)])
    )
  }

  /** Listens for stray errors until the answer is called; nested installs share the one listener. */
  install() {
    if (this.installs++ === 0)
      for (const event of STRAY_EVENTS)
        this.proc.on(event, this.listeners[event])
    let done = false
    return () => {
      if (done) return
      done = true
      if (--this.installs === 0)
        for (const event of STRAY_EVENTS)
          this.proc.off(event, this.listeners[event])
    }
  }

  /** A stray error: to the scope that raised it, else to every running one. */
  stray(event, error) {
    const fault = new StrayError(event, error)
    const own = this.storage.getStore()
    if (own != null) {
      if (this.running.has(own)) own.fault(fault)
      else
        this.say(
          `${fault.message} (from ${own.label}, which has ended; ignored)`
        )
      return
    }
    if (this.running.size === 0) {
      this.say(
        `${fault.message.replace('during the scenario', 'with no scenario running')} (the sweep carries on)`
      )
      return
    }
    for (const scope of this.running) scope.fault(fault)
  }

  /** Runs `work` in a scope of its own, named `label`, until it settles. */
  async within(label, work) {
    const scope = new Scope(label)
    this.running.add(scope)
    try {
      return await this.storage.run(scope, work)
    } finally {
      this.running.delete(scope)
    }
  }

  /** The running scope's fault, thrown; nothing outside a scope or before a fault. */
  check() {
    const scope = this.storage.getStore()
    if (scope?.error != null) throw scope.error
  }

  /**
   * `promise`, unless the running scope faults first: then the fault, at
   * once. The promise is left to settle on its own, unheard.
   */
  async guard(promise) {
    const scope = this.storage.getStore()
    if (scope == null) return await promise
    Promise.resolve(promise).catch(() => undefined)
    return await Promise.race([promise, scope.faulted])
  }
}
