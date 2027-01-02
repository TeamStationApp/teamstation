import { appendFileSync, writeFileSync } from 'node:fs'

import { Client } from 'pg'

import {
  DUMP_WORLD_MAILBOX,
  HARNESS_MAILBOX,
  isTestAddress
} from '../../../src/server/dev/fixtures/address'
import { readCardPictures } from '../../core/cardPicture'
import { isHubDevice, type MaestroDevice } from '../../core/maestro'
import { BlockedError, HarnessError } from '../../core/result'
import { loadSettings, UNDER_RUNNER } from '../../core/settings'
import type { E2eContext } from '../../core/spec'
import {
  attachedLegacyStack,
  nodeDatabaseUrl,
  requireStreamingHandle,
  runOnStack,
  type StreamingHandle
} from '../../core/streamingStack'
import { openInApp, PHONE_SCHEME, type ServerDevice } from '../app/setServer'
import { recoveringDevice } from './recovering'
import type { MemoryDevice } from './samplers/masonMemory'
import type { SoakFixtureManifest } from './soakFixture'
import {
  approveTvCode,
  sessionToken,
  type SignInStack,
  signInToken,
  tvCodeIn
} from './soakSignIn'
import { SAFARI } from './surfaces/mobileSafari'
import {
  cardTvCapture,
  masonTvRemote,
  type TvCapture,
  type TvDevice,
  type TvPictures,
  type TvRemote,
  TvSurface
} from './surfaces/tv'

/**
 * What every streaming scenario on an attached stack shares: the seeded
 * world and its accounts, signing in by e-mailed link, attaching the leased
 * Mason devices (re-attached when their driver dies), handing a link to the
 * develop app alone, and the leased TV's remote. Every device action is a
 * call on an attached Mason device.
 * The two-hour soak (`soakWiring.ts`) and the targeted scenarios
 * (`targeted.ts`) are both built from these.
 */

export const DEVELOP_APP = 'app.teamstation.develop'
export const TV_APP = 'app.teamstation.tv'
/**
 * The longest one Android press may hold: UiAutomator2 answers a long click
 * only when it ends, and maestro-d gives up on the request after eight seconds.
 */
export const ANDROID_MAX_HOLD_MS = 7000

/**
 * Whom each device signs in as. The publishers film, so they are the game's
 * owner. Every watcher is the viewer, who may not end or remove a camera: a
 * watcher's press-grid tap that lands on the game page instead of the player
 * must not reach a camera's ⋯ menu. The TV stays the owner: its session is
 * never revoked (TeamStation TV hangs on "Connecting…" when it is), and the
 * TV app has no camera management.
 */
export const SIGN_IN_AS = {
  publisherA: 'owner',
  publisherB: 'owner',
  iphone: 'viewer',
  android: 'viewer',
  ipad: 'viewer',
  chrome: 'viewer',
  'iphone-safari': 'viewer',
  tv: 'owner'
} as const

/** The two accounts of the soak's world, or a harness error naming the one it lacks. */
export function soakAccounts(world: Pick<SoakFixtureManifest, 'accounts'>): {
  owner: string
  viewer: string
} {
  const { owner, viewer } = world.accounts
  if (owner == null || viewer == null) {
    throw new Error(
      `the soak world has no ${owner == null ? 'owner' : 'viewer'} account`
    )
  }
  return { owner: owner.email, viewer: viewer.email }
}

/**
 * Ends every session on the throwaway stack but the TV's, so a device that
 * holds any account's session, the owner's included, signs in afresh as the
 * account `SIGN_IN_AS` gives it.
 */
/**
 * Refuses a database holding anybody's address but the test mailboxes': the
 * soak signs every session out, and that must only ever be a throwaway
 * stack's. Read from the database, since a handle file can name any. A
 * handed stack already holds the runner's baseline accounts on the harness
 * mailbox (and a restored dump's on its own); those are tests' too.
 */
export async function refuseRealAccounts(
  client: Pick<Client, 'query'>,
  mailbox: string
): Promise<void> {
  const { rows } = await client.query<{ email: string }>(
    'select email from user_emails'
  )
  const real = rows.filter(
    row =>
      ![mailbox, HARNESS_MAILBOX, DUMP_WORLD_MAILBOX].some(box =>
        isTestAddress(box, row.email)
      )
  )
  if (real.length > 0) {
    throw new HarnessError(
      `the attached stack's database holds ${real.length} address(es) that are not test addresses`
    )
  }
}

