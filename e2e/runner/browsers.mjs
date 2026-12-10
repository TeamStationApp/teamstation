// This machine's own browser, through its own local `mason daemon`: headless
// Chromium on a browser droplet, Chrome for Testing on a Mac. The runner
// starts a daemon of its own name (never another agent's), and every web
// attach the harness makes through it carries the caller's `jev` and
// `anthropic` in `ai` when the caller supplied them, whatever the spec
// declares, so the daemon's AI checks can spend them; they never reach the
// test. Every browser it opens gets a fresh, empty profile directory under
// the run directory, which goes when the run ends, so no browser starts
// signed in from an earlier run. At most `browserSlots` browsers are open at
// once.
//
// The daemon runs with a 3-hour idle timeout (DAEMON_IDLE_TIMEOUT_SEC): a
// scenario can spend more than the daemon's default 30 idle minutes on its
// stack before its first browser step, and a daemon that left on its own
// fails that step with DAEMON_UNAVAILABLE. The run shuts it down when it
// ends. It runs under the runner's own daemon home (`MASON_DAEMON_HOME`,
// mason.mjs daemonHome), never the Mason node's `~/.mason/daemon`, and is
// connected with `hub: false`, so no hub ever answers for it.
// Its log is kept in the run's results directory, outside the daemon's own
// run directory, and a lost socket names why it went.
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

import { inProcessHome, refuseNodeMason } from './mason.mjs'
import { HarnessFault } from './secrets.mjs'

/**
 * Seconds the run's daemon may go without a request before it exits (the
 * client's `idleTimeout`, `mason daemon serve --idle-timeout`, both in seconds):
 * 3 hours, longer than any scenario spends on its stack before its first
 * browser step, yet finite, so the daemon (and its Chromium) of a runner
 * that was killed outright, and never shut it down, still exits on its own
 * rather than staying on the shared Mac for good.
 */
export const DAEMON_IDLE_TIMEOUT_SEC = 3 * 60 * 60

/** Where this machine's browser is: on a Mac, or on a browser droplet. */
export const placementHere = (platform = process.platform) =>
  platform === 'darwin' ? 'mac' : 'droplet'

/**
 * A device whose every `assertVisible` that passes also saves the screen
 * it passed on, as `<screens>/<attach>-<n>-<text>.png`.
 */
export function keepingScreens(device, screens, attach) {
  let count = 0
  return new Proxy(device, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (typeof value !== 'function') return value
      if (property !== 'assertVisible') return value.bind(target)
      return async (...args) => {
        const answer = await value.apply(target, args)
        const text = String(args[0]?.text ?? args[0] ?? '')
          .replace(/[^A-Za-z0-9]+/g, '-')
          .slice(0, 40)
        try {
          mkdirSync(screens, { recursive: true })
          writeFileSync(
            join(
              screens,
              `${attach}-${String(++count).padStart(2, '0')}-${text}.png`
            ),
            await target.screenshot()
          )
        } catch {
          // A screen that could not be kept is no failure of the run.
        }
        return answer
      }
    }
  })
}

/** Whether `dir` is inside `root`, not `root` itself. */
const inside = (root, dir) => {
  const path = relative(resolve(root), resolve(dir))
  return path !== '' && !path.startsWith('..') && !isAbsolute(path)
}

/**
 * A fresh, empty profile directory under `profiles` for a web attach: the
 * one the caller named when it is under `profiles` and empty (the harness
 * makes its own there, and reads the browser's port from it), else a new
 * one of the runner's.
 */
export function freshProfile(profiles, asked, name) {
  if (
    typeof asked === 'string' &&
    inside(profiles, asked) &&
    (!existsSync(asked) || readdirSync(asked).length === 0)
  ) {
    mkdirSync(asked, { recursive: true })
    return asked
  }
  const base = String(name ?? 'web').replace(/[^A-Za-z0-9-]+/g, '-') || 'web'
  for (let n = 1; ; n++) {
    const dir = join(profiles, n === 1 ? base : `${base}-${n}`)
    if (existsSync(dir)) continue
    mkdirSync(dir, { recursive: true })
    return dir
  }
}

/**
 * A client whose every attach carries `ai`, when there are keys to carry,
 * and `flowDir`, the folder the daemon may write a step's files in (a
 * screenshot's capture), when given; with `screens` (a folder), each
 * attached device keeps the screens its passing `assertVisible`s saw there;
 * with `profiles` (a folder), every web attach's browser gets a fresh,
 * empty profile directory under it (`freshProfile`).
 */
