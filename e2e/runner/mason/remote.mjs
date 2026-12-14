// Commands on a machine. A Mason test machine is reached through Mason's SSH
// relay (`mason ssh`, `mason scp`), by its id alone: no address, no key file.
// `exec` is injected so the tests answer for the machine; it runs `file` with
// `args` and answers `{ code, stdout, stderr }`.
import { spawn as spawnChild } from 'node:child_process'

import { Blocked } from '../secrets.mjs'

/** The exit status `execFile` answers for a program it ended at its deadline, as timeout(1) does. */
export const TIMED_OUT = 124

/**
 * Runs a program to its end, answering its exit code and output. `env` is
 * added to this process's environment. With `timeoutMs`, the program runs in
 * its own process group, and one still running past it has that group killed
 * (it and every process it started) and answers `TIMED_OUT`, its stderr
 * saying so. That group is held like a forward's while it runs: a signal to
 * this process, or its exit, ends the group too, as the terminal's signal no
 * longer reaches it.
 */
export function execFile(file, args, { input, cwd, env, timeoutMs } = {}) {
  return new Promise(resolve => {
    // No shell: `file` runs with `args` as they are, never re-read as a command line.
    const child = spawnChild(file, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      detached: timeoutMs != null,
      cwd: cwd ?? undefined,
      env: env == null ? process.env : { ...process.env, ...env }
    })
    const out = []
    const err = []
    let deadline
    const held =
      timeoutMs == null
        ? undefined
        : { end: () => endGroup(child, process.kill.bind(process)) }
    if (held != null) hold(held)
    const done = result => {
      clearTimeout(deadline)
      if (held != null) release(held)
      resolve(result)
    }
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', error =>
      done({ code: 127, stdout: '', stderr: String(error) })
    )
    child.on('close', code =>
      done({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString()
      })
    )
    if (timeoutMs != null) {
      deadline = setTimeout(() => {
        endGroup(child, process.kill.bind(process), 'SIGKILL')
        const stderr = Buffer.concat(err).toString()
        done({
          code: TIMED_OUT,
          stdout: Buffer.concat(out).toString(),
          stderr: `${stderr}${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}${file} did not finish within ${timeoutMs} ms: its process group was killed\n`
        })
      }, timeoutMs)
    }
    // A program that exits before reading its stdin closes the pipe: that is no error of the caller's.
    child.stdin.on('error', () => undefined)
    child.stdin.end(input ?? '')
  })
}

/** The exit status OpenSSH gives when it never reached the machine; `mason ssh` and `mason scp` pass it on. */
export const UNREACHED = 255

/** The exit status of a program that could not be run at all: `mason` is not there. */
export const NOT_FOUND = 127

/**
 * A Mason host's refusal of the version of the `mason` that asked it (its
 * HTTP 426, which `mason` prints and exits 1 on), in what `mason` printed or
 * in a reason holding it: `This mason CLI (2.5.0) is older than the oldest
 * host 2.8.0 accepts (2.7.0). Run `mason update`.`; undefined without one.
 */
export const versionRefusal = text =>
  /This mason CLI [^\n]*Run `mason update`\.?/.exec(String(text ?? ''))?.[0]

/** The header a `mason` names its version in on every request; a host that no longer accepts it answers 426. */
export const CLI_VERSION_HEADER = 'x-mason-cli-version'

/** A Mason test machine's id, as `mason machine create` prints it. */
export const MACHINE_ID = /^tm-[a-z2-7]{10}$/

/**
 * The ufw line an init script runs to admit SSH from Mason's relay alone.
 * Mason runs a machine's init script over the relay's own SSH connection, so
 * the address `SSH_CLIENT` names is the relay's as the machine sees it.
 * Anywhere else (a boot command, a console) there is no relay to admit: it
 * admits nothing and says so, and the script goes on, so the firewall it
 * enables after shuts 22 rather than staying off.
 */
export function relayOnlySsh() {
  return `if [ -n "\${SSH_CLIENT:-}" ]; then ufw allow proto tcp from "\${SSH_CLIENT%% *}" to any port 22; else echo 'relay-only ssh: no SSH_CLIENT, so no relay to admit; 22 stays shut' >&2; fi`
}

/** The timed programs this process holds open: each ended when the process exits or is signalled. */
const open = new Set()
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
let exitHook = false

/** Whether `child` has not exited yet. */
const running = child => child.exitCode == null && child.signalCode == null

/**
 * Sends `signal` to a timed program's process group: `mason`, its `ssh` and
 * the relay's proxy. One that exited is left alone: it has no group left, and
 * its id may be another process's by now.
 */
function endGroup(child, kill, signal = 'SIGTERM') {
  if (child.pid == null || !running(child)) return
  try {
    kill(-child.pid, signal)
  } catch {
    // Already gone.
  }
}

/**
 * A signal ends every open timed program, whose process groups would outlive
 * this process; then, when nothing else listens for it, the signal is raised
 * again so the process ends as it would have.
 */
function onSignal(signal) {
  for (const forward of open) forward.end()
  open.clear()
  SIGNALS.forEach(name => process.removeListener(name, onSignal))
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal)
}

function hold(forward) {
  if (!exitHook) {
    exitHook = true
    process.once('exit', () => open.forEach(held => held.end()))
  }
  if (open.size === 0) SIGNALS.forEach(name => process.on(name, onSignal))
  open.add(forward)
}

