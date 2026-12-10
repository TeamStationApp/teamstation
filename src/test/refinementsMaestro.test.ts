import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { HUB_LEASE_SEC, HUB_RENEW_MS } from '../../e2e/core/maestro'
import { withFakeMasonHomes } from '../../e2e/core/masonHomeFakes'
import { inRun } from '../../e2e/core/runScope'
import { UNDER_RUNNER } from '../../e2e/core/settings'
import { maestro, navigationDaemonName } from './refinementsMaestro'

/** A stand-in `@edge.app/mason-cli` package whose client is `globalThis.__tabRigClient`. */
function standInClient(dir: string): string {
  const root = join(dir, 'mason-cli')
  mkdirSync(join(root, 'dist', 'cjs'), { recursive: true })
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: '@edge.app/mason-cli',
      main: 'dist/cjs/index.js',
      exports: './dist/cjs/index.js'
    })
  )
  writeFileSync(
    join(root, 'dist', 'cjs', 'index.js'),
    'module.exports = globalThis.__tabRigClient'
  )
  return root
}

describe('legacy navigation device routing', () => {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  withFakeMasonHomes()
  let dir: string
  let original: NodeJS.ProcessEnv
  let calls: unknown[][]
  beforeEach(() => {
    original = process.env
    process.env = { ...original }
    dir = mkdtempSync(join(tmpdir(), 'nav-rig-'))
    // A stray settings file is never read.
    const stray = join(dir, 'local.json')
    writeFileSync(
      stray,
      JSON.stringify({
        maestroClientRoot: '/stray',
        maestroHub: { address: 'stray.example.test', tokenFile: stray }
      })
    )
    process.env.E2E_LOCAL_SETTINGS = stray
    process.env.MASON_CLI_BIN = join(dir, 'mason')
    process.env.MASON_CLI_ROOT = standInClient(dir)
    for (const name of ['MASON_URL', 'MASON_API_KEY'])
      Reflect.deleteProperty(process.env, name)
    calls = []
    Object.assign(globalThis, {
      __tabRigClient: {
        Mason: {
          connect: async (options: Record<string, unknown>) => {
            calls.push(['connect', options])
            return {
              info: { runDir: dir },
              attach: async (o: object) => calls.push(['local', o]),
              shutdown: async () => calls.push(['shutdown']),
              lease: async (o: object) => {
                calls.push(['lease', o])
                return { renew: async (r: object) => calls.push(['renew', r]) }
              },
              close: async () => calls.push(['close'])
            }
          }
        }
      }
    })
  })
  afterEach(() => {
    mock.reset()
    process.env = original
    Reflect.deleteProperty(globalThis, '__tabRigClient')
    rmSync(dir, { recursive: true, force: true })
  })

  const refused = async (name: string, device = 'browser'): Promise<string> => {
    const daemon = await maestro(name)
    return await daemon.attach({ device, platform: 'web' }).then(
      () => '',
      (caught: unknown) => String(caught)
    )
  }

  it('takes the client from MASON_CLI_ROOT and the binary from MASON_CLI_BIN only, never a settings file', async () => {
    const bin = process.env.MASON_CLI_BIN
    delete process.env.MASON_CLI_ROOT
    expect(await refused('missing-client')).includes(
      `no Mason client was handed over: ${UNDER_RUNNER}`
    )
    process.env.MASON_CLI_ROOT = standInClient(dir)
    delete process.env.MASON_CLI_BIN
    expect(await refused('missing-binary')).includes(
      `MASON_CLI_BIN is not set: ${UNDER_RUNNER}`
    )
    expect(calls).deep.equals([])
    process.env.MASON_CLI_BIN = bin
    const daemon = await maestro('handed')
    await daemon.attach({ device: 'browser', platform: 'web' })
    expect(daemon.info?.runDir).equals(dir)
    expect(calls[0]).deep.equals([
      'connect',
      { idleTimeout: 0, daemon: 'handed', hub: false, bin }
    ])
    await daemon.shutdown()
  })

  it('routes local and target devices independently and ends its leases', async () => {
    mock.timers.enable({ apis: ['setInterval'] })
    process.env.MASON_URL = 'https://mason.example.test'
    process.env.MASON_API_KEY = 'test-only'
    const d = await maestro('nav-test')
    await d.attach({ device: 'browser', platform: 'web' })
    expect(d.info?.runDir).equals(dir)
    await d.attach({ device: 'phone@node-a', platform: 'ios', flowDir: dir })
    mock.timers.tick(HUB_RENEW_MS)
    await d.shutdown()
    const count = calls.length
    mock.timers.tick(HUB_RENEW_MS)
    expect(calls).length(count)
    expect(calls).to.deep.include.members([
      [
        'connect',
        {
          daemon: 'nav-test',
          bin: process.env.MASON_CLI_BIN,
          idleTimeout: 0,
          hub: false
        }
      ],
      ['local', { device: 'browser', platform: 'web' }],
      [
        'connect',
        {
          url: 'https://mason.example.test/api/v2/test-devices',
          token: 'test-only'
        }
      ],
      [
        'lease',
        {
          device: 'phone@node-a',
          holder: 'nav-test',
          ttlSec: HUB_LEASE_SEC,
          attach: { platform: 'ios' }
        }
      ],
      ['renew', { ttlSec: HUB_LEASE_SEC }],
      ['close'],
      ['shutdown']
    ])
  })

  it('attaches a qualified id through the runner’s client while the harness has handed it over', async () => {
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
        const d = await maestro('nav-handed')
        await d.attach({
          device: 'phone@node-a',
          platform: 'ios',
          flowDir: dir
        })
        await d.shutdown()
      }
    )
    expect(calls).deep.equals([
      ['runner', { device: 'phone@node-a', platform: 'ios' }]
    ])
  })

  it('names a private daemon for the run and its role', () => {
    delete process.env.E2E_DAEMON_PREFIX
    expect(navigationDaemonName('browser')).equals(`nav-${process.pid}-browser`)
    process.env.E2E_DAEMON_PREFIX = 'run-one'
    expect(navigationDaemonName('phone')).equals('run-one-phone')
  })

  it('refuses a qualified id without a handed target before device access', async () => {
    for (const url of [undefined, 'https://mason.example.test']) {
      if (url != null) process.env.MASON_URL = url
      expect(await refused('nav-test', 'phone@node-a')).includes(
        'MASON_URL and MASON_API_KEY are not set'
      )
    }
    expect(calls).deep.equals([])
  })
})
