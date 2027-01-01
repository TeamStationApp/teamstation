import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { HARNESS_MAILBOX } from '../../src/server/dev/fixtures/address'
import { crashApp, refuseUnreachable, styleScript } from '../faults/apply'
import { FAULTS } from '../faults/catalogue'
import { openMobileBrowser } from '../rigs/mobileWeb'
import { signInUnlessSignedIn } from './accountSession'
import { appLinksFor, platformOfSurface } from './appLinks'
import { readHandleFile } from './attach'
import {
  applyEmulation,
  browserFor,
  browserWindowSize,
  connectToMaestroChromium,
  deviceMetricsResizer,
  type Emulation,
  openAtRequestedSize
} from './browserCdp'
import { browserPermissions } from './browserPermission'
import { placement, platformOf, REAL_ONLY } from './capabilities'
import {
  type AiRuntime,
  Checkpoints,
  type CheckpointTarget,
  statusFromCheckpoints
} from './checkpoint'
import { isCloudDeviceId, markCloudPhone } from './cloudPhone'
import { detectRow } from './detectRow'
import { type OpenedStack, openStack } from './dropletStack'
import { dumpAccount } from './dumps'
import {
  fetchShowingCause,
  retryableFetchFailure,
  retryingFetch
} from './fetchCause'
import { findAccount, type FixtureManifest, worldIdsOf } from './fixtures'
import { browserClassOf, deviceClassOf, readGoldenSuite } from './goldens'
import type { ServerError } from './invariants'
import { Budget, judgeHasAuthority } from './judge'
import type { MachineRemote } from './machine'
import type { MaestroDevice } from './maestro'
import { freshAddresses } from './mail'
import { ROOT } from './manifest'
import { masonPage } from './masonPage'
import {
  emulateMedia,
  emulateTouch,
  emulateZone,
  initScriptsExtra,
  isMasonBrowsers,
  type MasonBrowsers,
  masonPermissionBrowser,
  meshBrowserClass,
  networkLogExtra,
  observesNetwork,
  pageGap,
  probeInitScripts,
  probeNetworkLog,
  resizePage,
  servesTouch,
  servesZone,
  touchGap,
  touchOf,
  viewportOf,
  zoneGap,
  zoneOf
} from './meshSession'
import { networkLog } from './networkLog'
import {
  BlockedError,
  HarnessError,
  isAssertion,
  type RunResult,
  type Status,
  writeResult
} from './result'
import { currentRun, inRun } from './runScope'
import { scenarioSurfaces } from './scenarioNeeds'
import { loadSettings } from './settings'
import { takeShortfalls } from './shortfalls'
import { signInOnAnySurface } from './signIn'
import type {
  BrowserNeed,
  E2eSpec,
  HarnessContext,
  HarnessScenario,
  HarnessSpec,
  HarnessStackHandle,
  HarnessStackKind,
  InstalledApp,
  ScenarioInstalls,
  StackBuild,
  StackBuildRequest,
  StackBuilds,
  StackControl,
  StackServe,
  Surface,
  WatchedDevice,
  WebSession
} from './spec'
import { disabledReason, disabledScenario } from './spec'
import { isVideoCheckError } from './video'
import { goldensOf } from './visual'

/**
 * The harness entry: the runner (`e2e/runner/`, in this checkout) procures
 * the devices, the stack and the browser, then hands them here by id. This
 * runs one scenario on them and writes `result.json`. It never leases,
 * installs, boots, creates or deletes a device, and drives every device
 * through the client it is handed, loading no Mason client of its own. The
 * runner and this harness are always the same checkout, so the handover has
 * no version: ids arrive qualified, the handoff carries the runner's tools
 * and the handed settings, it may name the pool stack's handle file
 * (`stack.handle`), which the harness opens for the scenario as
 * `ctx.stack.attached`, and a TV role's app kind ends in `-tvos`.
 */

/**
 * What the runner hands one run. Its `target`, `tools` and `settings`, which
 * the runner also writes, are not read here: the target and the tools come
 * through the run's environment (MASON_URL, TS_E2E_*), the settings from
 * handover.json (`settings.ts` loadSettings), one channel each.
 */
export interface Handoff {
  /** The surface the scenario runs on. */
  surface: Surface
  devices: Record<
    string,
    {
      id: string
      deviceClass: string
      real: boolean
      /** A phone the runner leased in the cloud (AWS Device Farm); its `runner.cloud`. */
      cloud?: boolean
      /**
       * Where the device's screen sits in the bench camera's frame: the
       * crop Mason lists as the device's capability, for a `bench-webcam`
       * role (the runner blocks one whose device lists none). A webcam rig
       * reads it here, not from a settings file.
       */
      webcamCrop?: Record<string, unknown>
    }
  >
  /** App kind → the app id the caller passed. */
  apps: Record<string, string>
  /**
   * The row's browser: the first the runner leased from the Mason mesh
   * (`mesh`, its qualified id, the features it was leased by and its
   * Chrome's version), or a local Mason daemon's (`daemon`).
   */
  browser?:
    | {
        placement: 'mesh'
        device: string
        features: string[]
        version: string
      }
    | { daemon: string; placement: 'droplet' | 'mac' }
  stack: {
    kind: HarnessStackKind
    origin: string
    /** The stack's fault-server control routes. */
    control?: { url: string; token: string }
    services: string[]
    baselineManifest?: string
    /** The stack's second origin, its pages stand-in. */
    pagesOrigin?: string
    /**
     * The path of the pool stack's handle file the runner holds, never its
     * contents: opened for the scenario as `ctx.stack.attached` when its spec
     * needs one of `HANDLE_SERVICES`.
     */
    handle?: string
  }
  /** Only the names the spec declared, as the caller passed them. */
  secrets: Record<string, string>
  /** `run --fault`: the catalogue fault this run proves. */
  fault?: string
  /** What this run's AI checks may spend in all. */
  aiBudgetUsd: number
  /** The goldens the runner fetched, `<goldensDir>/<goldenKey>.png`. */
  goldensDir?: string
  runDir: string
}

/** The runner's connected Mason client: a device it leased is attached by its qualified id. */
export interface MaestroClient {
  attach: (options: Record<string, unknown>) => Promise<MaestroDevice>
}

export interface Live {
  /** The client connected to the Mason target. */
  maestro: MaestroClient
  /**
   * The row's browsers: the Mason mesh's pool when `handoff.browser` is
   * `mesh` (each attached through `maestro`), else the client of the local
   * daemon `handoff.browser` names; `maestro` when absent.
   */
  browser?: MaestroClient | MasonBrowsers
  /**
   * This run's environment from the runner (the handover file, the Mason
   * client's paths and daemon, the tools, the target), `null` for one unset
   * for it: read through `runScope.ts` `runEnv()`, never set in the process's.
   */
  env?: Record<string, string | null>
  /**
   * The runner's installer, for a scenario its spec's `installs` names:
   * installs the role's second kind over its first, keeping its data, and
   * points it at the stack again without clearing its state.
   */
  installer?: (role: string, kind: string) => Promise<InstalledApp>
}

/** `ctx.installApp` when the runner handed no installer. */
export const NO_INSTALLER = 'the runner gave no installer'