function release(forward) {
  if (!open.delete(forward)) return
  if (open.size === 0)
    SIGNALS.forEach(name => process.removeListener(name, onSignal))
}

/**
 * The remote side of a run on Mason test machine `machine`: `ssh`, `copyTo`,
 * `copyBack` and `waitForSsh`, through the relay as root. The target and key
 * are `mason`'s own (`MASON_TARGET`, `MASON_URL` with `MASON_API_KEY`, or
 * `mason login`'s), from the environment `env` adds to this process's. The
 * `mason` binary is `mason` when given, else the one installed on this
 * machine (../mason.mjs installedMason). `ssh`, `copyTo` and `copyBack`
 * end `mason` past `timeoutMs` (theirs, else this default; none when
 * neither is given), and answer `TIMED_OUT`; a binary that cannot be had
 * answers `NOT_FOUND`. `homes` are the run's Mason homes (../mason.mjs
 * runMasonHomes): every `mason` runs with them (masonCliEnv: its
 * MASON_DAEMON_HOME, MASON_CONFIG, and HOME, where its ssh key store is),
 * never in `~/.mason`; without them, or with one inside `~/.mason`, nothing
 * runs and each call answers `REFUSED`. A host that refuses the binary's
 * version (versionRefusal) is thrown as Blocked: every call would be refused.
 */
export function remote(
  machine,
  {
    exec = execFile,
    mason,
    env,
    homes,
    timeoutMs,
    installed = installedBin,
    checkHomes = checkedCliEnv
  } = {}
) {
  if (!MACHINE_ID.test(String(machine)))
    throw new Error(`${machine} is not a Mason test machine id`)
  let withEnv
  /** The deadline `exec` is given, when there is one (`run` adds the environment). */
  const execOptions = (limit = timeoutMs) =>
    limit == null ? {} : { timeoutMs: limit }
  /** Runs `mason` with `args`; with none installed it answers NOT_FOUND, as a missing program does. */
  const run = async (args, options) => {
    if (withEnv == null) {
      try {
        withEnv = { env: { ...(env ?? {}), ...(await checkHomes(homes)) } }
      } catch (error) {
        return { code: REFUSED, stdout: '', stderr: error.message }
      }
    }
    let bin = mason
    if (bin == null) {
      try {
        bin = await installed()
      } catch (error) {
        return {
          code: NOT_FOUND,
          stdout: '',
          stderr: error.message
        }
      }
    }
    const result = await exec(bin, args, { ...options, ...withEnv })
    const refusal =
      result.code === 0 ? undefined : versionRefusal(result.stderr)
    if (refusal != null)
      throw new Blocked(`the Mason host refuses ${bin}: ${refusal}`)
    return result
  }
  const ssh = async (command, input, options = {}) =>
    await run(['ssh', machine, '--', command], {
      input,
      ...execOptions(options.timeoutMs)
    })
  return {
    machine,
    /** Runs `command` in root's shell on the machine, `input` on its stdin. */
    ssh,
    copyTo: async (from, to, options = {}) =>
      await run(
        ['scp', from, `${machine}:${to}`],
        execOptions(options.timeoutMs)
      ),
    copyBack: async (from, to, options = {}) =>
      await run(
        ['scp', `${machine}:${from}`, to],
        execOptions(options.timeoutMs)
      ),
    /**
     * Waits until the machine answers through the relay, as a new one takes a
     * minute to. Each try ends past `tryTimeoutMs`, a try that stalls on the
     * relay counting as one that failed. A `mason` that could not be run is no
     * machine still starting: that fails at once.
     */
    waitForSsh: async ({
      tries = 60,
      pollMs = 5000,
      tryTimeoutMs = 30_000
    } = {}) => {
      for (let attempt = 1; ; attempt++) {
        const result = await ssh('true', undefined, { timeoutMs: tryTimeoutMs })
        if (result.code === 0) return
        const notRun = `could not run mason to reach ${machine}: ${result.stderr.trim()}`
        if (result.code === NOT_FOUND) throw new Blocked(notRun)
        if (result.code === REFUSED) throw new Error(notRun)
        if (attempt >= tries)
          throw new Error(
            `${machine} did not answer through mason ssh: ${result.stderr.trim()}`
          )
        await new Promise(resolve => setTimeout(resolve, pollMs))
      }
    }
  }
}

/** The code a call answers when its `mason` may not run: the run gave no Mason homes, or one inside `~/.mason`. */
export const REFUSED = 78

/** The environment a `mason` client command runs with (../mason.mjs masonCliEnv), once each of the run's `homes` is outside `~/.mason`. */
export async function checkedCliEnv(homes) {
  const { masonCliEnv, refuseNodeMason } = await import('../mason.mjs')
  if (homes == null)
    refuseNodeMason(undefined, "the run's Mason homes for mason ssh and scp")
  refuseNodeMason(homes.daemon, 'MASON_DAEMON_HOME')
  refuseNodeMason(homes.config, 'MASON_CONFIG')
  refuseNodeMason(homes.cli, "the mason CLI's HOME")
  return masonCliEnv(homes)
}

/** The installed `mason` (../mason.mjs installedMason), loaded when first asked. */
async function installedBin() {
  const { installedMason } = await import('../mason.mjs')
  return (await installedMason()).bin
}
