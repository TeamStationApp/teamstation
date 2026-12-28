import { rmSync, writeFileSync } from 'node:fs'

import { connectPage, type PageDevtools } from '../../core/devtoolsForward'
import { type MachineRemote, machineRemote } from '../../core/machine'
import { CHROME_MEMORY_GAP } from '../../core/masonGap'
import { BlockedError } from '../../core/result'
import { runEnv } from '../../core/runScope'
import type { E2eContext, WebSession } from '../../core/spec'
import type { StreamingHandle } from '../../core/streamingStack'
import { DropletPublisher, requirePublisher } from './dropletPublisher'
import { PhonePublisher } from './phonePublisher'
import { rendererSampler, sampleHeap } from './samplers/chromeProcess'
import { sampleDroplet } from './samplers/droplet'
import { masonMemorySampler } from './samplers/masonMemory'
import type { Exec } from './samplers/sample'
import { pairSoakTv, signInSoakSurface } from './soakPassword'
import type { MemorySample } from './soakRecords'
import type { SoakParts, SoakSampler } from './soakRun'
import type { SoakSchedule } from './soakSchedule'
import {
  ANDROID_MAX_HOLD_MS,
  DEVELOP_APP,
  type DeviceKit,
  deviceKit,
  type LeasedTv,
  recordSessions,
  rtmpUrl,
  seedStreamingWorld,
  shellQuote,
  SIGN_IN_AS,
  TV_APP,
  tvKit
} from './streamingSession'
import { ChromeSurface } from './surfaces/chrome'
import { IphoneSurface } from './surfaces/iphone'
import { MobileSafariSurface } from './surfaces/mobileSafari'
import { NativeAppSurface } from './surfaces/nativeApp'
import type { SoakSurfaceDriver } from './surfaces/surface'
import type { TvRemote } from './surfaces/tv'

export {
  ANDROID_MAX_HOLD_MS,
  DEVELOP_APP,
  gameLinks,
  REVOKE_SESSIONS,
  rtmpUrl,
  SIGN_IN_AS,
  soakAccounts,
  soakServerConfig,
  TV_APP,
  TV_JOIN_STEPS
} from './streamingSession'

/** A separately installed Android test build can declare its own link scheme. */
export function soakAndroidApp(
  env: Record<string, string | undefined> = runEnv()
): {
  id: string
  scheme: string
} {
  const id = env.SOAK_ANDROID_APP_ID ?? DEVELOP_APP
  const scheme = env.SOAK_ANDROID_SCHEME ?? 'teamstation-develop'
  if (
    !/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(id) ||
    !/^[a-z][a-z0-9+.-]*$/.test(scheme)
  ) {
    throw new Error('Invalid Android soak application id or link scheme')
  }
  return { id, scheme }
}

/**
 * How long one sample's read may take: one the relay stalls is ended, and
 * the informational sampler records it, so the soak still reaches its end.
 */
export const DROPLET_SAMPLE_TIMEOUT_MS = 30_000

/**
 * The stack's API and ingest, read over mason ssh on its machine:
 * informational, never gated. The machine is reached on the first sample.
 */
export function dropletSampler(
  handle: StreamingHandle,
  options: { remoteFor?: (machine: string) => MachineRemote } = {}
): SoakSampler {
  let remote: MachineRemote | undefined
  const ssh: Exec = async (command, args) => {
    remote ??= (options.remoteFor ?? machineRemote)(handle.machine)
    return await remote.run([command, ...args].map(shellQuote).join(' '), {
      timeoutMs: DROPLET_SAMPLE_TIMEOUT_MS
    })
  }
  return {
    name: 'stack',
    informational: true,
    sample: async now =>
      (
        await sampleDroplet({
          exec: ssh,
          processes: [
            // The cluster's primary is the oldest; one of its workers the newest.
            {
              process: 'api',
              pidCommand: ['pgrep', '-of', 'lib/server/index.js']
            },
            {
              process: 'apiWorker',
              pidCommand: ['pgrep', '-nf', 'lib/server/index.js']
            },
            {
              process: 'ingest',
              pidCommand: ['pgrep', '-of', 'lib/server/ingest/main.js']
            }
          ],
          now: () => now
        })
      ).map((row: MemorySample) => ({ ...row, device: 'stack' }))
  }
}

/**
 * The DevTools session Chrome's memory is read over: the page the browser
 * shows now, through the forward the runner made. It lasts while the tab does.
 * A browser with no forward is Blocked, naming that gap.
 */
