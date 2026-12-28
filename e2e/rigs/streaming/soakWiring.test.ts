import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { WebSocketServer } from 'ws'

import type { FixtureAccount } from '../../../src/server/dev/fixtures/accounts'
import type { MachineRemote } from '../../core/machine'
import { BlockedError, HarnessError } from '../../core/result'
import type { E2eContext, WebSession } from '../../core/spec'
import type { StreamingHandle } from '../../core/streamingStack'
import type { MemorySample } from './soakRecords'
import type { SoakSampler } from './soakRun'
import type { SoakSchedule } from './soakSchedule'
import {
  DROPLET_SAMPLE_TIMEOUT_MS,
  dropletSampler,
  gameLinks,
  memoryDevtools,
  requireRtmpBench,
  REVOKE_SESSIONS,
  rtmpUrl,
  SIGN_IN_AS,
  soakAccounts,
  soakAndroidApp,
  soakParts,
  type SoakPartsDeps,
  soakServerConfig
} from './soakWiring'
import { awaitable, type Call, fakeDevice } from './surfaces/fakes.test'
import type { SoakSurfaceDriver } from './surfaces/surface'

const HANDLE: StreamingHandle = {
  version: 4,
  id: 'streamtest-1',
  origin: 'https://streamtest.example.test/',
  api: 'https://streamtest.example.test/api/v1',
  machine: 'tm-abcdefgh23',
  serverLog: '/example/api.log',
  hlsRoot: '/example/hls',
  databaseUrl: 'postgres://u:p@db.example.test/ts?sslmode=require',
  rtmp: 'rtmp://203.0.113.7:1935/live/',
  publisher: { url: 'https://pub.example.test/__e2e/publishers', token: 'pt' },
  rtmpBench: { address: '198.51.100.4' },
  serverConfig: { sessionSecret: 's', live: { rtmpPort: 1935 } }
}

function thrown(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a throw')
}

describe('the soak wiring', function () {
  it('signs the publishers and the TV in as the owner, and every watcher as the viewer', function () {
    expect(
      Object.entries(SIGN_IN_AS)
        .filter(([, who]) => who === 'owner')
        .map(([role]) => role)
    ).deep.equals(['publisherA', 'publisherB', 'tv'])
    for (const watcher of [
      'iphone',
      'android',
      'ipad',
      'chrome',
      'iphone-safari'
    ] as const) {
      expect(SIGN_IN_AS[watcher]).equals('viewer')
    }
  })

  it("names the world's owner and viewer, and refuses a world that lacks either", function () {
    const account = (role: string): FixtureAccount => ({
      role,
      email: `${role}@example.test`,
      password: '',
      userId: role,
      displayName: role
    })
    expect(
      soakAccounts({
        accounts: { owner: account('owner'), viewer: account('viewer') }
      })
    ).deep.equals({
      owner: 'owner@example.test',
      viewer: 'viewer@example.test'
    })
    expect(
      thrown(() => soakAccounts({ accounts: { owner: account('owner') } }))
        .message
    ).equals('the soak world has no viewer account')
    expect(thrown(() => soakAccounts({ accounts: {} })).message).equals(
      'the soak world has no owner account'
    )
  })

  it("ends every session but the TV's, the owner's included", function () {
    expect(REVOKE_SESSIONS).not.match(/user_id/)
    expect(REVOKE_SESSIONS).match(/device_name is distinct from 'Apple TV'/)
  })

  it('opens the game in the app, on the web and on the TV', function () {
    expect(gameLinks(HANDLE.origin, 'g1')).deep.equals({
      app: 'teamstation://games/g1?tab=watch',
      web: 'https://streamtest.example.test/games/g1?tab=watch',
      tvApp: 'teamstation-tv://games/g1'
    })
  })

  it('mints keys with the stack settings, and blocks a handle without them', function () {
    expect(soakServerConfig(HANDLE)).deep.equals({
      sessionSecret: 's',
      live: { rtmpPort: 1935 }
    })
    expect(
      thrown(() => soakServerConfig({ ...HANDLE, serverConfig: undefined }))
    ).instanceOf(BlockedError)
  })

  it("puts the synthetic camera's key on the stack's ingest", function () {
    expect(rtmpUrl(HANDLE, 'key1')).equals('rtmp://203.0.113.7:1935/live/key1')
    expect(
      rtmpUrl({ ...HANDLE, rtmp: 'rtmp://203.0.113.7:1936' }, 'k2')
    ).equals('rtmp://203.0.113.7:1936/live/k2')
    expect(
      thrown(() => rtmpUrl({ ...HANDLE, rtmp: undefined }, 'k'))
    ).instanceOf(BlockedError)
  })

  it("needs the stack's RTMP open to the bench before any device", function () {
    expect(requireRtmpBench(HANDLE)).deep.equals({ address: '198.51.100.4' })
    for (const rtmpBench of [undefined, { address: '' }]) {
      const error = thrown(() => requireRtmpBench({ ...HANDLE, rtmpBench }))
      expect(error).instanceOf(BlockedError)
      expect(error.message).equals(
        'the stack has no rtmp-bench: the phones cannot publish to it'
      )
    }
  })
})

