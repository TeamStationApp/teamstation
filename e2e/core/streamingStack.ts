import { type ChildProcess, spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { AttachedHandle } from './attach'
import { nodeDatabaseUrl, runOnStack } from './dropletStack'
import { MACHINE_ID, type MachineRemote, machineRemote } from './machine'
import { BlockedError, HarnessError } from './result'
import type { StreamingFixture } from './streaming'

export { nodeDatabaseUrl, runOnStack }

/** What the streaming scripts drive on a stack. */
export interface LegacyStack {
  /** Variables every legacy script sees while the stack is up. */
  env: Record<string, string>
  apiLog: string
  /** Whether the API has an xAI speech key. */
  speech: boolean
  /** Seeds the accounts again, after something dropped the database. */
  reseed: () => void
  /** Restarts the API, with `speech` left out of its config when `speech` is false. */
  restartApi: (options?: { speech?: boolean }) => Promise<void>
  /**
   * Starts the stack's own API again when a script stopped it and left a
   * server of its own on the API port (scoreboardServer's restart).
   */
  ensureApi: () => Promise<void>
  stop: () => Promise<void>
}

/** What an attached stack's handle must carry for the streaming scripts. */
export interface StreamingHandle extends AttachedHandle {
  api: string
  /** The stack's Mason test machine: `mason ssh <machine>`, as root, through the relay. */
  machine: string
  /** The API's log on the stack's server. */
  serverLog: string
  /** The HLS work directory on the stack's server. */
  hlsRoot: string
  /** The stack's Postgres URL, as `openStack` forwards it here. */
  databaseUrl: string
  /** The publisher droplet that sends the synthetic cameras, and its token. */
  publisher?: { url: string; token: string }
  /** The bench's address the stack's RTMP ingest is open to (`rtmp-bench`), for a phone that publishes. */
  rtmpBench?: { address: string }
}

export function requireStreamingHandle(
  handle: AttachedHandle
): StreamingHandle {
  const missing = [
    'api',
    'machine',
    'serverLog',
    'hlsRoot',
    'databaseUrl'
  ].filter(name => typeof handle[name] !== 'string' || handle[name] === '')
  if (missing.length > 0) {
    throw new HarnessError(
      `stack "${handle.id}" cannot run the streaming scripts: its handle has no ${missing.join(', ')}`
    )
  }
  if (!MACHINE_ID.test(String(handle.machine))) {
    throw new HarnessError(
      `stack "${handle.id}" names ${String(handle.machine)}, which is not a Mason test machine id`
    )
  }
  return handle as StreamingHandle
}

/** Where the droplet's files are mirrored on this Mac. */
export interface Mirrors {
  serverLog: string
  hlsRoot: string
}

export function mirrorsIn(dir: string): Mirrors {
  return { serverLog: join(dir, 'api.log'), hlsRoot: join(dir, 'hls') }
}

/**
 * The variables the streaming scripts read, pointed at the attached stack:
 * its origins and database, and the local mirrors of its log and HLS files.
 */
export function streamingStackEnv(
  handle: StreamingHandle,
  mirrors: Mirrors
): Record<string, string> {
  const api = handle.api.replace(/\/$/, '')
  const host = api.replace(/\/api\/v1$/, '')
  return {
    TS_E2E_HOST: host,
    TS_E2E_WEB: handle.origin,
    TS_E2E_DATABASE_URL: nodeDatabaseUrl(handle.databaseUrl),
    TS_DATABASE: nodeDatabaseUrl(handle.databaseUrl),
    TS_E2E_SERVER_LOG: mirrors.serverLog,
    TS_STREAM_API: api,
    TS_STREAM_WEB: handle.origin,
    TS_STREAM_SERVER_LOG: mirrors.serverLog,
    TS_STREAM_HLS_ROOT: mirrors.hlsRoot,
    REPLAY_WEB_URL: handle.origin,
    REPLAY_API: api,
    REPLAY_SERVER_LOG: mirrors.serverLog,
    // The scripts launch the production app unless told otherwise; the
    // stack's builds are TeamStation Develop.
    TS_STREAM_APP_ID: 'app.teamstation.develop',
    ...(typeof handle.rtmp === 'string' ? { TS_STREAM_RTMP: handle.rtmp } : {})
  }
}

/** The follow of the API's log on the machine: new lines only. */
export function followCommand(handle: StreamingHandle): string {
  return `tail -n 0 -F ${handle.serverLog}`
}

/**
 * The commands that keep the mirrors fresh, through the stack's machine: the
 * follow of the log (run with `remote.follow`), and a copy of the HLS tree by
 * rsync over OpenSSH reading `mason ssh-config`'s block.
 */
export async function mirrorCommands(
  handle: StreamingHandle,
  mirrors: Mirrors,
  remote: MachineRemote
): Promise<{ tail: string; rsync: [string, string[]] }> {
  return {
    // New lines only: a script looking for its own sign-in code must not
    // find an earlier run's for the same address.
    tail: followCommand(handle),
    rsync: [
      'rsync',
      [
        '-a',
        '--delete',
        '-e',
        await remote.rsyncShell(),
        remote.rsyncSource(handle.hlsRoot),
        `${mirrors.hlsRoot}/`
      ]
    ]
  }
}

type Spawn = (command: string, args: string[]) => ChildProcess

const spawnQuiet: Spawn = (command, args) =>
  spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })

