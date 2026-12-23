import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { connect, createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { STACKS } from './attach'
import {
  endHeld,
  freePort,
  MACHINE_ID,
  type MachineDeps,
  machineRemote,
  openForwardPorts,
  sshConfigFile
} from './machine'
import { withFakeMasonHomes } from './masonHomeFakes'
import { BlockedError, HarnessError } from './result'
import { inRun } from './runScope'

const MACHINE = 'tm-abcdefgh23'

/** A child as `spawn` answers one: pipes, a made-up pid, and its exit state. */
interface FakeChild extends EventEmitter {
  pid: number
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: (signal?: NodeJS.Signals) => boolean
  input: string
  server?: Server
}

/** Ends `child` as node reports it: `exit`, then `close` once its pipes are done. */
function exit(
  child: FakeChild,
  code: number | null,
  signal: NodeJS.Signals | null = null
): void {
  if (child.exitCode != null || child.signalCode != null) return
  child.server?.close()
  child.exitCode = code
  child.signalCode = signal
  child.emit('exit', code, signal)
  child.emit('close', code, signal)
}

interface Spawned {
  command: string
  args: string[]
  options: Record<string, unknown>
  child: FakeChild
}

/**
 * A fake `spawn` whose children `behave` scripts, and a recording `kill` that
 * ends the group of a child it made (by its negated pid).
 */
function fakes(behave: (child: FakeChild, args: string[]) => void): {
  deps: MachineDeps
  spawned: Spawned[]
  kills: Array<[number, NodeJS.Signals]>
} {
  const spawned: Spawned[] = []
  const kills: Array<[number, NodeJS.Signals]> = []
  let pid = 70000 + Math.floor(Math.random() * 10000) * 10
  const deps: MachineDeps = {
    mason: `/example/mason-${pid}`,
    probeMs: 10,
    settleMs: 20,
    stopMs: 100,
    spawn: (command, args, options) => {
      const child = new EventEmitter() as FakeChild
      child.pid = ++pid
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.exitCode = null
      child.signalCode = null
      child.input = ''
      child.stdin.on('data', (bytes: Buffer) => (child.input += String(bytes)))
      child.kill = (signal = 'SIGTERM') => {
        exit(child, null, signal)
        return true
      }
      spawned.push({
        command,
        args,
        options: options as Record<string, unknown>,
        child
      })
      behave(child, args)
      return child as never
    },
    kill: (target, signal) => {
      kills.push([target, signal])
      const child = spawned.find(each => each.child.pid === -target)?.child
      if (child != null)
        setImmediate(() => {
          exit(child, null, signal)
        })
    }
  }
  return { deps, spawned, kills }
}

/** Prints `stdout` and `stderr`, then exits `code`. */
const answering =
  (stdout: string, code = 0, stderr = '') =>
  (child: FakeChild): void => {
    setImmediate(() => {
      child.stdout.end(stdout)
      child.stderr.end(stderr)
      exit(child, code)
    })
  }

/** Listens on the local port a `--forward <port>:<remote>` names. */
function listen(child: FakeChild, args: string[]): void {
  if (args[2] !== '--forward') return
  const port = Number(args[3].split(':')[0])
  child.server = createServer(socket => socket.destroy())
  child.server.listen(port, '127.0.0.1')
}

async function answers(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      resolve(false)
    })
  })
}

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Whether a forward has taken `child` as its own: it watches a child it took
 * for its exit, beside the listener its start reads the exit with.
 */
const taken = (child: FakeChild): boolean => child.listenerCount('exit') >= 2

/** Waits until `check` holds, asking every 10 ms; throws after 5 s. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (check()) return
    await wait(10)
  }
  throw new Error('waited 5 s for a condition that never held')
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  return await promise.then(
    () => {
      throw new Error('expected a failure')
    },
    (error: unknown) => error as Error
  )
}

/** `process.kill`, recorded and never sent, while `run` runs. */
async function withoutProcessKill(
  run: () => Promise<void>
): Promise<unknown[][]> {
  const real = process.kill.bind(process)
  const calls: unknown[][] = []
  process.kill = (...args: unknown[]) => {
    calls.push(args)
    return true
  }
  try {
    await run()
  } finally {
    process.kill = real
  }
  return calls
}

describe('a free port', function () {
  it('is one nothing listens on, which a server can then take', async function () {
    const port = await freePort()
    expect(port).greaterThan(0)
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    await new Promise(resolve => server.close(resolve))
  })

  it('fails on a host it cannot listen on', async function () {
    let failed: unknown
    await freePort('203.0.113.1').catch((error: unknown) => {
      failed = error
    })
    expect(failed).instanceOf(Error)
  })
})

