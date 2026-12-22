import type { AttachedHandle } from './attach'
import type { BrowserPage, Emulation } from './browserCdp'
import type { CheckpointSpec } from './checkpoint'
import type { FixtureAccount, FixtureManifest } from './fixtures'
import type { ServerError } from './invariants'
import type { JevControl, JevView } from './jevStub'
import type { MasonPage } from './masonPage'

export type { MasonPage } from './masonPage'

/** The contract every end-to-end and integration test declares. */
export const SURFACES = [
  'web-chromium',
  'web-safari-ios',
  'web-chrome-android',
  'ios-app',
  'android-app'
] as const
export type Surface = (typeof SURFACES)[number]

export type Hardware = 'none' | 'preferred' | 'required'

/** What a scenario needs of one device. Capabilities, never a device's name. */
export interface DeviceNeed {
  role: string
  needs: string[]
  /**
   * The old word for `simulator`; `validate --strict` rejects it in every
   * spec.
   */
  hardware?: Hardware
  /**
   * Whether a simulator or emulator may stand in when no device with the
   * needs is free (`e2e/core/capabilities.ts`). A role without it is treated
   * as `'never'`; `camera`, `push` and `gpu` always make it `'never'`.
   */
  simulator?: 'allowed' | 'never'
}

/** What a web surface's page does: `video` (in `codecs`) or `gpu` put it on the Mac. */
export interface BrowserNeed {
  role: string
  needs: string[]
  codecs?: string[]
}

export interface SurfaceNeeds {
  devices: DeviceNeed[]
  browser?: BrowserNeed
}

export type StackKind = 'seat' | 'isolated' | 'none'

/** The stacks a harness run gets: a pool stack of its own, or none. */
export type HarnessStackKind = 'isolated' | 'none'

/** What a pool stack is asked to supply beside the ref's API and web build. */
export const SERVICES = [
  'mail-capture',
  'push-capture',
  'real-model',
  'dictation-model',
  // xAI's real model and recogniser for dictation, with the caller's `speech` key.
  'real-dictation',
  // A Google Maps JavaScript web key on the stack, from the caller's `googleMaps`.
  'google-maps',
  'reverse-proxy',
  'oauth-provider',
  'log-collector',
  // Other web and API builds made and served on the stack (`ctx.stack.builds`);
  // only an `exclusive` spec may declare it.
  'stack-builds',
  // The viewport probe pages in the stack's web build, which a phone browser's layout is read through.
  'viewport-probe',
  // Apple push from the stack, with the caller's `apns` key.
  'real-push',
  // The stack's publisher machine and its synthetic cameras.
  'stream-publisher',
  // The stack's RTMP ingest open to the bench's address, for a phone that publishes.
  'rtmp-bench'
] as const

/** The names specs used before `SERVICES`, valid until M4 converts them. */
export const OLD_SERVICES = ['api', 'web', 'smtp', 'tess-model'] as const

/** Services an isolated stack does not have, so a scenario needing one blocks. */
export const SEAT_ONLY_SERVICES = [
  'smtp',
  'reverse-proxy',
  'oauth-provider',
  'tess-model',
  'dictation-model'
]

export interface Quarantine {
  reason: string
  since: string
  /** Only these scenarios; all of them when absent. */
  scenarios?: string[]
}

/**
 * A scenario switched off for a known app bug: it never runs, and every run
 * of it warns and finishes blocked, naming the issue, so it is never a pass
 * and never silently gone. Re-enabling it is deleting its entry. With
 * `surfaces`, only its runs on those surfaces are switched off.
 */
export interface Disabled {
  /** The app bug's GitHub issue URL (`…/issues/<n>`). */
  issue: string
  reason: string
  /** The surfaces the bug shows on; every surface when absent. */
  surfaces?: Surface[]
}

/** Where TeamStation's app bugs are filed. */
export const APP_ISSUES =
  'https://github.com/TeamStationApp/teamstation/issues/'

/**
 * A scenario switched off for TeamStation issue `number`, so a test or rig
 * names the issue by number and no URL.
 */
export function appBug(number: number, reason: string): Disabled {
  return { issue: APP_ISSUES + String(number), reason }
}

/** `#626` from an issue URL, else the URL itself. */
export function issueLabel(issue: string): string {
  const number = /\/issues\/(\d+)\/?$/.exec(issue)?.[1]
  return number == null ? issue : '#' + number
}

/** The warning every run of a disabled scenario prints. */
export function disabledWarning(row: string, off: Disabled): string {
  return `WARNING disabled: ${row} — app bug ${issueLabel(off.issue)} (${off.issue})`
}