/** For tests: what the harness reaches outside the client it is handed. */
export interface HarnessDeps {
  root?: string
  fetchFn?: typeof fetch
  /** Reads the page of a browser maestro-d opened, for reading only. */
  connectPage?: typeof connectToMaestroChromium
  ref?: string
  /** How long `ctx.mail` waits, and how often it looks. */
  mailWaitMs?: number
  mailPollMs?: number
  /** How a handed stack's machine is reached (`mason ssh`), for its database forward. */
  remoteFor?: (machine: string) => MachineRemote
  /** How long the scenario's own work may run (`scenarioCeilingMs`). */
  scenarioCeilingMs?: number
}

/**
 * How long a scenario's own work may run: the sweep's whole-run ceiling,
 * max(10 min, 3 × the manifest's `minutes`), applied to the scenario's own
 * work alone (its device waits come before it and are not counted).
 */
export function scenarioCeilingMs(minutes: number): number {
  return Math.max(10, 3 * minutes) * 60_000
}

/**
 * Waits for `work` with a timer that holds the process up meanwhile: a
 * scenario awaiting a promise nothing else holds (a socket that closed before
 * it opened) would otherwise let Node drain and exit with no result and its
 * fault still set. Past `ms` it fails as a harness error; the work is not
 * stopped, so the caller must refuse what it asks after that (`runScenario`
 * ends its context first).
 */
export async function settledWithin<T>(
  work: Promise<T>,
  ms: number,
  what: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const ceiling = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new HarnessError(`${what} ran past its ceiling of ${ms} ms`))
    }, ms)
  })
  try {
    return await Promise.race([work, ceiling])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `control` with each of its calls, its groups' (`jev`, `pages`) too,
 * refused once `check` throws: a scenario
 * still running past its ceiling may not touch the stack after its run ended.
 */
export function endsWithScenario<T extends object>(
  control: T,
  check: () => void
): T {
  const guarded: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(control)) {
    if (typeof value === 'function')
      guarded[key] = (...args: unknown[]) => {
        check()
        return (value as (...a: unknown[]) => unknown).apply(control, args)
      }
    else if (
      value != null &&
      typeof value === 'object' &&
      !Array.isArray(value)
    )
      guarded[key] = endsWithScenario(value, check)
    else guarded[key] = value
  }
  return guarded as T
}

/** The mailbox a harness run's addresses are on: the stack's mail capture keeps it all. */
export { HARNESS_MAILBOX }

/** What a pool stack supplies beside the ref's API and web build. */
export const POOL_SERVICES = [
  'mail-capture',
  'push-capture',
  'real-model',
  'real-dictation',
  'google-maps',
  'reverse-proxy',
  'log-collector',
  'stack-builds',
  'viewport-probe',
  'real-push',
  // The stack's publisher machine and its synthetic cameras.
  'stream-publisher',
  // The stack's RTMP ingest open to the bench's address, for a phone that publishes.
  'rtmp-bench'
]

/**
 * The pool services reached through the stack's handle: a spec that needs one
 * gets the handed stack opened as `ctx.stack.attached`; any other opens
 * nothing, whatever the runner hands over.
 */
export const HANDLE_SERVICES = ['stream-publisher', 'rtmp-bench']

/** The old service names, read through the mapping table until M4 converts them. */
const SERVICE_MAP: Record<string, string | null> = {
  api: null,
  web: null,
  smtp: 'mail-capture',
  'tess-model': 'real-model'
}

/** A service's name in the new vocabulary, or undefined when every pool stack serves it. */
export function mapService(name: string): string | undefined {
  if (!Object.hasOwn(SERVICE_MAP, name)) return name
  return SERVICE_MAP[name] ?? undefined
}

export interface NormalizedRole {
  role: string
  needs: string[]
  simulator: 'allowed' | 'never'
}

export interface NormalizedSurface {
  devices: NormalizedRole[]
  browser?: BrowserNeed & { placement: 'mac' | 'droplet' }
}

/** A spec's needs in the new vocabulary, which the runner procures against. */
export interface NormalizedNeeds {
  id: string
  stack: HarnessStackKind
  services: string[]
  fixtures: string[]
  apps: string[]
  secrets: string[]
  surfaces: Partial<Record<Surface, NormalizedSurface>>
  scenarios: string[]
  /** Scenario → the features it adds to every device role (`E2eSpec.scenarioNeeds`). */
  scenarioNeeds: Record<string, string[]>
  /**
   * Scenario → why it is switched off on every surface (`E2eSpec.disabled`):
   * a runner procures nothing for it. One switched off on some surfaces only
   * is not here; its runs on those surfaces block before they start.
   */
  disabled: Record<string, string>
  manual: boolean
  exclusive: boolean
  minutes: number
  costUsd: number
  faults: string[]
}

/**
 * The spec's needs through the mapping table: `tess-model` is
 * `real-model`, `smtp` is `mail-capture`, `api` and `web` go (every pool
 * stack serves them), `seat` is `isolated`, and a `none` stack naming a
 * service a pool stack supplies is `isolated`. A role without `simulator`
 * may not use one, and `camera`, `push`, `gpu`, `bench-webcam` and
 * `network-shaping` never may. A web-chromium surface always has a browser.
 * Given a scenario, every device role also needs that scenario's
 * `scenarioNeeds` features (`e2e/core/scenarioNeeds.ts`); without one, the
 * spec's own needs.
 */
export function normalizedNeeds(
  spec: E2eSpec | HarnessSpec,
  scenario?: string
): NormalizedNeeds {
  const services: string[] = []
  let pooled = false
  for (const name of spec.services) {
    if (SERVICE_MAP[name] === null) pooled = true
    const mapped = mapService(name)
    if (mapped == null) continue
    if (POOL_SERVICES.includes(mapped)) pooled = true
    if (!services.includes(mapped)) services.push(mapped)
  }
  const stack: HarnessStackKind =
    spec.stack === 'seat' || spec.stack === 'isolated' || pooled
      ? 'isolated'
      : 'none'
  const surfaces: Partial<Record<Surface, NormalizedSurface>> = {}
  const raw =
    scenario == null ? spec.surfaces : scenarioSurfaces(spec, scenario)
  for (const [surface, needs] of Object.entries(raw)) {
    if (needs == null) continue
    const devices = needs.devices.map(need => ({
      role: need.role,
      needs: [...need.needs],
      simulator:
        need.needs.some(cap =>
          (REAL_ONLY as readonly string[]).includes(cap)
        ) || need.simulator !== 'allowed'
          ? ('never' as const)
          : ('allowed' as const)
    }))
    const browser =
      needs.browser ??
      (surface === 'web-chromium'
        ? ({ role: 'browser', needs: [] } satisfies BrowserNeed)
        : undefined)
    surfaces[surface as Surface] = {
      devices,
      ...(browser == null
        ? {}
        : { browser: { ...browser, placement: placement(browser) } })
    }
  }
  return {
    id: spec.id,
    stack,
    services,
    fixtures: [...spec.fixtures],
    apps: [...spec.apps],
    secrets: [...spec.secrets],
    surfaces,
    scenarios: Object.keys(spec.scenarios).sort(),
    scenarioNeeds: Object.fromEntries(
      Object.entries(spec.scenarioNeeds ?? {}).map(([name, features]) => [
        name,
        [...features]
      ])
    ),
    disabled: Object.fromEntries(
      Object.entries(spec.disabled ?? {})
        .filter(([, off]) => off.surfaces == null)
        .map(([name, off]) => [name, disabledReason(off)])
    ),
    manual: spec.manual,
    exclusive: spec.exclusive,
    minutes: spec.minutes,
    costUsd: spec.costUsd,
    faults: [...spec.faults]
  }
}

/** The platform suffix an app kind may carry. */
const KIND_SUFFIX = /-(ios|android)$/