/** Fakes for every piece `soakParts` reaches outside this process. */
function partsRig(): {
  ctx: E2eContext
  deps: SoakPartsDeps
  log: string[]
  dir: string
  tv: SoakSurfaceDriver
  tvCalls: Call[]
} {
  const dir = mkdtempSync(join(tmpdir(), 'soak-parts-'))
  const log: string[] = []
  const chrome = fakeDevice()
  const ctx = {
    artifact: (name: string) => join(dir, name),
    device: (role: string) => `id-${role}`,
    browser: async () => ({
      m: chrome.device,
      // As on a mesh browser, which has no puppeteer page.
      get page() {
        throw new BlockedError('runner:needs-mason-browser')
      },
      web: { evaluate: async (script: string) => `evaluated ${script}` },
      close: async () => {
        log.push('browser closed')
      }
    })
  } as unknown as E2eContext
  const world = {
    handle: HANDLE,
    world: {
      gameId: 'g1',
      streams: [{ label: 'Synthetic', id: 's3', videoId: 'v3', key: 'key-s' }],
      accounts: {
        owner: { email: 'owner@example.test' },
        viewer: { email: 'viewer@example.test' }
      }
    },
    links: gameLinks(HANDLE.origin, 'g1')
  } as unknown as Awaited<ReturnType<SoakPartsDeps['openWorld']>>
  const device = (role: string): unknown =>
    awaitable(
      fakeDevice({
        openLink: (arg: unknown) => {
          log.push(`${role} opens ${(arg as { link: string }).link}`)
          return { status: 'passed' }
        }
      }).device
    )
  const tv = { name: 'tv' } as unknown as SoakSurfaceDriver
  const tvDevice = fakeDevice()
  const deps: SoakPartsDeps = {
    openWorld: async options => {
      log.push(`world ${options.cwd}`)
      return world
    },
    deviceKit: () => ({
      attachIos: async role => device(role),
      attachSafari: async role => device(role),
      attachAndroid: async role => device(role),
      openIn: (role, platform) => async () => {
        log.push(`open ${role} ${platform}`)
      },
      saveShot: name => name
    }),
    tvKit: () => ({
      tv,
      remote: async () => '',
      signOut: async () => undefined,
      device: async () => awaitable(tvDevice.device) as never
    }),
    signInTv: async (_remote, _signOut, _owner, openPairing) => {
      await openPairing()
      log.push('tv signed in')
    },
    signIn: async (_device, account) => {
      log.push(`signed in ${account.email}`)
    },
    memoryDevtools: async () => ({
      send: async method => {
        log.push(`cdp ${method}`)
        return { metrics: [{ name: 'JSHeapUsedSize', value: 5 }] }
      },
      on: () => () => {},
      close: () => {
        log.push('devtools closed')
      }
    }),
    recordSessions: async (_world, file) => {
      log.push(`sessions ${file}`)
    }
  }
  return { ctx, deps, log, dir, tv, tvCalls: tvDevice.calls }
}