/** A disabled scenario's blocked reason, as result.json and a sweep report it. */
export function disabledReason(off: Disabled): string {
  return `disabled: known app bug ${issueLabel(off.issue)} (${off.issue}): ${off.reason}`
}

/**
 * Whether `off` switches off a run on `surface`. An entry scoped to some
 * surfaces switches off nothing for a caller that names none.
 */
export function disabledOn(off: Disabled, surface?: Surface): boolean {
  if (off.surfaces == null) return true
  return surface != null && off.surfaces.includes(surface)
}

/**
 * When `scenario` of `spec` is disabled on `surface`: prints its warning and
 * answers its blocked reason, for the caller to finish the run with.
 */
export function disabledScenario(
  spec: { id: string; disabled?: Record<string, Disabled> },
  scenario: string,
  warn: (line: string) => void = line => {
    console.warn(line)
  },
  surface?: Surface
): string | undefined {
  const off = spec.disabled?.[scenario]
  if (off == null || !disabledOn(off, surface)) return undefined
  const row =
    spec.id + '#' + scenario + (off.surfaces == null ? '' : '@' + surface)
  warn(disabledWarning(row, off))
  return disabledReason(off)
}

/** What a scenario is given. Later layers add to this, never the environment. */
export interface E2eContext {
  scenarioId: string
  surface: Surface
  runDir: string
  stack: StackHandle
  device: (role: string) => string
  secret: (name: string) => string
  artifact: (name: string) => string
  degrade: (reason: string) => void
  /** The fault this run proves, for a scenario whose fixture must carry it. */
  fault: string | undefined
  browser: (
    size: { width: number; height: number },
    emulation?: Emulation
  ) => Promise<WebSession>
  /** The device attached or opened last. */
  lastDevice: () => any
  /** Seeds a world for this scenario alone, under its own nonce. */
  fixture: (name: string) => Promise<FixtureManifest>
  /** Signs a role in through the surface's real password form. */
  signIn: (role: string, on?: any) => Promise<FixtureAccount>
  /**
   * A fresh `+` address on the test mailbox, for anything that sends mail: a
   * new one every call, the same label too. Keep the one returned.
   */
  address: (label: string) => string
  /**
   * Waits for what the app really sent to an address from `from`, at or
   * after `options.since` (the scenario attempt's start by default), and
   * answers the newest such message: a second sign-in code to the same
   * address is read by passing `since` as the first one's `at` plus one, or
   * the time just before asking for it. Nothing is kept on disk.
   */
  mail: (
    address: string,
    from: string,
    options?: { since?: number }
  ) => Promise<ReceivedMail>
  /** Attaches the device in `role` through maestro-d, for the run to detach. */
  attach: (role: string, options: Record<string, unknown>) => Promise<any>
  /**
   * Opens a new maestro-d session on the device in `role`, for a driver that
   * died: it replaces the role's device (`attach` answers it from then on) and
   * is detached with the run. The old session is the caller's to detach.
   */
  reattach: (role: string, options: Record<string, unknown>) => Promise<any>
  /**
   * The phone browser of a `web-safari-ios` or `web-chrome-android` surface,
   * on the device in `role`, opened at `url` (`e2e/rigs/mobileWeb.ts`).
   */
  mobileBrowser: (role: string, url: string) => Promise<any>
  /** Lets checkpoints look at a device a rig attached for itself. */
  watch: (device: any, info: WatchedDevice) => void
  /**
   * States what must be true of the screen. Looks at the device attached or opened
   * last, or at `on`.
   */
  checkpoint: (id: string, spec: CheckpointSpec, on?: any) => Promise<void>
}

export interface ReceivedMail {
  subject: string
  /** When the stack's mail capture took it, in ms. */
  at: number
  /** Reads the whole message, which is in memory only. */
  body: () => string
}

export interface WatchedDevice {
  deviceClass: string
  appId?: string
  /** The simulator, emulator or phone, for a fault that acts on it. */
  udid?: string
}

/** Where a scenario's server is, whichever kind that is. */
export interface StackHandle {
  kind: StackKind
  origin: string
  webDir: string | undefined
  /**
   * Puts the stack's proxy in front of a server the scenario started, and returns the
   * origin to reach it through, so its errors are seen and faults can reach it.
   */
  adopt: (origin: string) => Promise<string>
  /** Where this target's `baseline` manifest is, if it has one. */
  baselineManifest?: string
  /** Seeds a world on this target. */
  seedWorld?: (name: string) => Promise<FixtureManifest>
  /** The API's 5xx since a time, or undefined when nothing can see them. */
  serverErrors: (since: number) => Promise<ServerError[] | undefined>
  /** The handle of a stack the suite attached rather than started. */
  attached?: AttachedHandle
  /** Sets the proxy fault the stack's fault server applies, or clears it. */
  setFault?: (fault: string | null) => Promise<void>
  /** The Jev stand-in beside the stack's fault server, which `jev.baseUrl` names. */
  jev?: {
    read: () => Promise<JevView>
    /** Replaces its script, forgetting the requests seen so far. */
    set: (control: Partial<JevControl>) => Promise<JevView>
  }
}