/**
 * The app kinds among `kinds` a run on `surface` needs ids for: those whose
 * suffix (`-ios`, `-android`) is the surface's platform (appLinks'
 * platformOfSurface: a phone browser's surface names its phone's) or one of
 * `platforms` (its device roles'), and every kind with no suffix. The
 * runner checks the same kinds (`apps.mjs` `appsFor`), a phone
 * browser's platform through the device role that holds the browser.
 */
export function appsFor(
  kinds: string[],
  surface: Surface,
  platforms: Array<string | undefined> = []
): string[] {
  const wanted = new Set([platformOfSurface(surface), ...platforms])
  wanted.delete(undefined)
  return kinds.filter(kind => {
    const suffix = KIND_SUFFIX.exec(kind)?.[1]
    return suffix == null || wanted.has(suffix)
  })
}

/** What in the handoff does not meet the needs, as the run's blocking reason. */
export function handoffProblem(
  needs: NormalizedNeeds,
  handoff: Handoff
): string | undefined {
  const surface = needs.surfaces[handoff.surface]
  if (surface == null) return `${needs.id} does not run on ${handoff.surface}`
  if (needs.manual) return 'manual: a person must act'
  for (const role of surface.devices) {
    if (handoff.devices[role.role] == null) {
      return `no device for role "${role.role}"`
    }
  }
  const platforms = surface.devices.map(role =>
    platformOf(handoff.devices[role.role].deviceClass)
  )
  for (const kind of appsFor(needs.apps, handoff.surface, platforms)) {
    if (handoff.apps[kind] == null) return `no app id for ${kind}`
  }
  if (needs.stack === 'isolated' && handoff.stack.kind !== 'isolated') {
    return 'needs a pool stack, and the run has none'
  }
  for (const service of needs.services) {
    if (!handoff.stack.services.includes(service)) {
      return `the stack does not supply ${service}`
    }
  }
  for (const name of needs.secrets) {
    if (handoff.secrets[name] == null) return `secret ${name} not supplied`
  }
  if (handoff.surface === 'web-chromium' && handoff.browser == null) {
    return 'no browser: the runner opened none for web-chromium'
  }
  return undefined
}

/**
 * The stack control a scenario is given: the same routes, but `setFault`
 * refuses, before any call, unless the spec is `exclusive`. A fault applies to
 * the whole stack, and the sweep runs other scenarios on the stack of a spec
 * that is not exclusive, so its fault would fail them.
 */
export function exclusiveFaults(
  control: StackControl,
  spec: { id: string; exclusive: boolean }
): StackControl {
  if (spec.exclusive) return control
  return {
    ...control,
    setFault: async () => {
      throw new HarnessError(
        `${spec.id}: setFault needs \`exclusive: true\`: a fault applies to the whole stack, and the sweep runs other scenarios beside a spec that is not exclusive`
      )
    }
  }
}

/**
 * The stack's control, keeping the id of each request rule a run installs
 * through it (`PUT rules`) until the run deletes it (`DELETE rules/<id>`).
 * `clearRules` deletes the ones still kept, so a run that dies before its own
 * clear leaves none on the stack; it never touches a rule another run
 * installed, and counts a 404 (the rule, or the route, gone) as cleared.
 */
