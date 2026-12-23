import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  attachDevice,
  connectDaemon,
  devicesUrl,
  handedClient,
  handedLive,
  HUB_LEASE_SEC,
  hubDaemon,
  isHubDevice,
  type MaestroDaemon,
  type MaestroHubClient,
  routingDaemon
} from './maestro'
import { withFakeMasonHomes } from './masonHomeFakes'
import { BlockedError } from './result'
import { inRun } from './runScope'

function fakeHub(): { hub: MaestroHubClient; calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    hub: {
      lease: async options => {
        calls.push(['lease', options])
        return {
          screenshot: async () => new Uint8Array(),
          hierarchy: async () => ({}),
          state: async () => ({}),
          detach: async () => undefined
        }
      },
      close: async () => calls.push(['close'])
    }
  }
}

describe('maestro-d through a hub', function () {
  it('leases and attaches in one call, with the caller’s configuration and no flowDir', async function () {
    const { hub, calls } = fakeHub()
    const daemon = hubDaemon(hub)
    const dir = mkdtempSync(join(tmpdir(), 'hub-run-'))
    try {
      await attachDevice(daemon, dir, {
        device: 'PHONE-UDID@hub',
        appId: 'app.teamstation.develop',
        appFile: '/packages/ios.ipa',
        noAppInstall: true,
        outputDir: '/refused'
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    expect(calls).deep.equals([
      [
        'lease',
        {
          device: 'PHONE-UDID@hub',
          ttlSec: HUB_LEASE_SEC,
          attach: {
            artifacts: 'on-failure',
            appId: 'app.teamstation.develop',
            appFile: '/packages/ios.ipa',
            noAppInstall: true
          }
        }
      ]
    ])
  })

  it('routes each device by its id: a hub device to the hub, a browser or simulator to this machine', async function () {
    const opened: string[] = []
    const daemon = (name: string): MaestroDaemon => ({
      attach: async options => {
        opened.push(`${name}:${String(options.device)}`)
        return {} as any
      },
      shutdown: async () => {
        opened.push(`${name}:shutdown`)
      }
    })
    const routed = routingDaemon(
      async () => {
        opened.push('open hub')
        return daemon('hub')
      },
      async () => {
        opened.push('open local')
        return daemon('local')
      }
    )
    await routed.attach({ device: 'web-1234' })
    await routed.attach({ device: 'SIM-UDID' })
    await routed.attach({ device: 'PHONE-UDID@hub' })
    await routed.shutdown()
    expect(opened).deep.equals([
      'open local',
      'local:web-1234',
      'local:SIM-UDID',
      'open hub',
      'hub:PHONE-UDID@hub',
      'hub:shutdown',
      'local:shutdown'
    ])
    expect(isHubDevice('PHONE-UDID@hub')).equals(true)
    expect(isHubDevice('SIM-UDID')).equals(false)
  })

  it('closes the local daemon even when the hub never opened, without throwing', async function () {
    const closed: string[] = []
    const routed = routingDaemon(
      async () => {
        throw new Error('no hub token')
      },
      async () => ({
        attach: async () => ({}) as any,
        shutdown: async () => {
          closed.push('local')
        }
      })
    )
    await routed.attach({ device: 'web-1' })
    let failed: unknown
    try {
      await routed.attach({ device: 'PHONE-UDID@hub' })
    } catch (error) {
      failed = error
    }
    expect(String(failed)).includes('no hub token')
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => errors.push(args.join(' '))
    try {
      await routed.shutdown()
    } finally {
      console.error = original
    }
    expect(closed).deep.equals(['local'])
    expect(String(errors[0])).includes('no hub token')
  })

  it('renews each lease until the run ends, and stops renewing then', async function () {
    let renewed = 0
    const hub: MaestroHubClient = {
      lease: async () => ({
        screenshot: async () => new Uint8Array(),
        hierarchy: async () => ({}),
        state: async () => ({}),
        detach: async () => undefined,
        renew: async (options: { ttlSec: number }) => {
          expect(options.ttlSec).equals(HUB_LEASE_SEC)
          renewed++
        }
      }),
      close: async () => undefined
    }
    const daemon = hubDaemon(hub, 5)
    await daemon.attach({ device: 'PHONE-UDID@hub' })
    // Waits for the renewals themselves, not a fixed span: on a loaded
    // machine a 5 ms interval can fire once in 30 ms.
    const deadline = Date.now() + 5000
    const renewedTwice = (): boolean => renewed >= 2
    while (!renewedTwice() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    await daemon.shutdown()
    const atEnd = renewed
    expect(atEnd).greaterThan(1)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(renewed, 'none after the run').equals(atEnd)
  })

  it('ends with close, which ends this process’s leases, never the hub’s shutdown', async function () {
    const { hub, calls } = fakeHub()
    await hubDaemon(hub).shutdown()
    expect(calls).deep.equals([['close']])
  })
})

/** A stand-in `@edge.app/mason` package whose `Mason.connect` is `connect`. */
function standInClient(
  dir: string,
  connect: (options: Record<string, unknown>) => Promise<unknown>
): string {
  const root = join(dir, 'mason-client')
  mkdirSync(join(root, 'dist', 'cjs'), { recursive: true })
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: '@edge.app/mason',
      main: 'dist/cjs/index.js',
      exports: './dist/cjs/index.js'
    })
  )
  writeFileSync(
    join(root, 'dist', 'cjs', 'index.js'),
    'module.exports = { Mason: { connect: async o => globalThis.__masonConnect(o) } }'
  )
  ;(globalThis as Record<string, unknown>).__masonConnect = connect
  return root
}

async function blocked(run: () => unknown): Promise<string> {
  try {
    await run()
  } catch (error) {
    expect(error).instanceOf(BlockedError)
    return String(error)
  }
  throw new Error('expected a BlockedError')
}

const UNDER_RUNNER =
  'run under the end-to-end runner (npm run e2e -- run | exec)'

describe('the client the runner hands over', function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  const masonHomes = withFakeMasonHomes()
  let dir: string
  let env: NodeJS.ProcessEnv
  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'mason-handed-'))
    env = { ...masonHomes }
  })
  afterEach(function () {
    Reflect.deleteProperty(globalThis, '__masonConnect')
    rmSync(dir, { recursive: true, force: true })
  })

  it('prefers the registered client, else MASON_CLI_ROOT, else blocks', async function () {
    expect(await blocked(() => handedClient(env))).includes(
      `no Mason client was handed over: ${UNDER_RUNNER}`
    )
    env.MASON_CLI_ROOT = join(dir, 'empty')
    expect(await blocked(() => handedClient(env))).includes(
      `no built @edge.app/mason client at ${join(dir, 'empty')}`
    )
    env.MASON_CLI_ROOT = standInClient(dir, async () => 'from-root')
    expect(await handedClient(env).Mason.connect({})).equals('from-root')
    const registered = {
      connect: async () => 'registered' as unknown as MaestroDaemon
    }
    inRun({ live: { Mason: registered } }, () => {
      expect(handedClient(env).Mason).equals(registered)
      expect(handedLive()?.Mason).equals(registered)
    })
    expect(handedLive()).equals(undefined)
    expect(await handedClient(env).Mason.connect({})).equals('from-root')
  })

  it("checks the run's Mason homes before any client connects, and refuses a process whose MASON_DAEMON_HOME is not the run's", async function () {
    const connected: unknown[] = []
    const root = standInClient(dir, async options => {
      connected.push(options)
      return {}
    })
    // No homes: refused, whatever client was handed.
    expect(
      await blocked(() => handedClient({ MASON_CLI_ROOT: root }))
    ).includes(`MASON_DAEMON_HOME is not set: ${UNDER_RUNNER}`)
    // The run's daemon home is not this process's, which the client reads.
    const other = {
      ...env,
      MASON_CLI_ROOT: root,
      MASON_CLI_BIN: '/runner/mason',
      MASON_URL: 'https://mason.example.test',
      MASON_API_KEY: 'key-1',
      MASON_DAEMON_HOME: join(dir, 'other', 'daemon')
    }
    const refused = `this process's MASON_DAEMON_HOME (${masonHomes.MASON_DAEMON_HOME}), not the run's (${other.MASON_DAEMON_HOME})`
    expect(await blocked(() => handedClient(other))).includes(refused)
    const daemon = await connectDaemon('run-homes', { env: other })
    expect(
      await blocked(async () => await daemon.attach({ device: 'web-1' }))
    ).includes(refused)
    expect(
      await blocked(async () => await daemon.attach({ device: 'P@node-a' }))
    ).includes(refused)
    // Nor through a client the runner handed, inside a run with its own home.
    const none: MaestroDaemon = {
      attach: async () => ({}) as any,
      shutdown: async () => undefined
    }
    const registered = { connect: async () => none }
    expect(
      await blocked(() =>
        inRun(
          {
            env: { MASON_DAEMON_HOME: other.MASON_DAEMON_HOME },
            live: { Mason: registered }
          },
          () => handedClient()
        )
      )
    ).includes(refused)
    expect(connected, 'nothing connected').deep.equals([])
    // The same directory through a symlink (one to where it will be) is the run's own.
    const link = join(dir, 'daemon-link')
    symlinkSync(masonHomes.MASON_DAEMON_HOME, link)
    expect(
      await handedClient({ ...other, MASON_DAEMON_HOME: link }).Mason.connect(
        {}
      )
    ).deep.equals({})
    expect(connected).deep.equals([{}])
  })

  it('routes a qualified id to the target and a local name to { daemon, hub: false }', async function () {
    const connected: unknown[] = []
    const { hub, calls } = fakeHub()
    env.MASON_CLI_ROOT = standInClient(dir, async options => {
      connected.push(options)
      return options.url == null
        ? {
            attach: async (o: unknown) => {
              calls.push(['local', o])
              return {}
            },
            shutdown: async () => calls.push(['local shutdown'])
          }
        : hub
    })
    env.MASON_CLI_BIN = '/runner/mason'
    env.MASON_URL = 'https://mason.example.test/'
    env.MASON_API_KEY = 'key-1'
    const opened: unknown[] = []
    const daemon = await connectDaemon('run-1', {
      env,
      holder: 'nav run-1',
      local: { idleTimeout: 0 },
      opened: local => opened.push(local)
    })
    expect(connected, 'nothing until a device attaches').deep.equals([])
    await daemon.attach({ device: 'web-1', platform: 'web' })
    await daemon.attach({ device: 'PHONE-UDID@node-a', appId: 'a' })
    await daemon.shutdown()
    expect(connected).deep.equals([
      { idleTimeout: 0, daemon: 'run-1', hub: false, bin: '/runner/mason' },
      { url: 'https://mason.example.test/api/v2/test-devices', token: 'key-1' }
    ])
    expect(opened).length(1)
    expect(calls).deep.equals([
      ['local', { device: 'web-1', platform: 'web' }],
      [
        'lease',
        {
          device: 'PHONE-UDID@node-a',
          ttlSec: HUB_LEASE_SEC,
          attach: { appId: 'a' },
          holder: 'nav run-1'
        }
      ],
      ['close'],
      ['local shutdown']
    ])
    expect(devicesUrl('https://m.example.test')).equals(
      'https://m.example.test/api/v2/test-devices'
    )
  })

  it('blocks a qualified id without MASON_URL and MASON_API_KEY, and a local daemon without MASON_CLI_BIN', async function () {
    env.MASON_CLI_ROOT = standInClient(dir, async () => ({}))
    const daemon = await connectDaemon('run-2', { env })
    expect(
      await blocked(async () => await daemon.attach({ device: 'P@node-a' }))
    ).includes(`MASON_URL and MASON_API_KEY are not set; ${UNDER_RUNNER}`)
    env.MASON_URL = 'https://mason.example.test'
    expect(
      await blocked(async () => await daemon.attach({ device: 'P@node-a' }))
    ).includes('MASON_API_KEY are not set')
    expect(
      await blocked(async () => await daemon.attach({ device: 'web-1' }))
    ).includes(`MASON_CLI_BIN is not set: ${UNDER_RUNNER}`)
    const original = console.error
    console.error = () => undefined
    try {
      await daemon.shutdown()
    } finally {
      console.error = original
    }
  })

  it('attaches a qualified id through the runner’s own client while one is handed over, closing nothing of it', async function () {
    const calls: unknown[][] = []
    await inRun(
      {
        live: {
          maestro: {
            attach: async options => {
              calls.push(['runner', options])
              return {} as any
            }
          }
        }
      },
      async () => {
        const daemon = await connectDaemon('run-3', { env })
        await daemon.attach({
          device: 'PHONE-UDID@node-a',
          flowDir: '/runs/1',
          appId: 'a'
        })
        await daemon.shutdown()
      }
    )
    expect(calls).deep.equals([
      ['runner', { device: 'PHONE-UDID@node-a', appId: 'a' }]
    ])
  })
})