export interface WebSession {
  m: any
  /** For reading what maestro-d cannot, never for acting on the UI. */
  page: BrowserPage
  /**
   * Reads the page through Mason's `evalBrowserScript`, on any Mason
   * browser: a mesh browser has no `page`. Never for acting on the UI.
   */
  web: MasonPage
  deviceClass: string
  /** Emulates another window size, keeping the page and what it holds. */
  resize: (size: { width: number; height: number }) => Promise<void>
  close: () => Promise<void>
}

export type Scenario = (ctx: E2eContext) => Promise<void>

/** A dump world's committed testing account (`e2e/fixtures/dumps/<world>.accounts.json`). */
export interface DumpAccount extends FixtureAccount {
  /** The teams, games and people the account holds that a test relies on. */
  teams: Array<{ id: string; name: string }>
  games: Array<{ id: string; name: string }>
  people: Array<{ id: string; name: string }>
}

/** The stack's fault-server control routes, over HTTPS. */
export interface StackControl {
  seed: (world: string) => Promise<FixtureManifest>
  rateLimits: (body?: unknown) => Promise<unknown>
  restartApi: () => Promise<unknown>
  /**
   * One key of the stack's Valkey (`GET valkey?key=`): its TYPE, its value
   * by type and its PTTL in ms (-1 no expiry, -2 missing).
   */
  valkey: (key: string) => Promise<{
    key: string
    type: string
    value: unknown
    pttl: number
  }>
  /**
   * A store outage (`POST store`): `down` stops the stack's Valkey and
   * answers once it refuses connections, `up` starts it and answers once it
   * answers PING again.
   */
  store: (state: 'down' | 'up') => Promise<unknown>
  serverLog: (since: number) => Promise<ServerError[]>
  /**
   * The API's log lines the fault server read at or after `since`
   * (`GET api-log`), each with the time it was read. Absent on a stack whose
   * control has no such route.
   */
  apiLog?: (since: number) => Promise<Array<{ at: number; text: string }>>
  setFault: (fault: string | null) => Promise<void>
  jev: {
    read: () => Promise<JevView>
    set: (control: Partial<JevControl>) => Promise<JevView>
  }
  remux: (body: unknown) => Promise<unknown>
  mail: (address: string, since: number) => Promise<unknown>
  push: (since: number) => Promise<unknown>
  pages: {
    script: (pages: Record<string, unknown>) => Promise<unknown>
    requests: (since: number) => Promise<unknown>
  }
  /**
   * Any other control route, such as the stand-ins' (`model/script`,
   * `model/calls`, `speech`, `beacon`, `delay`, `requests`): `route` is
   * relative to `/__e2e/`.
   */
  call: (method: string, route: string, body?: unknown) => Promise<any>
  /** Runs a setup statement on the stack's own database, never through the API. */
  sql: (
    text: string,
    values?: unknown[]
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>
}

/** What a build on the stack is made from (`POST builds`). */
export interface StackBuildRequest {
  /** A branch, tag or full commit of the public repository; the stack's own commit by default. */
  ref?: string
  /** Instead of `ref`: the merge base of the stack's commit with `origin/<branch>`. */
  mergeBaseWith?: string
  /** The web build's test opt-ins (`src/buildTestOptIns.mjs`). */
  webEnv?: Record<string, string>
  /** Whether the API is built too, so it can be served. */
  api?: boolean
}

/** A build's state on the stack (`GET builds/<name>`): its log is the last 40 lines. */
export interface StackBuild {
  state: 'building' | 'ready' | 'failed'
  sha: string | null
  log: string[]
}

/**
 * What the stack serves (`POST serve`): a build's name or `current` (the
 * stack's own) for the web build and the API, and serverConfig.json keys over
 * the stack's for the API served.
 */
export interface StackServe {
  web?: string
  api?: string
  config?: Record<string, unknown>
}

/**
 * Other web and API builds of TeamStation, made and served on the stack
 * (the `stack-builds` service), while the database, the origin and every
 * browser's storage stay. `build` answers once the build is ready; `serve`
 * switches to it; `restore` serves the stack's own again, and the harness
 * calls it after any scenario that served something else.
 */
export interface StackBuilds {
  build: (name: string, request?: StackBuildRequest) => Promise<StackBuild>
  serve: (serve: StackServe) => Promise<unknown>
  restore: () => Promise<void>
}

/** A stack under the harness: a handle with the control routes, when it has them. */
export interface HarnessStackHandle extends StackHandle {
  control?: StackControl
  /**
   * The stack's builds. Reading it blocks the scenario when the stack does
   * not supply `stack-builds`.
   */
  readonly builds: StackBuilds
  /** The stack's second origin, for pages outside the app. */
  pagesOrigin?: string
}

/**
 * What `runScenario` gives a scenario (`e2e/core/harness.ts`): an
 * `E2eContext`, so an unconverted scenario runs on it, with the devices
 * already attached and the caller's app ids.
 */
export interface HarnessContext extends E2eContext {
  stack: HarnessStackHandle
  /** The maestro-d device attached for `role`. */
  attached: (role: string) => any
  /**
   * Whether the device in `role` is a cloud phone (AWS Device Farm), which
   * comes freshly installed and refuses a clear of the app's state.
   */
  cloud: (role: string) => boolean
  /** The app id the caller passed for `kind`. */
  app: (kind: string) => string
  /** A dump world's testing account for `role`. */
  account: (role: string) => DumpAccount
  /**
   * Sets a browser permission for the stack's origin, as a person's answer
   * to the browser's question would: `prompt` is not yet asked, and is every
   * browser's state until set. CDP `Browser.setPermission` on the connection
   * the harness holds to the Chromium maestro-d opened; for `notifications`,
   * the page's `Notification.permission` reads `granted`, `denied` or
   * `default`, and `push` follows it.
   *
   * Given `on` (a browser `ctx.browser` returned, or its `m`), that browser
   * alone, on any surface. Without it, the surface's own browser: on
   * `web-chromium`, every browser `ctx.browser` opened and every one it opens
   * later in the scenario, before its first page, so a scenario may set it
   * before opening one. Safari on an iPhone, Chrome on an Android phone and
   * the apps have no way to set it: the run is blocked, naming the surface
   * ("notification permission is not settable on web-safari-ios"), unless
   * `optional`, which degrades the run with that reason and answers false.
   * Answers true once set. `e2e/core/browserPermission.ts`.
   */
  browserPermission: (
    permission: BrowserPermission,
    setting: PermissionSetting,
    options?: PermissionOptions
  ) => Promise<boolean>
  /**
   * The https origin the installed phone build claims for its app links
   * (iOS universal links and Android App Links): the `TS_APP_ORIGIN` its
   * Mason build was made with (`Masonfile.ts`), found by the app id the
   * caller passed; `https://develop.teamstation.app` for every develop build,
   * whichever server it talks to. The surface's build, as `appLinks()`; a
   * spec or run without one throws, saying why.
   */
  readonly appLinkOrigin: string
  /**
   * The custom scheme only the installed phone build claims, as a link's
   * start: `teamstation-develop://` for the develop app (the stable app's is
   * `teamstation://`). As `appLinks()`.
   */
  readonly appLinkScheme: string
  /**
   * The app links of the phone build installed for `role`, or without one
   * the surface's (`ios-app` and `web-safari-ios` the iOS kind's,
   * `android-app` and `web-chrome-android` the Android kind's; on
   * `web-chromium`, what every phone kind the spec declares agrees on).
   * Blocks for an app id no phone build has, or an Apple TV's role.
   * `e2e/core/appLinks.ts`.
   */
  appLinks: (role?: string) => AppLinks
  /**
   * Installs the second kind the spec's `installs` names for `role` over
   * the first, keeping its data, then points it at the stack again without
   * clearing its state: the runner's installer, which refuses a second
   * build not numbered above the first. Blocks when the runner gave no
   * installer (a scenario `installs` does not name, or an older runner).
   */
  installApp: (role: string, kind: string) => Promise<InstalledApp>
}

/** What `ctx.installApp` installed: the app id and the Mason build. */
export interface InstalledApp {
  appId: string
  build: { id: string; version: string; buildNumber: string }
}

/**
 * A scenario's installs, by role: the kinds (without the platform suffix,
 * which the runner adds) it installs on that role's device. The first is
 * installed before the scenario starts, in place of the spec's own kind for
 * that platform; the second, when named, is what `ctx.installApp` installs
 * over it.
 */
export type ScenarioInstalls = Record<string, [string] | [string, string]>

/** A browser permission `ctx.browserPermission` sets, by its CDP descriptor name. */
export type BrowserPermission = 'notifications'

/** A person's answer to a browser's permission question; `prompt` is none yet. */
export type PermissionSetting = 'granted' | 'denied' | 'prompt'

export interface PermissionOptions {
  /** A browser `ctx.browser` returned, or its `m`; the surface's own browser when absent. */
  on?: unknown
  /** Degrades the run, answering false, where the surface cannot set it, rather than blocking. */
  optional?: boolean
}

/** The links a TeamStation phone build answers, from its Mason build config. */
export interface AppLinks {
  /** The app id the caller passed for the build. */
  appId: string
  /** Its universal links' and App Links' https origin, without a trailing slash. */
  origin: string
  /** Its own custom scheme, as a link's start (`teamstation-develop://`). */
  scheme: string
  /** Every custom scheme it claims, without `://`; `scheme` is the last. */
  schemes: string[]
}

export type HarnessScenario = (ctx: HarnessContext) => Promise<void>

export interface HarnessSpec extends Omit<E2eSpec, 'scenarios'> {
  scenarios: Record<string, HarnessScenario>
  /** Scenario → its installs by role (`ScenarioInstalls`); the runner reads it. */
  installs?: Record<string, ScenarioInstalls>
}

/** Whether a scenario is running under `runScenario`, given the caller's app ids. */
export function isHarnessContext(
  ctx: E2eContext | HarnessContext
): ctx is HarnessContext {
  return typeof (ctx as Partial<HarnessContext>).app === 'function'
}

export interface E2eSpec {
  id: string
  title: string
  kind: 'e2e' | 'integration'
  covers: string[]
  stack: StackKind
  fixtures: string[]
  exclusive: boolean
  surfaces: Partial<Record<Surface, SurfaceNeeds>>
  services: string[]
  apps: string[]
  secrets: string[]
  costUsd: number
  minutes: number
  guards: string[]
  faults: string[]
  manual: boolean
  /** Marks a scenario that sends no mail, so it may use `example.test` addresses. */
  sendsNoMail?: boolean
  quarantine?: Quarantine
  /** Scenario name → the known app bug it is switched off for (`Disabled`). */
  disabled?: Record<string, Disabled>
  scenarios: Record<string, Scenario>
  /**
   * Scenario name → features (`FEATURES` in `e2e/core/capabilities.ts`)
   * every device role of that scenario needs on top of its own, on every
   * surface: `network-shaping` for a scenario that shapes the phone's link,
   * `appearance` for one that sets the OS appearance. The manifest row and
   * the scenario's needs carry them (`e2e/core/scenarioNeeds.ts`).
   */
  scenarioNeeds?: Record<string, string[]>
  /**
   * Scenario name → the only surfaces it runs on, among the spec's own: a
   * case that cannot happen on the others (no iOS keyboard sends a combining
   * mark alone). The manifest lists it on these alone.
   */
  scenarioOn?: Record<string, Surface[]>
  /**
   * Scenario name → the surfaces it runs on, in place of the spec's: the
   * devices and the browser that scenario alone is given, so one spec can
   * hold a scenario with no device beside one with a publishing phone or a
   * TV. Each is one of the spec's `surfaces`, which the runner picks from. A
   * scenario with no entry runs on the spec's `surfaces`.
   */
  ownSurfaces?: Record<string, Partial<Record<Surface, SurfaceNeeds>>>
}

const ID = /^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/
const SCENARIO = /^[a-z0-9-]+$/

/** Every way a spec can be wrong, so `validate` can name them all at once. */
export function specProblems(spec: E2eSpec): string[] {
  const problems: string[] = []
  if (!ID.test(spec.id)) {
    problems.push(`id "${spec.id}" is not category/feature/behaviour`)
  }
  if (spec.title.trim() === '') problems.push('title is empty')
  if (spec.covers.length === 0) problems.push('covers is empty')
  const surfaces = Object.keys(spec.surfaces)
  if (surfaces.length === 0) problems.push('no surfaces')
  for (const surface of surfaces) {
    if (!SURFACES.includes(surface as Surface)) {
      problems.push(`unknown surface "${surface}"`)
    }
  }
  const names = Object.keys(spec.scenarios)
  if (names.length === 0) problems.push('no scenarios')
  for (const name of names) {
    if (!SCENARIO.test(name)) problems.push(`bad scenario name "${name}"`)
  }
  if (!(spec.minutes > 0)) problems.push('minutes must be positive')
  return problems
}

export function defineE2e(spec: E2eSpec): E2eSpec {
  return spec
}

/** A spec whose scenarios run under `runScenario` alone. */
export function defineHarness(spec: HarnessSpec): HarnessSpec {
  return spec
}
