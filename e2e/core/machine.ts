import { type ChildProcess, spawn as spawnChild } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

import { STACKS } from './attach'
import { CappedBytes, TOOL_TEXT_CAP } from './cappedText'
import { masonClientEnv } from './masonHome'
import { HarnessError } from './result'
import { runEnv } from './runScope'
import { requireMasonBin } from './settings'

/**
 * A stack's Mason test machine, reached through Mason's SSH relay by its id
 * alone: `mason ssh`, `mason scp` and `mason ssh --forward`, as root. The
 * target and key are `mason`'s own (`MASON_TARGET`, or `MASON_URL` with
 * `MASON_API_KEY`), from the environment the runner hands this run
 * (`runScope.ts` runEnv), and `mason` is the binary it hands
 * (`MASON_CLI_BIN`): Blocked without it, never looked for here. Each
 * `mason` here is a client command, so it runs with HOME at the run's
 * `TS_E2E_MASON_HOME` (`masonHome.ts` masonClientEnv): its ssh store and data
 * are the run's, never `~/.mason`, and without the run's homes it is Blocked.
 */

/** A port on `host` that nothing listens on now: the system's pick, released at once. */
export async function freePort(host = '127.0.0.1'): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, host, () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => {
        resolve(port)
      })
    })
  })
}

/** A Mason test machine's id, as `mason machine create` prints it. */
export const MACHINE_ID = /^tm-[a-z2-7]{10}$/

export interface Ran {
  code: number
  stdout: string
  stderr: string
}

export interface Forward {
  /** The port on 127.0.0.1 that reaches the machine's own. */
  port: number
  close: () => Promise<void>
  /** Why the forward stopped for good, or undefined while it holds. */
  ended: () => string | undefined
  /**
   * Why the relay last dropped the forward since it opened, whether a
   * restart answered or not: undefined while it never dropped. A client
   * refused during the drop failed for the forward, though `ended` is
   * undefined once a restart answers.
   */
  dropped?: () => string | undefined
}

export interface MachineRemote {
  machine: string
  /** Runs `command` in root's shell on the machine; a timeout ends it and answers code 124. */
  ssh: (
    command: string,
    options?: { input?: string; timeoutMs?: number }
  ) => Promise<Ran>
  /** As `ssh`, answering its stdout, and throwing on any other exit than 0. */
  run: (
    command: string,
    options?: { input?: string; timeoutMs?: number }
  ) => Promise<string>
  /** `command` on the machine, left running in its own process group: its stdout is the caller's. */
  follow: (command: string) => ChildProcess
  /** Ends a `follow`'s process group: `mason`, its `ssh` and the relay's proxy. */
  end: (child: ChildProcess) => void
  copyTo: (from: string, to: string) => Promise<Ran>
  copyBack: (from: string, to: string) => Promise<Ran>
  /** rsync's `-e`: OpenSSH reading `mason ssh-config`'s block. */
  rsyncShell: () => Promise<string>
  /** rsync's side for `path` on the machine (the user named, for OpenSSH before 10.2). */
  rsyncSource: (path: string) => string
  /** A port the system hands out on 127.0.0.1, forwarded to the machine's 127.0.0.1:`remotePort`. */
  forward: (
    remotePort: number,
    options?: {
      timeoutMs?: number
      tries?: number
      restartMs?: number
      /** The drops in a row it is started again after: the count starts over once a restart has stayed up `steadyMs`. */
      restarts?: number
      steadyMs?: number
    }
  ) => Promise<Forward>
}

type Spawn = (
  command: string,
  args: string[],
  options: Parameters<typeof spawnChild>[2]
) => ChildProcess

type Kill = (pid: number, signal: NodeJS.Signals) => void

export interface MachineDeps {
  spawn?: Spawn
  mason?: string
  env?: NodeJS.ProcessEnv
  /** How a process group is ended: `process.kill`. */
  kill?: Kill
  /** How often `forward` asks whether its port answers. */
  probeMs?: number
  /**
   * How long a forward's port must go on answering, its ssh still running and
   * silent about the port, before the forward takes it as its own.
   */
  settleMs?: number
  /** How long ending a group waits for it to exit before it is killed. */
  stopMs?: number
  /** How many bytes of each stream a command's answer keeps: TOOL_TEXT_CAP. */
  cap?: number
}

