import { expect } from 'chai'
import { describe, it } from 'mocha'

import { isWaitTimeout, masonPage, type ScriptDevice } from './masonPage'

/** The constructor of async functions: a script body runs as Mason runs it, with await. */
const AsyncFunction = Object.getPrototypeOf(async () => undefined)
  .constructor as new (...params: string[]) => (...args: unknown[]) => unknown

interface PageState {
  href: string
  window: Record<string, unknown>
  readyState: string
  /** Callbacks the page scheduled, run before its next script. */
  timers: Array<() => void>
  reloads: number
  /** How many scripts a reloaded document answers while still loading. */
  loadingFor: number
}

/**
 * A page stand-in: each `evalBrowserScript` runs its script as the body of
 * an async function, as Mason runs it, against this page's `window`,
 * `location` and `document`, and answers its return value as `data`.
 */
function standInPage(href: string): {
  m: ScriptDevice & { openLink: (options: unknown) => Promise<void> }
  state: PageState
  scripts: string[]
  openLinks: unknown[]
} {
  const state: PageState = {
    href,
    window: {},
    readyState: 'complete',
    timers: [],
    reloads: 0,
    loadingFor: 0
  }
  const scripts: string[] = []
  const openLinks: unknown[] = []
  const location = {
    get href() {
      return state.href
    },
    get pathname() {
      return new URL(state.href).pathname
    },
    reload: () => {
      state.window = {}
      state.reloads += 1
      state.readyState = 'loading'
      state.loadingFor = 1
    }
  }
  return {
    state,
    scripts,
    openLinks,
    m: {
      openLink: async options => {
        openLinks.push(options)
      },
      evalBrowserScript: async ({ script }) => {
        for (const timer of state.timers.splice(0)) timer()
        if (state.readyState === 'loading') {
          if (state.loadingFor === 0) state.readyState = 'complete'
          else state.loadingFor -= 1
        }
        scripts.push(script)
        const run = new AsyncFunction(
          'window',
          'location',
          'document',
          'setTimeout',
          script
        )
        try {
          const value = await run(
            state.window,
            location,
            { readyState: state.readyState },
            (callback: () => void) => {
              state.timers.push(callback)
            }
          )
          // A script that answers nothing answers no data, as Mason's step does.
          return {
            data:
              value == null
                ? ''
                : typeof value === 'string'
                  ? value
                  : JSON.stringify(value)
          }
        } catch (error) {
          // As Mason's step fails: the page's error in its message.
          throw new Error(`evalBrowserScript: ${String(error)}`)
        }
      }
    }
  }
}

/** A device that answers each script with the next of `answers` (a thrown Error throws). */
function scriptedDevice(answers: unknown[]): {
  m: ScriptDevice
  scripts: string[]
} {
  const scripts: string[] = []
  return {
    scripts,
    m: {
      evalBrowserScript: async ({ script }) => {
        scripts.push(script)
        const answer = answers.shift()
        if (answer instanceof Error) throw answer
        return answer
      }
    }
  }
}

/** An injected clock that sleep moves on. */
function clock(): {
  now: () => number
  sleep: (ms: number) => Promise<void>
  slept: number[]
} {
  let at = 1000
  const slept: number[] = []
  return {
    slept,
    now: () => at,
    sleep: async ms => {
      slept.push(ms)
      at += ms
    }
  }
}

const value = (v: unknown): { data: string } => ({
  data: JSON.stringify({ value: v })
})

