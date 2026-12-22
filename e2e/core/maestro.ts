import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

import { requireInProcessMasonHome } from './masonHome'
import { BlockedError } from './result'
import { currentRun, runVars } from './runScope'
import { requireMasonBin, UNDER_RUNNER } from './settings'

/** The part of the Mason client the framework uses. */
export interface MaestroDevice {
  [command: string]: any
  screenshot: () => Promise<Uint8Array>
  hierarchy: () => Promise<unknown>
  state: () => Promise<Record<string, unknown>>
  detach: () => Promise<unknown>
}

export interface MaestroDaemon {
  readonly hub?: boolean
  close?: () => Promise<unknown>
  attach: (options: Record<string, unknown>) => Promise<MaestroDevice>
  shutdown: () => Promise<unknown>
}

/** The Mason client's module, as `@edge.app/mason` exports it. */
export interface MasonModule {
  Mason: {
    connect: (options: Record<string, unknown>) => Promise<MaestroDaemon>
  }
}

/** What the end-to-end runner hands the harness: its connected clients, and the client module when it has one. */
export interface HandedLive {
  /** The client connected to the Mason target; a qualified id is attached through it. */
  maestro?: {
    attach: (options: Record<string, unknown>) => Promise<MaestroDevice>
  }
  /**
   * The row's browsers: the Mason mesh's pool (`meshSession.ts`
   * MasonBrowsers), or the client of a local daemon that owns this
   * machine's browser.
   */
  browser?:
    | { attach: (options: Record<string, unknown>) => Promise<MaestroDevice> }
    | { features: string[]; lease: () => Promise<unknown> }
  /** The client module itself, `{ Mason }`'s class. */
  Mason?: MasonModule['Mason']
}

/**
 * The clients the runner handed over for the run that is going
 * (`runScope.ts` `inRun`, which `runScenario` opens), else undefined.
 */
export function handedLive(): HandedLive | undefined {
  return currentRun()?.live
}

/**
 * The Mason client: the run's handed one, else `@edge.app/mason`
 * from the package directory the runner names (`MASON_CLI_ROOT`), so
 * TeamStation takes no dependency on it. Blocked without either, and
 * before either is handed out, without the run's Mason homes or when this
 * process's MASON_DAEMON_HOME, which a client in this process reads, is not
 * the run's (`masonHome.ts`): it would otherwise fall back to, or reach,
 * another daemon home.
 */
export function handedClient(env = runVars()): MasonModule {
  requireInProcessMasonHome(env)
  const handed = handedLive()
  if (handed?.Mason != null) return { Mason: handed.Mason }
  const root = env.MASON_CLI_ROOT
  if (root == null || root === '') {
    throw new BlockedError(
      `no Mason client was handed over: ${UNDER_RUNNER} (MASON_CLI_ROOT is not set)`
    )
  }
  const dir = resolve(root)
  if (!existsSync(join(dir, 'dist', 'cjs', 'index.js'))) {
    throw new BlockedError(
      `no Mason client was handed over: no built @edge.app/mason client at ${dir}; ${UNDER_RUNNER}`
    )
  }
  return createRequire(join(dir, 'package.json'))(
    '@edge.app/mason'
  ) as MasonModule
}