export const REVOKE_SESSIONS =
  "update auth_sessions set revoked_at = now() where revoked_at is null and device_name is distinct from 'Apple TV'"

/**
 * From TeamStation TV's home to the game's multi-camera player: a newly
 * published game on a hub TV is joined by its home's Watch Live.
 */
export const TV_JOIN_STEPS: readonly string[] = ['watchLive']

/** Where each surface opens the soak's game. */
export function gameLinks(
  origin: string,
  gameId: string
): { app: string; web: string; tvApp: string } {
  return {
    app: `teamstation://games/${gameId}?tab=watch`,
    web: `${origin.replace(/\/$/, '')}/games/${gameId}?tab=watch`,
    tvApp: `teamstation-tv://games/${gameId}`
  }
}

/** The handle's server settings the soak world's stream keys are minted with. */
export function soakServerConfig(
  handle: StreamingHandle
): Record<string, unknown> {
  const config = handle.serverConfig as Record<string, unknown> | undefined
  if (typeof config?.sessionSecret !== 'string' || config.live == null) {
    throw new BlockedError(
      `stack "${handle.id}" has no serverConfig with sessionSecret and live: the soak cannot mint stream keys`
    )
  }
  return { sessionSecret: config.sessionSecret, live: config.live }
}

/** The RTMP address with the key, for the synthetic camera only. */
export function rtmpUrl(handle: StreamingHandle, key: string): string {
  if (typeof handle.rtmp !== 'string') {
    throw new BlockedError(`stack "${handle.id}" names no rtmp ingest`)
  }
  const base = handle.rtmp.replace(/\/$/, '')
  // The server names its ingest as rtmp://host:port; publishers send to its live app.
  const app = /^rtmp:\/\/[^/]+$/.test(base) ? `${base}/live` : base
  return `${app}/${key}`
}

/**
 * One statement batch on the throwaway stack's database, over a connection of
 * its own: one left idle is dropped on the way to the droplet.
 */
export async function onStackDatabase(
  handle: StreamingHandle,
  work: (client: Client) => Promise<void>
): Promise<void> {
  const client = new Client({
    connectionString: nodeDatabaseUrl(handle.databaseUrl),
    connectionTimeoutMillis: 15_000
  })
  await client.connect()
  try {
    await work(client)
  } finally {
    await client.end()
  }
}

/** The seeded world on the attached stack, signed-in helpers, and how to let go of it. */
export interface StreamingWorld {
  handle: StreamingHandle
  world: SoakFixtureManifest
  emails: { owner: string; viewer: string }
  links: ReturnType<typeof gameLinks>
  stack: SignInStack
  /** The owner's session token, for the TV's code and the owner's API calls. */
  ownerToken: string
  /** A fresh one-time sign-in token for the account. */
  link: (who: 'owner' | 'viewer') => () => Promise<string>
  /** Ends the log mirror. */
  close: () => Promise<void>
}

/**
 * Seeds a world on the attached stack (the soak's, or `synthetic` labelled
 * cameras only), starts mirroring its log for the e-mailed codes, ends every
 * session but the TV's, and signs the owner in through the API.
 */
/** What `openWorld` reaches outside this process; the real ones unless a test stands in. */
export interface WorldDeps {
  runOnStack: typeof runOnStack
  mirror: (
    handle: StreamingHandle,
    dir: string
  ) => { apiLog: string; stop: () => Promise<void> }
  onDatabase: (
    handle: StreamingHandle,
    work: (client: Client) => Promise<void>
  ) => Promise<void>
  sessionToken: typeof sessionToken
  signInToken: typeof signInToken
  mailbox: () => string | undefined
  sleep: (ms: number) => Promise<void>
}

export const realWorldDeps: WorldDeps = {
  runOnStack,
  mirror: (handle, dir) => attachedLegacyStack(handle, dir),
  onDatabase: onStackDatabase,
  sessionToken,
  signInToken,
  mailbox: () => loadSettings().mailbox ?? undefined,
  sleep: async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
}