describe("a stack's Mason machine", function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  const masonHomes = withFakeMasonHomes()
  it('names a Mason test machine id, and refuses anything else', function () {
    expect(MACHINE_ID.test(MACHINE)).equals(true)
    for (const other of [
      '203.0.113.4',
      'observer@203.0.113.4',
      'tm-ABCDEFGH23',
      'tm-abcdefgh1'
    ]) {
      expect(() => machineRemote(other)).throws(
        HarnessError,
        `${other} is not a Mason test machine id`
      )
    }
  })

  it("runs the mason the run was handed (MASON_CLI_BIN) with the run's target, never the PATH's or the shell's", async function () {
    const { deps, spawned } = fakes(answering(''))
    const ran = machineRemote(MACHINE, {
      spawn: deps.spawn,
      env: {
        MASON_CLI_BIN: '/opt/mason/bin/mason',
        MASON_TARGET: 'example-target'
      }
    }).ssh('true')
    expect(spawned[0].command).equals('/opt/mason/bin/mason')
    const env = spawned[0].options.env as NodeJS.ProcessEnv
    expect(env.MASON_TARGET).equals('example-target')
    expect(env.PATH).equals(process.env.PATH)
    expect((await ran).code).equals(0)
    // Inside a run, the run's own variables: its target and key, a variable it unsets taken away.
    const inside = fakes(answering(''))
    await inRun(
      {
        env: {
          MASON_CLI_BIN: '/run/bin/mason',
          MASON_URL: 'https://mason.example',
          MASON_API_KEY: 'run-key',
          MASON_TARGET: null
        }
      },
      async () =>
        await machineRemote(MACHINE, { spawn: inside.deps.spawn }).ssh('true')
    )
    expect(inside.spawned[0].command).equals('/run/bin/mason')
    const runEnvSeen = inside.spawned[0].options.env as NodeJS.ProcessEnv
    expect(runEnvSeen.MASON_URL).equals('https://mason.example')
    expect(runEnvSeen.MASON_API_KEY).equals('run-key')
    expect('MASON_TARGET' in runEnvSeen).equals(false)
    // No binary handed: Blocked, naming it, rather than PATH's mason.
    expect(() =>
      inRun({ env: { MASON_CLI_BIN: null } }, () => machineRemote(MACHINE))
    ).throws(BlockedError, 'MASON_CLI_BIN is not set')
  })

  it("runs each mason as a client command, HOME at the run's TS_E2E_MASON_HOME, and refuses without the run's Mason homes", async function () {
    const { deps, spawned } = fakes(answering(''))
    const remote = machineRemote(MACHINE, deps)
    await remote.ssh('true')
    await remote.copyTo('/tmp/up.bin', '/root/up.bin')
    remote.end(remote.follow('true'))
    for (const each of spawned) {
      const env = each.options.env as NodeJS.ProcessEnv
      expect(env.HOME).equals(masonHomes.TS_E2E_MASON_HOME)
      expect(env.MASON_DAEMON_HOME).equals(masonHomes.MASON_DAEMON_HOME)
      expect(env.MASON_CONFIG).equals(masonHomes.MASON_CONFIG)
    }
    // A run's own homes win over this process's.
    const run = fakes(answering(''))
    const own = {
      MASON_DAEMON_HOME: '/run-1/mason/daemon',
      MASON_CONFIG: '/run-1/mason/config.json',
      TS_E2E_MASON_HOME: '/run-1/mason/home'
    }
    await inRun(
      { env: own },
      async () =>
        await machineRemote(MACHINE, {
          spawn: run.deps.spawn,
          mason: '/m'
        }).ssh('true')
    )
    const seen = run.spawned[0].options.env as NodeJS.ProcessEnv
    expect(seen.HOME).equals('/run-1/mason/home')
    expect(seen.MASON_DAEMON_HOME).equals('/run-1/mason/daemon')
    // Without them, or with one in ~/.mason, nothing is spawned: Blocked.
    expect(() =>
      inRun({ env: { TS_E2E_MASON_HOME: null } }, () =>
        machineRemote(MACHINE, deps)
      )
    ).throws(BlockedError, 'TS_E2E_MASON_HOME is not set')
    const home = join(tmpdir(), `ts-e2e-machine-home-${process.pid}`)
    const inside = join(home, '.mason', 'daemon')
    expect(() =>
      inRun({ env: { HOME: home, MASON_DAEMON_HOME: inside } }, () =>
        machineRemote(MACHINE, deps)
      )
    ).throws(BlockedError, `MASON_DAEMON_HOME=${inside} puts Mason in`)
  })

  it('runs a command through mason ssh, its stdin given and its exit code kept', async function () {
    const { deps, spawned } = fakes(answering('root\n', 7, 'warn\n'))
    const remote = machineRemote(MACHINE, deps)
    expect(remote.machine).equals(MACHINE)
    expect(await remote.ssh('id -un', { input: 'in' })).deep.equals({
      code: 7,
      stdout: 'root\n',
      stderr: 'warn\n'
    })
    expect(spawned[0].command).equals(deps.mason)
    expect(spawned[0].args).deep.equals(['ssh', MACHINE, '--', 'id -un'])
    expect(spawned[0].child.input).equals('in')
  })

  it('answers 124 for a command past its timeout, and 127 for a mason that cannot start', async function () {
    const slow = fakes(() => undefined)
    const ran = await machineRemote(MACHINE, slow.deps).ssh('sleep 60', {
      timeoutMs: 20
    })
    expect(ran.code).equals(124)
    expect(ran.stderr).contains('mason ssh ran past 20 ms')
    // Its own group, ended whole: the ssh under mason holds the pipes open.
    expect(slow.spawned[0].options.detached).equals(true)
    expect(slow.kills).deep.equals([[-slow.spawned[0].child.pid, 'SIGTERM']])
    expect(slow.spawned[0].child.signalCode).equals('SIGTERM')
    // A group that ignores SIGTERM is killed after stopMs.
    const stubborn = fakes(() => undefined)
    const ignoring: MachineDeps = {
      ...stubborn.deps,
      kill: (target, signal) => {
        stubborn.kills.push([target, signal])
        if (signal === 'SIGKILL') exit(stubborn.spawned[0].child, null, signal)
      }
    }
    const killed = await machineRemote(MACHINE, ignoring).ssh('sleep 60', {
      timeoutMs: 20
    })
    expect(killed.code).equals(124)
    expect(stubborn.kills).deep.equals([
      [-stubborn.spawned[0].child.pid, 'SIGTERM'],
      [-stubborn.spawned[0].child.pid, 'SIGKILL']
    ])
    const missing = fakes(child => {
      setImmediate(() => child.emit('error', new Error('spawn mason ENOENT')))
    })
    const unstarted = await machineRemote(MACHINE, missing.deps).ssh('true')
    expect(unstarted).deep.equals({
      code: 127,
      stdout: '',
      stderr: 'Error: spawn mason ENOENT'
    })
  })

  it('reads a character split across two chunks whole', async function () {
    const bytes = Buffer.from('équipe é\n')
    const { deps } = fakes(child => {
      setImmediate(() => {
        child.stdout.write(bytes.subarray(0, 1))
        child.stderr.write(bytes.subarray(0, 1))
        setImmediate(() => {
          child.stdout.end(bytes.subarray(1))
          child.stderr.end(bytes.subarray(1))
          exit(child, 0)
        })
      })
    })
    expect(await machineRemote(MACHINE, deps).ssh('cat team')).deep.equals({
      code: 0,
      stdout: 'équipe é\n',
      stderr: 'équipe é\n'
    })
  })

  it('holds each stream to its cap: today’s text under it, head, marker and tail over it', async function () {
    const under = fakes(answering('twelve bytes', 0, 'four'))
    expect(
      await machineRemote(MACHINE, { ...under.deps, cap: 16 }).ssh('ls')
    ).deep.equals({ code: 0, stdout: 'twelve bytes', stderr: 'four' })
    const chunks = 2000
    const loud = fakes(child => {
      setImmediate(() => {
        for (let n = 0; n < chunks; n++) {
          child.stdout.write(String(n % 10).repeat(4))
        }
        child.stdout.end()
        child.stderr.end('err')
        exit(child, 0)
      })
    })
    const ran = await machineRemote(MACHINE, { ...loud.deps, cap: 16 }).ssh(
      'journalctl'
    )
    expect(ran.stdout).equals(
      `00001111\n[… ${chunks * 4 - 16} bytes in dropped …]\n88889999`
    )
    expect(ran.stderr).equals('err')
  })

  it('answers what run printed, and names the command and its last line when it fails', async function () {
    const ok = fakes(answering('up\n'))
    expect(await machineRemote(MACHINE, ok.deps).run('uptime')).equals('up\n')
    const failed = fakes(answering('', 3, 'first\nNo such file\n'))
    const error = await failure(
      machineRemote(MACHINE, failed.deps).run('cat /x', { timeoutMs: 1000 })
    )
    expect(error).instanceOf(HarnessError)
    expect(error.message).equals(`cat /x on ${MACHINE} exited 3: No such file`)
    const quiet = fakes(answering('', 1))
    expect(
      (await failure(machineRemote(MACHINE, quiet.deps).run('false'))).message
    ).equals(`false on ${MACHINE} exited 1`)
  })

  it('copies to and from the machine through mason scp', async function () {
    const { deps, spawned } = fakes(answering(''))
    const remote = machineRemote(MACHINE, deps)
    expect((await remote.copyTo('/tmp/up.bin', '/root/up.bin')).code).equals(0)
    expect((await remote.copyBack('/etc/hostname', '/tmp/host')).code).equals(0)
    expect(spawned.map(each => each.args)).deep.equals([
      ['scp', '/tmp/up.bin', `${MACHINE}:/root/up.bin`],
      ['scp', `${MACHINE}:/etc/hostname`, '/tmp/host']
    ])
  })

  it("gives rsync OpenSSH over mason's ssh-config, written once, private, in the stacks directory", async function () {
    const { deps, spawned } = fakes(answering('Host tm-*\n  User root\n'))
    const remote = machineRemote(MACHINE, deps)
    const shell = await remote.rsyncShell()
    const file = sshConfigFile(String(deps.mason), process.env)
    expect(file.startsWith(join(STACKS, 'mason-ssh-config-'))).equals(true)
    expect(shell).equals(
      `env HOME=${masonHomes.TS_E2E_MASON_HOME} ssh -F ${file}`
    )
    expect(readFileSync(file, 'utf8')).equals('Host tm-*\n  User root\n')
    expect(statSync(file).mode & 0o777).equals(0o600)
    expect(await machineRemote('tm-bbbbbbbbbb', deps).rsyncShell()).equals(
      shell
    )
    expect(spawned.map(each => each.args)).deep.equals([['ssh-config']])
    expect(remote.rsyncSource('/example/x/')).equals(
      `${MACHINE}@${MACHINE}:/example/x/`
    )
    expect(remote.rsyncSource('/example/x')).equals(
      `${MACHINE}@${MACHINE}:/example/x/`
    )
  })

  it('asks for the ssh-config again after a failed one', async function () {
    let tries = 0
    const { deps } = fakes(child => {
      tries++
      answering(
        tries === 1 ? '' : 'Host tm-*\n',
        tries === 1 ? 1 : 0,
        'no key'
      )(child)
    })
    const remote = machineRemote(MACHINE, deps)
    const error = await failure(remote.rsyncShell())
    expect(error).instanceOf(HarnessError)
    expect(error.message).equals('mason ssh-config exited 1: no key')
    await wait(0)
    const file = sshConfigFile(String(deps.mason), process.env)
    expect(await remote.rsyncShell()).equals(
      `env HOME=${masonHomes.TS_E2E_MASON_HOME} ssh -F ${file}`
    )
    expect(readFileSync(file, 'utf8')).equals('Host tm-*\n')
    expect(tries).equals(2)
  })

  it('writes one ssh-config per target, each named for its mason, MASON_TARGET and MASON_URL', async function () {
    const { deps, spawned } = fakes(answering('Host tm-*\n'))
    const mason = String(deps.mason)
    const first = { MASON_TARGET: 'example-a' }
    const second = { MASON_TARGET: 'example-b' }
    const a = await machineRemote(MACHINE, { ...deps, env: first }).rsyncShell()
    const b = await machineRemote(MACHINE, {
      ...deps,
      env: second
    }).rsyncShell()
    expect(a).equals(
      `env HOME=${masonHomes.TS_E2E_MASON_HOME} ssh -F ${sshConfigFile(mason, { ...first, ...masonHomes })}`
    )
    expect(b).equals(
      `env HOME=${masonHomes.TS_E2E_MASON_HOME} ssh -F ${sshConfigFile(mason, { ...second, ...masonHomes })}`
    )
    expect(a).not.equals(b)
    expect(spawned.map(each => each.args)).deep.equals([
      ['ssh-config'],
      ['ssh-config']
    ])
    expect(sshConfigFile(mason, { MASON_URL: 'https://a.example' })).not.equals(
      sshConfigFile(mason, { MASON_URL: 'https://b.example' })
    )
    expect(sshConfigFile(mason, first)).equals(
      sshConfigFile(mason, { ...first, UNRELATED: 'x' })
    )
    expect(sshConfigFile(mason, first)).matches(
      /mason-ssh-config-[0-9a-f]{12}$/
    )
  })

  it('renames the new block over the file, so a reader never sees it partly written, and leaves nothing beside it', async function () {
    const { deps } = fakes(answering('Host tm-*\n  User root\n'))
    const env = { MASON_TARGET: 'example-rename' }
    const file = sshConfigFile(String(deps.mason), { ...env, ...masonHomes })
    // Another process's block, open in a reader while this one writes.
    mkdirSync(STACKS, { recursive: true })
    writeFileSync(file, 'Host old\n')
    const before = statSync(file).ino
    await machineRemote(MACHINE, { ...deps, env }).rsyncShell()
    // A new file took the name: the old one was never truncated in place.
    expect(statSync(file).ino).not.equals(before)
    expect(readFileSync(file, 'utf8')).equals('Host tm-*\n  User root\n')
    expect(statSync(file).mode & 0o777).equals(0o600)
    expect(existsSync(`${file}.${process.pid}.tmp`)).equals(false)
  })
})