export function keptRules(control: StackControl): {
  control: StackControl
  clearRules: () => Promise<void>
} {
  const kept = new Set<string>()
  const ruleRoute = /^rules\/([^/]+)$/
  return {
    control: {
      ...control,
      call: async (method, route, body) => {
        const reply = await control.call(method, route, body)
        // The route as the control sends it: no leading slash (the control
        // strips them), and without its query.
        const path = route.replace(/^\/+/, '').replace(/[?#].*$/, '')
        const id: unknown = reply?.rule?.id
        if (method === 'PUT' && path === 'rules' && typeof id === 'string')
          kept.add(id)
        const one = ruleRoute.exec(path)
        if (method === 'DELETE' && one != null) kept.delete(one[1])
        if (method === 'DELETE' && path === 'rules') kept.clear()
        return reply
      }
    },
    clearRules: async () => {
      let failure: { error: unknown } | undefined
      for (const id of [...kept]) {
        const route = `rules/${id}`
        try {
          await control.call('DELETE', route)
          kept.delete(id)
        } catch (error) {
          if (
            error instanceof Error &&
            error.message.startsWith(
              `the stack's control answered DELETE ${route} with 404`
            )
          )
            kept.delete(id)
          else failure ??= { error }
        }
      }
      if (failure != null) throw failure.error
    }
  }
}

/** How often `ctx.stack.builds.build` asks after a build, and how long it waits for one. */
export const BUILD_POLL_MS = 10_000
export const BUILD_TIMEOUT_MS = 25 * 60_000

/** What `stackBuilds` waits with and reads the time from, for a test to replace. */
export interface BuildTiming {
  pollMs?: number
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  clock?: () => number
}

/**
 * `ctx.stack.builds` over the stack's control (the builder's `builds` and
 * `serve` routes, `stack-builds`). `build` asks for a build and polls it
 * until it is ready, failing with its log when it failed or took longer than
 * `BUILD_TIMEOUT_MS`. `serve` refuses, before any call, unless the spec is
 * `exclusive`: what the stack serves, every page on it gets, and the sweep
 * runs other scenarios on the stack of a spec that is not exclusive. Once a
 * serve was asked for, `restore` serves the stack's own web build and API
 * again, each only when a serve named it (a web-only serve leaves the API
 * running, never restarted); `served` says whether one was.
 */
export function stackBuilds(
  control: StackControl,
  spec: { id: string; exclusive: boolean },
  timing: BuildTiming = {}
): StackBuilds & { served: () => boolean } {
  const pollMs = timing.pollMs ?? BUILD_POLL_MS
  const timeoutMs = timing.timeoutMs ?? BUILD_TIMEOUT_MS
  const wait = timing.sleep ?? sleep
  const clock = timing.clock ?? Date.now
  let servedWeb = false
  let servedApi = false
  return {
    build: async (name: string, request: StackBuildRequest = {}) => {
      await control.call('POST', 'builds', { name, ...request })
      const until = clock() + timeoutMs
      for (;;) {
        const build = (await control.call(
          'GET',
          `builds/${encodeURIComponent(name)}`
        )) as StackBuild
        if (build.state === 'ready') return build
        if (build.state === 'failed') {
          throw new HarnessError(
            `the stack's build ${name} failed:\n${build.log.join('\n')}`
          )
        }
        if (clock() >= until) {
          throw new HarnessError(
            `the stack's build ${name} was not ready in ${Math.round(timeoutMs / 60_000)} minutes:\n${build.log.join('\n')}`
          )
        }
        await wait(pollMs)
      }
    },
    serve: async (serve: StackServe) => {
      if (!spec.exclusive) {
        throw new HarnessError(
          `${spec.id}: serving another build needs \`exclusive: true\`: every page on the stack gets what it serves, and the sweep runs other scenarios beside a spec that is not exclusive`
        )
      }
      // Marked before the call: a serve that failed part way may have moved it.
      if (serve.web != null) servedWeb = true
      if (serve.api != null) servedApi = true
      return await control.call('POST', 'serve', serve)
    },
    restore: async () => {
      const back: StackServe = {}
      if (servedWeb) back.web = 'current'
      if (servedApi) back.api = 'current'
      if (back.web == null && back.api == null) return
      await control.call('POST', 'serve', back)
      servedWeb = false
      servedApi = false
    },
    served: () => servedWeb || servedApi
  }
}

/** `ctx.stack.builds` on a stack without `stack-builds`: every use blocks. */
export const NO_STACK_BUILDS = 'the stack does not supply stack-builds'

/** The connection errors behind a 502 the fault proxy answered with no API to reach. */
const API_DOWN = new Set(['ECONNREFUSED', 'ECONNRESET'])
/** How far a restart's window reaches either side: the stack's clock stamps its errors. */
export const RESTART_GRACE_MS = 2000

/**
 * The stack's control, with the 502s the fault proxy answered while a restart
 * the scenario asked for (`restartApi`) had the API down left out of its
 * error log: from the request until the route answered, once the API was
 * healthy again. Any other error in that window, and any 502 after it, counts.
 */
export function quietDuringRestarts(
  control: StackControl,
  clock: () => number = Date.now
): StackControl {
  const restarts: Array<{ from: number; to: number }> = []
  const deliberate = (error: ServerError): boolean =>
    error.status === 502 &&
    error.cause != null &&
    API_DOWN.has(error.cause) &&
    restarts.some(
      ({ from, to }) =>
        error.at >= from - RESTART_GRACE_MS && error.at <= to + RESTART_GRACE_MS
    )
  return {
    ...control,
    restartApi: async () => {
      const from = clock()
      try {
        return await control.restartApi()
      } finally {
        restarts.push({ from, to: clock() })
      }
    },
    serverLog: async since =>
      (await control.serverLog(since)).filter(error => !deliberate(error))
  }
}

/** How far a scenario's stack raises every sign-in and request limit before it runs. */
export const SCENARIO_RATE_LIMIT_SCALE = 1000

/**
 * How long a control call may take before it is given up, by its route's
 * first segment. Most answer in moments. `remux` encodes inside the request
 * (ten minutes of HEVC for a segmented recording), on a stack that may be
 * encoding other scenarios' broadcasts too: it gets a minute past the stack's
 * own 20-minute FFmpeg limit, so the stack's answer, done or failed, comes
 * back.
 */
export const CONTROL_TIMEOUTS_MS: { default: number } & Record<string, number> =
  {
    default: 120_000,
    remux: 21 * 60_000,
    // A serve that moves the API restarts it and waits up to 90 s for its
    // health; when that fails the builder restarts the previous API and waits
    // again (two systemctl restarts and two health waits, 90 s each, at most),
    // so the stack's answer, done or the rollback's 502, comes back in time.
    serve: 8 * 60_000
  }

/**
 * The waits before a control call is sent again after it failed unsent: no
 * connection, or a TLS handshake that stalled on a stack whose CPUs are all
 * encoding. Each costs a lane a whole scenario's rerun, and in finals a pass.
 * A read whose connection was lost after sending is sent again too
 * (`retryableFetchFailure`).
 */
export const CONTROL_RETRY_WAITS_MS: readonly number[] = [1000, 3000]

/**
 * While any scenario runs in this process, Node's `fetch` sends a request
 * again (`CONTROL_RETRY_WAITS_MS`) when it never reached the stack, as the
 * stack's control calls do: every `TeamStationClient` a rig or test makes
 * binds `globalThis.fetch` when it is made. A sweep runs several scenarios
 * in one process, so the first to start installs it and the last to end puts
 * the plain `fetch` back.
 */
let scenarioFetch: { plain: typeof fetch; running: number } | undefined

export function holdScenarioFetch(
  waitsMs: readonly number[] = CONTROL_RETRY_WAITS_MS
): () => void {
  if (scenarioFetch == null) {
    scenarioFetch = { plain: globalThis.fetch, running: 0 }
    globalThis.fetch = retryingFetch(
      scenarioFetch.plain.bind(globalThis),
      waitsMs
    )
  }
  scenarioFetch.running++
  let released = false
  return () => {
    if (released || scenarioFetch == null) return
    released = true
    if (--scenarioFetch.running === 0) {
      globalThis.fetch = scenarioFetch.plain
      scenarioFetch = undefined
    }
  }
}

/** A navigation Chrome gave up on before any page answered: a stack that missed a connection. */
const NAVIGATION_NEVER_ANSWERED =
  /net::ERR_(TIMED_OUT|CONNECTION_[A-Z_]+|ADDRESS_UNREACHABLE|NAME_NOT_RESOLVED)/

/**
 * Makes the browser session's `openLink` navigate once more, `waitMs`
 * later, when Chrome never reached the stack: a stack busy encoding can
 * miss a connection, and the scenario then failed at its first page. A
 * navigation is safe to repeat; any other failure, or a second one, stands.
 */
export function retryNavigation(m: any, waitMs = 2000): void {
  if (typeof m?.openLink !== 'function') return
  const openLink = m.openLink.bind(m)
  m.openLink = async (...args: unknown[]): Promise<unknown> => {
    try {
      return await openLink(...args)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!NAVIGATION_NEVER_ANSWERED.test(message)) throw error
      await new Promise(resolve => setTimeout(resolve, waitMs))
      return await openLink(...args)
    }
  }
}

/** The stack's fault-server control routes, as the `ctx.stack.control` a test calls. */
export function stackControl(
  control: { url: string; token: string },
  fetchFn: typeof fetch = fetch,
  timeouts: { default: number } & Record<string, number> = CONTROL_TIMEOUTS_MS,
  retryWaitsMs: readonly number[] = CONTROL_RETRY_WAITS_MS
): StackControl {
  const base = control.url.endsWith('/') ? control.url : `${control.url}/`
  const call = async (
    method: string,
    route: string,
    body?: unknown
  ): Promise<any> => {
    const first = route.split(/[/?]/, 1)[0]
    const send = async (): Promise<Response> =>
      await fetchShowingCause(
        `${base}${route}`,
        {
          method,
          headers: {
            authorization: `Bearer ${control.token}`,
            'content-type': 'application/json'
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeouts[first] ?? timeouts.default)
        },
        fetchFn
      )
    let reply: Response
    for (let attempt = 0; ; attempt++) {
      try {
        reply = await send()
        break
      } catch (error) {
        const wait = retryWaitsMs[attempt]
        if (wait == null || !retryableFetchFailure(error, method)) throw error
        await new Promise(resolve => setTimeout(resolve, wait))
      }
    }
    if (!reply.ok) {
      const text = await reply.text().catch(() => '')
      throw new HarnessError(
        `the stack's control answered ${method} ${route} with ${reply.status}${text === '' ? '' : `: ${text.slice(0, 300)}`}`
      )
    }
    return await reply.json()
  }
  return {
    seed: async world =>
      (await call('POST', 'seed', {
        world,
        mailbox: HARNESS_MAILBOX
      })) as FixtureManifest,
    rateLimits: async body => await call('POST', 'rate-limits', body ?? {}),
    restartApi: async () => await call('POST', 'restart-api', {}),
    valkey: async key =>
      await call('GET', `valkey?key=${encodeURIComponent(key)}`),
    store: async state => await call('POST', 'store', { state }),
    serverLog: async since =>
      (
        (await call('GET', `errors?since=${since}`)) as {
          errors: ServerError[]
        }
      ).errors,
    apiLog: async since =>
      (
        (await call('GET', `api-log?since=${since}`)) as {
          lines: Array<{ at: number; text: string }>
        }
      ).lines,
    setFault: async fault => {
      await call('PUT', 'fault', { fault })
    },
    jev: {
      read: async () => await call('GET', 'jev'),
      set: async next => await call('PUT', 'jev', next)
    },
    remux: async body => await call('POST', 'remux', body),
    mail: async (address, since) =>
      await call(
        'GET',
        `mail?to=${encodeURIComponent(address)}&since=${since}`
      ),
    push: async since => await call('GET', `push?since=${since}`),
    pages: {
      script: async pages => await call('PUT', 'pages', pages),
      requests: async since =>
        await call('GET', `pages/requests?since=${since}`)
    },
    sql: async (text, values = []) =>
      await call('POST', 'sql', { text, values }),
    call: async (method, route, body) =>
      await call(method, route.replace(/^\/+/, ''), body)
  }
}

function headRef(root: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf8'
    }).trim()
  } catch {
    return 'unknown'
  }
}

