import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { AttachedHandle, StackEntry } from './attach'
import { fetchShowingCause } from './fetchCause'
import type { FixtureManifest } from './fixtures'
import type { ServerError } from './invariants'
import type { JevControl, JevView } from './jevStub'
import { MACHINE_ID, type MachineRemote, machineRemote } from './machine'
import { ROOT } from './manifest'
import { BlockedError, HarnessError } from './result'
import type { StackHandle } from './spec'

/**
 * A stack on a Mason test machine of its own, as the devops repo's e2e-stack
 * makes it (version 4 of the handle): its pool name and origin, the API, the
 * machine's id (`mason ssh <machine>`), the API's log and HLS root on it, its
 * Postgres URL as the machine sees it (`openStack` forwards it here), and the
 * fault server's control route, when the ref has it.
 */
export interface DropletHandle extends AttachedHandle {
  name: string
  api: string
  machine: string
  serverLog: string
  hlsRoot: string
  databaseUrl: string
  faults?: { url: string; token: string }
}

/** The handle as a droplet stack's, or why it is not one. */
export function requireDropletHandle(handle: AttachedHandle): DropletHandle {
  if (handle.version < 4) {
    throw new HarnessError(
      `stack "${handle.id}" has a version ${handle.version} handle: take it down and bring it up again through teamstation-devops: npm run e2e -- stack up`
    )
  }
  const missing = [
    'name',
    'api',
    'machine',
    'serverLog',
    'hlsRoot',
    'databaseUrl'
  ].filter(name => typeof handle[name] !== 'string' || handle[name] === '')
  if (missing.length > 0) {
    throw new HarnessError(
      `stack "${handle.id}" is not a droplet stack: its handle has no ${missing.join(', ')}`
    )
  }
  if (!MACHINE_ID.test(String(handle.machine))) {
    throw new HarnessError(
      `stack "${handle.id}" names ${String(handle.machine)}, which is not a Mason test machine id`
    )
  }
  return handle as DropletHandle
}

/**
 * A stack's entry with its database reachable from here: when its handle
 * names a Mason machine, one forward of the machine's Postgres to a port the
 * system hands out, and the handle's `databaseUrl` on that port. Every reader
 * of `databaseUrl` then reaches the stack through it. `close` ends the
 * forward; `explain` answers a failure of work on the stack, naming why the
 * forward ended when it has. An entry with no machine comes back as it is.
 */
export async function openStack(
  entry: StackEntry,
  options: { remoteFor?: (machine: string) => MachineRemote } = {}
): Promise<OpenedStack> {
  const handle = entry.handle
  if (handle == null || typeof handle.machine !== 'string') {
    return {
      entry,
      close: async () => undefined,
      ended: () => undefined,
      dropped: () => undefined,
      explain: error => error
    }
  }
  if (typeof handle.databaseUrl !== 'string') {
    throw new HarnessError(`stack "${entry.id}" names no databaseUrl`)
  }
  const url = new URL(handle.databaseUrl)
  const remote = (options.remoteFor ?? machineRemote)(handle.machine)
  const forward = await remote.forward(
    Number(url.port === '' ? 5432 : url.port)
  )
  url.hostname = '127.0.0.1'
  url.port = String(forward.port)
  const machine = handle.machine
  const ended = (): string | undefined => {
    const why = forward.ended()
    return why == null ? undefined : `forward to ${machine} ended: ${why}`
  }
  const dropped = (): string | undefined => {
    const gone = ended()
    if (gone != null) return gone
    const why = forward.dropped?.()
    return why == null
      ? undefined
      : `forward to ${machine} dropped and restarted: ${why}`
  }
  return {
    entry: { ...entry, handle: { ...handle, databaseUrl: url.toString() } },
    close: forward.close,
    ended,
    dropped,
    explain: error => {
      // A client of a forward that dropped says only that it was refused. A
      // Blocked scenario names a gap no forward causes: it stays Blocked.
      if (error instanceof BlockedError) return error
      const why = dropped()
      if (why == null) return error
      return new HarnessError(why, { cause: error })
    }
  }
}