/**
 * What OpenSSH prints when a local forward could not take its port on
 * 127.0.0.1. A failed `[::1]` bind alone is not that: ssh goes on listening
 * on 127.0.0.1, the address the forward is reached at.
 */
const COULD_NOT_LISTEN =
  /cannot listen to port|Could not request local forwarding|bind \[127\.0\.0\.1\]:\d+: Address already in use/

/** A forward or follow this process holds open: a forward's local port, and how to end its process group. */
interface Held {
  port?: number
  end: () => void
}

/** The forwards and follows this process holds open: each ended when the process exits or is signalled. */
const open = new Set<Held>()
const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
let exitHook = false

/** The local ports of the forwards open now: listeners of this run's own. */
export function openForwardPorts(): number[] {
  return [...open].flatMap(held => (held.port == null ? [] : [held.port]))
}

/** Ends a detached child's process group: `mason`, its `ssh` and the relay's proxy. */
function endGroup(
  child: ChildProcess,
  kill: Kill,
  signal: NodeJS.Signals = 'SIGTERM'
): void {
  try {
    if (child.pid != null) kill(-child.pid, signal)
  } catch {
    // Already gone.
  }
}

/**
 * A signal ends every open forward, whose process groups would outlive this
 * process; then, when nothing else listens for it, the signal is raised again
 * so the process ends as it would have.
 */
function onSignal(signal: NodeJS.Signals): void {
  for (const held of open) held.end()
  open.clear()
  SIGNALS.forEach(name => process.removeListener(name, onSignal))
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal)
}

/** The exit hook: every forward and follow still held is ended with this process. */
export function endHeld(): void {
  open.forEach(each => {
    each.end()
  })
}

function hold(held: Held): void {
  if (!exitHook) {
    exitHook = true
    process.once('exit', endHeld)
  }
  if (open.size === 0) SIGNALS.forEach(name => process.on(name, onSignal))
  open.add(held)
}

function release(held: Held): void {
  if (!open.delete(held)) return
  if (open.size === 0) {
    SIGNALS.forEach(name => process.removeListener(name, onSignal))
  }
}

/** The start of the name `mason ssh-config`'s block is written under, in {@link STACKS}. */
export const SSH_CONFIG = 'mason-ssh-config'

/**
 * The file `mason ssh-config`'s block for `mason` and its target
 * (`MASON_TARGET`, `MASON_URL` in `env`) is written to: one per target and
 * client home (`TS_E2E_MASON_HOME`, whose ssh store the block names), so
 * lanes on one Mac never read each other's.
 */
export function sshConfigFile(mason: string, env: NodeJS.ProcessEnv): string {
  const digest = createHash('sha256')
    .update(
      `${mason}\n${env.MASON_TARGET ?? ''}\n${env.MASON_URL ?? ''}\n${env.TS_E2E_MASON_HOME ?? ''}`
    )
    .digest('hex')
    .slice(0, 12)
  return join(STACKS, `${SSH_CONFIG}-${digest}`)
}

/** `mason ssh-config`'s block, written once per process and target, by its file. */
const configs = new Map<string, Promise<string>>()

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

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const running = (child: ChildProcess): boolean =>
  child.exitCode == null && child.signalCode == null

