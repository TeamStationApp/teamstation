import type { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  COMMANDS,
  defaultForwardDeps,
  type ForwardChild,
  type ForwardDeps,
  forwardToRunner,
  INSTALL_WAIT_MS,
  main,
  NAMELESS_LOCK_MS,
  needsOf,
  runnerPaths
} from './cli'
import type { MachineRemote } from './machine'
import { buildManifest } from './manifest'
import { BlockedError, HarnessError } from './result'

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('expected a failure')
}

interface FakeChild {
  killed: NodeJS.Signals[]
  exit: (code: number | null, signal?: NodeJS.Signals | null) => void
}

/** A forward's world on fakes: files in a map, a child whose exit the test decides, a process whose signals it raises. */
function fakeForward(
  options: {
    files?: Record<string, string>
    lockHeldUntil?: number
    /** Whether the process named in the held lock still runs (default yes). */
    holderAlive?: boolean
    installCode?: number
    childCode?: number | null
    childSignal?: NodeJS.Signals | null
    /** When the lock was written; the clock starts at 0. */
    lockModifiedAt?: number
    /** Called once the child is spawned, before it exits on its own. */
    whileRunning?: (raise: (signal: NodeJS.Signals) => void) => void
  } = {}
): {
  deps: ForwardDeps
  spawned: Array<{ cli: string; args: string[]; cwd: string }>
  installs: number
  said: string[]
  children: FakeChild[]
  handlers: Map<NodeJS.Signals, Set<() => void>>
} {
  const root = '/ts'
  const paths = runnerPaths(root)
  const files = new Map(Object.entries(options.files ?? {}))
  let clock = 0
  // Another caller's lock: held until lockHeldUntil, or until removed.
  let released = false
  const held = (): boolean => !released && clock < (options.lockHeldUntil ?? -1)
  const handlers = new Map<NodeJS.Signals, Set<() => void>>()
  const raise = (signal: NodeJS.Signals): void => {
    for (const handler of handlers.get(signal) ?? []) handler()
  }
  const result = {
    spawned: [] as Array<{ cli: string; args: string[]; cwd: string }>,
    installs: 0,
    said: [] as string[],
    children: [] as FakeChild[],
    handlers
  }
  const deps: ForwardDeps = {
    root,
    spawnRunner: (cli, args, cwd) => {
      result.spawned.push({ cli, args, cwd })
      let onExit:
        | ((code: number | null, signal: NodeJS.Signals | null) => void)
        | undefined
      const child: FakeChild & ForwardChild = {
        killed: [],
        kill: signal => {
          child.killed.push(signal)
          return true
        },
        once: (_event, listener) => {
          onExit = listener
          return child
        },
        exit: (code, signal = null) => onExit?.(code, signal)
      }
      result.children.push(child)
      setImmediate(() => {
        options.whileRunning?.(raise)
        child.exit(
          'childCode' in options ? (options.childCode ?? null) : 0,
          options.childSignal ?? null
        )
      })
      return child
    },
    install: async () => {
      result.installs++
      if ((options.installCode ?? 0) === 0) {
        files.set(paths.modules, '')
        files.set(paths.stamp, `${sha256(files.get(paths.lockfile) ?? '')}\n`)
      }
      return { code: options.installCode ?? 0, output: 'npm says no\n' }
    },
    exists: path => files.has(path) || (path === paths.lock && held()),
    readFile: path => {
      if (path === paths.lock && held()) return '4242\n'
      const text = files.get(path)
      if (text == null) throw new Error(`ENOENT ${path}`)
      return text
    },
    createExclusive: (path, content) => {
      if (path === paths.lock && held()) return false
      if (files.has(path)) return false
      files.set(path, content)
      return true
    },
    remove: path => {
      if (path === paths.lock && held()) released = true
      files.delete(path)
    },
    sleep: async ms => {
      clock += ms
      // The other caller's install lands while this one waits.
      if (
        options.lockHeldUntil != null &&
        clock >= options.lockHeldUntil &&
        !files.has(paths.stamp)
      ) {
        files.set(paths.modules, '')
        files.set(paths.stamp, `${sha256(files.get(paths.lockfile) ?? '')}\n`)
      }
    },
    now: () => clock,
    say: line => result.said.push(line),
    pid: 777,
    alive: pid => pid === 4242 && (options.holderAlive ?? true),
    modifiedAt: path =>
      path === paths.lock && (held() || files.has(path))
        ? (options.lockModifiedAt ?? 0)
        : undefined,
    process: {
      on: (signal, handler) => {
        const set = handlers.get(signal) ?? new Set()
        set.add(handler)
        handlers.set(signal, set)
      },
      off: (signal, handler) => {
        handlers.get(signal)?.delete(handler)
      }
    }
  }
  return Object.assign(result, { deps })
}

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex')