export { platformOf }

/**
 * Whether the runner leased a handoff's device in the cloud: it says so
 * (`cloud`), or the id is a Device Farm phone's, for a runner that does not.
 */
export function onCloud(given: { id: string; cloud?: boolean }): boolean {
  return given.cloud === true || isCloudDeviceId(given.id)
}

/**
 * The platform Mason builds a device class's app for, which an app kind ends
 * in: `tvos` for the TV, otherwise its maestro-d platform.
 */
export function buildPlatformOf(deviceClass: string): string | undefined {
  return deviceClass === 'apple-tv' ? 'tvos' : platformOf(deviceClass)
}

/** The app kind a build platform's device launches, among the spec's. */
function appKindFor(
  apps: string[],
  platform: string | undefined
): string | undefined {
  if (platform == null) return undefined
  const kinds = apps.filter(kind => kind.endsWith(`-${platform}`))
  return kinds.length === 1 ? kinds[0] : undefined
}

/**
 * The app kind the runner installed first for `role`: the first of the
 * scenario's installs for it, with the platform's suffix, else the one kind
 * of the platform among the spec's (as the runner's step 7 picks it).
 */
export function roleAppKind(
  apps: string[],
  installs: ScenarioInstalls | undefined,
  role: string,
  platform: string | undefined
): string | undefined {
  const first = installs?.[role]?.[0]
  if (platform != null && first != null) return `${first}-${platform}`
  return appKindFor(apps, platform)
}

/**
 * `ctx.installApp`: the runner's installer for `role` and `kind`, which
 * blocks the scenario when the runner handed none.
 */
export async function installWith(
  installer: Live['installer'],
  role: string,
  kind: string
): Promise<InstalledApp> {
  if (installer == null) throw new BlockedError(NO_INSTALLER)
  return await installer(role, kind)
}

