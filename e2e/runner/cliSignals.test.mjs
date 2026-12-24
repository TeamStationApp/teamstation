import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { exitOnDrain, main, stopOnSignals } from './cli.mjs'
import { HeldReleases, SIGNAL_REPEAT_WINDOW_MS } from './held.mjs'
import {
  fakeInstalledMason,
  fakeLeases,
  meshDevice,
  PRINCIPAL,
  startFakeTarget
} from './test/fakes.mjs'
import { TEST_SITE } from './test/useTestSite.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLI = join(HERE, 'cli.mjs')
const ROOT = join(HERE, '..', '..')
const FIXTURE = join(HERE, 'test', 'fixtures', 'camera-role.e2e.ts')
const TARGET = {
  origin: 'https://mason.test',
  key: 'mason-key-value-31',
  source: 'MASON_API_KEY'
}

describe("a lone run's signals, in process", () => {
  let dir
  let said
  let signals
  let exits
  const say = line => said.push(line)
  const exit = code => exits.push(code)

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-signals-'))
    said = []
    signals = new EventEmitter()
    exits = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** What runOne tells the handler: its id, directory and target, and its stop's result.json. */
  const runView = (target = TARGET) => ({
    runId: 'r7',
    runDir: dir,
    target,
    stopped: signal =>
      writeFileSync(
        join(dir, 'result.json'),
        JSON.stringify({ status: 'blocked', reason: `stopped by ${signal}` })
      )
  })

  it('releases what the run holds, then the leases still labelled with its id under its principal, writes result.json and exits 143', async () => {
    const held = new HeldReleases()
    held.add(async () => say('the run let go of its lease by id'))
    held.principal = PRINCIPAL
    const leases = fakeLeases(
      [
        {
          id: 'in-flight',
          device: 'IPHONE1@node-m',
          holder: PRINCIPAL,
          label: 'e2e-run r7 lane @node-m'
        },
        {
          id: 'another-run',
          device: 'IPHONE2@node-m',
          holder: PRINCIPAL,
          label: 'e2e-run r70 lane @node-m'
        },
        {
          id: 'another-principal',
          device: 'IPHONE3@node-m',
          holder: 'key:other',
          label: 'e2e-run r7 lane @node-m'
        }
      ],
      { origin: TARGET.origin }
    )
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      fetchFn: leases.fetchFn
    })
    stop.onRun(runView())
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await stop.done(), 143)
    assert.deepEqual(exits, [143])
    assert.equal(held.stopped, true)
    assert.deepEqual(said.slice(0, 2), [
      'SIGTERM: the run stops, releasing what it holds',
      'the run let go of its lease by id'
    ])
    assert.ok(
      said.includes(
        'released IPHONE1@node-m, which e2e-run r7 lane @node-m still held on Mason'
      )
    )
    assert.deepEqual(
      leases.calls
        .filter(call => call.method === 'DELETE')
        .map(call => call.path),
      ['/api/v2/test-devices/leases/in-flight']
    )
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')),
      { status: 'blocked', reason: 'stopped by SIGTERM' }
    )
    assert.equal(
      said.at(-1),
      `result: ${join(dir, 'result.json')} (blocked: stopped by SIGTERM; exit 143)`
    )
    stop.off()
    assert.equal(signals.listenerCount('SIGTERM'), 0)
  })

  it('stops for SIGHUP, a closed terminal or tmux session, as for SIGTERM, and exits 129', async () => {
    const held = new HeldReleases()
    held.add(async () => say('the run let go of its lease by id'))
    const stop = stopOnSignals({ held, signals, exit, say })
    stop.onRun(runView())
    signals.emit('SIGHUP', 'SIGHUP')
    assert.equal(await stop.done(), 129)
    assert.deepEqual(exits, [129])
    assert.equal(held.stopped, true)
    assert.equal(said[0], 'SIGHUP: the run stops, releasing what it holds')
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')),
      { status: 'blocked', reason: 'stopped by SIGHUP' }
    )
    stop.off()
    assert.equal(signals.listenerCount('SIGHUP'), 0)
  })

  it("exits 130 only once a slow release in flight is done, and with the run's own code when it had reported before the signal", async () => {
    const held = new HeldReleases()
    let letGo
    held.add(async () => await new Promise(resolve => (letGo = resolve)))
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      release: async () => ({ released: [], refused: [] })
    })
    stop.onRun(runView())
    signals.emit('SIGINT', 'SIGINT')
    for (let i = 0; i < 20; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(exits, [])
    letGo()
    assert.equal(await stop.done(), 130)
    assert.deepEqual(exits, [130])
    stop.off()
    // A run that had written its own report before the signal: its result stays, and its code is the exit.
    const finished = stopOnSignals({
      held: new HeldReleases(),
      signals,
      exit,
      say,
      release: async () => ({ released: [], refused: [] })
    })
    finished.onRun({ ...runView(), stopped: () => 1 })
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await finished.done(), 1)
    assert.deepEqual(exits, [130, 1])
    assert.equal(
      said.at(-1),
      `result: ${join(dir, 'result.json')} (the run had finished before SIGTERM; exit 1)`
    )
    finished.off()
  })

  it('exits at once on a second signal, and asks Mason once the grace is over when a release hangs', async () => {
    const held = new HeldReleases()
    held.add(async () => await new Promise(() => {}))
    let wake
    const sleep = async ms => {
      said.push(`waited ${ms} ms`)
      await new Promise(resolve => (wake = resolve))
    }
    const asked = []
    const release = async options => {
      asked.push(options)
      return {
        released: [],
        refused: [
          { device: 'IPHONE1@node-m', label: 'e2e-run r7 x', status: 500 }
        ]
      }
    }
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      sleep,
      graceMs: 5000,
      release
    })
    stop.onRun(runView())
    signals.emit('SIGINT', 'SIGINT')
    await new Promise(resolve => setImmediate(resolve))
    // The first stop still waits on the run: a second signal exits now, with its own code.
    signals.emit('SIGTERM', 'SIGTERM')
    assert.deepEqual(exits, [143])
    assert.ok(said.includes('SIGTERM again: exiting now'))
    wake()
    assert.equal(await stop.done(), 130)
    assert.deepEqual(exits, [143, 130])
    assert.ok(said.includes('waited 5000 ms'))
    assert.ok(
      said.includes(
        'the run did not let go of what it holds within 5 s: Mason is asked to'
      )
    )
    assert.deepEqual(asked, [
      {
        target: TARGET,
        prefix: 'e2e-run r7 ',
        principal: undefined,
        fetchFn: fetch
      }
    ])
    assert.ok(
      said.includes(
        'Mason answered 500 releasing IPHONE1@node-m (e2e-run r7 x); left as it is'
      )
    )
    assert.ok(said.includes('Mason: no lease of this run left'))
    stop.off()
  })

  it('lets a stack teardown under way finish past the grace before it exits, up to its own limit', async () => {
    const held = new HeldReleases()
    let tornDown
    const teardown = new Promise(resolve => (tornDown = resolve))
    held.add(async () => {
      held.noteTeardown(teardown)
      await teardown
    })
    // The grace runs out at once; the teardown's own limit never does.
    const sleep = async ms =>
      ms === 5000 ? undefined : await new Promise(() => {})
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      sleep,
      graceMs: 5000,
      teardownGraceMs: 600_000,
      release: async () => ({ released: [], refused: [] })
    })
    stop.onRun(runView())
    signals.emit('SIGINT', 'SIGINT')
    for (let i = 0; i < 20; i++)
      await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(exits, [])
    assert.ok(
      said.includes(
        'a stack teardown is under way: waiting for it, up to 10 min more (a second signal exits now)'
      ),
      said.join('\n')
    )
    tornDown()
    assert.equal(await stop.done(), 130)
    assert.deepEqual(exits, [130])
    stop.off()
    // One that does not end within its limit: the stop exits, naming it.
    const stuck = new HeldReleases()
    stuck.add(async () => {
      const never = new Promise(() => {})
      stuck.noteTeardown(never)
      await never
    })
    const late = stopOnSignals({
      held: stuck,
      signals,
      exit,
      say,
      sleep: async () => {},
      graceMs: 5000,
      teardownGraceMs: 60_000,
      release: async () => ({ released: [], refused: [] })
    })
    late.onRun(runView())
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await late.done(), 143)
    assert.ok(
      said.includes(
        'the stack teardown did not end within 1 min: the reaper takes down what its ledger names'
      )
    )
    late.off()
  })

  it('names an unanswered attach and a stack teardown each as what it is, and blames the stack alone for not ending', async () => {
    const held = new HeldReleases()
    const attach = 'an attach to IPHONE1@node-m is not answered yet: waiting'
    held.add(async () => {
      held.noteTeardown(new Promise(() => {}))
      held.noteTeardown(new Promise(() => {}), attach)
      await new Promise(() => {})
    })
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      sleep: async () => {},
      teardownGraceMs: 60_000,
      release: async () => ({ released: [], refused: [] })
    })
    stop.onRun(runView())
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await stop.done(), 143)
    stop.off()
    assert.deepEqual(
      said.filter(line => /attach|stack/.test(line)),
      [
        'a stack teardown is under way: waiting for it, up to 1 min more (a second signal exits now)',
        `${attach} (a second signal exits now)`,
        'the stack teardown did not end within 1 min: the reaper takes down what its ledger names'
      ]
    )
  })

  it('takes the same signal again within the repeat window as the same stop: a terminal Ctrl-C that npm passes on', async () => {
    const held = new HeldReleases()
    held.add(async () => {
      // The run lets go after npm's copy of the SIGINT has arrived.
      await new Promise(resolve => setTimeout(resolve, 30))
      say('the run let go of its lease by id')
    })
    held.principal = PRINCIPAL
    const leases = fakeLeases(
      [
        {
          id: 'in-flight',
          device: 'IPHONE1@node-m',
          holder: PRINCIPAL,
          label: 'e2e-run r7 lane @node-m'
        }
      ],
      { origin: TARGET.origin }
    )
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      fetchFn: leases.fetchFn
    })
    stop.onRun(runView())
    signals.emit('SIGINT', 'SIGINT')
    await new Promise(resolve => setTimeout(resolve, 10))
    signals.emit('SIGINT', 'SIGINT')
    assert.deepEqual(exits, [])
    assert.ok(
      said.includes('SIGINT again within 1 s: the same stop, still releasing')
    )
    assert.equal(await stop.done(), 130)
    assert.deepEqual(exits, [130])
    assert.ok(!said.includes('SIGINT again: exiting now'))
    assert.ok(said.includes('the run let go of its lease by id'))
    assert.deepEqual(
      leases.calls
        .filter(call => call.method === 'DELETE')
        .map(call => call.path),
      ['/api/v2/test-devices/leases/in-flight']
    )
    assert.deepEqual(
      JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')),
      { status: 'blocked', reason: 'stopped by SIGINT' }
    )
    stop.off()
  })

  it('exits at once on the same signal again once the repeat window is over', async () => {
    let clock = 0
    const held = new HeldReleases()
    held.add(async () => await new Promise(() => {}))
    const stop = stopOnSignals({
      held,
      signals,
      exit,
      say,
      now: () => clock,
      sleep: async () => await new Promise(() => {}),
      release: async () => assert.fail('the stop never got that far')
    })
    stop.onRun(runView())
    signals.emit('SIGINT', 'SIGINT')
    clock = SIGNAL_REPEAT_WINDOW_MS - 1
    signals.emit('SIGINT', 'SIGINT')
    assert.deepEqual(exits, [])
    clock = SIGNAL_REPEAT_WINDOW_MS
    signals.emit('SIGINT', 'SIGINT')
    assert.deepEqual(exits, [130])
    assert.ok(said.includes('SIGINT again: exiting now'))
    assert.equal(SIGNAL_REPEAT_WINDOW_MS, 1_000)
    stop.off()
  })

  it('says a release that fails, asks no Mason without a target, and exits before the run began with nothing to write', async () => {
    const held = new HeldReleases()
    held.add(async () => {
      throw new Error('the hub hung up')
    })
    const release = async () => assert.fail('no target, no Mason')
    const stop = stopOnSignals({ held, signals, exit, say, release })
    stop.onRun(runView(undefined))
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await stop.done(), 143)
    assert.ok(
      said.includes("releasing the run's devices failed: the hub hung up")
    )
    stop.off()
    // A signal before runOne said anything: nothing to write, the exit all the same.
    const early = stopOnSignals({
      held: new HeldReleases(),
      signals,
      exit,
      say,
      release: async () => assert.fail('no run, no Mason')
    })
    rmSync(join(dir, 'result.json'))
    signals.emit('SIGINT', 'SIGINT')
    assert.equal(await early.done(), 130)
    assert.equal(existsSync(join(dir, 'result.json')), false)
    early.off()
    // Mason failing the release by label is said, and the stop goes on.
    const failing = stopOnSignals({
      held: new HeldReleases(),
      signals,
      exit,
      say,
      release: async () => {
        throw new Error(
          'Mason answered GET /api/v2/test-devices/leases with 502'
        )
      }
    })
    failing.onRun(runView())
    signals.emit('SIGTERM', 'SIGTERM')
    assert.equal(await failing.done(), 143)
    assert.ok(
      said.includes(
        "releasing this run's Mason leases failed: Mason answered GET /api/v2/test-devices/leases with 502"
      )
    )
    failing.off()
  })

  it('waits for the stop when the run ends while a signal stops it, and removes its handlers after a run', async () => {
    let exited
    const done = new Promise(resolve => (exited = resolve))
    // The run's own harness error (its file is in no checkout) ends it while the stop is under way; main answers the stop's code.
    // HOME is the test's directory, so the run's result is written there.
    const deps = {
      signals,
      exit: code => exited(code),
      print: say,
      run: {
        env: { HOME: dir },
        readStdin: () => {
          signals.emit('SIGINT', 'SIGINT')
          return '{}'
        }
      }
    }
    const code = await main(
      ['run', join(dir, 'x.e2e.ts'), '--secrets', '-'],
      deps
    )
    assert.equal(code, 130)
    assert.equal(await done, 130)
    assert.equal(signals.listenerCount('SIGINT'), 0)
    // A run no signal stopped answers its own code, its handlers gone.
    assert.equal(
      await main(['run', join(dir, 'x.e2e.ts'), '--secrets', '-'], {
        signals,
        exit,
        print: say,
        run: { env: { HOME: dir }, readStdin: () => '{}' }
      }),
      3
    )
    assert.ok(
      said.some(line =>
        line.endsWith(
          'is in no TeamStation checkout: no e2e/core/harness.ts above it'
        )
      )
    )
    assert.equal(signals.listenerCount('SIGTERM'), 0)
    assert.deepEqual(exits, [])
  })
})