/**
 * A legacy stack over an attached stack's machine: nothing is served from
 * this Mac. The API's log is followed and the HLS tree copied every
 * `everyMs`, both through mason. A script that would reseed or restart the
 * API is blocked, since those run on the machine. A copy never throws: one
 * whose `mason ssh-config` ask fails is skipped like a failed rsync and told
 * to `warn` (stderr) once, until a copy asks successfully again, and the next
 * copy asks again. So neither `ensureApi()` nor `stop()`'s last copy ever
 * replaces a scenario's verdict or the error a caller's `finally` is passing
 * on.
 */
export function attachedLegacyStack(
  handle: StreamingHandle,
  dir: string,
  options: {
    everyMs?: number
    spawn?: Spawn
    remoteFor?: (machine: string) => MachineRemote
    warn?: (line: string) => void
  } = {}
): LegacyStack {
  const warn =
    options.warn ??
    ((line: string) => {
      process.stderr.write(`${line}\n`)
    })
  const run = options.spawn ?? spawnQuiet
  const mirrors = mirrorsIn(dir)
  mkdirSync(mirrors.hlsRoot, { recursive: true })
  writeFileSync(mirrors.serverLog, '')
  const remote = (options.remoteFor ?? machineRemote)(handle.machine)
  /**
   * The mirror's commands, kept once asked for successfully: one that failed
   * (`mason ssh-config` refused, say) is asked for again by the next copy.
   */
  let commands: ReturnType<typeof mirrorCommands> | undefined
  const ask = async (): ReturnType<typeof mirrorCommands> => {
    commands ??= mirrorCommands(handle, mirrors, remote)
    const asked = commands
    try {
      return await asked
    } catch (error) {
      if (commands === asked) commands = undefined
      throw error
    }
  }
  // Asked for at once, answered by the first copy: an unanswered rejection would end the process.
  ask().catch(() => undefined)
  const log = createWriteStream(mirrors.serverLog, { flags: 'a' })
  let tail: ChildProcess | undefined
  let retrying: ReturnType<typeof setTimeout> | undefined
  const follow = (): void => {
    retrying = undefined
    if (stopped) return
    tail = remote.follow(followCommand(handle))
    tail.stdout?.pipe(log, { end: false })
    // Read and dropped: a pipe nobody reads fills, and its writer stops.
    tail.stderr?.resume()
    // A tail that ends, or that could not start, is started again.
    let again = false
    const retry = (): void => {
      if (again || stopped) return
      again = true
      retrying = setTimeout(follow, 2000)
    }
    tail.on('exit', retry)
    tail.on('error', retry)
  }
  let stopped = false
  let copying: Promise<void> | undefined
  /** Whether the last ask failed and was told: one outage is told once. */
  let failing = false
  const copy = async (): Promise<void> => {
    if (copying != null) {
      await copying
      return
    }
    copying = (async () => {
      let rsync: [string, string[]]
      try {
        rsync = (await ask()).rsync
        failing = false
      } catch (error) {
        if (!failing) {
          warn(
            `copying ${handle.machine}'s HLS tree failed, and the next copy asks again: ${error instanceof Error ? error.message : String(error)}`
          )
        }
        failing = true
        return
      }
      await new Promise<void>(resolve => {
        const child = run(...rsync)
        // A live tree loses segments mid-copy, and rsync says so for each one:
        // unread, that fills its pipe and the copy never ends.
        child.stdout?.resume()
        child.stderr?.resume()
        child.on('exit', () => {
          resolve()
        })
        child.on('error', () => {
          resolve()
        })
      })
    })()
    try {
      await copying
    } finally {
      copying = undefined
    }
  }
  follow()
  const timer = setInterval(() => {
    copy().catch(() => undefined)
  }, options.everyMs ?? 5000)
  const elsewhere = (what: string) => () => {
    throw new BlockedError(`${what} runs on the attached stack's droplet`)
  }
  return {
    env: streamingStackEnv(handle, mirrors),
    apiLog: mirrors.serverLog,
    speech: false,
    reseed: elsewhere('reseeding'),
    restartApi: async () => {
      elsewhere('restarting the API')()
    },
    ensureApi: async () => {
      await copy()
    },
    stop: async () => {
      stopped = true
      clearInterval(timer)
      clearTimeout(retrying)
      // A line the follow still sends would be written to an ended log.
      tail?.stdout?.unpipe(log)
      if (tail != null) remote.end(tail)
      try {
        await copy()
      } finally {
        log.end()
      }
    }
  }
}

/** Seeds the streaming world on the attached stack's database. */
export async function seedStreamingFixture(
  cwd: string,
  handle: StreamingHandle,
  mailbox: string,
  scratch: string
): Promise<StreamingFixture> {
  return (await runOnStack({
    cwd,
    handle,
    script: 'src/server/dev/fixtures/cli.ts',
    args: ['streaming', '--json', '--mailbox', mailbox],
    scratch
  })) as StreamingFixture
}