const LOCKFILE = '{"lockfileVersion":3}\n'

/** A runner whose packages are installed and stamped for the current lockfile. */
const installed = (): Record<string, string> => {
  const paths = runnerPaths('/ts')
  return {
    [paths.lockfile]: LOCKFILE,
    [paths.modules]: '',
    [paths.stamp]: `${sha256(LOCKFILE)}\n`
  }
}

describe('the runner commands', function () {
  it('keeps the authoring commands here', function () {
    expect([...COMMANDS]).deep.equals([
      'manifest',
      'list',
      'needs',
      'dump',
      'validate',
      'select',
      'scorecard'
    ])
  })

  it('forwards every other command to e2e/runner/cli.mjs with its arguments, and exits with its code', async function () {
    for (const argv of [
      [
        'run',
        'e2e/tests/account/sign-in/password.e2e.ts',
        '--scenario',
        'baseline-account',
        '--surface',
        'web-chromium'
      ],
      ['sweep', '--only', 'a/b/c#d@web-chromium'],
      ['stack', 'status'],
      ['doctor'],
      ['secrets', 'check'],
      ['devices'],
      ['exec', '--', 'npm', 'run', 'test.models'],
      ['goldens', 'merge', '--from', 'x', '--to', 'develop'],
      ['judge-eval', '--judge', 'haiku'],
      ['judge-corpus', 'add']
    ]) {
      const fake = fakeForward({ files: installed(), childCode: 4 })
      expect(await main(argv, { forward: fake.deps }), argv[0]).equals(4)
      expect(fake.spawned, argv[0]).deep.equals([
        { cli: '/ts/e2e/runner/cli.mjs', args: argv, cwd: '/ts' }
      ])
      expect(fake.installs).equals(0)
    }
  })

  it("gives a command neither side knows, and no command, the runner's usage error and exit 2", async function () {
    for (const argv of [['frobnicate', '--x'], []]) {
      const fake = fakeForward({ files: installed(), childCode: 2 })
      expect(await main(argv, { forward: fake.deps })).equals(2)
      expect(fake.spawned[0].args).deep.equals(argv)
    }
  })

  it('lists the commands answered here before the runner’s usage when no command is given', async function () {
    const said: string[] = []
    const error = console.error
    console.error = (line: string) => said.push(line)
    try {
      await main([], {
        forward: fakeForward({ files: installed(), childCode: 2 }).deps
      })
      await main(['frobnicate'], {
        forward: fakeForward({ files: installed(), childCode: 2 }).deps
      })
    } finally {
      console.error = error
    }
    expect(said).deep.equals([
      "usage: npm run e2e -- manifest | list | needs | dump | validate | select | scorecard  (answered here, e2e/README.md); every other command is the runner's:"
    ])
  })

  it('still reads a kept command’s options strictly', async function () {
    expect(
      String(
        await failure(async () => await main(['list', '--stack', 'e2e-01']))
      )
    ).contains("Unknown option '--stack'")
  })
})