/** The machine `machine` through `mason`; `deps` stand in for the processes in tests. */
export function machineRemote(
  machine: string,
  deps: MachineDeps = {}
): MachineRemote {
  if (!MACHINE_ID.test(String(machine))) {
    throw new HarnessError(`${machine} is not a Mason test machine id`)
  }
  const spawn: Spawn = deps.spawn ?? spawnChild
  // The run's environment (runScope.ts): the target and key the runner handed this run, never another run's or the
  // shell's, and the installed binary it handed (MASON_CLI_BIN), never looked for here. A client command's: HOME is
  // the run's TS_E2E_MASON_HOME, checked with the run's other Mason homes.
  const handed = deps.env == null ? runEnv() : { ...runEnv(), ...deps.env }
  const mason = deps.mason ?? requireMasonBin(handed)
  const env = masonClientEnv(handed)
  const probeMs = deps.probeMs ?? 200
  const settleMs = deps.settleMs ?? 300
  const stopMs = deps.stopMs ?? 5000
  const kill: Kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal))
  const cap = deps.cap ?? TOOL_TEXT_CAP
  const follows = new Map<ChildProcess, Held>()

  const execMason = async (
    args: string[],
    options: { input?: string; timeoutMs?: number } = {}
  ): Promise<Ran> =>
    await new Promise(resolve => {
      const child = spawn(mason, args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        // Its own process group, so a timeout ends the ssh that holds the
        // pipes open with it, not `mason` alone.
        detached: true
      })
      // Ended with the process or by a signal, as a follow is: in a group of
      // its own, a terminal's signal no longer reaches it.
      const held: Held = {
        end: () => {
          if (running(child)) endGroup(child, kill)
        }
      }
      hold(held)
      // Kept as bytes and read once at the end: a character split across
      // two chunks is read whole. Each stream is held to the cap, its head
      // and its last bytes (cappedText.ts CappedBytes): a command that
      // prints more cannot build a string over V8's limit (L112).
      const out = new CappedBytes(cap)
      const err = new CappedBytes(cap)
      const text = (bytes: CappedBytes): string => bytes.text('dropped')
      let timedOut = false
      let killing: ReturnType<typeof setTimeout> | undefined
      child.stdout?.on('data', (bytes: Buffer) => {
        out.push(bytes)
      })
      child.stderr?.on('data', (bytes: Buffer) => {
        err.push(bytes)
      })
      const timer =
        options.timeoutMs == null
          ? undefined
          : setTimeout(() => {
              timedOut = true
              endGroup(child, kill)
              // A group that ignores the signal is killed.
              killing = setTimeout(() => {
                endGroup(child, kill, 'SIGKILL')
              }, stopMs)
            }, options.timeoutMs)
      const done = (): void => {
        clearTimeout(timer)
        clearTimeout(killing)
        release(held)
      }
      child.on('error', error => {
        done()
        resolve({ code: 127, stdout: text(out), stderr: String(error) })
      })
      child.on('close', code => {
        done()
        const stderr = text(err)
        resolve({
          code: timedOut ? 124 : (code ?? 1),
          stdout: text(out),
          stderr: timedOut
            ? `${stderr}mason ssh ran past ${options.timeoutMs} ms\n`
            : stderr
        })
      })
      // A command that exits before reading its stdin closes the pipe: no error of ours.
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(options.input ?? '')
    })

  const ssh: MachineRemote['ssh'] = async (command, options = {}) =>
    await execMason(['ssh', machine, '--', command], options)

  return {
    machine,
    ssh,
    run: async (command, options) => {
      const ran = await ssh(command, options)
      if (ran.code !== 0) {
        const last = ran.stderr.trim().split('\n').at(-1) ?? ''
        throw new HarnessError(
          `${command} on ${machine} exited ${ran.code}${last === '' ? '' : `: ${last}`}`
        )
      }
      return ran.stdout
    },
    follow: command => {
      const child = spawn(mason, ['ssh', machine, '--', command], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        // Its own process group, so ending it ends ssh and the proxy with it.
        detached: true
      })
      const held: Held = {
        end: () => {
          endGroup(child, kill)
        }
      }
      follows.set(child, held)
      hold(held)
      // Let go when it exits, or when it could not start: a spawn that fails
      // emits 'error' and never 'exit'.
      const letGo = (): void => {
        follows.delete(child)
        release(held)
      }
      child.once('exit', letGo)
      child.once('error', letGo)
      return child
    },
    end: child => {
      // Only a follow still held: one ended or exited is released already.
      const held = follows.get(child)
      if (held == null) return
      follows.delete(child)
      release(held)
      // One that already ended has no group left to end, and its id may be another's now.
      if (child.exitCode == null && child.signalCode == null) {
        endGroup(child, kill)
      }
    },
    copyTo: async (from, to) =>
      await execMason(['scp', from, `${machine}:${to}`]),
    copyBack: async (from, to) =>
      await execMason(['scp', `${machine}:${from}`, to]),
    rsyncShell: async () => {
      const file = sshConfigFile(mason, env)
      let config = configs.get(file)
      if (config == null) {
        config = (async () => {
          const printed = await execMason(['ssh-config'])
          if (printed.code !== 0) {
            throw new HarnessError(
              `mason ssh-config exited ${printed.code}: ${printed.stderr.trim()}`
            )
          }
          // One file per target beside the stacks registry, written once per
          // process and never deleted: it holds paths and a key tag, no
          // secret. Another process may be reading it: it is written under
          // this process's own name and renamed over it, so a reader sees
          // the whole of the old block or the whole of the new one.
          mkdirSync(STACKS, { recursive: true })
          const written = `${file}.${process.pid}.tmp`
          writeFileSync(written, printed.stdout, { mode: 0o600 })
          // writeFileSync's mode applies only to a file it creates.
          chmodSync(written, 0o600)
          renameSync(written, file)
          return file
        })()
        configs.set(file, config)
        config.catch(() => configs.delete(file))
      }
      // OpenSSH finds its own files from the password database, not HOME;
      // the `mason` the block may run as its proxy is a client command.
      return `env HOME=${env.HOME} ssh -F ${await config}`
    },
    rsyncSource: path => `${machine}@${machine}:${path.replace(/\/$/, '')}/`,
    forward: async (remotePort, options = {}) => {
      const timeoutMs = options.timeoutMs ?? 60_000
      const tries = options.tries ?? 3
      const restartMs = options.restartMs ?? 1000
      const restarts = options.restarts ?? 5
      const steadyMs = options.steadyMs ?? 60_000

      /**
       * `mason ssh --forward` on `port`: its child once the port answers, else
       * why not. `spawned` is told the child at once, so a forward ended while
       * it starts can end it too.
       */
      const start = async (
        port: number,
        spawned: (child: ChildProcess) => void = () => undefined
      ): Promise<
        | { child: ChildProcess; why: () => string }
        | { child?: undefined; taken: boolean; why: string }
      > => {
        const child = spawn(
          mason,
          ['ssh', machine, '--forward', `${port}:${remotePort}`],
          // Its own process group, so closing it ends ssh and the proxy with it.
          { env, stdio: ['ignore', 'ignore', 'pipe'], detached: true }
        )
        spawned(child)
        // What the child said and how it ended, as its events arrive.
        const seen: { stderr: string; exited?: string } = { stderr: '' }
        child.stderr?.on('data', (bytes: Buffer) => {
          seen.stderr += String(bytes)
        })
        child.on('error', error => {
          seen.exited ??= String(error)
        })
        child.on('exit', code => {
          const said = seen.stderr.trim()
          seen.exited ??= `mason ssh exited ${code}${said === '' ? '' : `: ${said}`}`
        })
        const deadline = Date.now() + timeoutMs
        while (
          seen.exited == null &&
          !COULD_NOT_LISTEN.test(seen.stderr) &&
          Date.now() < deadline
        ) {
          if (await answers(port)) {
            // Another process may hold the port: ssh then says it could not
            // listen, or exits, a moment after that one answered.
            await sleep(settleMs)
            if (!COULD_NOT_LISTEN.test(seen.stderr) && seen.exited == null) {
              return { child, why: () => seen.exited ?? 'mason ssh ended' }
            }
            break
          }
          await sleep(probeMs)
        }
        // One that exited (a close ended it, or the relay refused it) has no group left.
        if (seen.exited == null) endGroup(child, kill)
        const taken = COULD_NOT_LISTEN.test(seen.stderr)
        return {
          taken,
          why: taken
            ? `port ${port} was taken`
            : (seen.exited ??
              `nothing answered on ${port} within ${timeoutMs} ms`)
        }
      }

      /**
       * Ends `current`'s group and waits for it to exit, up to `stopMs`, then
       * kills the group; one that exited is left alone.
       */
      const stop = async (current: ChildProcess): Promise<void> => {
        if (!running(current)) return
        await new Promise<void>(resolve => {
          const killing = setTimeout(() => {
            endGroup(current, kill, 'SIGKILL')
            resolve()
          }, stopMs)
          current.once('exit', () => {
            clearTimeout(killing)
            resolve()
          })
          endGroup(current, kill)
        })
      }

      let port = 0
      let child: ChildProcess | undefined
      let closed = false
      let left = restarts
      let ended: string | undefined
      // The last drop's why, kept once a restart answers: a client refused meanwhile failed for the forward.
      let dropped: string | undefined
      let waiting: ReturnType<typeof setTimeout> | undefined
      // Set once a restart answers: when it fires, the restart has stayed up, and the drops in a row start over.
      let steady: ReturnType<typeof setTimeout> | undefined
      let restarting: Promise<void> | undefined
      /** A child while it starts, before it answers: the first's or a restart's. */
      let starting: ChildProcess | undefined
      // Ended with the process, or by a signal: never started again, and a
      // child starting is ended with it. Held from the first spawn, as a
      // signal while that one starts would otherwise leave its group
      // running. Between a drop and its restart the group has ended
      // already: nothing to signal.
      const held: Held = {
        end: () => {
          closed = true
          clearTimeout(waiting)
          clearTimeout(steady)
          if (child != null && running(child)) endGroup(child, kill)
          if (starting != null) endGroup(starting, kill)
        }
      }
      hold(held)
      let started: Awaited<ReturnType<typeof start>> | undefined
      try {
        for (let attempt = 1; attempt <= tries; attempt++) {
          port = await freePort('127.0.0.1')
          held.port = port
          started = await start(port, spawned => {
            starting = spawned
          })
          starting = undefined
          if (closed) {
            if (started.child != null) endGroup(started.child, kill)
            throw new HarnessError(
              `could not forward to ${machine}:${remotePort}: ended while it started`
            )
          }
          if (started.child != null || !started.taken) break
        }
        if (started?.child == null) {
          throw new HarnessError(
            `could not forward to ${machine}:${remotePort}: ${started?.why ?? 'no try'}`
          )
        }
      } catch (error) {
        release(held)
        throw error
      }
      child = started.child
      /**
       * Starts the forward again on its port after `restartMs`, `why` being
       * how the last one ended. A restart that fails counts as one, and the
       * next follows it, until the restarts are spent: then `ended` says why.
       * They count the drops in a row: a restart that answers and stays up
       * `steadyMs` gives the forward all its restarts again, so a long run's
       * blips, each recovered, never add up to its end.
       */
      const again = (why: string): void => {
        clearTimeout(steady)
        if (closed) return
        dropped = why
        if (left <= 0) {
          ended = `${why}; restarted ${restarts} times, not again`
          release(held)
          return
        }
        left--
        waiting = setTimeout(() => {
          waiting = undefined
          restarting = (async () => {
            const next = await start(port, spawned => {
              starting = spawned
            })
            starting = undefined
            if (closed) {
              if (next.child != null) await stop(next.child)
              return
            }
            if (next.child == null) {
              again(next.why)
              return
            }
            child = next.child
            watch(child, next.why)
            steady = setTimeout(() => {
              left = restarts
            }, steadyMs)
          })()
        }, restartMs)
      }
      // A forward the relay dropped is started again on the same port.
      const watch = (current: ChildProcess, why: () => string): void => {
        current.once('exit', () => {
          if (closed || current !== child) return
          again(why())
        })
      }
      watch(child, started.why)
      return {
        port,
        ended: () => ended,
        dropped: () => dropped,
        close: async () => {
          release(held)
          if (closed) return
          closed = true
          // A restart not begun never begins; one under way is ended now,
          // and its start gives up once its child exits.
          clearTimeout(waiting)
          clearTimeout(steady)
          if (starting != null) endGroup(starting, kill)
          if (child != null) await stop(child)
          await restarting
        }
      }
    }
  }
}