interface WorldOptions {
  ctx: E2eContext
  cwd: string
  synthetic?: string[]
}

export async function seedStreamingWorld(
  options: WorldOptions & { freshAccounts?: boolean },
  deps: Pick<WorldDeps, 'runOnStack' | 'mailbox'> = realWorldDeps
): Promise<
  Pick<StreamingWorld, 'handle' | 'world' | 'links'> & {
    mailbox: string
  }
> {
  const { ctx, cwd } = options
  if (ctx.stack.attached == null) {
    throw new BlockedError(
      "a streaming scenario needs the stack's handle: run it with npm run e2e -- run, which hands it over (--stack-handle <file>)"
    )
  }
  const handle = requireStreamingHandle(ctx.stack.attached)
  const mailbox = deps.mailbox()
  if (mailbox == null)
    throw new BlockedError('the handed settings name no mailbox')

  const world = (await deps.runOnStack({
    cwd,
    handle,
    script: 'e2e/rigs/streaming/soakFixture.ts',
    args: [
      '--json',
      '--mailbox',
      mailbox,
      ...(options.freshAccounts === true ? ['--fresh-accounts'] : []),
      ...(options.synthetic == null
        ? []
        : ['--synthetic', options.synthetic.join(',')])
    ],
    scratch: ctx.artifact('soak-fixture'),
    config: soakServerConfig(handle)
  })) as SoakFixtureManifest
  return {
    handle,
    mailbox,
    world,
    links: gameLinks(handle.origin, world.gameId)
  }
}

export async function openWorld(
  options: WorldOptions,
  deps: WorldDeps = realWorldDeps
): Promise<StreamingWorld> {
  const { ctx } = options
  const { handle, mailbox, world, links } = await seedStreamingWorld(
    options,
    deps
  )
  const emails = soakAccounts(world)
  const mirror = deps.mirror(handle, ctx.artifact('mirror'))
  try {
    // The mirror follows new lines only: let its SSH connect before the first
    // request whose line it must catch.
    await deps.sleep(5000)
    const stack: SignInStack = {
      api: handle.api,
      serverLog: mirror.apiLog,
      // A connection of its own each time: one left idle between sign-ins is
      // dropped on the way to the droplet, and its next read times out.
      resetLimits: async () => {
        await deps.onDatabase(handle, async client => {
          await client.query(
            "delete from rate_events where scope like 'emailCode.%'"
          )
        })
      }
    }
    // Devices keep sessions for earlier runs' accounts, and a signed-in app or
    // page ignores a sign-in link: every session but the TV's ends, so each
    // surface signs in afresh as the account SIGN_IN_AS gives it.
    await deps.onDatabase(handle, async client => {
      await refuseRealAccounts(client, mailbox)
      await client.query(REVOKE_SESSIONS)
    })
    const ownerToken = await deps.sessionToken(stack, emails.owner)
    return {
      handle,
      world,
      emails,
      links,
      stack,
      ownerToken,
      link: who => async () => await deps.signInToken(stack, emails[who]),
      close: async () => {
        await mirror.stop()
      }
    }
  } catch (error) {
    // A world that never opened lets go of its mirror before it says why.
    await mirror.stop().catch(() => undefined)
    throw error
  }
}

/** One word to a POSIX shell, whatever it holds. */
export function shellQuote(word: string): string {
  return `'${word.replace(/'/g, "'\\''")}'`
}

/** Attaching and addressing bench devices for one run. */
export interface DeviceKit {
  attachIos: (role: string) => Promise<any>
  /** An iPhone driven in Safari alone: the develop app is neither installed nor launched. */
  attachSafari: (role: string) => Promise<any>
  attachAndroid: (role: string) => Promise<any>
  /** Hands a link to the develop app alone, on the role's device. */
  openIn: (
    role: string,
    platform: 'ios' | 'android'
  ) => (link: string) => Promise<void>
  /** Stores a screenshot in the run directory and returns its name. */
  saveShot: (name: string, png: Uint8Array) => string
}

