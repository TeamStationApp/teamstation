import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { connectDaemon, maestroBin, maestroClient } from './maestro'
import { BlockedError } from './result'

const UNDER_RUNNER = 'run under the devops runner (npm run e2e -- run | exec)'

type Connect = (options: Record<string, unknown>) => Promise<unknown>

/** A stand-in `@edge.app/mason-cli` package whose `Mason.connect` is `connect`. */
function standInClient(dir: string, connect: Connect): string {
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
    'module.exports = { Mason: { connect: async o => globalThis.__masonConnect(o) } }'
  )
  ;(globalThis as Record<string, unknown>).__masonConnect = connect
  return root
}

/** A stand-in `mason` binary that answers `daemon ps` with a header. */
function standInBin(dir: string): string {
  const bin = join(dir, 'mason')
  writeFileSync(bin, '#!/bin/sh\necho "NAME PID STATE DEVICES"\n')
  chmodSync(bin, 0o755)
  return bin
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

describe('a local Mason daemon', function () {
  let original: NodeJS.ProcessEnv
  let dir: string
  let errors: string[]
  let consoleError: typeof console.error
  beforeEach(function () {
    original = process.env
    process.env = { ...original }
    for (const name of ['MASON_CLI_BIN', 'MASON_CLI_ROOT', 'MASON_URL'])
      Reflect.deleteProperty(process.env, name)
    dir = mkdtempSync(join(tmpdir(), 'mason-local-'))
    errors = []
    consoleError = console.error
    console.error = (...args: unknown[]) => errors.push(args.join(' '))
  })
  afterEach(function () {
    console.error = consoleError
    process.env = original
    Reflect.deleteProperty(globalThis, '__masonConnect')
  })

  it('takes the binary from MASON_CLI_BIN and blocks without it', async function () {
    expect(await blocked(() => maestroBin())).includes(
      `MASON_CLI_BIN is not set: ${UNDER_RUNNER}`
    )
    process.env.MASON_CLI_BIN = ''
    expect(await blocked(() => maestroBin())).includes(
      'MASON_CLI_BIN is not set'
    )
    process.env.MASON_CLI_BIN = '/runner/mason'
    expect(maestroBin()).equals('/runner/mason')
  })

  it('loads the client from MASON_CLI_ROOT before the settings, and blocks without a built one', async function () {
    expect(await blocked(() => maestroClient({}))).includes(
      `MASON_CLI_ROOT is not set: ${UNDER_RUNNER}`
    )
    process.env.MASON_CLI_ROOT = ''
    expect(await blocked(() => maestroClient({}))).includes(
      'MASON_CLI_ROOT is not set'
    )
    process.env.MASON_CLI_ROOT = join(dir, 'empty')
    expect(
      await blocked(() => maestroClient({ maestroClientRoot: '/elsewhere' }))
    ).includes(`no built @edge.app/mason-cli client at ${join(dir, 'empty')}`)
    const root = standInClient(dir, async () => 'connected')
    process.env.MASON_CLI_ROOT = root
    expect(await maestroClient({}).Mason.connect({})).equals('connected')
    delete process.env.MASON_CLI_ROOT
    expect(
      await maestroClient({ maestroClientRoot: root }).Mason.connect({})
    ).equals('connected')
  })

  it('blocks when the binary is not there', async function () {
    process.env.MASON_CLI_BIN = join(dir, 'no-mason')
    expect(await blocked(async () => await connectDaemon({}, 'run'))).includes(
      `mason binary is not at ${join(dir, 'no-mason')} (MASON_CLI_BIN)`
    )
  })

  it('logs `mason daemon ps`, then connects the named daemon with the binary', async function () {
    const connected: unknown[] = []
    const daemon = { attach: async () => ({}), shutdown: async () => undefined }
    process.env.MASON_CLI_BIN = standInBin(dir)
    process.env.MASON_CLI_ROOT = standInClient(dir, async options => {
      connected.push(options)
      return daemon
    })
    expect(await connectDaemon({}, 'run-1')).equals(daemon)
    expect(connected).deep.equals([
      { name: 'run-1', bin: process.env.MASON_CLI_BIN }
    ])
    expect(errors).deep.equals(['NAME PID STATE DEVICES'])
  })

  it('with MASON_URL, keeps the hub session and attaches without the local flowDir', async function () {
    const calls: unknown[][] = []
    process.env.MASON_URL = 'https://mason.example.test'
    process.env.MASON_CLI_BIN = standInBin(dir)
    process.env.MASON_CLI_ROOT = standInClient(dir, async () => ({
      hub: true,
      attach: async (options: unknown) => {
        calls.push(['attach', options])
        return {}
      },
      close: async () => calls.push(['close'])
    }))
    const daemon = await connectDaemon({}, 'run-2')
    await daemon.attach({ device: 'p@node', flowDir: '/runs/1', appId: 'a' })
    await daemon.shutdown()
    expect(calls).deep.equals([
      ['attach', { device: 'p@node', appId: 'a' }],
      ['close']
    ])
  })

  it('with MASON_URL, blocks a client that holds no hub session', async function () {
    process.env.MASON_URL = 'https://mason.example.test'
    process.env.MASON_CLI_BIN = standInBin(dir)
    process.env.MASON_CLI_ROOT = standInClient(dir, async () => ({
      attach: async () => ({}),
      shutdown: async () => undefined
    }))
    expect(
      await blocked(async () => await connectDaemon({}, 'run-3'))
    ).includes('The configured Mason client must support hub leases')
  })
})