describe('building the soak parts', function () {
  const schedule = {
    seed: 'seed-1',
    layout: 'compressed'
  } as unknown as SoakSchedule

  it('selects the Android test package and its scheme for a side-by-side install', function () {
    expect(soakAndroidApp({})).deep.equals({
      id: 'app.teamstation.develop',
      scheme: 'teamstation-develop'
    })
    expect(
      soakAndroidApp({
        SOAK_ANDROID_APP_ID: 'app.example.test',
        SOAK_ANDROID_SCHEME: 'stream-test'
      })
    ).deep.equals({ id: 'app.example.test', scheme: 'stream-test' })
    expect(() =>
      soakAndroidApp({ SOAK_ANDROID_APP_ID: 'invalid package' })
    ).throws('Invalid Android')
  })

  it('signs every surface in and gives the run its surfaces, publishers and samplers', async function () {
    const r = partsRig()
    const { parts, cleanup } = await soakParts(
      { ctx: r.ctx, schedule, cwd: '/repo' },
      r.deps
    )
    expect(Object.keys(parts.surfaces)).deep.equals([
      'iphone-app',
      'iphone-safari',
      'android',
      'ipad',
      'tv',
      'chrome'
    ])
    expect(parts.surfaces.tv).equals(r.tv)
    expect(parts.surfaces.android.name).equals('android')
    expect(parts.iphone.surface).equals('iphone-app')
    expect(
      Object.values(parts.publishers)
        .map(
          publisher =>
            (
              publisher as unknown as {
                options: { angle?: string; label?: string }
              }
            ).options
        )
        .map(options => options.angle ?? options.label)
    ).deep.equals(['PhoneA', 'PhoneB', 'Synthetic'])
    // Every leased device's memory is Mason's sampler on that device.
    expect(parts.samplers.map(sampler => sampler.name)).deep.equals([
      'publisherA-memory',
      'iphone-memory',
      'ipad-memory',
      'tv-memory',
      'publisherB-memory',
      'android-memory',
      'chrome-renderer',
      'chrome-heap',
      'stack'
    ])
    expect(await parts.samplers[7].sample!(3)).deep.equals([
      { device: 'chrome', process: 'jsHeap', atMs: 3, bytes: 5 }
    ])
    await parts.samplers[3].start!()
    expect(r.tvCalls).deep.equals([
      [
        'startSampler',
        { kind: 'memory', appId: 'app.teamstation.tv', intervalMs: 10_000 }
      ]
    ])
    expect(parts.runDir).equals(join(r.dir, 'soak'))
    expect(parts.provenance).deep.equals({
      stack: 'streamtest-1',
      origin: HANDLE.origin,
      build: process.env.SOAK_BUILD ?? null,
      schedule: { seed: 'seed-1', layout: 'compressed' }
    })
    expect(r.log.filter(line => line.startsWith('signed in'))).deep.equals([
      'signed in owner@example.test',
      'signed in owner@example.test',
      'signed in viewer@example.test',
      'signed in viewer@example.test',
      'signed in viewer@example.test',
      'signed in viewer@example.test',
      'signed in viewer@example.test'
    ])
    expect(r.log).includes(
      `iphone opens ${new URL('/sign-in', HANDLE.origin).href}`
    )
    expect(r.log).includes('open publisherA ios')
    expect(r.log).includes('tv signed in')
    expect(r.log).includes(`sessions ${join(r.dir, 'sessions.json')}`)
    const urlFile = join(r.dir, 'soak-rtmp')
    expect(readFileSync(urlFile, 'utf8')).equals(
      'rtmp://203.0.113.7:1935/live/key-s'
    )
    await cleanup()
    expect(r.log.slice(-2)).deep.equals(['devtools closed', 'browser closed'])
    expect(existsSync(urlFile)).equals(false)
  })

  it('lets go of the world and the browser when a surface will not sign in', async function () {
    const r = partsRig()
    r.deps.signInTv = async () => {
      throw new Error('the TV is still signing in after 8 looks')
    }
    const message = await soakParts(
      { ctx: r.ctx, schedule, cwd: '/repo' },
      r.deps
    ).then(
      () => '',
      (error: unknown) => (error as Error).message
    )
    expect(message).equals('the TV is still signing in after 8 looks')
    expect(r.log.at(-1)).equals('browser closed')
    expect(existsSync(join(r.dir, 'soak-rtmp'))).equals(false)
  })

  it('is Blocked before any device when the stack has no rtmp-bench', async function () {
    const r = partsRig()
    const opened = await r.deps.openWorld({ ctx: r.ctx, cwd: '/' })
    r.deps.openWorld = async () => ({
      ...opened,
      handle: { ...opened.handle, rtmpBench: undefined }
    })
    const attached: string[] = []
    const kit = r.deps.deviceKit
    r.deps.deviceKit = ctx => {
      attached.push('device kit')
      return kit(ctx)
    }
    const error = await soakParts(
      { ctx: r.ctx, schedule, cwd: '/' },
      r.deps
    ).then(
      () => undefined,
      (thrown: unknown) => thrown as Error
    )
    expect(error).instanceOf(BlockedError)
    expect(error!.message).equals(
      'the stack has no rtmp-bench: the phones cannot publish to it'
    )
    expect(attached).deep.equals([])
  })

  it('needs a Synthetic camera', async function () {
    const bare = partsRig()
    const opened = await bare.deps.openWorld({ ctx: bare.ctx, cwd: '/' })
    bare.deps.openWorld = async () => ({
      ...opened,
      world: { ...opened.world, streams: [] }
    })
    expect(
      await soakParts({ ctx: bare.ctx, schedule, cwd: '/' }, bare.deps).then(
        () => '',
        (error: unknown) => (error as Error).message
      )
    ).equals('the soak world has no Synthetic camera')
  })
})