export interface OpenedStack {
  entry: StackEntry
  close: () => Promise<void>
  /**
   * `forward to <machine> ended: <why>` once the forward has ended for good
   * (its restarts spent), so every later client of it would be refused.
   */
  ended: () => string | undefined
  /**
   * `ended`'s answer once the forward has ended, else `forward to <machine>
   * dropped and restarted: <why>` once the relay dropped it since it opened,
   * though a restart answered: a client refused during the drop failed for
   * the forward, not for the work.
   */
  dropped: () => string | undefined
  /** `error`, or a harness error naming why the forward dropped or ended (`error` its cause) when it has. */
  explain: (error: unknown) => unknown
}

/**
 * Runs `fn` with the stack's database forwarded here (`openStack`), and ends
 * the forward when `fn` settles, either way: what `fn` answers or throws.
 * A forward that ended for good while `fn` ran, or that the relay dropped
 * though a restart answered, fails it as the harness's (`forward to
 * <machine> ended: <why>`, or `… dropped and restarted: <why>`): `fn` may
 * have caught its clients' refusals and answered them as its own failure,
 * as a scenario run does. An answer `keep` takes (a passing outcome, which
 * no refusal produced) is answered all the same. `fn` is handed the
 * forward's `ended` and `dropped` too, to check before it records anything
 * the forward may have caused.
 */
export async function withOpenStack<T>(
  entry: StackEntry,
  fn: (
    opened: StackEntry,
    forward: {
      ended: () => string | undefined
      dropped: () => string | undefined
    }
  ) => Promise<T>,
  options: {
    remoteFor?: (machine: string) => MachineRemote
    keep?: (result: T) => boolean
  } = {}
): Promise<T> {
  const opened = await openStack(entry, options)
  let answer: T
  try {
    answer = await fn(opened.entry, {
      ended: opened.ended,
      dropped: opened.dropped
    })
  } catch (error) {
    throw opened.explain(error)
  } finally {
    await opened.close()
  }
  const why = opened.dropped()
  if (why != null && options.keep?.(answer) !== true) {
    throw new HarnessError(why)
  }
  return answer
}

/**
 * The handle's database URL for node's `pg`, with `sslmode=require` read as
 * libpq reads it: encrypted, without verifying the certificate, as psql and
 * other libpq clients take the handle's URL. `pg` alone would read it as
 * full verification.
 */
export function nodeDatabaseUrl(url: string): string {
  if (!/[?&]sslmode=require\b/.test(url) || /[?&]uselibpqcompat=/.test(url))
    return url
  return `${url}&uselibpqcompat=true`
}

/**
 * Runs a fixture script of this checkout against the stack's database, from
 * a scratch directory whose server config names that database, allows
 * fixtures, and adds `config`. Returns the JSON the script prints. The
 * fixtures read the database itself and refuse one holding a real address.
 */
