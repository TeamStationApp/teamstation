// Mocha goes on as soon as a test runs out of time, while the test's body is
// still running. A body inside React's `act` then overlaps the `act` of the
// file's `afterEach`, and nothing drawn later in that process appears: one
// timeout fails every test after it. So a timed-out test's hooks and the next
// test wait here for its body to end, for at most BODY_WAIT_MS.
//
// Not waited for: a test that takes a `done` callback, which has no promise to
// wait for, and a hook, which keeps mocha's own `run`.
const { inspect } = require('node:util')

const { Runnable, Test } = require('mocha')

// As mocha does: a stuck body may have left fake timers behind.
const { setTimeout, clearTimeout } = globalThis

/** How long a timed-out test's body is waited for. */
const BODY_WAIT_MS = 30000

/** Not `console`, which a stuck test may have replaced. */
const sayOnStderr = line => process.stderr.write(`${line}\n`)

/**
 * Mocha's `Runnable#run`, `run`, made to wait up to `waitMs` after a timeout
 * for the body to end. The test fails with the same timeout error whatever its
 * body does meanwhile. What the body fails with late is told through `say`, as
 * is a body given up on, each with its test's name.
 */
function runToBodyEnd(run, waitMs, say = sayOnStderr) {
  return function runAndWait(done) {
    const { fn } = this
    let body
    this.fn = function (...args) {
      body = fn.apply(this, args)
      return body
    }
    run.call(this, error => {
      // A retry clones the test, so it takes the original.
      this.fn = fn
      if (
        error?.code !== 'ERR_MOCHA_TIMEOUT' ||
        typeof body?.then !== 'function'
      ) {
        done(error)
        return
      }
      // Mocha ignores a late result or throw, but reads `pending` and the
      // retries before the error: a late `this.skip()` still throws, and
      // neither it nor a late `this.retries()` hides the timeout.
      const { callback, pending, skip } = this
      const retries = this.retries()
      const title = this.fullTitle().trim()
      let skipped
      this.skip = () => {
        try {
          skip.call(this)
        } catch (thrown) {
          skipped = thrown
          throw thrown
        } finally {
          this.pending = pending
        }
      }
      // Often why the test hung, and mocha drops it once the time is up. A
      // late `this.timeout()` has mocha time the test out again: nothing new.
      const tell = reason => {
        if (reason === skipped || reason?.code === 'ERR_MOCHA_TIMEOUT') return
        // Not its stack alone, which leaves out its cause and the errors that
        // React's `act` gathers into one.
        say(`failed after its timeout: ${title}\n${inspect(reason)}`)
      }
      // Mocha hands the running test an error nothing caught through this.
      this.callback = tell
      let gone = false
      const goOn = () => {
        // A body that ends after it was given up on moves nothing on again.
        if (gone) return
        gone = true
        clearTimeout(limit)
        this.callback = callback
        this.retries(retries)
        done(error)
      }
      const limit = setTimeout(() => {
        say(
          `still running ${waitMs} ms after its timeout, no longer waited for: ${title}`
        )
        goOn()
      }, waitMs)
      body.then(goOn, reason => {
        tell(reason)
        goOn()
      })
    })
  }
}

// Around `Runnable`'s, not `Test`'s own, so a second load does not wait twice.
Test.prototype.run = runToBodyEnd(Runnable.prototype.run, BODY_WAIT_MS)

module.exports = { BODY_WAIT_MS, runToBodyEnd }