export async function memoryDevtools(
  browser: Pick<WebSession, 'devtools' | 'web'>
): Promise<PageDevtools> {
  if (browser.devtools == null) throw new BlockedError(CHROME_MEMORY_GAP)
  return await connectPage(
    browser.devtools,
    async () => await browser.web.url()
  )
}

/**
 * Chrome's renderer and its page's JS heap, a sampler each: one that Chrome
 * will not read is Blocked with its reason, and the other is still judged.
 */
export function chromeSamplers(page: PageDevtools): SoakSampler[] {
  return [
    { name: 'chrome-renderer', sample: rendererSampler(page) },
    {
      name: 'chrome-heap',
      sample: async now => await sampleHeap(page, now)
    }
  ]
}

/**
 * The stack's RTMP ingest open to the bench (`rtmp-bench`), which the
 * phone publishers send to: without it the soak is Blocked before any
 * device is attached.
 */
export function requireRtmpBench(handle: StreamingHandle): {
  address: string
} {
  const bench = handle.rtmpBench
  if (
    bench == null ||
    typeof bench.address !== 'string' ||
    bench.address === ''
  ) {
    throw new BlockedError(
      'the stack has no rtmp-bench: the phones cannot publish to it'
    )
  }
  return bench
}

export interface SoakRunInputs {
  ctx: E2eContext
  schedule: SoakSchedule
  cwd: string
}

/**
 * Seeds the soak's world on the attached stack, signs every surface in, and
 * gives `runSoak` its parts. `cleanup` stops what this made outside the run:
 * the browser and the synthetic camera's URL file.
 */
/** What `soakParts` reaches outside this process; the real ones unless a test stands in. */
type SoakWorld = Awaited<ReturnType<typeof seedStreamingWorld>>

export interface SoakPartsDeps {
  openWorld: (
    options: Parameters<typeof seedStreamingWorld>[0]
  ) => Promise<SoakWorld>
  deviceKit: (ctx: E2eContext) => DeviceKit
  tvKit: (ctx: E2eContext) => {
    tv: SoakSurfaceDriver
    remote: TvRemote
    signOut: () => Promise<void>
    /** The leased TV, attached once. */
    device: () => Promise<LeasedTv>
  }
  signInTv: typeof pairSoakTv
  signIn: typeof signInSoakSurface
  memoryDevtools: typeof memoryDevtools
  recordSessions: (world: SoakWorld, file: string) => Promise<void>
}

export const realSoakPartsDeps: SoakPartsDeps = {
  openWorld: async options =>
    await seedStreamingWorld({ ...options, freshAccounts: true }),
  deviceKit: ctx => deviceKit(ctx, undefined, soakAndroidApp()),
  tvKit: ctx => {
    const kit = tvKit(ctx)
    return {
      ...kit,
      signOut: async () => {
        await kit.tv.focusAndSelect('Sign out', true)
      }
    }
  },
  signInTv: pairSoakTv,
  signIn: signInSoakSurface,
  memoryDevtools,
  recordSessions: async (world, file) => {
    await recordSessions(world, file)
  }
}