describe("the runner's install before forwarding", function () {
  it('installs under the lock, saying so before and after, only when e2e/runner/node_modules is missing', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({ files: { [paths.lockfile]: LOCKFILE } })
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(1)
    expect(fake.said).deep.equals([
      "installing the runner's packages (npm run e2e.install), which takes a few minutes…",
      "installed the runner's packages (npm run e2e.install)"
    ])
    expect(fake.deps.exists(paths.lock)).equals(false)
    // Installed now: the next call installs nothing and says nothing.
    await forwardToRunner(['doctor'], fake.deps)
    expect(fake.installs).equals(1)
    expect(fake.said).length(2)
  })

  it("waits for another caller's install, then forwards without installing", async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE },
      lockHeldUntil: 5000
    })
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(0)
    expect(fake.spawned).length(1)
    // One line while it waits, naming the lock and its holder, not one a second.
    expect(fake.said).deep.equals([
      'waiting for another npm run e2e.install (e2e/runner/.install.lock, process 4242)'
    ])
  })

  it('keeps waiting while the lock is held, though node_modules is already there, then checks the stamp', async function () {
    const paths = runnerPaths('/ts')
    // npm ci makes node_modules early; the stamp comes only at the end.
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE, [paths.modules]: '' },
      lockHeldUntil: 5000
    })
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(0)
    expect(fake.spawned).length(1)
    expect(fake.said).deep.equals([
      'waiting for another npm run e2e.install (e2e/runner/.install.lock, process 4242)'
    ])
  })

  it("never removes a newer caller's lock on an old read of a dead holder", async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE, [paths.lock]: '4242\n' },
      holderAlive: false
    })
    const read = fake.deps.readFile
    let lockReads = 0
    fake.deps.readFile = path => {
      // Between this caller's two reads, another removes the dead lock and takes its own.
      if (path === paths.lock && ++lockReads === 2)
        fake.deps.createExclusive(paths.lock, '')
      const text = read(path)
      return path === paths.lock && lockReads >= 2 ? '5151\n' : text
    }
    fake.deps.remove = path => {
      throw new Error(`removed ${path}`)
    }
    const alive = fake.deps.alive
    fake.deps.alive = pid => pid === 5151 || alive(pid)
    fake.deps.sleep = async () => {
      // The other caller's install lands and it lets go of its lock.
      fake.deps.exists = path =>
        path === paths.modules ||
        path === paths.stamp ||
        path === paths.lockfile
      fake.deps.readFile = path =>
        path === paths.stamp ? `${sha256(LOCKFILE)}\n` : read(path)
    }
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(0)
    expect(fake.said).deep.equals([
      'waiting for another npm run e2e.install (e2e/runner/.install.lock, process 5151)'
    ])
  })

  it('removes a lock whose process is gone, says so, and installs', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE },
      lockHeldUntil: Number.POSITIVE_INFINITY,
      holderAlive: false
    })
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(1)
    expect(fake.said).deep.equals([
      'removing e2e/runner/.install.lock: process 4242, which held it, is gone',
      "installing the runner's packages (npm run e2e.install), which takes a few minutes…",
      "installed the runner's packages (npm run e2e.install)"
    ])
    expect(fake.deps.exists(paths.lock)).equals(false)
  })

  it('removes a lock older than any wait for it, whose pid may belong to another process now, and installs', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE },
      lockHeldUntil: Number.POSITIVE_INFINITY,
      holderAlive: true,
      lockModifiedAt: -INSTALL_WAIT_MS - 60000
    })
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(1)
    expect(fake.said[0]).equals(
      'removing e2e/runner/.install.lock: it is 11 minutes old, so process 4242 is no install of it'
    )
  })

  it('removes a lock naming no process once it is more than a few seconds old, and installs', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE, [paths.lock]: '' },
      lockModifiedAt: -NAMELESS_LOCK_MS - 5000
    })
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(1)
    expect(fake.said[0]).equals(
      'removing e2e/runner/.install.lock: it names no process and is 15 seconds old'
    )
  })

  it('waits on a fresh lock naming no process yet: its holder may be writing it', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE, [paths.lock]: '' }
    })
    fake.deps.sleep = async () => {
      // The holder finishes: its install lands and the lock goes.
      fake.deps.exists = path =>
        path === paths.modules ||
        path === paths.stamp ||
        path === paths.lockfile
      const read = fake.deps.readFile
      fake.deps.readFile = path =>
        path === paths.stamp ? `${sha256(LOCKFILE)}\n` : read(path)
    }
    expect(await forwardToRunner(['doctor'], fake.deps)).equals(0)
    expect(fake.installs).equals(0)
    expect(fake.said).deep.equals([
      'waiting for another npm run e2e.install (e2e/runner/.install.lock, process unknown)'
    ])
  })

  it('writes its own process id into the lock it takes', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({ files: { [paths.lockfile]: LOCKFILE } })
    const lockText: string[] = []
    const install = fake.deps.install
    fake.deps.install = async root => {
      lockText.push(fake.deps.readFile(paths.lock))
      return await install(root)
    }
    await forwardToRunner(['doctor'], fake.deps)
    expect(lockText).deep.equals(['777\n'])
  })

  it('gives up after ten minutes of another caller holding the lock', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE },
      lockHeldUntil: Number.POSITIVE_INFINITY
    })
    fake.deps.sleep = async () => {
      // the clock moves; no install lands
      ;(fake.deps as { now: () => number }).now = (
        (start: number) => () =>
          start + INSTALL_WAIT_MS
      )(0)
    }
    const error = await failure(
      async () => await forwardToRunner(['doctor'], fake.deps)
    )
    expect(error).instanceOf(BlockedError)
    expect(String(error)).contains(
      'another npm run e2e.install has held e2e/runner/.install.lock for 10 minutes: remove it when no npm run e2e.install is running'
    )
    expect(fake.spawned).length(0)
  })

  it('blocks, naming npm, when the install fails', async function () {
    const paths = runnerPaths('/ts')
    const fake = fakeForward({
      files: { [paths.lockfile]: LOCKFILE },
      installCode: 1
    })
    const error = await failure(
      async () => await forwardToRunner(['doctor'], fake.deps)
    )
    expect(error).instanceOf(BlockedError)
    expect(String(error)).contains(
      "installing the runner's packages failed (npm run e2e.install exited 1):\nnpm says no"
    )
    expect(fake.deps.exists(paths.lock)).equals(false)
  })

  it('refuses a missing or stale stamp without reinstalling', async function () {
    const paths = runnerPaths('/ts')
    for (const stamp of [undefined, 'f00d\n']) {
      const files = Object.fromEntries(
        Object.entries({ ...installed(), [paths.stamp]: stamp }).filter(
          (entry): entry is [string, string] => entry[1] != null
        )
      )
      const fake = fakeForward({ files })
      const error = await failure(
        async () => await forwardToRunner(['doctor'], fake.deps)
      )
      expect(error).instanceOf(BlockedError)
      expect((error as Error).message).equals(
        "the runner's packages are out of date: run npm run e2e.install when no run is going"
      )
      expect(fake.installs).equals(0)
      expect(fake.spawned).length(0)
    }
  })
})