describe("Chrome's DevTools for the memory samplers", function () {
  it('U16 connects to the page the browser shows, and is blocked by name without a forward', async function () {
    const url = 'https://stack.example.test/games/g1'
    const web = { url: async () => url } as unknown as WebSession['web']
    const server = createServer((req, res) => {
      res.end(
        JSON.stringify([
          {
            type: 'page',
            url,
            webSocketDebuggerUrl: `ws://${req.headers.host}/devtools/page/run`
          }
        ])
      )
    })
    const sockets = new WebSocketServer({ server })
    sockets.on('connection', socket => {
      socket.on('message', (data: Buffer) => {
        const { id } = JSON.parse(data.toString()) as { id: number }
        socket.send(JSON.stringify({ id, result: { answered: true } }))
      })
    })
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const { port } = server.address() as AddressInfo
      const page = await memoryDevtools({ devtools: `127.0.0.1:${port}`, web })
      expect(await page.send('Performance.enable')).deep.equals({
        answered: true
      })
      page.close()
    } finally {
      server.closeAllConnections()
      server.close()
    }
    const blocked = await memoryDevtools({ web }).catch(
      (error: unknown) => error
    )
    expect(blocked).instanceOf(BlockedError)
    expect((blocked as Error).message).contains('mason-gap:browser-memory')
  })
})

describe("the stack's memory sampler", function () {
  async function sampleOf(
    sampler: SoakSampler,
    now: number
  ): Promise<MemorySample[]> {
    expect(sampler.sample).a('function')
    return (await sampler.sample?.(now)) ?? []
  }

  /** A machine whose `run` answers `answer(command)`, recording each machine made, command run and its options. */
  function machines(answer: (command: string) => string): {
    remoteFor: (machine: string) => MachineRemote
    made: string[]
    ran: string[]
    options: unknown[]
  } {
    const made: string[] = []
    const ran: string[] = []
    const options: unknown[] = []
    const remoteFor = (machine: string): MachineRemote => {
      made.push(machine)
      return {
        machine,
        run: async (command: string, given?: unknown) => {
          ran.push(command)
          options.push(given)
          return answer(command)
        }
      } as unknown as MachineRemote
    }
    return { remoteFor, made, ran, options }
  }

  it('reads the API and ingest through mason on the machine, each as one quoted command line with its deadline', async function () {
    const { remoteFor, made, ran, options } = machines(command =>
      command.startsWith("'pgrep' '-of' 'lib/server/index.js'")
        ? '101\n'
        : command.startsWith("'pgrep' '-nf'")
          ? '102\n'
          : command.startsWith("'pgrep'")
            ? '103\n'
            : '101 2000\n102 1000\n103 500\n'
    )
    const sampler = dropletSampler(HANDLE, { remoteFor })
    expect(sampler.name).equals('stack')
    expect(sampler.informational).equals(true)
    const rows = await sampleOf(sampler, 1234)
    expect(rows.map(row => [row.process, row.pid, row.bytes])).deep.equals([
      ['api', 101, 2000 * 1024],
      ['apiWorker', 102, 1000 * 1024],
      ['ingest', 103, 500 * 1024]
    ])
    expect(
      rows.every(row => row.device === 'stack' && row.atMs === 1234)
    ).equals(true)
    expect(ran).deep.equals([
      "'pgrep' '-of' 'lib/server/index.js'",
      "'pgrep' '-nf' 'lib/server/index.js'",
      "'pgrep' '-of' 'lib/server/ingest/main.js'",
      "'ps' '-o' 'pid=,rss=' '-p' '101,102,103'"
    ])
    // Each read is bounded: a relay that stalls one ends it, and the sample fails.
    expect(DROPLET_SAMPLE_TIMEOUT_MS).equals(30_000)
    expect(options).deep.equals(
      ran.map(() => ({ timeoutMs: DROPLET_SAMPLE_TIMEOUT_MS }))
    )
    expect(made).deep.equals(['tm-abcdefgh23'])
  })

  it('fails the sample when a read on the machine fails', async function () {
    const { remoteFor } = machines(() => {
      throw new HarnessError('pgrep on tm-abcdefgh23 exited 255')
    })
    let failure: unknown
    await sampleOf(dropletSampler(HANDLE, { remoteFor }), 0).catch(
      (error: unknown) => {
        failure = error
      }
    )
    expect(failure).instanceOf(HarnessError)
    expect(String(failure)).includes('exited 255')
  })

  it('reaches the machine on its first sample alone, and once across two', async function () {
    const { remoteFor, made } = machines(() => '')
    const { machine, ...rest } = HANDLE
    expect(machine).equals('tm-abcdefgh23')
    const sampler = dropletSampler(
      { ...rest, machine: undefined } as unknown as StreamingHandle,
      { remoteFor }
    )
    expect(made).deep.equals([])
    expect(await sampleOf(sampler, 0)).deep.equals([])
    expect(await sampleOf(sampler, 1)).deep.equals([])
    expect(made).deep.equals([undefined])
  })
})