export async function runOnStack(options: {
  cwd: string
  handle: { databaseUrl: string }
  script: string
  args: string[]
  scratch: string
  config?: Record<string, unknown>
}): Promise<unknown> {
  const { cwd, handle, script, args } = options
  mkdirSync(options.scratch, { recursive: true })
  // A directory of this call's own: two seeds at once in one process (run-many)
  // must not share a server config, or one seeds the other's database.
  const scratch = mkdtempSync(join(options.scratch, 'seed-'))
  const config = join(scratch, 'serverConfig.json')
  writeFileSync(
    config,
    JSON.stringify({
      ...options.config,
      testSettings: true,
      databaseUrl: nodeDatabaseUrl(handle.databaseUrl)
    }),
    { mode: 0o600 }
  )
  const register = join(cwd, 'node_modules/sucrase/register')
  if (!existsSync(dirname(register))) {
    rmSync(scratch, { recursive: true, force: true })
    throw new HarnessError(`no sucrase under ${cwd}: run npm install there`)
  }
  const child = spawn(
    process.execPath,
    ['-r', register, join(cwd, script), ...args],
    { cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (bytes: Buffer) => (stdout += String(bytes)))
  child.stderr.on('data', (bytes: Buffer) => (stderr += String(bytes)))
  const status = await new Promise<number | null>(resolve => {
    child.on('close', resolve)
  })
  // It names the database's password: gone as soon as the seed is.
  rmSync(scratch, { recursive: true, force: true })
  if (status !== 0) {
    throw new HarnessError(`${script} failed: ${stderr.slice(-2000)}`)
  }
  return JSON.parse(stdout)
}

/** Seeds a fixture world on the stack's database, as `npm run fixtures` would on its own. */
export async function seedOnStack(
  handle: { id: string; databaseUrl: string },
  world: string,
  mailbox: string,
  cwd = ROOT
): Promise<FixtureManifest> {
  return (await runOnStack({
    cwd,
    handle,
    script: 'src/server/dev/fixtures/cli.ts',
    args: [world, '--json', '--mailbox', mailbox],
    scratch: join(tmpdir(), `e2e-seed-${handle.id}-${process.pid}`)
  })) as FixtureManifest
}

/** The fault server's control route on a droplet, by its token. */
export interface FaultControl {
  /** Any of the fault server's control routes, `route` under /__e2e/. */
  call: (method: string, route: string, body?: unknown) => Promise<unknown>
  setFault: (fault: string | null) => Promise<void>
  serverErrors: (since: number) => Promise<ServerError[]>
  /** The Jev stand-in's script and the requests it has seen since it was set. */
  jev: () => Promise<JevView>
  /** Replaces the Jev stand-in's script; what it leaves out is the default. */
  setJev: (control: Partial<JevControl>) => Promise<JevView>
}

export function faultControl(
  faults: { url: string; token: string },
  fetchFn: typeof fetch = fetch
): FaultControl {
  const base = faults.url.endsWith('/') ? faults.url : `${faults.url}/`
  const call = async (
    method: string,
    route: string,
    body?: unknown
  ): Promise<unknown> => {
    const reply = await fetchShowingCause(
      `${base}${route}`,
      {
        method,
        headers: {
          authorization: `Bearer ${faults.token}`,
          'content-type': 'application/json'
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15000)
      },
      fetchFn
    )
    if (!reply.ok) {
      throw new HarnessError(
        `the stack's fault server answered ${method} ${route} with ${reply.status}`
      )
    }
    return await reply.json()
  }
  return {
    call,
    setFault: async fault => {
      await call('PUT', 'fault', { fault })
    },
    serverErrors: async since =>
      (
        (await call('GET', `errors?since=${since}`)) as {
          errors: ServerError[]
        }
      ).errors,
    jev: async () => (await call('GET', 'jev')) as JevView,
    setJev: async control => (await call('PUT', 'jev', control)) as JevView
  }
}

/**
 * The handle a scenario gets for a droplet stack: it seeds worlds on the
 * droplet's database (on `mailbox`), and reads its 5xx and sets its fault
 * through the fault server, when the stack has one.
 */
export function dropletStackHandle(
  entry: StackEntry,
  options: { mailbox?: string; fetchFn?: typeof fetch; cwd?: string } = {}
): StackHandle {
  if (entry.handle == null) {
    throw new HarnessError(`stack "${entry.id}" has no handle`)
  }
  const handle = requireDropletHandle(entry.handle)
  const control =
    handle.faults == null
      ? undefined
      : faultControl(handle.faults, options.fetchFn)
  return {
    kind: 'isolated',
    origin: entry.origin,
    webDir: undefined,
    attached: handle,
    adopt: async origin => origin,
    ...(entry.baselineManifest == null
      ? {}
      : { baselineManifest: entry.baselineManifest }),
    seedWorld: async (name: string) => {
      if (options.mailbox == null) {
        throw new BlockedError(
          'no test mailbox: set mailbox in the local settings'
        )
      }
      return await seedOnStack(handle, name, options.mailbox, options.cwd)
    },
    serverErrors: async since => await control?.serverErrors(since),
    ...(control == null
      ? {}
      : {
          setFault: async (fault: string | null) => {
            await control.setFault(fault)
          },
          jev: { read: control.jev, set: control.setJev }
        })
  }
}