describe("the forward's real world", function () {
  /** A spawn that records what it was asked and answers a child the test drives. */
  const fakeSpawn = (): {
    start: typeof spawn
    calls: Array<{ command: string; args: string[]; options: unknown }>
    child: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }
  } => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter()
    })
    const calls: Array<{ command: string; args: string[]; options: unknown }> =
      []
    const start = ((command: string, args: string[], options: unknown) => {
      calls.push({ command, args, options })
      return child
    }) as unknown as typeof spawn
    return { start, calls, child }
  }

  it('starts the runner with node, its arguments and this process’s stdio, in the checkout', function () {
    const { start, calls } = fakeSpawn()
    defaultForwardDeps('/ts', start).spawnRunner(
      '/ts/e2e/runner/cli.mjs',
      ['doctor'],
      '/ts'
    )
    expect(calls).deep.equals([
      {
        command: process.execPath,
        args: ['/ts/e2e/runner/cli.mjs', 'doctor'],
        options: { cwd: '/ts', stdio: 'inherit' }
      }
    ])
  })

  it('runs npm run e2e.install quietly, answering its code and everything it printed', async function () {
    const { start, calls, child } = fakeSpawn()
    const installing = defaultForwardDeps('/ts', start).install('/ts')
    child.stdout.emit('data', 'added 38 packages\n')
    child.stderr.emit('data', 'npm warn\n')
    child.emit('close', 0)
    expect(await installing).deep.equals({
      code: 0,
      output: 'added 38 packages\nnpm warn\n'
    })
    expect(calls[0]).deep.include({
      command: 'npm',
      args: ['run', '-s', 'e2e.install']
    })
    const second = fakeSpawn()
    const failing = defaultForwardDeps('/ts', second.start).install('/ts')
    second.child.emit('close', null)
    expect((await failing).code).equals(1)
  })

  it('takes the lock with wx once, reads, removes, waits and tells the time and the line', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'forward-'))
    const lock = join(dir, '.install.lock')
    const deps = defaultForwardDeps(dir)
    expect(deps.createExclusive(lock, '123\n')).equals(true)
    expect(deps.createExclusive(lock, '456\n')).equals(false)
    expect(deps.exists(lock)).equals(true)
    expect(deps.readFile(lock)).equals('123\n')
    writeFileSync(join(dir, 'f'), 'text')
    expect(deps.readFile(join(dir, 'f'))).equals('text')
    deps.remove(lock)
    expect(deps.exists(lock)).equals(false)
    expect(() =>
      deps.createExclusive(join(dir, 'no', 'such', 'dir'), '1\n')
    ).to.throw(/ENOENT/)
    const before = deps.now()
    await deps.sleep(1)
    expect(deps.now()).at.least(before)
    const said: string[] = []
    const error = console.error
    console.error = (line: string) => said.push(line)
    try {
      deps.say('one line')
    } finally {
      console.error = error
    }
    expect(said).deep.equals(['one line'])
    expect(deps.process).equals(process)
    expect(deps.pid).equals(process.pid)
    expect(deps.alive(process.pid)).equals(true)
    // No process has the largest id a pid can take.
    expect(deps.alive(2 ** 22 + 1)).equals(false)
  })
})