describe("a follow on a stack's machine", function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  withFakeMasonHomes()
  it('runs in its own process group, and end signals that group once', function () {
    const { deps, spawned, kills } = fakes(() => undefined)
    const remote = machineRemote(MACHINE, deps)
    const child = remote.follow('tail -n 0 -F /example/log/api.log')
    expect(spawned[0].args).deep.equals([
      'ssh',
      MACHINE,
      '--',
      'tail -n 0 -F /example/log/api.log'
    ])
    expect(spawned[0].options.detached).equals(true)
    expect(child.pid).equals(spawned[0].child.pid)
    remote.end(child)
    expect(kills).deep.equals([[-spawned[0].child.pid, 'SIGTERM']])
    remote.end(child)
    expect(kills).has.length(1)
  })

  it('signals nothing for a follow that ended on its own, ended or held', function () {
    const { deps, spawned, kills } = fakes(() => undefined)
    const remote = machineRemote(MACHINE, deps)
    const gone = remote.follow('tail -F /a')
    exit(spawned[0].child, 0)
    remote.end(gone)
    // One that exits is released: the exit hook leaves it alone.
    remote.follow('tail -F /b')
    exit(spawned[1].child, 255)
    endHeld()
    expect(kills).deep.equals([])
  })

  it('lets go of a follow that could not start: it emits error and never exit', async function () {
    const before = SIGNALS.map(name => process.listenerCount(name))
    const { deps, kills } = fakes(child => {
      setImmediate(() => {
        child.emit('error', new Error('spawn mason ENOENT'))
        child.emit('close', -2, null)
      })
    })
    const remote = machineRemote(MACHINE, deps)
    const child = remote.follow('tail -F /a')
    child.on('error', () => undefined)
    await wait(10)
    expect(SIGNALS.map(name => process.listenerCount(name))).deep.equals(before)
    endHeld()
    remote.end(child)
    expect(kills).deep.equals([])
  })

  it('ends a held follow with the process: the exit hook signals its group', function () {
    const { deps, spawned, kills } = fakes(() => undefined)
    const remote = machineRemote(MACHINE, deps)
    const child = remote.follow('tail -F /a')
    expect(process.listeners('exit')).includes(endHeld)
    endHeld()
    expect(kills).deep.equals([[-spawned[0].child.pid, 'SIGTERM']])
    remote.end(child)
  })
})

