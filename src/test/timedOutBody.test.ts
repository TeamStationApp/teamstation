import { expect } from 'chai'
import Mocha, { describe, it } from 'mocha'

type Done = (error?: unknown) => void
type Run = (this: Mocha.Runnable, done: Done) => void
type Body = (this: Mocha.Context, done: Mocha.Done) => unknown

const { BODY_WAIT_MS, runToBodyEnd } = require('./timedOutBody.cjs') as {
  BODY_WAIT_MS: number
  runToBodyEnd: (run: Run, waitMs: number, say?: (line: string) => void) => Run
}

/** Mocha's own `run`, which its types leave out. */
const { run: mochaRun } = Mocha.Runnable.prototype as unknown as { run: Run }

/** The limit of a test meant to run out of time. */
const SHORT_MS = 50
/** Longer than any case may take: one that waits this long fails. */
const LONG_MS = 60000
const TIMEOUT = `Timeout of ${SHORT_MS}ms exceeded. For async tests and hooks, ensure "done()" is called; if returning a Promise, ensure it resolves.`

const later = async (ms: number): Promise<void> => {
  await new Promise<void>(resolve => setTimeout(resolve, ms))
}
const never = async (): Promise<void> => {
  await new Promise<void>(() => {})
}

/** Gives the running test a short limit and returns once it has passed. */
async function runOut(context: Mocha.Context): Promise<void> {
  const test = context.runnable()
  test.timeout(SHORT_MS)
  while (!test.timedOut) await later(5)
}

/** Gives `suite`'s `afterEach` hooks, which mocha's types leave out, a limit. */
function limitHooks(suite: Mocha.Suite, ms: number): void {
  const { _afterEach } = suite as unknown as { _afterEach: Mocha.Hook[] }
  for (const hook of _afterEach) hook.timeout(ms)
}

interface Group {
  suite: Mocha.Suite
  add: (title: string, body: Body) => Mocha.Test
}

/**
 * Runs the tests `fill` adds in a mocha of their own, each waited for up to
 * `waitMs`, and returns what mocha reported and what the helper said (`null`
 * leaves it to say it where it does by default).
 */
async function play(
  waitMs: number,
  fill: (group: Group) => void,
  said: string[] | null = []
): Promise<{ results: string[]; said: string[] | null }> {
  class WaitingTest extends Mocha.Test {}
  Object.assign(WaitingTest.prototype, {
    run: runToBodyEnd(
      mochaRun,
      waitMs,
      said == null ? undefined : line => said.push(line)
    )
  })
  function silent(): void {}
  const mocha = new Mocha({
    reporter: silent as unknown as Mocha.ReporterConstructor,
    timeout: LONG_MS
  })
  const suite = Mocha.Suite.create(mocha.suite, 'group')
  fill({
    suite,
    add: (title, body) => {
      const test = new WaitingTest(title, body as Mocha.Func)
      suite.addTest(test)
      return test
    }
  })
  const results: string[] = []
  await new Promise<void>(resolve => {
    mocha
      .run(() => {
        resolve()
      })
      .on('pass', test => results.push(`passed ${test.title}`))
      .on('pending', test => results.push(`skipped ${test.title}`))
      .on('fail', (test, error: Error) =>
        results.push(`failed ${test.title}: ${error.message}`)
      )
  })
  // Takes its listeners for uncaught errors off this process.
  mocha.dispose()
  return { results, said }
}