describe('signals while forwarding', function () {
  for (const [signal, number] of [
    ['SIGINT', 2],
    ['SIGTERM', 15],
    ['SIGHUP', 1]
  ] as const) {
    it(`survives ${signal}, relays it to the runner, and exits ${128 + number} when it killed the runner`, async function () {
      const fake = fakeForward({
        files: installed(),
        childCode: null,
        childSignal: signal,
        whileRunning: raise => {
          raise(signal)
        }
      })
      expect(await forwardToRunner(['run', 'x'], fake.deps)).equals(
        128 + number
      )
      expect(fake.children[0].killed).deep.equals([signal])
      // Its handlers are gone once the runner has exited.
      for (const set of fake.handlers.values()) expect(set.size).equals(0)
    })
  }

  it('exits 128+n for any signal n that killed the runner, not only the relayed ones', async function () {
    for (const [signal, number] of [
      ['SIGABRT', 6],
      ['SIGSEGV', 11],
      ['SIGQUIT', 3]
    ] as const) {
      const fake = fakeForward({
        files: installed(),
        childCode: null,
        childSignal: signal
      })
      expect(await forwardToRunner(['run', 'x'], fake.deps)).equals(
        128 + number
      )
    }
  })

  it("exits with the runner's own code when it handled the signal itself", async function () {
    const fake = fakeForward({
      files: installed(),
      childCode: 130,
      whileRunning: raise => {
        raise('SIGINT')
      }
    })
    expect(await forwardToRunner(['run', 'x'], fake.deps)).equals(130)
    expect(fake.children[0].killed).deep.equals(['SIGINT'])
  })
})

describe('needs --json', function () {
  it('prints every field of the normalized needs, by file or by spec id', async function () {
    const byFile = needsOf(
      'e2e/tests/platform/dump-world/sign-in.e2e.ts'
    ) as Record<string, unknown>
    expect(Object.keys(byFile).sort()).deep.equals(
      [
        'apps',
        'costUsd',
        'disabled',
        'exclusive',
        'faults',
        'file',
        'fixtures',
        'id',
        'manual',
        'minutes',
        'scenarioNeeds',
        'scenarios',
        'secrets',
        'services',
        'stack',
        'surfaces'
      ].sort()
    )
    expect(byFile).deep.include({
      id: 'platform/dump-world/sign-in',
      file: 'e2e/tests/platform/dump-world/sign-in.e2e.ts',
      stack: 'isolated',
      fixtures: ['coach-division-dump'],
      scenarios: ['coach-sees-team'],
      scenarioNeeds: {},
      disabled: {},
      surfaces: {
        'web-chromium': {
          devices: [],
          browser: { role: 'browser', needs: [], placement: 'droplet' }
        }
      }
    })
    expect(needsOf('platform/dump-world/sign-in')).deep.equals(byFile)
    expect(() => needsOf('no/such/spec')).to.throw('No spec "no/such/spec"')
    const printed: string[] = []
    const log = console.log
    console.log = (line: string) => printed.push(line)
    try {
      expect(
        await main(['needs', 'platform/dump-world/sign-in', '--json'])
      ).equals(0)
    } finally {
      console.log = log
    }
    expect(JSON.parse(printed.join('\n'))).deep.equals(byFile)
    expect(String(await failure(async () => await main(['needs'])))).contains(
      'needs wants <test file | spec id>'
    )
    expect(
      String(await failure(async () => await main(['dump', 'x'])))
    ).contains('dump wants <world> --stack')
  })
})