export async function soakParts(
  inputs: SoakRunInputs,
  deps: SoakPartsDeps = realSoakPartsDeps
): Promise<{ parts: SoakParts; cleanup: () => Promise<void> }> {
  const { ctx, schedule, cwd } = inputs
  const opened = await deps.openWorld({ ctx, cwd })
  const urlFile = ctx.artifact('soak-rtmp')
  let closeWeb: (() => Promise<void>) | undefined
  try {
    const { handle, world, links } = opened
    const androidId = soakAndroidApp().id
    // Before any device: a stack with no publisher droplet has no cameras,
    // and one whose RTMP is not open to the bench takes no phone's camera.
    const publisher = requirePublisher(handle)
    requireRtmpBench(handle)
    const { attachIos, attachAndroid, openIn, saveShot } = deps.deviceKit(ctx)

    const publisherA = await attachIos('publisherA')
    const publisherB = await attachAndroid('publisherB')
    const iphone = await attachIos('iphone')
    const android = await attachAndroid('android')
    const ipad = await attachIos('ipad')
    for (const [role, device, appId] of [
      ['publisherA', publisherA, DEVELOP_APP],
      ['publisherB', publisherB, androidId],
      ['iphone', iphone, DEVELOP_APP],
      ['android', android, androidId],
      ['ipad', ipad, DEVELOP_APP]
    ] as const) {
      await device.launchApp({ appId, stopApp: true })
      await deps.signIn(
        device,
        world.accounts[SIGN_IN_AS[role]],
        role === 'android' || role === 'publisherB'
      )
    }

    const web = await ctx.browser({ width: 1440, height: 900 }, { h264: true })
    closeWeb = async () => {
      await web.close()
    }
    const signInUrl = new URL('/sign-in', handle.origin).href
    await web.m.openLink({ link: signInUrl })
    await deps.signIn(web.m, world.accounts[SIGN_IN_AS.chrome])
    await iphone.openLink({ link: signInUrl })
    await deps.signIn(iphone, world.accounts[SIGN_IN_AS['iphone-safari']])

    const { tv, remote, signOut, device: tvDevice } = deps.tvKit(ctx)
    await deps.signInTv(remote, signOut, publisherA, async () => {
      await openIn('publisherA', 'ios')('teamstation-develop://account/tv')
    })
    await deps.recordSessions(opened, ctx.artifact('sessions.json'))

    const app = new NativeAppSurface({
      name: 'iphone-app',
      device: iphone,
      appId: DEVELOP_APP,
      gameLink: links.app,
      openIn: openIn('iphone', 'ios'),
      saveShot
    })
    const safari = new MobileSafariSurface({
      name: 'iphone-safari',
      device: iphone,
      gameUrl: links.web,
      saveShot
    })
    const phone = new IphoneSurface({ device: iphone, app, safari })

    const synthetic = world.streams.find(stream => stream.label === 'Synthetic')
    if (synthetic == null)
      throw new Error('the soak world has no Synthetic camera')
    writeFileSync(urlFile, rtmpUrl(handle, synthetic.key), { mode: 0o600 })

    const chromePage = await deps.memoryDevtools(web)
    closeWeb = async () => {
      chromePage.close()
      await web.close()
    }
    const tvMemory = masonMemorySampler('tv', await tvDevice(), TV_APP)

    const parts: SoakParts = {
      schedule,
      runDir: ctx.artifact('soak'),
      surfaces: {
        'iphone-app': app,
        'iphone-safari': safari,
        android: new NativeAppSurface({
          name: 'android',
          device: android,
          appId: androidId,
          gameLink: links.app,
          openIn: openIn('android', 'android'),
          saveShot,
          maxHoldMs: ANDROID_MAX_HOLD_MS
        }),
        ipad: new NativeAppSurface({
          name: 'ipad',
          device: ipad,
          appId: DEVELOP_APP,
          gameLink: links.app,
          openIn: openIn('ipad', 'ios'),
          saveShot
        }),
        tv,
        chrome: new ChromeSurface({
          device: web.m,
          page: {
            evaluate: async (script: string) => await web.web.evaluate(script)
          },
          gameUrl: links.web
        })
      },
      iphone: phone,
      publishers: {
        publisherA: new PhonePublisher({
          device: publisherA,
          appId: DEVELOP_APP,
          gameLink: links.app,
          angle: 'PhoneA',
          openIn: openIn('publisherA', 'ios')
        }),
        publisherB: new PhonePublisher({
          device: publisherB,
          appId: androidId,
          gameLink: links.app,
          angle: 'PhoneB',
          openIn: openIn('publisherB', 'android')
        }),
        publisherC: new DropletPublisher({
          publisher,
          urlFile,
          label: 'Synthetic'
        })
      },
      samplers: [
        masonMemorySampler('publisherA', publisherA, DEVELOP_APP),
        // The develop app alone: Mason samples one app per device by its id,
        // so Safari's WebContent over the Safari windows, which the xctrace
        // sampler also counted, is not sampled until Mason can sample a
        // process by name.
        masonMemorySampler('iphone', iphone, DEVELOP_APP),
        masonMemorySampler('ipad', ipad, DEVELOP_APP),
        tvMemory,
        masonMemorySampler('publisherB', publisherB, androidId),
        masonMemorySampler('android', android, androidId),
        ...chromeSamplers(chromePage),
        dropletSampler(handle)
      ],
      provenance: {
        stack: handle.id,
        origin: handle.origin,
        ...(handle.ref == null ? {} : { serverRef: handle.ref }),
        build: runEnv().SOAK_BUILD ?? null,
        schedule: { seed: schedule.seed, layout: schedule.layout }
      }
    }
    return {
      parts,
      cleanup: async () => {
        rmSync(urlFile, { force: true })
        await closeWeb?.()
      }
    }
  } catch (error) {
    // Parts that never came together let go of what they had made so far.
    rmSync(urlFile, { force: true })
    await closeWeb?.().catch(() => undefined)
    throw error
  }
}