export function deviceKit(
  ctx: E2eContext,
  deps: {
    write: (file: string, data: Uint8Array) => void
    log: (line: string) => void
    settleMs?: number
    sleep?: (ms: number) => Promise<void>
  } = {
    write: (file, data) => {
      writeFileSync(file, data)
    },
    log: line => {
      console.log(line)
    }
  },
  androidApp = { id: DEVELOP_APP, scheme: PHONE_SCHEME }
): DeviceKit {
  const settleMs = deps.settleMs ?? 3000
  const sleep =
    deps.sleep ??
    (async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  const attached = new Map<string, ServerDevice>()
  // A device whose driver dies is attached again, and the run says when.
  const recovering = async (
    role: string,
    options: Record<string, unknown>
  ): Promise<any> => {
    const device = await recoveringDevice({
      role,
      attach: async () => await ctx.attach(role, options),
      // `ctx.attach` answers the session the harness holds: a new one here.
      reattach: async () => await ctx.reattach(role, options),
      onRecovery: recovery => {
        deps.log(
          `${role}: driver lost in ${recovery.call}; ${recovery.recoveredMs == null ? `not recovered: ${recovery.reattachError ?? 'within the cooldown'}` : 'attached again'}`
        )
        appendFileSync(
          ctx.artifact('recoveries.jsonl'),
          `${JSON.stringify(recovery)}\n`
        )
      }
    })
    attached.set(role, device as MaestroDevice & ServerDevice)
    return device
  }
  return {
    attachIos: async role =>
      await recovering(role, {
        platform: 'ios',
        appId: DEVELOP_APP
      }),
    attachSafari: async role =>
      await recovering(role, { platform: 'ios', appId: SAFARI }),
    attachAndroid: async role =>
      await recovering(role, { platform: 'android', appId: androidApp.id }),
    // The develop build and production TeamStation share the teamstation://
    // scheme, so each link goes to the develop app by its id, not through the
    // system's choice of app, on the role's leased device.
    openIn: (role, platform) => async link => {
      const id = ctx.device(role)
      if (!isHubDevice(id)) {
        throw new HarnessError(
          `${role}: ${id} is not a device leased through Mason, and only a leased device is driven`
        )
      }
      const target =
        platform === 'android'
          ? androidApp
          : { id: DEVELOP_APP, scheme: PHONE_SCHEME }
      const device = attached.get(role)
      if (device == null)
        throw new Error(`Attach ${role} before opening its app`)
      await openInApp({
        platform,
        appId: target.id,
        device,
        link: link.replace(/^teamstation:\/\//, `${target.scheme}://`),
        sleep
      })
      await sleep(settleMs)
    },
    saveShot: (name, png) => {
      deps.write(ctx.artifact(name), png)
      return name
    }
  }
}

/** The leased TV's surface, its remote and picture, and the attached device itself. */
export interface TvKit {
  tv: TvSurface
  remote: TvRemote
  capture: TvCapture
  /** The TV attached through Mason, once for the whole run. */
  device: () => Promise<LeasedTv>
}

/** The leased TV as the remote and the memory sampler use it. */
export type LeasedTv = TvDevice & MemoryDevice

/**
 * The TV's surface and remote, on the TV leased through Mason, attached once
 * with TeamStation TV as it is installed there, and its picture, from the
 * capture card attached to it, whose stream the runner hands over. Blocked at
 * once without one. Each look is a line of `tv-looks.jsonl` in the run
 * directory: how long it took, and what told whether each tile moves.
 */
export function tvKit(
  ctx: E2eContext,
  options: {
    write?: (file: string, data: Uint8Array) => void
    sleep?: (ms: number) => Promise<void>
    now?: () => number
    /** The card's two pictures; a stand-in in the tests. */
    readPictures?: () => Promise<TvPictures>
  } = {}
): TvKit {
  const readPictures = options.readPictures ?? cardReader()
  const write =
    options.write ??
    ((file: string, data: Uint8Array) => {
      writeFileSync(file, data)
    })
  let attached: Promise<LeasedTv> | undefined
  const device = async (): Promise<LeasedTv> => {
    if (attached == null) {
      const attaching = ctx.attach('tv', {
        platform: 'ios',
        appId: TV_APP,
        noAppInstall: true
      }) as unknown as Promise<LeasedTv>
      attached = attaching
      // An attach that failed (a relay blip, a TV still booting) is tried
      // again by the next call, never handed out again.
      attaching.catch(() => {
        if (attached === attaching) attached = undefined
      })
    }
    return await attached
  }
  const lazy: TvDevice = {
    pressKey: async options => await (await device()).pressKey(options),
    launchApp: async options => await (await device()).launchApp(options),
    stopApp: async options => await (await device()).stopApp(options),
    hierarchy: async () => await (await device()).hierarchy()
  }
  const remote = masonTvRemote(lazy, options.sleep)
  const capture = cardTvCapture(
    readPictures,
    ctx.artifact('tv-picture.png'),
    write,
    options.now
  )
  const looks = ctx.artifact('tv-looks.jsonl')
  const tv = new TvSurface({
    remote,
    capture,
    bundleId: TV_APP,
    appName: 'TeamStation',
    joinSteps: [...TV_JOIN_STEPS],
    ...(options.sleep == null ? {} : { sleep: options.sleep }),
    ...(options.now == null ? {} : { now: options.now }),
    onLook: look => {
      appendFileSync(looks, `${JSON.stringify(look)}\n`)
    },
    restartForLive: async () => {
      const m = await device()
      await m.stopApp({ appId: TV_APP })
      await m.launchApp({ appId: TV_APP, stopApp: false })
    }
  })
  return { tv, remote, capture, device }
}

/** Reads the capture card whose stream the runner handed over; Blocked without one. */
function cardReader(): () => Promise<TvPictures> {
  const url = loadSettings().benchTv?.url
  if (url == null || url === '') {
    throw new BlockedError(
      `settings.benchTv.url, the stream of the TV's capture card, was not handed over: ${UNDER_RUNNER}`
    )
  }
  return async () => await readCardPictures(url)
}

/** TeamStation TV past sign-in: its home (which offers Sign out) or its player. */
const TV_SIGNED_IN = /'tv-player'|tv-page-(?:home|player)|label: 'Sign out'/

/** A TV that never got past signing in, with what its screen last held. */
export class TvSignInError extends Error {
  constructor(
    message: string,
    readonly lastDump: string
  ) {
    super(message)
  }
}

/**
 * Signs TeamStation TV in as the owner, approving the code it shows. A TV
 * signed in already holds this stack's owner: every run on a stack shares
 * that account, and a new stack's TV shows its code. Its own Sign out cannot
 * be reached by the remote, since the dump marks no focus. A cold launch
 * shows its brand screen before the code, so the TV is looked at again
 * until it shows its home or its player. Says whether a code was approved; throws when
 * the TV is still signing in after `tries` looks.
 */
export async function signInTv(
  remote: TvRemote,
  world: Pick<StreamingWorld, 'stack' | 'ownerToken'>,
  tries = 8
): Promise<boolean> {
  let approved = false
  let steps = [`app:${TV_APP}`, 'wait:4', 'dump']
  let last = ''
  for (let i = 0; i < tries; i++) {
    const shown = await remote(steps)
    last = shown
    steps = [`app:${TV_APP}`, 'wait:5', 'dump']
    const code = tvCodeIn(shown)
    if (code != null) {
      await approveTvCode(world.stack, world.ownerToken, code)
      approved = true
      continue
    }
    if (TV_SIGNED_IN.test(shown)) return approved
  }
  throw new TvSignInError(
    `the TV is still signing in after ${tries} looks`,
    last
  )
}

/**
 * Which account each live session holds, for the run's record: a watcher
 * session of the owner's would let a stray tap end a camera.
 */
export async function recordSessions(
  world: Pick<StreamingWorld, 'handle' | 'world'>,
  file: string,
  onDatabase: WorldDeps['onDatabase'] = onStackDatabase
): Promise<void> {
  const owners = new Map([
    [world.world.accounts.owner.userId, 'owner'],
    [world.world.accounts.viewer.userId, 'viewer']
  ])
  await onDatabase(world.handle, async client => {
    const live = await client.query(
      'select user_id, device_name, user_agent, created_at from auth_sessions where revoked_at is null order by created_at'
    )
    writeFileSync(
      file,
      JSON.stringify(
        live.rows.map(row => ({
          account: owners.get(row.user_id) ?? 'other',
          device: row.device_name,
          userAgent: row.user_agent,
          createdAt: row.created_at
        })),
        null,
        2
      )
    )
  })
}