describe('a lone run whose event loop drains (exitOnDrain)', () => {
  it('sets exit code 3 before it awaits a release, so a release that never settles still ends 3', async () => {
    const codes = []
    const exits = []
    const events = new EventEmitter()
    exitOnDrain({
      held: { releaseAll: () => new Promise(() => {}) },
      events,
      exit: code => exits.push(code),
      say: () => {},
      runDirOf: () => undefined,
      setExitCode: code => codes.push(code)
    })
    events.emit('beforeExit', 0)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(codes, [3])
    assert.deepEqual(exits, [])
    // The loop drains again with the release still pending: nothing more, and the process ends 3.
    events.emit('beforeExit', 3)
    assert.deepEqual(codes, [3])
  })

  it('still lets go and exits 3, saying so, when its result.json cannot be written', async () => {
    const said = []
    const exits = []
    const events = new EventEmitter()
    const released = []
    // A run directory that is not there: the write fails.
    const runDir = join(tmpdir(), `e2e-drain-gone-${process.pid}`, 'run')
    exitOnDrain({
      held: { releaseAll: async () => released.push('all') },
      events,
      exit: code => exits.push(code),
      say: line => said.push(line),
      runDirOf: () => runDir
    })
    events.emit('beforeExit', 0)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(released, ['all'])
    assert.deepEqual(exits, [3])
    assert.ok(
      said.some(line =>
        line.startsWith(`writing ${join(runDir, 'result.json')} failed: `)
      ),
      said.join('\n')
    )
  })

  it('names the result.json not written, writes a harness-error one in its place, lets go of what the run holds, exits 3 once, and is removed by off', async () => {
    const said = []
    const exits = []
    const events = new EventEmitter()
    const released = []
    const held = { releaseAll: async () => released.push('all') }
    const runDir = mkdtempSync(join(tmpdir(), 'e2e-drain-run-'))
    const drained = exitOnDrain({
      held,
      events,
      exit: code => exits.push(code),
      say: line => said.push(line),
      runDirOf: () => runDir,
      resultOf: () => ({ scenario: 'sees-camera', surface: 'ios-app' })
    })
    events.emit('beforeExit')
    // The release it began schedules work; its own drain fires the event again.
    events.emit('beforeExit')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(said, [
      `harness-error: the run ended without writing ${join(runDir, 'result.json')}: the scenario awaited something nothing was left to settle (exit 3)`
    ])
    assert.deepEqual(released, ['all'])
    assert.deepEqual(exits, [3])
    // The harness-error in the report's place.
    assert.deepEqual(
      JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8')),
      {
        scenario: 'sees-camera',
        surface: 'ios-app',
        status: 'harness-error',
        reason:
          'the run ended without writing result.json: the scenario awaited something nothing was left to settle; the runner wrote this one',
        runner: { runDir }
      }
    )
    drained.off()
    assert.equal(events.listenerCount('beforeExit'), 0)
    rmSync(runDir, { recursive: true, force: true })
  })

  it('says so when the run had no directory yet, and when its release fails, and still exits 3', async () => {
    const said = []
    const exits = []
    const events = new EventEmitter()
    exitOnDrain({
      held: {
        releaseAll: async () => {
          throw new Error('the hub is away')
        }
      },
      events,
      exit: code => exits.push(code),
      say: line => said.push(line),
      runDirOf: () => undefined
    })
    events.emit('beforeExit')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(said, [
      'harness-error: the run ended without writing its result.json: the scenario awaited something nothing was left to settle (exit 3)',
      "releasing the run's devices failed: the hub is away"
    ])
    assert.deepEqual(exits, [3])
  })
})