describe('masonPage', function () {
  describe('evaluate', function () {
    it('U7 sends one evalBrowserScript with a no-op __name, the source and the JSON arguments, and answers the parsed value', async function () {
      const page = standInPage('https://stack.example.test/')
      const web = masonPage(page.m)
      const answer = await web.evaluate(
        (a: number, b: { n: number }) => a + b.n,
        2,
        { n: 3 }
      )
      expect(answer).equals(5)
      expect(page.scripts).to.have.length(1)
      const [script] = page.scripts
      expect(script.startsWith('const __name = (target) => target;\n')).equals(
        true
      )
      expect(script).includes('(...[2,{"n":3}])')
      expect(script).includes('return JSON.stringify({ value: await (')
    })

    it('U10 evaluates a string as an expression, sent as a function answering it, and a function as before', async function () {
      const page = standInPage('https://stack.example.test/')
      const web = masonPage(page.m)
      expect(await web.evaluate('(() => 2 + 3)()')).equals(5)
      expect(page.scripts).to.have.length(1)
      expect(page.scripts[0]).includes(
        'await (() => (\n(() => 2 + 3)()\n))(...[])'
      )
      // A string takes no arguments, as puppeteer's does.
      const scripted = scriptedDevice([value('ok')])
      const typed = masonPage(scripted.m) as unknown as {
        evaluate: (fn: string, ...args: unknown[]) => Promise<unknown>
      }
      expect(await typed.evaluate('location.href', 7)).equals('ok')
      expect(scripted.scripts[0]).includes(
        'await (() => (\nlocation.href\n))(...[])'
      )
      // A trailing line comment, which puppeteer's string evaluate accepts, leaves the closing paren alone.
      expect(await web.evaluate('location.href // the tab')).equals(
        'https://stack.example.test/'
      )
      // A function still sends its own source with its arguments.
      expect(await web.evaluate((n: number) => n * 2, 4)).equals(8)
      expect(page.scripts[2]).includes('(...[4])')
      expect(page.scripts[2]).not.includes('() => (\n(n')
    })

    it('U10 says what a string expression the page could not run threw', async function () {
      const page = standInPage('https://stack.example.test/')
      const web = masonPage(page.m)
      const error = await web.evaluate('missingThing.value').then(
        () => undefined,
        (failure: unknown) => failure as Error
      )
      expect(error?.message).match(/^web\.evaluate: .*missingThing/)
    })

    it('U7 evaluates a function whose source a keep-names transform wrapped in __name', async function () {
      // As esbuild's keepNames writes it: __name is defined by the bundle, never by the page.
      // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
      const wrapped = new Function(
        'return function (a, b) { const add = __name((x, y) => x + y, "add"); return add(a, b) }'
      )() as (a: number, b: number) => number
      expect(wrapped.toString()).includes('__name(')
      expect(() => wrapped(1, 2)).throws(/__name/)
      const page = standInPage('https://stack.example.test/')
      expect(await masonPage(page.m).evaluate(wrapped, 1, 2)).equals(3)
    })

    it('U8 answers undefined for a function that answers nothing, and objects and arrays whole', async function () {
      const page = standInPage('https://stack.example.test/')
      const web = masonPage(page.m)
      // Answers nothing: its JSON reply has no value.
      const touch = (): unknown => {
        ;(window as any).touched = true
        return undefined
      }
      expect(await web.evaluate(touch)).equals(undefined)
      expect(page.state.window.touched).equals(true)
      expect(await web.evaluate(() => null)).equals(null)
      expect(
        await web.evaluate(async () => ({ keys: [{ id: 'k1' }], n: 2 }))
      ).deep.equals({ keys: [{ id: 'k1' }], n: 2 })
      expect(await web.evaluate(() => [1, 'two', [3]])).deep.equals([
        1,
        'two',
        [3]
      ])
      expect(await web.evaluate(() => '')).equals('')
    })

    it("U9 throws on an empty or non-JSON answer, and names Mason's message when the step fails", async function () {
      const device = scriptedDevice([
        { data: '' },
        { data: 'not json' },
        { data: '[1]' },
        undefined,
        new Error('evalBrowserScript: TypeError: x is not a function')
      ])
      const web = masonPage(device.m)
      const failures: string[] = []
      for (let i = 0; i < 5; i++) {
        failures.push(
          String(await web.evaluate(() => 1).catch((error: unknown) => error))
        )
      }
      expect(failures).deep.equals([
        'Error: web.evaluate: the page answered ""',
        'Error: web.evaluate: the page answered "not json"',
        'Error: web.evaluate: the page answered "[1]"',
        'Error: web.evaluate: the page answered undefined',
        'Error: web.evaluate: evalBrowserScript: TypeError: x is not a function'
      ])
      const page = standInPage('https://stack.example.test/')
      const thrown = await masonPage(page.m)
        .evaluate(() => {
          throw new Error('the page threw')
        })
        .catch((error: unknown) => error)
      expect(String(thrown)).equals(
        'Error: web.evaluate: evalBrowserScript: Error: the page threw'
      )
    })
  })

  describe('waitFor', function () {
    it('U10 polls until the predicate is truthy, passing its arguments, on the injected clock', async function () {
      const time = clock()
      const device = scriptedDevice([value(false), value(0), value('/p/1')])
      const web = masonPage(device.m, time)
      const answer = await web.waitFor(
        (expected: string) =>
          location.pathname === expected ? location.pathname : false,
        { pollMs: 100 },
        '/p/1'
      )
      expect(answer).equals('/p/1')
      expect(device.scripts).to.have.length(3)
      for (const script of device.scripts) {
        expect(script).includes('(...["/p/1"])')
        expect(script).includes('location.pathname === expected')
      }
      expect(time.slept).deep.equals([100, 100])

      const defaults = clock()
      const later = scriptedDevice([value(null), value(true)])
      expect(await masonPage(later.m, defaults).waitFor(() => true)).equals(
        true
      )
      expect(defaults.slept).deep.equals([250])
    })

    it('U10 reads a page that changes between polls', async function () {
      const time = clock()
      const page = standInPage('https://stack.example.test/players/12')
      const web = masonPage(page.m, {
        now: time.now,
        sleep: async ms => {
          await time.sleep(ms)
          page.state.href = 'https://stack.example.test/players/p_abc'
        }
      })
      await web.waitFor(
        (expected: string) => location.pathname === expected,
        { timeout: 60000 },
        '/players/p_abc'
      )
      expect(page.scripts).to.have.length(2)
      expect(time.slept).deep.equals([250])
    })

    it('U11 counts a throwing evaluation as not yet, and at the deadline names the predicate, the timeout and the last error', async function () {
      const time = clock()
      const recovering = scriptedDevice([
        new Error('Execution context was destroyed'),
        value(true)
      ])
      expect(
        await masonPage(recovering.m, time).waitFor(() => document.readyState)
      ).equals(true)

      const late = clock()
      const never = scriptedDevice([
        value(false),
        new Error('Execution context was destroyed'),
        value(false),
        new Error('Cannot find context'),
        value(false)
      ])
      const error = await masonPage(never.m, late)
        .waitFor(() => location.hash === '#ready', {
          timeout: 1000,
          pollMs: 300
        })
        .catch((caught: unknown) => caught)
      expect(String(error)).matches(
        /^Error: web\.waitFor: \(\) => location\.hash === .#ready. was not true within 1000 ms \(last error: web\.evaluate: Cannot find context\)$/
      )
      // 300, 300, 300, then the 100 left to the deadline: five evaluations in all.
      expect(late.slept).deep.equals([300, 300, 300, 100])
      expect(never.scripts).to.have.length(5)

      const quiet = clock()
      const falsy = scriptedDevice([value(false), value(false)])
      const timedOut = await masonPage(falsy.m, quiet)
        .waitFor(() => false, { timeout: 250 })
        .catch((caught: unknown) => caught)
      expect(String(timedOut)).equals(
        'Error: web.waitFor: () => false was not true within 250 ms'
      )
    })
  })

  describe('waitFor running out', function () {
    /** What a wait of 500 ms, polling every 250, throws when its polls get `answers`. */
    async function ranOut(answers: unknown[]): Promise<unknown> {
      return await masonPage(scriptedDevice(answers).m, clock())
        .waitFor(() => false, { timeout: 500 })
        .catch((caught: unknown) => caught)
    }

    it('is a WaitTimeout with no lastError when its last poll answered', async function () {
      const error: any = await ranOut([value(false), value(false), value(0)])
      expect(isWaitTimeout(error)).equals(true)
      expect(error).instanceOf(Error)
      expect(error.lastError).equals(undefined)
      expect(String(error)).equals(
        'Error: web.waitFor: () => false was not true within 500 ms'
      )
    })

    it("carries its last poll's error, in the message too", async function () {
      const error: any = await ranOut([
        value(false),
        value(false),
        new Error('Cannot find context')
      ])
      expect(isWaitTimeout(error)).equals(true)
      expect(String(error.lastError)).equals(
        'Error: web.evaluate: Cannot find context'
      )
      expect(String(error)).equals(
        'Error: web.waitFor: () => false was not true within 500 ms (last error: web.evaluate: Cannot find context)'
      )
    })

    it('forgets the error of an early poll once a later one answers, but still names it', async function () {
      const error: any = await ranOut([
        new Error('Execution context was destroyed'),
        value(false),
        value(false)
      ])
      expect(isWaitTimeout(error)).equals(true)
      expect(error.lastError).equals(undefined)
      expect(String(error)).equals(
        'Error: web.waitFor: () => false was not true within 500 ms (last error: web.evaluate: Execution context was destroyed)'
      )
    })

    it('keeps the earlier error when the last poll goes unanswered', async function () {
      let asked = 0
      const m = {
        evalBrowserScript: async () => {
          asked++
          if (asked === 1) throw new Error('Cannot find context')
          return await new Promise<never>(() => undefined)
        }
      }
      const error: any = await masonPage(m, { ...clock(), pollFloorMs: 20 })
        .waitFor(() => false, { timeout: 10, pollMs: 5 })
        .catch((caught: unknown) => caught)
      expect(isWaitTimeout(error)).equals(true)
      expect(String(error.lastError)).equals(
        'Error: web.evaluate: Cannot find context'
      )
    })

    it('is told apart from any other error', async function () {
      const silent = {
        evalBrowserScript: async () => await new Promise<never>(() => undefined)
      }
      const unanswered = await masonPage(silent, { evaluateTimeoutMs: 10 })
        .evaluate(() => 1)
        .catch((caught: unknown) => caught)
      expect(String(unanswered)).contains('did not answer within 10 ms')
      for (const other of [
        unanswered,
        new Error('web.waitFor: () => false was not true within 500 ms'),
        undefined
      ])
        expect(isWaitTimeout(other)).equals(false)
    })
  })

  describe('waitFor deadline', function () {
    it('U11 ends when the page never answers an evaluation, naming it, and evaluate alone gives up at its own bound', async function () {
      let asked = 0
      const stalled = {
        evalBrowserScript: async () => {
          asked++
          return await new Promise<never>(() => undefined)
        }
      }
      const page = masonPage(stalled, {
        ...clock(),
        pollFloorMs: 20,
        evaluateTimeoutMs: 30
      })
      const error = await page
        .waitFor(async () => await fetch('/slow'), { timeout: 10 })
        .catch((caught: unknown) => caught)
      expect(String(error)).matches(
        /^Error: web\.waitFor: .* was not true within 10 ms \(last error: web\.evaluate: the page did not answer within 20 ms\)$/
      )
      expect(asked).equals(1)
      expect(
        String(await page.evaluate(() => 1).catch((caught: unknown) => caught))
      ).equals('Error: web.evaluate: the page did not answer within 30 ms')
    })

    it('U11 keeps the error an earlier poll gave when the last poll goes unanswered', async function () {
      let asked = 0
      const flaky = {
        evalBrowserScript: async () => {
          asked++
          if (asked === 1) throw new Error('Cannot find context')
          return await new Promise<never>(() => undefined)
        }
      }
      const error = await masonPage(flaky, { ...clock(), pollFloorMs: 20 })
        .waitFor(() => document.readyState === 'complete', {
          timeout: 10,
          pollMs: 5
        })
        .catch((caught: unknown) => caught)
      expect(String(error)).matches(
        /\(last error: web\.evaluate: Cannot find context\)$/
      )
      expect(asked).equals(2)
    })

    it('U11 gives a poll that answers after a macrotask its answer, even the one at the deadline', async function () {
      const time = clock()
      const answers = [
        new Error('ReferenceError: _optionalChain is not defined'),
        value(false),
        value(false)
      ]
      const late = {
        evalBrowserScript: async () =>
          await new Promise((resolve, reject) => {
            setTimeout(() => {
              const answer = answers.shift()
              if (answer instanceof Error) reject(answer)
              else resolve(answer)
            }, 5)
          })
      }
      const error = await masonPage(late, { ...time, pollFloorMs: 1000 })
        .waitFor(() => false, { timeout: 600, pollMs: 300 })
        .catch((caught: unknown) => caught)
      expect(String(error)).matches(
        /last error: web\.evaluate: ReferenceError: _optionalChain is not defined \(the function passed to web uses/
      )
      expect(time.slept).deep.equals([300, 300])
      expect(answers).to.have.length(0)
    })

    it('U11 hands Mason the time left, at least the poll floor, as the step timeout of each evaluation, and evaluate its own bound', async function () {
      const steps: Array<{ script: string; timeout?: number }> = []
      const m = {
        evalBrowserScript: async (step: {
          script: string
          timeout?: number
        }) => {
          steps.push(step)
          return value(steps.length === 3)
        }
      }
      const page = masonPage(m, { ...clock(), pollFloorMs: 500 })
      expect(
        await page.waitFor(() => true, { timeout: 1000, pollMs: 300 })
      ).equals(true)
      expect(steps.map(step => step.timeout)).deep.equals([1000, 700, 500])
      await page.evaluate(() => 1)
      expect(steps[3].timeout).equals(60000)
    })

    it('U9 names ?. and ?? when the page lacks the helper the spec transform made of them', async function () {
      const helper = scriptedDevice([
        new Error(
          'evalBrowserScript: ReferenceError: _asyncNullishCoalesce is not defined'
        )
      ])
      const error = await masonPage(helper.m, clock())
        .evaluate(() => 1)
        .catch((caught: unknown) => caught)
      expect(String(error)).matches(
        /_asyncNullishCoalesce is not defined \(the function passed to web uses \?\. or \?\?/
      )
    })
  })

  describe('url and reload', function () {
    it('U12 url answers location.href through evaluate', async function () {
      const page = standInPage(
        'https://stack.example.test/players/1?tab=stats#stats'
      )
      expect(await masonPage(page.m).url()).equals(
        'https://stack.example.test/players/1?tab=stats#stats'
      )
      expect(page.scripts).to.have.length(1)
      expect(page.scripts[0]).includes('location.href')
    })

    it('U12 reload schedules location.reload in the page, never openLink, and waits for a new complete document', async function () {
      const time = clock()
      const page = standInPage(
        'https://stack.example.test/players/1?tab=stats#stats'
      )
      // The old document's own state: gone once it reloads.
      page.state.window.kept = 'old'
      const web = masonPage(page.m, time)
      await web.reload()
      expect(page.openLinks).deep.equals([])
      expect(page.state.reloads).equals(1)
      expect(page.state.readyState).equals('complete')
      expect(page.state.window.kept).equals(undefined)
      expect(page.state.href).equals(
        'https://stack.example.test/players/1?tab=stats#stats'
      )
      const [first, ...polls] = page.scripts
      expect(first).includes('__masonReload = marker')
      expect(first).includes('location.reload()')
      expect(first).includes('setTimeout(')
      // The fresh document was still loading at the first poll, complete at the second.
      expect(polls).to.have.length(2)
      for (const poll of polls) {
        expect(poll).includes('__masonReload !== marker')
        expect(poll).includes("document.readyState === 'complete'")
      }
      expect(time.slept).deep.equals([250])
    })

    it('U12 reload waits while the old document still answers with its marker', async function () {
      const time = clock()
      const page = standInPage('https://stack.example.test/#top')
      const web = masonPage(page.m, time)
      // The page's timer fires only after two polls: until then the old document answers.
      const original = page.m.evalBrowserScript
      let calls = 0
      page.m.evalBrowserScript = async step => {
        calls += 1
        if (calls > 1 && calls <= 3) {
          const held = page.state.timers.splice(0)
          try {
            return await original(step)
          } finally {
            page.state.timers.push(...held)
          }
        }
        return await original(step)
      }
      await web.reload()
      expect(page.state.reloads).equals(1)
      expect(page.openLinks).deep.equals([])
      // Two polls saw the marker, the third the loading document, the fourth a complete one.
      expect(calls).equals(5)
      expect(time.slept).deep.equals([250, 250, 250])
    })
  })
})