describe('the declared scenario needs on the real tree', function () {
  this.timeout(60000)

  it('carry a disabled scenario’s own entry on its row alone', function () {
    const rows = buildManifest().scenarios
    const off = rows.filter(row => row.disabled != null)
    expect(off.map(row => row.id)).to.include.members([
      'messaging/history-anchor/attention-jumps#three-targets-and-badge-jumps',
      'messaging/history-anchor/cold-workspace#empty-older-page-keeps-reader',
      'messaging/history-anchor/phone-width-web#empty-older-page-keeps-reader-narrow'
    ])
    const enabled = rows.find(
      row =>
        row.id ===
        'messaging/history-anchor/phone-width-web#three-targets-and-badge-jumps-narrow'
    )
    expect(enabled).to.not.have.property('disabled')
    for (const row of off)
      expect(row.disabled!.issue).to.match(/\/issues\/\d+$/)
  })

  it('fold the shaped and appearance scenarios’ features into their rows alone', function () {
    const rows = new Map(
      buildManifest().scenarios.map(row => [row.id, row] as const)
    )
    const roles = (id: string, surface: string): unknown[] => {
      const row = rows.get(id)
      expect(row, id).to.not.equal(undefined)
      expect(row).to.not.have.property('scenarioNeeds')
      return (row!.surfaces as any)[surface].devices
    }
    for (const surface of ['ios-app', 'android-app']) {
      const phone = surface === 'ios-app' ? 'ios-phone' : 'android-phone'
      expect(
        roles('platform/offline/stalled-link#stall-deadline', surface)
      ).deep.equals([
        {
          role: 'phone',
          needs: [phone, 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ])
    }
    expect(
      roles('platform/offline/held-edits#offline-scoring', 'ios-app')
    ).deep.equals([
      {
        role: 'device',
        needs: ['ios-phone', 'gpu', 'network-shaping'],
        simulator: 'never'
      }
    ])
    expect(
      roles('platform/offline/held-edits#refused-state', 'ios-app')
    ).deep.equals([
      { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
    ])
    expect(
      roles('app-shell/tab-bar/system#unread-in-dark-appearance', 'ios-app')
    ).deep.equals([
      {
        role: 'device',
        needs: ['ios-phone', 'appearance'],
        simulator: 'allowed'
      }
    ])
    expect(roles('app-shell/tab-bar/system#five-tabs', 'ios-app')).deep.equals([
      { role: 'device', needs: ['ios-phone'], simulator: 'allowed' }
    ])
    const scorers = roles(
      'scoring/concurrent/two-phones#network-recovery-older-a',
      'web-safari-ios'
    ) as Array<{ role: string; needs: string[]; simulator: string }>
    expect(scorers.map(role => role.role)).deep.equals(['scorer-a', 'scorer-b'])
    for (const role of scorers) {
      expect(role.needs).to.include('network-shaping')
      expect(role.simulator).equals('never')
    }
    for (const role of roles(
      'scoring/concurrent/two-phones#follow',
      'web-safari-ios'
    ) as Array<{ needs: string[] }>) {
      expect(role.needs).to.not.include('network-shaping')
    }
  })

  it('print the spec’s scenarioNeeds in needs --json', function () {
    const needs = needsOf('platform/offline/stalled-link') as {
      scenarioNeeds: Record<string, string[]>
    }
    expect(needs.scenarioNeeds).deep.equals({
      'stall-deadline': ['network-shaping'],
      'swap-stalled': ['network-shaping'],
      'refresh-stalled': ['network-shaping'],
      'exit-stalled': ['network-shaping'],
      'drain-without-relaunch': ['network-shaping'],
      'roster-notice-overlay': ['network-shaping'],
      'roster-status-line': ['network-shaping']
    })
    expect(
      (
        needsOf('app-shell/tab-bar/reduced-transparency') as {
          scenarioNeeds: Record<string, string[]>
        }
      ).scenarioNeeds
    ).deep.equals({ system: ['appearance'], capsule: ['appearance'] })
    expect(
      (
        needsOf('scoring/walk-up/dj-game') as {
          scenarioNeeds: Record<string, string[]>
        }
      ).scenarioNeeds
    ).deep.equals({
      'apple-music-walkthrough': ['apple-music'],
      'first-visit-walkthrough': ['apple-music']
    })
  })
})

describe('dump on a handed stack', function () {
  /** A handle file of its own, as `npm run e2e -- stack up` writes one. */
  function handleFile(handle: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-cli-stack-'))
    const file = join(dir, 'handle.json')
    writeFileSync(
      file,
      JSON.stringify({
        id: `e2e-cli-${process.pid}`,
        name: 'e2e-09',
        origin: 'https://e2e-09.example.test',
        api: 'https://e2e-09.example.test/api/v1',
        serverLog: '/example/log/api.log',
        hlsRoot: '/example/media/videos',
        databaseUrl: 'postgres://e2e_role:pw@127.0.0.1:5432/teamstation',
        ...handle
      })
    )
    return file
  }

  /** Machines whose forwards answer 40123, recording each call; `ended` says whether and why a forward ended. */
  function machines(ended: () => string | undefined = () => undefined): {
    remoteFor: (machine: string) => MachineRemote
    calls: string[]
  } {
    const calls: string[] = []
    const remoteFor = (machine: string): MachineRemote => {
      calls.push(`remote ${machine}`)
      return {
        machine,
        forward: async (port: number) => {
          calls.push(`forward ${port}`)
          return {
            port: 40123,
            ended,
            close: async () => {
              calls.push('close')
            }
          }
        }
      } as unknown as MachineRemote
    }
    return { remoteFor, calls }
  }

  it('wants a world and --stack-handle, and no longer takes --stack', async function () {
    expect(
      String(
        await failure(async () => await main(['dump', 'team-with-roster']))
      )
    ).contains(
      'dump wants <world> --stack-handle <the handle file of a fresh stack up stack>'
    )
    expect(
      String(
        await failure(
          async () => await main(['dump', 'team-with-roster', '--stack', 'x'])
        )
      )
    ).contains("Unknown option '--stack'")
  })

  it('refuses a missing handle file or one older than version 4, reaching no machine', async function () {
    const { remoteFor, calls } = machines()
    const old = handleFile({ version: 3, ssh: 'observer@203.0.113.9' })
    const refused = await failure(
      async () =>
        await main(['dump', 'team-with-roster', '--stack-handle', old], {
          remoteFor
        })
    )
    expect(refused).instanceOf(HarnessError)
    expect(String(refused)).contains(
      'is a version 3 stack handle; the runner writes 4 or later'
    )
    const missing = await failure(
      async () =>
        await main(
          ['dump', 'team-with-roster', '--stack-handle', `${old}.absent`],
          { remoteFor }
        )
    )
    expect(String(missing)).contains(`No handle ${old}.absent`)
    expect(calls).deep.equals([])
  })

  it("opens a version 4 stack's database forward once, and closes it when the dump ends", async function () {
    const { remoteFor, calls } = machines()
    // A dump world that does not exist ends the dump inside its forward.
    const dump = await failure(
      async () =>
        await main(
          [
            'dump',
            'no-such-world',
            '--stack-handle',
            handleFile({ version: 4, machine: 'tm-abcdefgh23' })
          ],
          { remoteFor }
        )
    )
    expect(String(dump)).contains('no dump world "no-such-world"')
    expect(calls).deep.equals(['remote tm-abcdefgh23', 'forward 5432', 'close'])
  })

  it('keeps a dump that finished, though its forward ended after it', async function () {
    const why = 'forward to tm-abcdefgh23 ended: relay gone'
    const { remoteFor, calls } = machines(() => why)
    const printed: string[] = []
    const log = console.log
    console.log = (line: string) => printed.push(line)
    let code: number
    try {
      code = await main(
        [
          'dump',
          'team-with-roster',
          '--stack-handle',
          handleFile({ version: 4, machine: 'tm-abcdefgh23' })
        ],
        {
          remoteFor,
          makeDump: async () => ({
            dump: '/d.dump',
            accounts: '/a.json',
            bytes: 9
          })
        }
      )
    } finally {
      console.log = log
    }
    expect(code).equals(0)
    expect(JSON.parse(printed.join('\n'))).deep.equals({
      dump: '/d.dump',
      accounts: '/a.json',
      bytes: 9
    })
    expect(calls).deep.equals(['remote tm-abcdefgh23', 'forward 5432', 'close'])
  })
})