describe('a lone run whose scenario never settles, in a child process', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-drain-child-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('exits 3, not 0, naming the result.json it did not write and writing a harness-error one, when nothing is left to settle what the scenario awaits', async () => {
    const target = await startFakeTarget({
      site: TEST_SITE,
      devices: [meshDevice('PHONE1', { features: ['camera'] })]
    })
    try {
      writeFileSync(
        join(dir, 'harness.cjs'),
        `exports.normalizedNeeds = spec => ({ id: spec.id, stack: spec.stack, services: spec.services, fixtures: spec.fixtures, apps: spec.apps, secrets: spec.secrets, surfaces: spec.surfaces, scenarios: Object.keys(spec.scenarios), manual: spec.manual })
exports.handoffProblem = () => undefined
exports.runScenario = async () => {
  await new Promise(() => {})
}
`
      )
      const bin = fakeInstalledMason(join(dir, 'mason'))
      const runDir = join(dir, 'run')
      const child = spawn(
        process.execPath,
        [
          CLI,
          'run',
          FIXTURE,
          '--harness',
          join(dir, 'harness.cjs'),
          '--surface',
          'ios-app',
          '--run-dir',
          runDir,
          '--secrets',
          '-'
        ],
        {
          env: {
            ...process.env,
            HOME: dir,
            MASON_URL: target.url,
            MASON_API_KEY: 'mason-key-value-78',
            MASON_CONFIG: join(dir, 'none.json'),
            MASON_CLI_BIN: bin
          }
        }
      )
      child.stdin.end(
        JSON.stringify({
          digitalocean: 'do-token-value-13',
          testingSpace: 'access-value-5:secret-value-6'
        })
      )
      let out = ''
      child.stdout.on('data', chunk => (out += chunk))
      child.stderr.on('data', chunk => (out += chunk))
      const code = await new Promise(resolve => child.on('exit', resolve))
      assert.equal(code, 3, out)
      assert.match(
        out,
        new RegExp(
          `harness-error: the run ended without writing ${join(runDir, 'result.json').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`
        )
      )
      const written = JSON.parse(
        readFileSync(join(runDir, 'result.json'), 'utf8')
      )
      assert.deepEqual(
        [written.status, written.surface, written.runner.runDir],
        ['harness-error', 'ios-app', runDir]
      )
      // The spec's one scenario, resolved without --scenario, as a settled run's result.json names it.
      assert.match(written.scenario, /^[^#]+#[^#]+$/)
      // What the run held is let go of.
      assert.deepEqual(target.leases, [])
    } finally {
      await target.close()
    }
  })
})

describe("a lone run's signals, in a child process (cli.mjs run against a fake Mason target)", () => {
  let dir
  let checkout
  let target
  let prefix

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-signal-run-'))
    // A fake harness, run with the runner's own checkout's camera-role fixture (--harness): its scenario attaches the phone, which the target never answers.
    checkout = join(dir, 'ts')
    mkdirSync(checkout, { recursive: true })
    writeFileSync(
      join(checkout, 'harness.cjs'),
      `exports.normalizedNeeds = spec => ({ id: spec.id, stack: spec.stack, services: spec.services, fixtures: spec.fixtures, apps: spec.apps, secrets: spec.secrets, surfaces: spec.surfaces, scenarios: Object.keys(spec.scenarios), manual: spec.manual })
exports.handoffProblem = () => undefined
exports.runScenario = async (spec, scenario, handoff, live) => {
  await live.maestro.attach({ device: handoff.devices.phone.id, platform: 'ios' })
  return { scenario: spec.id + '#' + scenario, surface: handoff.surface, status: 'passed' }
}
`
    )
    prefix = undefined
    target = await startFakeTarget({
      site: TEST_SITE,
      devices: [
        meshDevice('PHONE1', { features: ['camera'] }),
        meshDevice('PHONE2', { features: ['camera'] })
      ],
      onRequest: (call, fake) => {
        // A lease granted while the stop was under way: as the run's own lease is released, the target grants one more under the run's label.
        if (
          call.method === 'DELETE' &&
          call.path === '/api/v2/test-devices/leases/L1' &&
          prefix != null
        )
          fake.grant({ device: 'PHONE2@node-m', label: `${prefix} in flight` })
      }
    })
  })
  afterEach(async () => {
    await target.close()
    rmSync(dir, { recursive: true, force: true })
  })

  /** `cli.mjs run` of the camera-role fixture as a child, `signal`led (`times` over) once its lease shows; answers its exit and what it said. */
  const runSignalled = (signal, { times = 1, runId, viaNpm = false } = {}) =>
    new Promise(resolve => {
      const runDir = join(dir, 'run')
      const args = [
        CLI,
        'run',
        FIXTURE,
        '--harness',
        join(checkout, 'harness.cjs'),
        '--surface',
        'ios-app',
        '--run-dir',
        runDir,
        '--secrets',
        '-',
        ...(runId == null ? [] : ['--run-id', runId])
      ]
      // A stand-in for the installed mason, its drivers/ beside its bin/ (mason.mjs masonCliBin).
      const bin = fakeInstalledMason(join(dir, 'mason'))
      const env = {
        ...process.env,
        HOME: dir,
        MASON_URL: target.url,
        MASON_API_KEY: 'mason-key-value-77',
        MASON_CONFIG: join(dir, 'none.json'),
        MASON_CLI_BIN: bin
      }
      // viaNpm: `npm run e2e -- run …` as the leader of its own process group, signalled as a terminal's Ctrl-C is: the whole group, so npm passes on a second copy.
      const child = viaNpm
        ? spawn('npm', ['run', '-s', 'e2e', '--', ...args.slice(1)], {
            cwd: ROOT,
            env,
            detached: true
          })
        : spawn(process.execPath, args, { env })
      const send = () =>
        viaNpm ? process.kill(-child.pid, signal) : child.kill(signal)
      child.stdin.end(
        JSON.stringify({
          digitalocean: 'do-token-value-12',
          testingSpace: 'access-value-3:secret-value-4'
        })
      )
      let out = ''
      const watch = chunk => (out += chunk)
      child.stdout.on('data', watch)
      child.stderr.on('data', watch)
      // Once the lease shows and the scenario is under way (its attach, which the target never answers).
      const poll = setInterval(() => {
        if (
          !/phone: physical ios-phone \S+ leased/.test(out) ||
          !target.calls.some(call => call.path.endsWith('/attach'))
        )
          return
        clearInterval(poll)
        prefix = target.leases[0].label.split(' ').slice(0, 2).join(' ')
        send()
        if (times < 2) return
        // The second once the first stop has begun and the repeat window is over: within it, the same signal is the same stop.
        const again = setInterval(() => {
          if (!out.includes(`${signal}: the run stops`)) return
          clearInterval(again)
          setTimeout(send, SIGNAL_REPEAT_WINDOW_MS + 200)
        }, 20)
        child.on('exit', () => clearInterval(again))
      }, 20)
      child.on('exit', (code, killed) => {
        clearInterval(poll)
        resolve({ code, killed, out, runDir })
      })
    })

  describe("under its caller's lease (--lease)", () => {
    const PHONE = 'PHONE1@node-m'
    let phone

    beforeEach(async () => {
      phone = await startFakeTarget({
        site: TEST_SITE,
        attach: true,
        devices: [meshDevice('PHONE1', { features: ['camera'] })]
      })
    })
    afterEach(async () => await phone.close())

    /** `cli.mjs run` of the camera-role fixture as a child under `lease`, with a harness whose scenario attaches the phone, then does `then`; `onChild` sees the child. */
    const runUnder = (lease, { then, runId, onChild = () => {} }) =>
      new Promise(resolve => {
        const harness = join(checkout, 'held.cjs')
        writeFileSync(
          harness,
          `exports.normalizedNeeds = spec => ({ id: spec.id, stack: spec.stack, services: spec.services, fixtures: spec.fixtures, apps: spec.apps, secrets: spec.secrets, surfaces: spec.surfaces, scenarios: Object.keys(spec.scenarios), manual: spec.manual })
exports.handoffProblem = () => undefined
exports.runScenario = async (spec, scenario, handoff, live) => {
  const device = await live.maestro.attach({ device: handoff.devices.phone.id, platform: 'ios' })
  ${then}
}
`
        )
        const runDir = join(dir, runId)
        const child = spawn(
          process.execPath,
          [
            CLI,
            'run',
            FIXTURE,
            '--harness',
            harness,
            '--surface',
            'ios-app',
            '--run-dir',
            runDir,
            '--run-id',
            runId,
            '--lease',
            lease,
            '--secrets',
            '-'
          ],
          {
            env: {
              ...process.env,
              HOME: dir,
              MASON_URL: phone.url,
              MASON_API_KEY: 'mason-key-value-79',
              MASON_CONFIG: join(dir, 'none.json'),
              MASON_CLI_BIN: fakeInstalledMason(join(dir, 'mason'))
            }
          }
        )
        child.stdin.end(
          JSON.stringify({ testingSpace: 'access-value-7:secret-value-8' })
        )
        let out = ''
        child.stdout.on('data', chunk => (out += chunk))
        child.stderr.on('data', chunk => (out += chunk))
        const over = onChild(child)
        child.on('close', code => {
          over?.()
          resolve({
            code,
            out,
            result: JSON.parse(
              readFileSync(join(runDir, 'result.json'), 'utf8')
            )
          })
        })
      })
    /** The requests that would take, renew or end a lease. */
    const leaseWrites = () =>
      phone.calls
        .filter(
          ({ method, path }) =>
            method === 'DELETE' ||
            (method === 'POST' && /\/leases(\/[^/]+\/renew)?$/.test(path))
        )
        .map(({ method, path }) => `${method} ${path}`)
    const PASS = `const result = { scenario: spec.id + '#' + scenario, surface: handoff.surface, status: 'passed' }
  require('node:fs').writeFileSync(require('node:path').join(handoff.runDir, 'result.json'), JSON.stringify(result))
  return result`

    it('runs twice in a row under one lease, which stays as it was, and is blocked by a lease Mason does not know', async () => {
      const lease = phone.grant({
        device: PHONE,
        label: 'lane-a',
        ttlSec: 1800
      })
      const before = { ...lease }
      for (const runId of ['e1-first', 'e1-second']) {
        const { code, out, result } = await runUnder(`${lease.id}:${PHONE}`, {
          then: PASS,
          runId
        })
        assert.equal(code, 0, out)
        assert.equal(result.status, 'passed')
        assert.deepEqual(phone.leases, [before])
      }
      assert.deepEqual(leaseWrites(), [])
      const attaches = phone.calls.filter(call => call.path.endsWith('/attach'))
      assert.deepEqual(
        attaches.map(call => call.lease),
        [lease.id, lease.id]
      )
      const { code, out, result } = await runUnder(`L99:${PHONE}`, {
        then: PASS,
        runId: 'e1-unknown'
      })
      assert.equal(code, 2, out)
      assert.equal(result.status, 'blocked')
      assert.match(
        result.reason,
        /^--lease phone=L99:PHONE1@node-m: the lease is no longer live/
      )
      assert.deepEqual(phone.leases, [before])
    })

    it("on SIGTERM detaches the phone under the caller's lease and deletes nothing, though the lease is labelled with the run's id", async () => {
      const lease = phone.grant({
        device: PHONE,
        label: 'e2e-run u12-held lane-a'
      })
      const before = { ...lease }
      const { code, out, result } = await runUnder(`${lease.id}:${PHONE}`, {
        // A read the target never answers.
        then: 'await device.hierarchy()',
        runId: 'u12-held',
        onChild: child => {
          const poll = setInterval(() => {
            if (!phone.calls.some(call => call.path.endsWith('/hierarchy')))
              return
            clearInterval(poll)
            child.kill('SIGTERM')
          }, 20)
          return () => clearInterval(poll)
        }
      })
      assert.equal(code, 143, out)
      assert.deepEqual(
        [result.status, result.reason],
        ['blocked', 'stopped by SIGTERM']
      )
      assert.deepEqual(leaseWrites(), [])
      assert.deepEqual(phone.leases, [before])
      const last = phone.calls.findLast(call => call.path.endsWith('/detach'))
      const attached = phone.calls.findIndex(call =>
        call.path.endsWith('/attach')
      )
      assert.ok(phone.calls.indexOf(last) > attached, out)
      assert.equal(last.lease, lease.id)
      assert.match(
        out,
        /detached PHONE1@node-m; the caller's lease L1 is left as it is/
      )
    })
  })

  it('releases the lease by its id and one granted after the signal by its label, writes result.json Blocked and exits 143 on SIGTERM', async () => {
    const { code, out, runDir } = await runSignalled('SIGTERM')
    assert.equal(code, 143, out)
    const deletes = target.calls
      .filter(call => call.method === 'DELETE')
      .map(call => call.path)
    assert.deepEqual(deletes, [
      '/api/v2/test-devices/leases/L1',
      '/api/v2/test-devices/leases/L2'
    ])
    assert.deepEqual(target.leases, [])
    assert.match(out, /SIGTERM: the run stops, releasing what it holds/)
    assert.match(out, /released PHONE1@node-m\n/)
    assert.match(
      out,
      new RegExp(
        `released PHONE2@node-m, which ${prefix} in flight still held on Mason`
      )
    )
    // The run made its own id: the start and its pid.
    assert.match(prefix, /^e2e-run \d{8}-\d{6}-\d+$/)
    const result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'))
    assert.deepEqual(
      [result.status, result.reason, result.scenario],
      [
        'blocked',
        'stopped by SIGTERM',
        'runner/fixtures/camera-role#sees-camera'
      ]
    )
  })

  it('exits 130 on SIGINT, releasing the lease, with the run id --run-id gives', async () => {
    const first = await runSignalled('SIGINT', { runId: 'u18-int' })
    assert.equal(first.code, 130, first.out)
    assert.equal(prefix, 'e2e-run u18-int')
    assert.equal(
      JSON.parse(readFileSync(join(first.runDir, 'result.json'), 'utf8'))
        .reason,
      'stopped by SIGINT'
    )
    assert.deepEqual(target.leases, [])
  })

  it("stops once on a terminal's Ctrl-C through npm (SIGINT to the process group): releases both leases, writes result.json Blocked and exits 130", async () => {
    const { code, killed, out, runDir } = await runSignalled('SIGINT', {
      runId: 'u18-ctrlc',
      viaNpm: true
    })
    // The runner stops once and exits 130; npm passes that code on (macOS), or
    // dies of the group's SIGINT itself (Linux).
    assert.match(out, /\(blocked: stopped by SIGINT; exit 130\)/)
    assert.ok(code === 130 || (code == null && killed === 'SIGINT'), out)
    assert.doesNotMatch(out, /SIGINT again: exiting now/)
    const deletes = target.calls
      .filter(call => call.method === 'DELETE')
      .map(call => call.path)
    assert.deepEqual(deletes, [
      '/api/v2/test-devices/leases/L1',
      '/api/v2/test-devices/leases/L2'
    ])
    assert.deepEqual(target.leases, [])
    const result = JSON.parse(readFileSync(join(runDir, 'result.json'), 'utf8'))
    assert.deepEqual(
      [result.status, result.reason],
      ['blocked', 'stopped by SIGINT']
    )
  })

  it('exits at once on a second signal while the first is still letting go', async () => {
    // The release of the run's lease never answers: the first stop waits on it, the second signal ends the process.
    const stalled = target
    const hang = await startFakeTarget({
      site: TEST_SITE,
      devices: [meshDevice('PHONE1', { features: ['camera'] })],
      onRequest: async call => {
        if (call.method === 'DELETE') await new Promise(() => {})
      }
    })
    target = hang
    try {
      const started = Date.now()
      const { code, out } = await runSignalled('SIGINT', {
        times: 2,
        runId: 'u18-twice'
      })
      assert.equal(code, 130, out)
      assert.match(out, /SIGINT again: exiting now/)
      assert.ok(Date.now() - started < 30_000)
    } finally {
      target = stalled
      await hang.close()
    }
  })
})