async function keepEvidence(
  targets: CheckpointTarget[],
  runDir: string
): Promise<void> {
  for (const [index, target] of targets.entries()) {
    try {
      writeFileSync(
        join(runDir, `failure-${index}.png`),
        await target.device.screenshot()
      )
      writeFileSync(
        join(runDir, `failure-${index}.json`),
        JSON.stringify(await target.device.hierarchy(), null, 2)
      )
    } catch (error) {
      console.error(`No failure evidence: ${String(error)}`)
    }
  }
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Runs `scenario` of `spec` on what the handoff names, and writes and
 * answers its `result.json`: checks the handoff against the spec's needs,
 * attaches each device by id through `live.maestro`, builds the context,
 * runs the scenario, and detaches whatever happened. It runs as one run
 * (`runScope.ts`): the scenario's code reads `live.env`, `live`'s clients
 * and its own shortfalls, never another run's in this process.
 */
export async function runScenario(
  spec: HarnessSpec | E2eSpec,
  scenario: string,
  handoff: Handoff,
  live: Live,
  deps: HarnessDeps = {}
): Promise<RunResult> {
  return await inRun(
    { env: live.env, live },
    async () => await runScenarioInRun(spec, scenario, handoff, live, deps)
  )
}

async function runScenarioInRun(
  spec: HarnessSpec | E2eSpec,
  scenario: string,
  handoff: Handoff,
  live: Live,
  deps: HarnessDeps
): Promise<RunResult> {
  const root = deps.root ?? ROOT
  const started = Date.now()
  const runDir = handoff.runDir
  mkdirSync(runDir, { recursive: true })
  // This scenario's tools write their output here (cappedText.ts toolOutputDir): the run's, not the process's.
  const toolOutput = join(runDir, 'tool-output')
  mkdirSync(toolOutput, { recursive: true })
  const scope = currentRun()
  if (scope != null) scope.toolOutputDir = toolOutput
  const degradations: string[] = []
  const budget = new Budget(Math.max(0, handoff.aiBudgetUsd ?? 0))
  let checkpoints: Checkpoints | undefined
  let deviceClass: string | undefined
  let failureKind: RunResult['failureKind']
  let failureLayer: RunResult['failureLayer']
  let serverErrors: ServerError[] = []
  const id = `${spec.id}#${scenario}`
  const finish = (status: Status, reason?: string): RunResult => {
    const records = checkpoints?.records ?? []
    const result: RunResult = {
      scenario: id,
      surface: handoff.surface,
      ref: deps.ref ?? headRef(root),
      deviceClass: deviceClass ?? handoff.surface,
      status,
      ...(reason == null ? {} : { reason }),
      durationMs: Date.now() - started,
      costUsd: budget.spentUsd,
      degradations,
      target: { kind: handoff.stack?.kind ?? 'none' },
      ...(handoff.fault == null ? {} : { fault: handoff.fault }),
      ...(failureKind == null ? {} : { failureKind }),
      ...(failureLayer == null ? {} : { failureLayer }),
      ...(serverErrors.length === 0 ? {} : { serverErrors }),
      checkpoints: records,
      ...(checkpoints == null || checkpoints.unattributed.length === 0
        ? {}
        : { unattributedServerErrors: checkpoints.unattributed }),
      ...(handoff.goldensDir == null ? {} : { goldens: goldensOf(records) }),
      shortfalls: takeShortfalls()
    }
    if (handoff.fault != null) {
      result.detect = detectRow(result, {
        scenario: id,
        surface: handoff.surface,
        fault: handoff.fault
      })
    }
    writeResult(runDir, result)
    return result
  }

  // What the run opened, closed whatever ends it: browsers first, then
  // the devices, last attached first.
  const sessions: WebSession[] = []
  const detaches: Array<() => Promise<void>> = []
  // Set once the scenario settled or ran past its ceiling: a scenario still
  // running after that (a slow call that came back late) may not open a
  // browser or a device, take a checkpoint or touch the stack, so nothing
  // it does outlives the cleanup below.
  let ended = false
  const stillRunning = (what: string): void => {
    if (ended)
      throw new HarnessError(
        `the scenario ${scenario} asked to ${what} after it ended`
      )
  }
  let faultSet: StackControl | undefined
  let clearRules: (() => Promise<void>) | undefined
  let builds: ReturnType<typeof stackBuilds> | undefined
  // The pool stack the runner handed over, its database forwarded here for
  // the scenario's whole run (as `withOpenStack` does), closed in `finally`:
  // only for a spec that needs a service the handle carries.
  let opened: OpenedStack | undefined
  try {
    const run = spec.scenarios[scenario] as HarnessScenario | undefined
    if (run == null)
      throw new HarnessError(`${spec.id} has no scenario "${scenario}"`)
    const off = disabledScenario(spec, scenario, undefined, handoff.surface)
    if (off != null) throw new BlockedError(off)
    const needs = normalizedNeeds(spec, scenario)
    const problem = handoffProblem(needs, handoff)
    if (problem != null) throw new BlockedError(problem)
    if (
      handoff.stack.handle != null &&
      needs.services.some(service => HANDLE_SERVICES.includes(service))
    ) {
      opened = await openStack(
        readHandleFile(handoff.stack.handle),
        deps.remoteFor == null ? {} : { remoteFor: deps.remoteFor }
      )
    }
    const attached = opened?.entry.handle
    const surface = handoff.surface
    if (handoff.fault != null) refuseUnreachable(handoff.fault, surface)
    if (handoff.goldensDir != null) {
      try {
        readGoldenSuite(root)
      } catch (error) {
        throw new HarnessError((error as Error).message)
      }
    }
    const fetchFn = deps.fetchFn ?? fetch
    const rulesKept =
      handoff.stack.control == null
        ? undefined
        : keptRules(
            quietDuringRestarts(stackControl(handoff.stack.control, fetchFn))
          )
    clearRules = rulesKept?.clearRules
    const control = rulesKept?.control
    // A sweep signs a stack's world accounts in over and over, a few scenarios at
    // once, for hours: production's sign-in limits would lock them. Each scenario
    // starts with every limit raised; one that tests a limit sets its own scale,
    // and holds its stack alone (`exclusive`), so that never reaches another.
    if (control != null)
      await control
        .rateLimits({ scale: SCENARIO_RATE_LIMIT_SCALE })
        .catch((error: unknown) => {
          degradations.push(`sign-in limits not raised: ${String(error)}`)
        })
    let attemptStarted = Date.now()
    const worlds: FixtureManifest[] = []
    const targets: CheckpointTarget[] = []
    const byRole = new Map<string, CheckpointTarget>()
    // How each role's device was attached, for `ctx.reattach` to attach it again.
    const attachedWith = new Map<string, Record<string, unknown>>()
    const watch = (device: any, info: WatchedDevice): CheckpointTarget => {
      const target = { device, consoleSeen: 0, ...info }
      targets.push(target)
      deviceClass ??= info.deviceClass
      return target
    }

    // Each role's device, in the order the spec lists them, by its id.
    const installs = (spec as HarnessSpec).installs?.[scenario]
    for (const role of needs.surfaces[surface]?.devices ?? []) {
      const given = handoff.devices[role.role]
      const platform = platformOf(given.deviceClass)
      const kind = roleAppKind(
        needs.apps,
        installs,
        role.role,
        buildPlatformOf(given.deviceClass)
      )
      const appId = kind == null ? undefined : handoff.apps[kind]
      const attachOptions = {
        device: given.id,
        ...(platform == null ? {} : { platform }),
        ...(appId == null ? {} : { appId })
      }
      attachedWith.set(role.role, attachOptions)
      const device = await live.maestro.attach(attachOptions)
      detaches.unshift(async () => {
        await device.detach()
      })
      if (onCloud(given)) markCloudPhone(device)
      if (!given.real && typeof device.setStatusBar === 'function') {
        // A simulator's status bar reads the same every run, so a golden can include it.
        await device.setStatusBar('demo').catch((error: unknown) => {
          degradations.push(`no demo status bar: ${String(error)}`)
        })
      }
      const info =
        typeof device.platformInfo === 'function'
          ? await device.platformInfo()
          : undefined
      byRole.set(
        role.role,
        watch(device, {
          deviceClass: info == null ? given.deviceClass : deviceClassOf(info),
          udid: given.id,
          ...(appId == null ? {} : { appId })
        })
      )
    }

    const ai: AiRuntime = {
      budget,
      authoritative: judgeHasAuthority(root, 'waterfall')
    }
    checkpoints = new Checkpoints({
      scenarioId: id,
      surface,
      runDir,
      root,
      // The one source of the handed settings: handover.json, as every rig reads it (loadSettings).
      settings: loadSettings(),
      serverErrors: async () => await control?.serverLog(attemptStarted),
      // A spec that is not exclusive shares its stack with the sweep's other
      // scenarios: their 5xx count against it only when they name its world.
      alone: spec.exclusive,
      worldIds: () => worldIdsOf(worlds),
      ai,
      ...(handoff.goldensDir == null ? {} : { goldensDir: handoff.goldensDir })
    })
    const running = checkpoints

    // Everything the scenario reaches the stack through (its control, its
    // builds, `fixture`, `mail`) is refused once it ended; the harness keeps
    // `control` and `builds` for its own clean-up.
    const stackUse = (): void => {
      stillRunning('use the stack')
    }
    const scenarioStack =
      control == null ? undefined : endsWithScenario(control, stackUse)
    // A fault applies to the whole stack, so only a spec that holds its stack
    // alone may set one; the runner's own `--fault` uses `control` directly.
    const scenarioControl =
      scenarioStack == null ? undefined : exclusiveFaults(scenarioStack, spec)
    builds =
      control != null && handoff.stack.services.includes('stack-builds')
        ? stackBuilds(control, spec)
        : undefined
    const offered =
      builds == null ? undefined : endsWithScenario(builds, stackUse)
    const stack: HarnessStackHandle = {
      get builds(): StackBuilds {
        if (offered == null) throw new BlockedError(NO_STACK_BUILDS)
        return offered
      },
      kind: handoff.stack.kind,
      origin: handoff.stack.origin,
      webDir: undefined,
      adopt: async origin => origin,
      ...(handoff.stack.baselineManifest == null
        ? {}
        : { baselineManifest: handoff.stack.baselineManifest }),
      ...(handoff.stack.pagesOrigin == null
        ? {}
        : { pagesOrigin: handoff.stack.pagesOrigin }),
      serverErrors: async since => await control?.serverLog(since),
      ...(attached == null ? {} : { attached }),
      ...(scenarioControl == null
        ? {}
        : {
            control: scenarioControl,
            seedWorld: scenarioControl.seed,
            setFault: scenarioControl.setFault,
            jev: scenarioControl.jev
          })
    }

    // The fault server applies the proxy's faults and the stream faults alike.
    const how = handoff.fault == null ? undefined : FAULTS[handoff.fault]?.how
    if (handoff.fault != null && (how === 'proxy' || how === 'stream')) {
      if (control == null) {
        throw new BlockedError(
          `${handoff.fault} needs a stack with a fault server, and this one has no control routes`
        )
      }
      await control.setFault(handoff.fault)
      faultSet = control
    }

    const targetFor = (on: any): CheckpointTarget | undefined =>
      on == null
        ? targets[targets.length - 1]
        : targets.find(row => row.device === on)
    const fault = handoff.fault
    const applyFault = async (target: CheckpointTarget): Promise<void> => {
      if (fault == null) return
      const script = styleScript(fault)
      if (script != null) {
        await target.device.evalBrowserScript({ script })
        return
      }
      if (fault === 'app-crash' && target.appId != null) {
        await crashApp(target.device, target.appId)
      }
    }

    const permissions = browserPermissions({
      surface,
      origin: handoff.stack.origin,
      degrade: reason => {
        degradations.push(reason)
      }
    })
    // A browser leased from the Mason mesh, driven by Mason steps alone: no
    // puppeteer page, no CDP. Its first lease is the one the runner took
    // before the scenario; closing it detaches it and releases its lease.
    const openMeshBrowser = async (
      size: { width: number; height: number },
      emulation: Emulation
    ): Promise<WebSession> => {
      const pool = live.browser
      if (!isMasonBrowsers(pool)) {
        throw new HarnessError(
          "the handoff names a Mason browser, and the runner handed no pool of the mesh's browsers"
        )
      }
      const leased = await pool.lease().catch((error: unknown) => {
        // The runner's pool says Blocked in its own class: a browser the mesh cannot give is a Blocked row here too.
        if (error instanceof Error && error.name === 'Blocked') {
          throw new BlockedError(error.message)
        }
        throw error
      })
      // A remote caller's browser opens web addresses only: it starts on the stack's, when the row has one.
      const start =
        handoff.stack.origin === ''
          ? {}
          : {
              // A static file of the stack's web build: the app does not boot before the spec's own first page.
              url: `${handoff.stack.origin}/favicon.png`,
              appId: handoff.stack.origin
            }
      let m: MaestroDevice | undefined
      let closing: Promise<void> | undefined
      const close = async (): Promise<void> => {
        closing ??= (async () => {
          if (m != null) {
            permissions.closed(m)
            await m.detach().catch(() => undefined)
          }
          // A lease the hub would not let go of is the run's to retry (the pool keeps it): the scenario's result stands.
          await leased.release().catch((error: unknown) => {
            console.error(
              `could not release the Mason browser ${leased.id}: ${String(error)}`
            )
          })
        })()
        await closing
      }
      const attachOptions = {
        device: leased.id,
        platform: 'web',
        ...start,
        extra: {
          windowSize: `${size.width}x${size.height}`,
          ...initScriptsExtra(emulation),
          ...networkLogExtra(emulation)
        }
      }
      try {
        // The attach is the row's first navigation: one the stack never answered is tried once more, as openLink's are.
        m = await live.maestro
          .attach(attachOptions)
          .catch(async (error: unknown) => {
            const message =
              error instanceof Error ? error.message : String(error)
            if (!NAVIGATION_NEVER_ANSWERED.test(message)) throw error
            await new Promise(resolve => setTimeout(resolve, 2000))
            return await live.maestro.attach(attachOptions)
          })
        retryNavigation(m)
        const device = m
        if (initScriptsExtra(emulation).initScripts != null)
          await probeInitScripts(device)
        // The window opens at the size asked for, and a touch may ask the page another, as on the CDP path. A page the hub drew at any other size is sized too.
        const page = emulation.touch ?? size
        const mobile = emulation.phoneLayout === true
        const drawn = await viewportOf(device)
        if (
          mobile ||
          (drawn != null &&
            (drawn.width !== page.width || drawn.height !== page.height))
        ) {
          await resizePage(device, { ...page, mobile })
        }
        // A browser already running in the zone asked, by any of its names, serves it as it is; any other is set to it through Mason, then read again.
        if (
          emulation.timeZone != null &&
          !servesZone(emulation.timeZone, await zoneOf(device))
        ) {
          await emulateZone(device, emulation.timeZone)
          const runs = await zoneOf(device)
          if (!servesZone(emulation.timeZone, runs)) {
            throw new BlockedError(zoneGap(emulation.timeZone, runs))
          }
        }
        // Touch is turned on through Mason, then read back as the app reads it: touch points and a coarse pointer.
        if (emulation.touch != null) {
          await emulateTouch(device)
          const read = await touchOf(device)
          if (!servesTouch(read)) throw new BlockedError(touchGap(read))
          console.error(
            `mesh browser ${leased.id}: touch on (maxTouchPoints ${read.maxTouchPoints}, pointer coarse)`
          )
        }
        if (emulation.reducedMotion === true) {
          await emulateMedia(device, { 'prefers-reduced-motion': 'reduce' })
          console.error(`mesh browser ${leased.id}: reduced motion on`)
        }
        if (observesNetwork(emulation)) await probeNetworkLog(device)
        const session: WebSession = {
          m: device,
          web: masonPage(device),
          network: networkLog(device, {
            bodies: emulation.observeNetwork === 'bodies'
          }),
          get page(): WebSession['page'] {
            throw new BlockedError(pageGap(spec.id))
          },
          deviceClass: meshBrowserClass(leased.version, size, leased.features),
          resize: async to => {
            await resizePage(device, { ...to, mobile })
          },
          close
        }
        await permissions.opened(session, masonPermissionBrowser(device))
        // Opened after the scenario ended: cleanup may already have run.
        stillRunning('open a browser')
        sessions.push(session)
        watch(device, { deviceClass: session.deviceClass })
        return session
      } catch (error) {
        await close().catch(() => undefined)
        throw error
      }
    }
    const appLinks = (role?: string): ReturnType<HarnessContext['appLinks']> =>
      appLinksFor(
        {
          specId: spec.id,
          surface,
          kinds: needs.apps,
          apps: handoff.apps,
          devices: handoff.devices
        },
        role
      )

    const ctx: HarnessContext = {
      scenarioId: id,
      surface,
      runDir,
      stack,
      device: role => {
        const given = handoff.devices[role]
        if (given == null)
          throw new BlockedError(`no device for role "${role}"`)
        return given.id
      },
      cloud: role => {
        const given = handoff.devices[role]
        if (given == null)
          throw new BlockedError(`no device for role "${role}"`)
        return onCloud(given)
      },
      attached: role => {
        const target = byRole.get(role)
        if (target == null) {
          throw new HarnessError(`no device is attached for role "${role}"`)
        }
        return target.device
      },
      app: kind => {
        const app = handoff.apps[kind]
        if (app == null) throw new BlockedError(`no app id for ${kind}`)
        return app
      },
      account: role => dumpAccount(root, spec.fixtures, role),
      secret: name => {
        if (!spec.secrets.includes(name)) {
          throw new HarnessError(`secret ${name} is not one the spec declares`)
        }
        const value = handoff.secrets[name]
        if (value == null) throw new BlockedError(`secret ${name} not supplied`)
        return value
      },
      artifact: name => join(runDir, name),
      degrade: reason => {
        degradations.push(reason)
      },
      fault,
      browser: async (size, emulation: Emulation = {}) => {
        stillRunning('open a browser')
        if (handoff.browser == null) {
          throw new BlockedError('no browser: the runner opened none')
        }
        const browserPlacement = handoff.browser.placement
        if (browserPlacement === 'mesh') {
          return await openMeshBrowser(size, emulation)
        }
        const client = live.browser ?? live.maestro
        if (isMasonBrowsers(client)) {
          throw new HarnessError(
            `the runner handed the Mason mesh's browsers for a ${browserPlacement} browser`
          )
        }
        const name = `web-${randomUUID().slice(0, 8)}`
        const profile = join(runDir, 'browser-profiles', name)
        mkdirSync(profile, { recursive: true })
        const blank = `about:blank#${name}`
        const m = await client.attach({
          device: name,
          platform: 'web',
          url: blank,
          appId: blank,
          extra: {
            browser: await browserFor(emulation),
            windowSize: browserWindowSize(size, emulation),
            headed: false,
            userDataDir: profile,
            ...networkLogExtra(emulation)
          }
        })
        let connected:
          Awaited<ReturnType<typeof connectToMaestroChromium>> | undefined
        const close = async (): Promise<void> => {
          permissions.closed(m)
          await connected?.browser.disconnect().catch(() => undefined)
          await m.detach().catch(() => undefined)
        }
        try {
          connected = await (deps.connectPage ?? connectToMaestroChromium)(
            profile,
            blank,
            observesNetwork(emulation)
          )
          const { browser, page } = connected
          await applyEmulation(page, emulation)
          await openAtRequestedSize(page, size, emulation)
          retryNavigation(m)
          const session: WebSession = {
            m,
            page,
            web: masonPage(m),
            network: networkLog(m, {
              bodies: emulation.observeNetwork === 'bodies'
            }),
            deviceClass: browserClassOf(
              await browser.version(),
              size,
              browserPlacement
            ),
            resize: deviceMetricsResizer(page, emulation),
            close
          }
          await permissions.opened(session, browser)
          // Opened after the scenario ended: cleanup may already have run.
          stillRunning('open a browser')
          sessions.push(session)
          watch(m, { deviceClass: session.deviceClass })
          return session
        } catch (error) {
          await close()
          throw error
        }
      },
      browserPermission: permissions.set,
      get appLinkOrigin() {
        return appLinks().origin
      },
      get appLinkScheme() {
        return appLinks().scheme
      },
      appLinks,
      installApp: async (role, kind) => {
        stillRunning('install an app')
        return await installWith(live.installer, role, kind)
      },
      lastDevice: () => {
        const target = targets[targets.length - 1]
        if (target == null) throw new HarnessError('No device is attached yet')
        return target.device
      },
      fixture: async name => {
        if (scenarioStack == null) {
          throw new BlockedError('this stack has no seed route')
        }
        const manifest = await scenarioStack.seed(name)
        worlds.push(manifest)
        return manifest
      },
      signIn: async (role, on) => {
        stillRunning(`sign "${role}" in`)
        let account
        try {
          account = findAccount(role, worlds, undefined)
        } catch {
          account = dumpAccount(root, spec.fixtures, role)
        }
        const target = targetFor(on)
        if (target == null) {
          throw new HarnessError(`Signing in "${role}" has no device to use`)
        }
        // Safari keeps an earlier run's session: out of it first.
        await signInUnlessSignedIn(
          surface,
          target.device,
          account,
          signInOnAnySurface
        )
        return account
      },
      address: freshAddresses(HARNESS_MAILBOX),
      mail: async (address, from, options = {}) => {
        if (scenarioStack == null) {
          throw new BlockedError('this stack has no mail capture to read')
        }
        const since = options.since ?? attemptStarted
        const until = Date.now() + (deps.mailWaitMs ?? 120_000)
        for (;;) {
          const reply = (await scenarioStack.mail(address, since)) as {
            messages?: Array<{
              at?: number
              from: string
              subject: string
              body: string
            }>
          }
          // The capture answers oldest first: the newest is the one wanted,
          // a second code to the same address over the first.
          const found = (reply.messages ?? []).findLast(row =>
            row.from.includes(from)
          )
          if (found != null) {
            return {
              subject: found.subject,
              at: found.at ?? since,
              body: () => found.body
            }
          }
          if (Date.now() > until) {
            throw new Error(`No mail from ${from} reached ${address}`)
          }
          await sleep(deps.mailPollMs ?? 2000)
        }
      },
      attach: async (role, options) => {
        stillRunning('attach a device')
        const target = byRole.get(role)
        if (target == null) {
          throw new HarnessError(
            `role "${role}" has no device: the spec does not list it on ${surface}`
          )
        }
        if (typeof options.appId === 'string') target.appId = options.appId
        targets.splice(targets.indexOf(target), 1)
        targets.push(target)
        return target.device
      },
      reattach: async (role, options) => {
        stillRunning('attach a device')
        const target = byRole.get(role)
        const first = attachedWith.get(role)
        if (target == null || first == null) {
          throw new HarnessError(
            `role "${role}" has no device: the spec does not list it on ${surface}`
          )
        }
        if (typeof options.appId === 'string') target.appId = options.appId
        // A new session on the same device; the old one is the caller's to
        // have detached, and is detached again (harmlessly) at the end.
        const device = await live.maestro.attach({
          ...first,
          ...(target.appId == null ? {} : { appId: target.appId })
        })
        if (ended) {
          await device.detach().catch(() => undefined)
          stillRunning('attach a device')
        }
        detaches.unshift(async () => {
          await device.detach()
        })
        if (onCloud(handoff.devices[role])) markCloudPhone(device)
        target.device = device
        targets.splice(targets.indexOf(target), 1)
        targets.push(target)
        return device
      },
      mobileBrowser: async (role, url) =>
        await openMobileBrowser(
          surface,
          async options => await ctx.attach(role, options),
          url
        ),
      watch: (device, info) => {
        watch(device, info)
      },
      checkpoint: async (checkpoint, checkpointSpec, on) => {
        stillRunning(`take the checkpoint "${checkpoint}"`)
        const target = targetFor(on)
        if (target == null) {
          throw new HarnessError(
            `Checkpoint "${checkpoint}" has no device to look at`
          )
        }
        await applyFault(target)
        await running.check(checkpoint, checkpointSpec, target)
      }
    }

    attemptStarted = Date.now()
    let failure: Error | undefined
    const releaseFetch = holdScenarioFetch()
    try {
      await settledWithin(
        run(ctx),
        deps.scenarioCeilingMs ?? scenarioCeilingMs(spec.minutes),
        `the scenario ${scenario}`
      )
    } catch (error) {
      if (error instanceof BlockedError || error instanceof HarnessError) {
        throw error
      }
      failure = error instanceof Error ? error : new Error(String(error))
    } finally {
      ended = true
      releaseFetch()
    }
    if (failure != null) {
      await keepEvidence(targets, runDir)
      // A picture or sound check that failed is a check, caught at `video`.
      if (isVideoCheckError(failure)) failureLayer = 'video'
      failureKind =
        failureLayer === 'video' || isAssertion(failure) ? 'assertion' : 'crash'
      serverErrors =
        (await control?.serverLog(attemptStarted).catch(() => [])) ?? []
      throw failure
    }
    const verdict = statusFromCheckpoints(running.records)
    // A forward that ended for good, or dropped and restarted, may be why a
    // check failed: the harness's, as `withOpenStack` judges it.
    const dropped = opened?.dropped()
    if (dropped != null && verdict.status !== 'passed') {
      throw new HarnessError(dropped)
    }
    if (verdict.status !== 'passed')
      return finish(verdict.status, verdict.reason)
    return finish(degradations.length > 0 ? 'passed-degraded' : 'passed')
  } catch (thrown) {
    // A scenario whose stack forward ended for good failed as the harness's.
    const error = opened == null ? thrown : opened.explain(thrown)
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof BlockedError) return finish('blocked', message)
    if (error instanceof HarnessError) return finish('harness-error', message)
    if (failureKind == null) return finish('harness-error', message)
    const quarantine = spec.quarantine
    const quarantined =
      quarantine != null &&
      (quarantine.scenarios == null || quarantine.scenarios.includes(scenario))
    return finish(quarantined ? 'quarantined' : 'failed', message)
  } finally {
    for (const session of sessions.splice(0)) {
      await session.close().catch(() => undefined)
    }
    for (const detach of detaches.splice(0)) {
      await detach().catch(() => undefined)
    }
    await opened?.close().catch((error: unknown) => {
      console.error(`could not close the stack's forward: ${String(error)}`)
    })
    // Cleared whatever happened, so the stack's next run finds no fault set,
    // and none of the request rules this run installed.
    await faultSet?.setFault(null).catch((error: unknown) => {
      console.error(`could not clear the stack's fault: ${String(error)}`)
    })
    await clearRules?.().catch((error: unknown) => {
      console.error(`could not clear the run's request rules: ${String(error)}`)
    })
    // Whatever the scenario served, the stack's next run finds its own.
    if (builds?.served() === true) {
      await builds.restore().catch((error: unknown) => {
        console.error(`could not restore the stack's builds: ${String(error)}`)
      })
    }
  }
}
