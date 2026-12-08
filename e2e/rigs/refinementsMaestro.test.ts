import childProcess from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { HUB_LEASE_SEC, HUB_RENEW_MS } from '../core/maestro'
import { maestro, navigationDaemonName } from './refinementsMaestro'

describe('legacy navigation device routing', () => {
  let dir: string
  let original: NodeJS.ProcessEnv
  let calls: unknown[][]
  let settings: string
  beforeEach(() => {
    original = process.env
    process.env = { ...original }
    dir = mkdtempSync(join(tmpdir(), 'nav-rig-'))
    settings = join(dir, 'settings.json')
    const client = join(dir, 'client.cjs')
    writeFileSync(client, 'module.exports = globalThis.__tabRigClient')
    process.env.E2E_LOCAL_SETTINGS = settings
    process.env.MASON_CLI_BIN = join(dir, 'maestro')
    mock.method(childProcess, 'execFileSync', () => undefined)
    process.env.MASON_CLI_ROOT = client
    for (const name of ['MASON_URL', 'MASON_API_KEY'])
      Reflect.deleteProperty(process.env, name)
    calls = []
    Object.assign(globalThis, {
      __tabRigClient: {
        Mason: {
          connect: async (options: Record<string, unknown>) => {
            calls.push(['connect', options, process.env.MASON_URL])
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

  it('reads the client from settings, the binary only from MASON_CLI_BIN, and diagnoses a missing one before connecting', async () => {
    const client = process.env.MASON_CLI_ROOT
    const bin = process.env.MASON_CLI_BIN
    delete process.env.MASON_CLI_ROOT
    delete process.env.MASON_CLI_BIN
    const refused = async (name: string): Promise<string> =>
      await maestro(name).then(
        () => '',
        (caught: unknown) => String(caught)
      )
    expect(await refused('missing-client')).includes(
      'MASON_CLI_ROOT is not set: run under the devops runner (npm run e2e -- run | exec)'
    )
    writeFileSync(
      settings,
      JSON.stringify({ maestroClientRoot: client, maestroBin: '/elsewhere' })
    )
    expect(await refused('missing-binary')).includes(
      'MASON_CLI_BIN is not set: run under the devops runner (npm run e2e -- run | exec)'
    )
    expect(calls).deep.equals([])
    process.env.MASON_CLI_BIN = bin
    const daemon = await maestro('from-settings')
    await daemon.attach({ device: 'browser', platform: 'web' })
    expect(calls[0]).deep.equals([
      'connect',
      { name: 'from-settings', bin, idleTimeout: 0, hub: false },
      undefined
    ])
    await daemon.shutdown()
  })

  it('routes local and hub targets independently and ends its leases', async () => {
    mock.timers.enable({ apis: ['setInterval'] })
    const tokenFile = join(dir, 'token')
    writeFileSync(tokenFile, 'test-only\n')
    writeFileSync(
      settings,
      JSON.stringify({
        maestroHub: {
          address: 'example.test',
          teamId: 'TEAM',
          tokenFile
        }
      })
    )
    process.env.MASON_URL = 'example.test'
    const d = await maestro('nav-test')
    await d.attach({ device: 'browser', platform: 'web' })
    expect(d.info?.runDir).equals(dir)
    expect(process.env.MASON_URL).equals('example.test')
    await d.attach({ device: 'phone@hub', platform: 'ios', flowDir: dir })
    mock.timers.tick(HUB_RENEW_MS)
    await d.shutdown()
    const count = calls.length
    mock.timers.tick(HUB_RENEW_MS)
    expect(calls).length(count)
    expect(calls).to.deep.include.members([
      [
        'connect',
        {
          name: 'nav-test',
          bin: process.env.MASON_CLI_BIN,
          idleTimeout: 0,
          hub: false
        },
        'example.test'
      ],
      ['local', { device: 'browser', platform: 'web' }],
      [
        'connect',
        {
          hub: 'example.test',
          token: 'test-only',
          bin: process.env.MASON_CLI_BIN
        },
        'example.test'
      ],
      [
        'lease',
        {
          device: 'phone@hub',
          holder: 'nav-test',
          ttlSec: HUB_LEASE_SEC,
          attach: { teamId: 'TEAM', platform: 'ios' }
        }
      ],
      ['renew', { ttlSec: HUB_LEASE_SEC }],
      ['close'],
      ['shutdown']
    ])
  })

  it('names a private daemon for the run and its role', () => {
    delete process.env.E2E_DAEMON_PREFIX
    expect(navigationDaemonName('browser')).equals(`nav-${process.pid}-browser`)
    process.env.E2E_DAEMON_PREFIX = 'run-one'
    expect(navigationDaemonName('phone')).equals('run-one-phone')
  })

  it('refuses an unconfigured hub or missing token before device access', async () => {
    for (const address of [undefined, 'example.test']) {
      if (address != null) process.env.MASON_URL = address
      const d = await maestro('nav-test')
      const error = await d.attach({ device: 'phone@hub' }).then(
        () => '',
        (e: unknown) => String(e)
      )
      expect(error).includes(address == null ? 'hub address' : 'client token')
    }
    expect(calls).deep.equals([])
  })
})