describe("a forward to a stack's machine", function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  withFakeMasonHomes()
  this.timeout(10000)

  it('answers a port the system handed out once it answers, and close ends its group', async function () {
    const { deps, spawned, kills } = fakes(listen)
    let forward: Awaited<
      ReturnType<ReturnType<typeof machineRemote>['forward']>
    >
    const real = await withoutProcessKill(async () => {
      forward = await machineRemote(MACHINE, deps).forward(5432)
      expect(spawned[0].args).deep.equals([
        'ssh',
        MACHINE,
        '--forward',
        `${forward.port}:5432`
      ])
      expect(spawned[0].options.detached).equals(true)
      expect(await answers(forward.port)).equals(true)
      expect(openForwardPorts()).includes(forward.port)
      expect(forward.ended()).equals(undefined)
      // Never dropped: no drop to answer for. A close is no drop either.
      expect(forward.dropped?.()).equals(undefined)
      await forward.close()
      expect(forward.dropped?.()).equals(undefined)
      expect(kills).deep.equals([[-spawned[0].child.pid, 'SIGTERM']])
      expect(openForwardPorts()).not.includes(forward.port)
      expect(await answers(forward.port)).equals(false)
      await forward.close()
      expect(kills).has.length(1)
    })
    expect(real).deep.equals([])
  })

  it('takes another port when ssh cannot listen on the first', async function () {
    const { deps, spawned, kills } = fakes((child, args) => {
      if (spawned.length === 1) {
        child.stderr.write(
          `bind [127.0.0.1]:${args[3].split(':')[0]}: Address already in use\n`
        )
        return
      }
      listen(child, args)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      timeoutMs: 2000
    })
    expect(spawned).has.length(2)
    expect(spawned[1].args[3]).equals(`${forward.port}:5432`)
    expect(spawned[0].args[3]).not.equals(spawned[1].args[3])
    expect(kills[0]).deep.equals([-spawned[0].child.pid, 'SIGTERM'])
    await forward.close()
  })

  it('gives up on a port that stays taken', async function () {
    const { deps, spawned } = fakes(child => {
      child.stderr.write('cannot listen to port: 1\n')
    })
    const error = await failure(
      machineRemote(MACHINE, deps).forward(5432, { tries: 2 })
    )
    expect(error.message).matches(
      new RegExp(`^could not forward to ${MACHINE}:5432: port \\d+ was taken$`)
    )
    expect(spawned).has.length(2)
  })

  it('throws when mason exits before the port answers, and when nothing answers in time', async function () {
    const early = fakes(child => {
      setImmediate(() => {
        child.stderr.write('relay refused\n')
        setImmediate(() => {
          exit(child, 1)
        })
      })
    })
    const exited = await failure(
      machineRemote(MACHINE, early.deps).forward(5432)
    )
    expect(exited).instanceOf(HarnessError)
    expect(exited.message).equals(
      `could not forward to ${MACHINE}:5432: mason ssh exited 1: relay refused`
    )
    const silent = fakes(() => undefined)
    const late = await failure(
      machineRemote(MACHINE, silent.deps).forward(5432, { timeoutMs: 50 })
    )
    expect(late.message).matches(/nothing answered on \d+ within 50 ms$/)
    expect(silent.kills).deep.equals([
      [-silent.spawned[0].child.pid, 'SIGTERM']
    ])
  })

  it('starts a dropped forward again on its port, five times at most', async function () {
    const { deps, spawned } = fakes((child, args) => {
      listen(child, args)
      setTimeout(() => {
        exit(child, 255)
      }, 60)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 10
    })
    for (let i = 0; i < 100 && forward.ended() == null; i++) await wait(20)
    expect(spawned).has.length(6)
    expect(new Set(spawned.map(each => each.args[3]))).deep.equals(
      new Set([`${forward.port}:5432`])
    )
    expect(forward.ended()).equals(
      'mason ssh exited 255; restarted 5 times, not again'
    )
    expect(openForwardPorts()).not.includes(forward.port)
    expect(await answers(forward.port)).equals(false)
    await forward.close()
  })

  it('counts the drops in a row: a restart that stays up gives the forward all its restarts again', async function () {
    // Seven drops, each once the restart before it has stayed up past steadyMs: more than restarts, and never ended.
    // Each child is dropped by the test once the forward has taken it, never on a timer of its own: under load a
    // timed drop came before the forward took its child, and the first start failed or a restart counted as a drop.
    const steadyMs = 40
    const { deps, spawned } = fakes(listen)
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 10,
      restarts: 2,
      steadyMs
    })
    for (let drop = 1; drop <= 7; drop++) {
      const current = spawned[drop - 1].child
      await until(() => taken(current))
      // Set after the forward's steady timer and due later, so it fires after that one: the restart has stayed up.
      await wait(steadyMs * 2)
      exit(current, 255)
      await until(() => spawned.length > drop)
    }
    await until(() => taken(spawned[7].child))
    expect(spawned).has.length(8)
    expect(forward.ended()).equals(undefined)
    // Recovered, but a client refused during a drop failed for the forward: the drop is still answered.
    expect(forward.dropped?.()).equals('mason ssh exited 255')
    expect(await answers(forward.port)).equals(true)
    await forward.close()
    // Drops closer together than steadyMs are in a row: the third ends it.
    const quick = fakes(listen)
    const flapping = await machineRemote(MACHINE, quick.deps).forward(5432, {
      restartMs: 10,
      restarts: 2,
      steadyMs: 5000
    })
    for (let drop = 1; drop <= 3; drop++) {
      const current = quick.spawned[drop - 1].child
      await until(() => taken(current))
      exit(current, 255)
      if (drop < 3) await until(() => quick.spawned.length > drop)
    }
    expect(quick.spawned).has.length(3)
    expect(flapping.ended()).equals(
      'mason ssh exited 255; restarted 2 times, not again'
    )
    await flapping.close()
  })

  it('counts a restart that fails as one and goes on, so a relay down for two restarts comes back', async function () {
    let runs = 0
    const { deps, spawned } = fakes((child, args) => {
      runs++
      if (runs === 2 || runs === 3) {
        setImmediate(() => {
          child.stderr.write('machine is not connected\n')
          exit(child, 1)
        })
        return
      }
      listen(child, args)
      if (runs === 1)
        setTimeout(() => {
          exit(child, 255)
        }, 40)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 10
    })
    for (let i = 0; i < 100 && spawned.length < 4; i++) await wait(20)
    for (let i = 0; i < 100 && !(await answers(forward.port)); i++) {
      await wait(20)
    }
    expect(spawned).has.length(4)
    expect(spawned[3].args[3]).equals(`${forward.port}:5432`)
    expect(await answers(forward.port)).equals(true)
    expect(forward.ended()).equals(undefined)
    expect(openForwardPorts()).includes(forward.port)
    await forward.close()
  })

  it('says why once every restart has failed', async function () {
    const { deps, spawned } = fakes((child, args) => {
      if (spawned.length > 1) {
        setImmediate(() => {
          child.stderr.write('machine gone\n')
          exit(child, 1)
        })
        return
      }
      listen(child, args)
      setTimeout(() => {
        exit(child, 255)
      }, 40)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 10
    })
    for (let i = 0; i < 100 && forward.ended() == null; i++) await wait(20)
    expect(spawned).has.length(6)
    expect(forward.ended()).equals(
      'mason ssh exited 1: machine gone; restarted 5 times, not again'
    )
    expect(openForwardPorts()).not.includes(forward.port)
    await forward.close()
  })

  it('takes a port only once it goes on answering: another listener that answered first is not its own', async function () {
    const foreign: Server[] = []
    const { deps, spawned } = fakes((child, args) => {
      if (spawned.length === 1) {
        // Another process took the port before ssh: it answers, and ssh
        // says it could not listen a moment after.
        const port = Number(args[3].split(':')[0])
        const other = createServer(socket => socket.destroy())
        foreign.push(other)
        other.listen(port, '127.0.0.1')
        setTimeout(() => {
          child.stderr.write(
            `channel_setup_fwd_listener_tcpip: cannot listen to port: ${port}\n`
          )
        }, 5)
        return
      }
      listen(child, args)
    })
    try {
      const forward = await machineRemote(MACHINE, {
        ...deps,
        settleMs: 60
      }).forward(5432)
      expect(spawned).has.length(2)
      expect(spawned[1].args[3]).equals(`${forward.port}:5432`)
      expect(spawned[0].args[3]).not.equals(spawned[1].args[3])
      await forward.close()
    } finally {
      foreign.forEach(server => server.close())
    }
  })

  it('starts nothing again once closed', async function () {
    const { deps, spawned } = fakes((child, args) => {
      listen(child, args)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 30
    })
    // The relay drops it; close comes before the restart would.
    exit(spawned[0].child, 255)
    await forward.close()
    await wait(80)
    expect(spawned).has.length(1)
    expect(forward.ended()).equals(undefined)
  })

  it('ends a restart under way at close, without waiting for it to answer', async function () {
    const { deps, spawned, kills } = fakes((child, args) => {
      // The first one answers; the restart never does, as a relay that is down.
      if (spawned.length === 1) listen(child, args)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 1
    })
    exit(spawned[0].child, 255)
    for (let i = 0; i < 50 && spawned.length < 2; i++) await wait(5)
    const began = Date.now()
    await forward.close()
    expect(Date.now() - began).lessThan(1000)
    expect(kills).deep.equals([[-spawned[1].child.pid, 'SIGTERM']])
    expect(spawned[1].child.signalCode).equals('SIGTERM')
    expect(spawned).has.length(2)
  })

  it('kills a group that does not exit after its stop wait, and close still resolves', async function () {
    const { deps, spawned, kills } = fakes(listen)
    const forward = await machineRemote(MACHINE, {
      ...deps,
      // SIGTERM is ignored, as by a group whose kill failed.
      kill: (target, signal) => {
        kills.push([target, signal])
        if (signal === 'SIGKILL') exit(spawned[0].child, null, signal)
      }
    }).forward(5432)
    await forward.close()
    expect(kills).deep.equals([
      [-spawned[0].child.pid, 'SIGTERM'],
      [-spawned[0].child.pid, 'SIGKILL']
    ])
  })

  it('ends a restart under way with the process, and starts nothing more', async function () {
    const { deps, spawned, kills } = fakes((child, args) => {
      // The first one answers; the restart never does, as a slow reconnect.
      if (spawned.length === 1) listen(child, args)
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432, {
      restartMs: 1
    })
    exit(spawned[0].child, 255)
    for (let i = 0; i < 50 && spawned.length < 2; i++) await wait(5)
    expect(spawned).has.length(2)
    endHeld()
    expect(kills[0]).deep.equals([-spawned[1].child.pid, 'SIGTERM'])
    await wait(50)
    expect(spawned[1].child.signalCode).equals('SIGTERM')
    expect(spawned).has.length(2)
    await forward.close()
  })

  it('ends with the process: the exit hook and a signal end every held group through its own kill', async function () {
    const one = fakes(listen)
    const two = fakes(() => undefined)
    const forward = await machineRemote(MACHINE, one.deps).forward(5432, {
      restartMs: 10
    })
    const follow = machineRemote(MACHINE, two.deps).follow('tail -F /a')
    endHeld()
    expect(one.kills).deep.equals([[-one.spawned[0].child.pid, 'SIGTERM']])
    expect(two.kills).deep.equals([[-two.spawned[0].child.pid, 'SIGTERM']])
    await wait(50)
    // Ended with the process, the forward is not started again.
    expect(one.spawned).has.length(1)
    await forward.close()
    machineRemote(MACHINE, two.deps).end(follow)

    const three = fakes(listen)
    const four = fakes(() => undefined)
    const before = process.listenerCount('SIGTERM')
    const another = (): void => undefined
    process.on('SIGTERM', another)
    try {
      const held = await machineRemote(MACHINE, three.deps).forward(5432, {
        restartMs: 10
      })
      const tail = machineRemote(MACHINE, four.deps).follow('tail -F /b')
      expect(process.listenerCount('SIGINT')).greaterThan(0)
      const real = await withoutProcessKill(async () => {
        process.emit('SIGTERM', 'SIGTERM')
        await wait(50)
      })
      // Another listener stays, so the signal is not raised again.
      expect(real).deep.equals([])
      expect(three.kills).deep.equals([
        [-three.spawned[0].child.pid, 'SIGTERM']
      ])
      expect(four.kills).deep.equals([[-four.spawned[0].child.pid, 'SIGTERM']])
      expect(three.spawned).has.length(1)
      expect(process.listenerCount('SIGTERM')).equals(before + 1)
      expect(openForwardPorts()).not.includes(held.port)
      await held.close()
      expect(tail.pid).equals(four.spawned[0].child.pid)
    } finally {
      process.removeListener('SIGTERM', another)
    }
  })

  it('raises the signal again when nothing else listens for it', async function () {
    const others = process.listeners('SIGHUP')
    others.forEach(listener => process.removeListener('SIGHUP', listener))
    const { deps } = fakes(listen)
    const forward = await machineRemote(MACHINE, deps).forward(5432)
    try {
      const real = await withoutProcessKill(async () => {
        process.emit('SIGHUP', 'SIGHUP')
        await wait(10)
      })
      expect(real).deep.equals([[process.pid, 'SIGHUP']])
      expect(process.listenerCount('SIGHUP')).equals(0)
    } finally {
      others.forEach(listener => process.on('SIGHUP', listener))
    }
    await forward.close()
  })

  it('removes its signal listeners once nothing is held', async function () {
    const before = SIGNALS.map(name => process.listenerCount(name))
    const { deps } = fakes(listen)
    const remote = machineRemote(MACHINE, deps)
    const forward = await remote.forward(5432)
    const tail = remote.follow('tail -F /a')
    expect(SIGNALS.map(name => process.listenerCount(name))).deep.equals(
      before.map(count => count + 1)
    )
    await forward.close()
    expect(SIGNALS.map(name => process.listenerCount(name))).deep.equals(
      before.map(count => count + 1)
    )
    remote.end(tail)
    expect(SIGNALS.map(name => process.listenerCount(name))).deep.equals(before)
  })

  it('ends a forward signalled while it first starts, as its group is held from the spawn', async function () {
    const before = SIGNALS.map(name => process.listenerCount(name))
    // Never answers, as a slow relay: the signal lands while it starts.
    const { deps, spawned, kills } = fakes(() => undefined)
    const another = (): void => undefined
    process.on('SIGTERM', another)
    try {
      const starting = failure(machineRemote(MACHINE, deps).forward(5432))
      for (let i = 0; i < 50 && spawned.length < 1; i++) await wait(5)
      expect(spawned).has.length(1)
      expect(openForwardPorts()).includes(
        Number(spawned[0].args[3].split(':')[0])
      )
      process.emit('SIGTERM', 'SIGTERM')
      expect(kills).deep.equals([[-spawned[0].child.pid, 'SIGTERM']])
      const error = await starting
      expect(error.message).equals(
        `could not forward to ${MACHINE}:5432: ended while it started`
      )
      expect(spawned).has.length(1)
      expect(spawned[0].child.signalCode).equals('SIGTERM')
    } finally {
      process.removeListener('SIGTERM', another)
    }
    expect(SIGNALS.map(name => process.listenerCount(name))).deep.equals(before)
  })

  it('lets go of a forward that could not start', async function () {
    const before = SIGNALS.map(name => process.listenerCount(name))
    const { deps } = fakes(answering('', 1, 'mason: not connected\n'))
    await failure(machineRemote(MACHINE, deps).forward(5432))
    expect(SIGNALS.map(name => process.listenerCount(name))).deep.equals(before)
  })

  it('takes a port whose [::1] bind alone failed as its own: ssh still listens on 127.0.0.1', async function () {
    const { deps, spawned } = fakes((child, args) => {
      listen(child, args)
      child.stderr.write(
        `bind [::1]:${args[3].split(':')[0]}: Address already in use\n`
      )
    })
    const forward = await machineRemote(MACHINE, deps).forward(5432)
    expect(spawned).has.length(1)
    expect(await answers(forward.port)).equals(true)
    await forward.close()
  })
})

const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