describe('a timed-out test’s body', () => {
  it('ends before the hooks and the next test start', async () => {
    const order: string[] = []
    const { results, said } = await play(LONG_MS, ({ suite, add }) => {
      suite.afterEach(() => {
        order.push('afterEach')
      })
      add('slow', async function () {
        await runOut(this)
        await later(100)
        order.push('body end')
      })
      add('next', async () => {
        order.push('next')
      })
    })
    expect(order).deep.equals(['body end', 'afterEach', 'next', 'afterEach'])
    expect(results).deep.equals([`failed slow: ${TIMEOUT}`, 'passed next'])
    expect(said).deep.equals([])
  })

  it('does not replace the timeout with a late rejection, which is told', async () => {
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('slow', async function () {
        await runOut(this)
        throw new Error('late')
      })
      add('bare', async function () {
        await runOut(this)
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- What a library may reject with.
        throw 'no error object'
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([
      `failed slow: ${TIMEOUT}`,
      `failed bare: ${TIMEOUT}`,
      'passed next'
    ])
    expect(said).lengthOf(2)
    expect(said?.[0]).match(
      /^failed after its timeout: group slow\nError: late\n +at /
    )
    expect(said?.[1]).equals(
      "failed after its timeout: group bare\n'no error object'"
    )
  })

  it('has the errors inside a late one told with it', async () => {
    const { said } = await play(LONG_MS, ({ add }) => {
      add('slow', async function () {
        await runOut(this)
        throw new AggregateError([
          new Error('first drawn', { cause: new Error('its cause') }),
          new Error('second drawn')
        ])
      })
    })
    expect(said).lengthOf(1)
    expect(said?.[0]).includes('Error: first drawn')
    expect(said?.[0]).includes('Error: its cause')
    expect(said?.[0]).includes('Error: second drawn')
  })

  it('has an error nothing caught told, and the timeout kept', async () => {
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('slow', async function () {
        await runOut(this)
        // What mocha does with an uncaught error while a test runs.
        const { callback } = this.runnable() as unknown as { callback: Done }
        callback(new Error('uncaught'))
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([`failed slow: ${TIMEOUT}`, 'passed next'])
    expect(said).lengthOf(1)
    expect(said?.[0]).match(
      /^failed after its timeout: group slow\nError: uncaught\n/
    )
  })

  it('tells nothing when it only sets its limit again', async () => {
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('slow', async function () {
        await runOut(this)
        this.timeout(20)
        await later(100)
      })
    })
    expect(results).deep.equals([`failed slow: ${TIMEOUT}`])
    expect(said).deep.equals([])
  })

  it('does not turn the timeout into a skip', async () => {
    let pending: boolean | undefined
    let ranOn = false
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('slow', async function () {
        await runOut(this)
        try {
          this.skip()
          ranOn = true
        } finally {
          pending = this.runnable().pending
        }
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([`failed slow: ${TIMEOUT}`, 'passed next'])
    expect(pending).equals(false)
    expect(ranOn).equals(false)
    expect(said).deep.equals([])
  })

  it('does not turn the timeout into a retry', async () => {
    let runs = 0
    const { results } = await play(LONG_MS, ({ add }) => {
      add('slow', async function () {
        runs++
        await runOut(this)
        this.retries(1)
      })
    })
    expect(results).deep.equals([`failed slow: ${TIMEOUT}`])
    expect(runs).equals(1)
  })

  it('is given up on when it never ends, and its test named', async () => {
    const { results, said } = await play(30, ({ add }) => {
      add('stuck', async function () {
        this.timeout(SHORT_MS)
        await never()
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([`failed stuck: ${TIMEOUT}`, 'passed next'])
    expect(said).deep.equals([
      'still running 30 ms after its timeout, no longer waited for: group stuck'
    ])
  })

  it('is named on stderr when nothing else is asked for', async () => {
    const write = process.stderr.write.bind(process.stderr)
    const written: string[] = []
    process.stderr.write = text => {
      written.push(String(text))
      return true
    }
    try {
      await play(
        30,
        ({ add }) => {
          add('stuck', async function () {
            this.timeout(SHORT_MS)
            await never()
          })
        },
        null
      )
    } finally {
      process.stderr.write = write
    }
    expect(written).includes(
      'still running 30 ms after its timeout, no longer waited for: group stuck\n'
    )
  })

  it('moves mocha on once when it ends after it was given up on', async () => {
    let end = (): void => {}
    let nexts = 0
    const { results, said } = await play(30, ({ add }) => {
      add('stuck', async function () {
        this.timeout(SHORT_MS)
        await new Promise<void>(resolve => {
          end = resolve
        })
      })
      add('next', async () => {
        nexts++
        end()
        await later(50)
      })
      add('last', async () => {})
    })
    expect(results).deep.equals([
      `failed stuck: ${TIMEOUT}`,
      'passed next',
      'passed last'
    ])
    expect(nexts).equals(1)
    expect(said).lengthOf(1)
  })

  it('is given up on when it replaced the global timers', async () => {
    const { setTimeout, clearTimeout } = globalThis
    try {
      const { results, said } = await play(30, ({ add }) => {
        add('stuck', async function () {
          this.timeout(SHORT_MS)
          Object.assign(globalThis, {
            setTimeout: () => 0,
            clearTimeout: () => {}
          })
          await never()
        })
        add('next', async () => {})
      })
      expect(results).deep.equals([`failed stuck: ${TIMEOUT}`, 'passed next'])
      expect(said).lengthOf(1)
    } finally {
      Object.assign(globalThis, { setTimeout, clearTimeout })
    }
  })
})

describe('what a timed-out test’s wait leaves alone', () => {
  it('is on for every test, and for no hook', () => {
    expect(BODY_WAIT_MS).equals(30000)
    expect(Object.hasOwn(Mocha.Test.prototype, 'run')).equals(true)
    const hook = Mocha.Hook.prototype as unknown as { run: Run }
    expect(hook.run).equals(mochaRun)
  })

  it('a test that skips itself before its limit', async () => {
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('at once', function () {
        this.skip()
      })
      add('later', async function () {
        await later(1)
        this.skip()
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([
      'skipped at once',
      'skipped later',
      'passed next'
    ])
    expect(said).deep.equals([])
  })

  it('a hook’s limit, which starts after the wait', async () => {
    const { results } = await play(LONG_MS, ({ suite, add }) => {
      // Done at once: a wait of its own could stall past the limit.
      suite.afterEach('short', () => {})
      limitHooks(suite, 500)
      add('slow', async function () {
        await runOut(this)
        await later(700)
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([`failed slow: ${TIMEOUT}`, 'passed next'])
  })

  it('a hook that never ends, which fails at its own limit', async () => {
    const { results, said } = await play(LONG_MS, ({ suite, add }) => {
      suite.afterEach('stuck', never)
      limitHooks(suite, SHORT_MS)
      add('quick', async () => {})
    })
    expect(results).deep.equals([
      'passed quick',
      `failed "after each" hook: stuck for "quick": ${TIMEOUT}`
    ])
    expect(said).deep.equals([])
  })

  it('a test that fails for another reason while its body runs', () => {
    const error = new Error('another reason')
    const test = new Mocha.Test('test', never)
    const failing: Run = function (done) {
      const { fn } = this as unknown as { fn: () => Promise<void> }
      fn().catch(() => {})
      done(error)
    }
    const told: unknown[] = []
    runToBodyEnd(failing, LONG_MS).call(test, reason => told.push(reason))
    expect(told).lengthOf(1)
    expect(told[0]).equals(error)
    expect(test.fn).equals(never)
  })

  it('a test that passes, with a promise or without', async () => {
    const order: string[] = []
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('promise', async () => {
        order.push('promise')
      })
      add('nothing', () => {
        order.push('nothing')
      })
    })
    expect(order).deep.equals(['promise', 'nothing'])
    expect(results).deep.equals(['passed promise', 'passed nothing'])
    expect(said).deep.equals([])
  })

  it('a timed-out test that takes a callback, which has no promise', async () => {
    const { results, said } = await play(LONG_MS, ({ add }) => {
      add('callback', function (_done) {
        this.timeout(SHORT_MS)
      })
      add('next', async () => {})
    })
    expect(results).deep.equals([`failed callback: ${TIMEOUT}`, 'passed next'])
    expect(said).deep.equals([])
  })

  it('a timed-out test’s own retry, which runs the original function', async () => {
    let runs = 0
    const body: Body = async function () {
      if (runs++ === 0) await runOut(this)
      else this.timeout(LONG_MS)
    }
    let first: Mocha.Test | undefined
    const { results } = await play(LONG_MS, ({ add }) => {
      first = add('again', body)
      first.retries(1)
    })
    expect(results).deep.equals(['passed again'])
    expect(runs).equals(2)
    expect(first?.fn).equals(body)
  })
})