/** Where a Mason target serves its devices. */
export function devicesUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/v2/test-devices`
}

/** The part of a hub client the framework uses (maestro-d `docs/daemon/js.md`). */
export interface MaestroHubClient {
  lease: (options: Record<string, unknown>) => Promise<MaestroDevice>
  close: () => Promise<unknown>
}

/** A device on the Mason target: `<udid>@<node>`. Always a real one. */
export function isHubDevice(device: string): boolean {
  return device.includes('@')
}

/**
 * How long each hub lease runs, and how often it is renewed while the run
 * holds the device: nothing renews a lease on its own, and a soak can run
 * for hours.
 */
export const HUB_LEASE_SEC = 3600
export const HUB_RENEW_MS = 20 * 60 * 1000

/**
 * A hub as the daemon a run attaches through. A hub leases its devices, and
 * reuses the first session on a device whatever a later attach asks, so the
 * lease carries the attach's whole configuration. It refuses `flowDir` and
 * `outputDir` from a remote caller: captures go to the absolute paths the
 * run names. Each lease is renewed until the run ends with `close()`, which
 * ends the leases this process took; a hub serves `shutdown` only on its own
 * socket.
 */
export function hubDaemon(
  hub: MaestroHubClient,
  renewEveryMs = HUB_RENEW_MS
): MaestroDaemon {
  const renewals: Array<ReturnType<typeof setInterval>> = []
  return {
    attach: async options => {
      const attach = Object.fromEntries(
        Object.entries(options).filter(
          ([key]) =>
            key !== 'flowDir' && key !== 'outputDir' && key !== 'device'
        )
      )
      const device = await hub.lease({
        device: options.device,
        ttlSec: HUB_LEASE_SEC,
        attach
      })
      const renewal = setInterval(() => {
        device.renew?.({ ttlSec: HUB_LEASE_SEC })?.catch?.(() => undefined)
      }, renewEveryMs)
      // A Node timer; the DOM's types, under which e2e/ is also checked,
      // make it a number.
      ;(renewal as unknown as { unref?: () => void }).unref?.()
      renewals.push(renewal)
      return device
    },
    shutdown: async () => {
      for (const renewal of renewals.splice(0)) clearInterval(renewal)
      await hub.close()
    }
  }
}

/**
 * Sends each device to the hub or to the local daemon by its id: a hub's
 * devices are `<udid>@<hub>`; anything else (a browser, a simulator, a
 * phone on this machine's USB) is local. Each is opened the first time a
 * device needs it, and both are shut down at the end.
 */
export function routingDaemon(
  openHub: () => Promise<MaestroDaemon>,
  openLocal: () => Promise<MaestroDaemon>
): MaestroDaemon {
  let hub: Promise<MaestroDaemon> | undefined
  let local: Promise<MaestroDaemon> | undefined
  return {
    attach: async options => {
      const id = typeof options.device === 'string' ? options.device : ''
      if (isHubDevice(id))
        return await (await (hub ??= openHub())).attach(options)
      return await (await (local ??= openLocal())).attach(options)
    },
    // Each closes on its own: a hub that never opened, or would not close,
    // neither keeps the local daemon open nor hides the run's own error.
    shutdown: async () => {
      const results = await Promise.allSettled(
        [hub, local]
          .filter(daemon => daemon != null)
          .map(async daemon => {
            await (await daemon).shutdown()
          })
      )
      for (const result of results)
        if (result.status === 'rejected')
          console.error(`maestro-d did not close: ${String(result.reason)}`)
    }
  }
}

/** How `connectDaemon` opens what it routes to. */
export interface ConnectOptions {
  env?: NodeJS.ProcessEnv
  /** Who holds a lease this process takes on the target, as listings show it. */
  holder?: string
  /** More of the local daemon's connect options (`idleTimeout`). */
  local?: Record<string, unknown>
  /** Called with the local daemon once it is open. */
  opened?: (daemon: MaestroDaemon) => void
}

/**
 * The Mason target's devices, through the handed client: the runner's own
 * connected client when it handed one over (it already holds the leases),
 * else `Mason.connect({ url: <MASON_URL>/api/v2/test-devices, token:
 * MASON_API_KEY })`, which leases each device as it attaches. Blocked
 * without both variables.
 */
async function openTarget(options: ConnectOptions): Promise<MaestroDaemon> {
  const env = options.env ?? runVars()
  const live = handedLive()?.maestro
  if (live != null) {
    return {
      // The runner leased the device; run directories are this machine's.
      attach: async ({ flowDir: _localDir, ...attach }) =>
        await live.attach(attach),
      // The runner's client outlives the scenario: the runner closes it.
      shutdown: async () => undefined
    }
  }
  const url = env.MASON_URL
  const token = env.MASON_API_KEY
  if (url == null || url === '' || token == null || token === '') {
    throw new BlockedError(
      `a device by its qualified id needs a Mason target: MASON_URL and MASON_API_KEY are not set; ${UNDER_RUNNER}`
    )
  }
  const { Mason } = handedClient(env)
  const target = (await Mason.connect({
    url: devicesUrl(url),
    token
  })) as unknown as MaestroHubClient
  const { holder } = options
  return hubDaemon(
    holder == null
      ? target
      : {
          lease: async lease => await target.lease({ ...lease, holder }),
          close: async () => await target.close()
        }
  )
}

/**
 * A daemon on this machine, `name`, for a browser or a simulator:
 * `Mason.connect({ daemon: name, hub: false })` with the handed binary
 * (MASON_CLI_BIN, the `mason` installed on the machine).
 */
async function openLocal(
  name: string,
  options: ConnectOptions
): Promise<MaestroDaemon> {
  const env = options.env ?? runVars()
  const bin = requireMasonBin(env)
  const { Mason } = handedClient(env)
  const daemon = await Mason.connect({
    ...options.local,
    daemon: name,
    hub: false,
    bin
  })
  options.opened?.(daemon)
  return daemon
}

/**
 * One daemon per run: a qualified id, `<udid>@<node>`, goes to the Mason
 * target, anything else (a browser, a simulator) to this machine's daemon
 * `name`. Each opens the first time a device needs it; nothing is read
 * from a file and nothing is spawned here.
 */
export async function connectDaemon(
  name: string,
  options: ConnectOptions = {}
): Promise<MaestroDaemon> {
  return routingDaemon(
    async () => await openTarget(options),
    async () => await openLocal(name, options)
  )
}

/**
 * Attaches with `flowDir` at the run directory: that, and not a call's `cwd`, is what
 * maestro-d's workspace rule checks, so goldens and captures can live there.
 */
export async function attachDevice(
  daemon: MaestroDaemon,
  runDir: string,
  options: Record<string, unknown>
): Promise<MaestroDevice> {
  mkdirSync(runDir, { recursive: true })
  return await daemon.attach({
    artifacts: 'on-failure',
    ...options,
    flowDir: runDir
  })
}