export function withAiKeys(client, ai, { screens, flowDir, profiles } = {}) {
  if (ai == null && screens == null && flowDir == null && profiles == null)
    return client
  const wrapped = Object.create(client)
  let count = 0
  wrapped.attach = async options => {
    const web = profiles != null && options?.platform === 'web'
    const extra = web
      ? {
          ...(options.extra ?? {}),
          userDataDir: freshProfile(
            profiles,
            options.extra?.userDataDir,
            options.device
          )
        }
      : options?.extra
    const device = await client.attach({
      ...options,
      ...(extra == null ? {} : { extra }),
      ...(ai == null ? {} : { ai }),
      ...(flowDir == null ? {} : { flowDir })
    })
    return screens == null
      ? device
      : keepingScreens(device, screens, `attach${++count}`)
  }
  return wrapped
}

/** Whether process `pid` is still running. */
export const pidAlive = pid => {
  if (!(Number.isInteger(pid) && pid > 0)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** The daemon `name`'s run directory: where its info says, else under `$MASON_DAEMON_HOME`, which is set (never Mason's default, `~/.mason/daemon`). */
export const daemonRunDir = (name, info, env = process.env) =>
  info?.runDir ??
  join(
    refuseNodeMason(env.MASON_DAEMON_HOME, 'MASON_DAEMON_HOME', { env }),
    'run',
    name
  )

/**
 * Keeps the daemon's `daemon.log` at `kept`, outside its run directory: a
 * hard link, which goes on growing with the log and outlives the run
 * directory; where it cannot link, `refresh` copies it there instead.
 */
export function keepDaemonLog(source, kept) {
  let linked = false
  try {
    mkdirSync(resolve(kept, '..'), { recursive: true })
    rmSync(kept, { force: true })
    linkSync(source, kept)
    linked = true
  } catch {
    // Another file system, or no log yet: copied when asked.
  }
  return {
    path: kept,
    refresh: () => {
      if (linked) return
      try {
        copyFileSync(source, kept)
      } catch {
        // A log that is gone stays as last copied.
      }
    }
  }
}

/** Whether `error` says the daemon's socket is gone or refuses. */
export const daemonLost = error =>
  error != null &&
  (error.code === 'DAEMON_UNAVAILABLE' ||
    /daemon\.sock\b.*\b(ENOENT|ECONNREFUSED)\b/.test(String(error.message)))

/**
 * Why the daemon whose socket went is gone: its run directory deleted, or
 * how it exited, read from the last lines of its log (`stopped (idle)` and
 * the like, or `daemon exited: …`), or that it died with no word there.
 */
export function daemonLossCause({ runDir, pid, log, alive = pidAlive }) {
  const gone = !existsSync(runDir)
  let lines = []
  try {
    lines = readFileSync(log, 'utf8').trim().split('\n')
  } catch {
    // No log to read.
  }
  const last = lines.slice(-20)
  const said = [...last]
    .reverse()
    .find(line =>
      /\bstopped \(|daemon exited:|panic:|fatal error:|\[FATAL\]/.test(line)
    )
  const running = alive(pid)
  const parts = []
  if (gone) parts.push(`the daemon's run dir ${runDir} was deleted`)
  if (running) parts.push(`the daemon (pid ${pid}) is still running`)
  else if (said != null) {
    const stopped = said.match(/\bstopped \(([^)]*)\)/)
    parts.push(
      stopped != null
        ? `the daemon${pid ? ` (pid ${pid})` : ''} exited: stopped (${stopped[1]})${stopped[1] === 'idle' ? ', its idle timeout ran out' : ''}`
        : `the daemon${pid ? ` (pid ${pid})` : ''} exited: ${said.replace(/^[\d:.]+\s+/, '').trim()}`
    )
  } else
    parts.push(
      `the daemon${pid ? ` (pid ${pid})` : ''} is gone with no exit in its log (a crash or a kill)`
    )
  return parts.join('; ')
}

const explained = Symbol('daemonLossExplained')

/**
 * `target` whose every call that rejects because the daemon's socket went
 * rejects with the cause appended (`explain`); what `attach` answers is
 * wrapped the same way.
 */
export function explainingLoss(target, explain) {
  const wrap = value =>
    value != null && typeof value === 'object'
      ? explainingLoss(value, explain)
      : value
  const mark = error => {
    if (daemonLost(error) && error[explained] !== true) {
      try {
        error.message = `${error.message} (${explain()})`
        error[explained] = true
      } catch {
        // A frozen error goes as it is.
      }
    }
    throw error
  }
  return new Proxy(target, {
    get(object, property) {
      const value = Reflect.get(object, property, object)
      if (typeof value !== 'function') return value
      return (...args) => {
        let answer
        try {
          answer = value.apply(object, args)
        } catch (error) {
          mark(error)
        }
        if (answer == null || typeof answer.then !== 'function') return answer
        return answer.then(
          result => (property === 'attach' ? wrap(result) : result),
          mark
        )
      }
    }
  })
}

/**
 * Starts (or reaches) the local daemon named `name`, with a 3-hour idle
 * timeout (DAEMON_IDLE_TIMEOUT_SEC), and answers the client the harness opens browsers with, the
 * handoff's `browser` and a close that shuts the daemon down again when
 * this run started it, then deletes `profiles`, the folder under the run
 * directory that holds each browser's fresh profile. With `logDir` (the
 * run's results directory) the daemon's log is kept there as
 * `mason-<name>.log`. `env` is where the client reads `MASON_DAEMON_HOME`,
 * which the runner set first (mason.mjs readyLocalDaemon) to the run's
 * `home`: anything else, unset or inside `~/.mason` among them, is a
 * HarnessFault before the client connects (mason.mjs inProcessHome). A call that fails because the daemon's socket
 * went names why. Closing twice does nothing more.
 */
export async function openLocalBrowser({
  Mason,
  name,
  home,
  ai,
  screens,
  flowDir,
  profiles,
  logDir,
  placement = placementHere(),
  say = () => {},
  alive = pidAlive,
  env = process.env,
  homedir: own = homedir
}) {
  if (profiles == null)
    throw new Error(
      'openLocalBrowser needs profiles, a folder under the run directory'
    )
  try {
    inProcessHome(home, { env, homedir: own })
  } catch (error) {
    throw new HarnessFault(
      `the local daemon ${name} runs only under the run's daemon home: ${error.message}`
    )
  }
  mkdirSync(profiles, { recursive: true })
  const daemon = await Mason.connect({
    daemon: name,
    hub: false,
    idleTimeout: DAEMON_IDLE_TIMEOUT_SEC
  })
  // A hub answering for this machine's own daemon would attach the browser
  // where none of this run's calls look for it (DEVICE_NOT_FOUND).
  if (daemon.info?.hub) {
    await daemon.close?.().catch(() => undefined)
    throw new Error(
      `the local daemon ${name} was answered by the hub ${daemon.info.hub} (its run dir ${daemon.info.runDir ?? 'unknown'}), not by a daemon of this run`
    )
  }
  const runDir = daemonRunDir(name, daemon.info, env)
  const source = join(runDir, 'daemon.log')
  const kept =
    logDir == null
      ? undefined
      : keepDaemonLog(source, join(logDir, `mason-${name}.log`))
  say(
    `local mason daemon ${name} (home ${env.MASON_DAEMON_HOME}) for this machine's browser (${placement === 'mac' ? 'Chrome for Testing' : 'headless Chromium'}), each browser on a fresh profile${ai == null ? '' : `, AI keys: ${Object.keys(ai).join(', ')}`}`
  )
  const explain = () => {
    kept?.refresh()
    const cause = daemonLossCause({
      runDir,
      pid: daemon.info?.pid,
      log: kept?.path ?? source,
      alive
    })
    return kept == null ? cause : `${cause}; its log: ${kept.path}`
  }
  let closing
  return {
    client: explainingLoss(
      withAiKeys(daemon, ai, { screens, flowDir, profiles }),
      explain
    ),
    browser: { daemon: name, placement },
    close: async () => {
      closing ??= (async () => {
        kept?.refresh()
        if (daemon.started) await daemon.shutdown().catch(() => undefined)
        else await daemon.close().catch(() => undefined)
        kept?.refresh()
        rmSync(profiles, { recursive: true, force: true })
      })()
      await closing
    }
  }
}

/** At most `size` holders at once, in this process; the others wait their turn. */
export class Slots {
  constructor(size) {
    this.size = Math.max(1, size)
    this.held = 0
    this.waiting = []
  }

  async take() {
    if (this.held < this.size) {
      this.held++
      return () => this.give()
    }
    await new Promise(resolve => this.waiting.push(resolve))
    this.held++
    return () => this.give()
  }

  give() {
    this.held--
    this.waiting.shift()?.()
  }
}
