import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { chatFixtureEnv } from './chatFixture'

/**
 * A checkout whose producer writes the Mason client root it was handed into
 * its env.sh, or fails with an error file when the scenario is `fails`.
 */
function standInCheckout(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'chat-fixture-checkout-'))
  mkdirSync(join(cwd, 'scripts'))
  writeFileSync(
    join(cwd, 'scripts', 'chat-history-recovery-fixtures.ts'),
    `const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const arg = (name: string): string => process.argv[process.argv.indexOf(name) + 1]
const out = arg('--out')
mkdirSync(out, { recursive: true })
if (arg('--scenario') === 'fails') {
  writeFileSync(join(out, 'prepare-error.txt'), 'the seed refused\\nmore')
  process.exit(1)
}
writeFileSync(join(out, 'env.sh'), "export CHAT_ROOT='" + (process.env.MASON_CLI_ROOT ?? 'none') + "'\\n")
console.log(join(out, 'env.sh'))
`
  )
  const git = (...args: string[]): void => {
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args],
      {
        cwd,
        stdio: 'ignore'
      }
    )
  }
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'stand-in')
  return cwd
}

describe('the chat recovery producer under Mason', function () {
  this.timeout(60_000)
  const stack = {
    databaseUrl: 'postgres://example.test/TeamStation_x',
    apiUrl: 'http://127.0.0.1:1/api/v1',
    webUrl: 'http://127.0.0.1:2',
    env: {}
  }
  let original: NodeJS.ProcessEnv
  beforeEach(function () {
    original = process.env
    process.env = {
      ...original,
      // The stand-in checkout has no node_modules of its own.
      NODE_PATH: resolve(__dirname, '..', '..', 'node_modules')
    }
    delete process.env.MASON_CLI_ROOT
  })
  afterEach(function () {
    process.env = original
  })

  it('hands the producer the Mason client root the runner handed over, and none without one', async function () {
    const cwd = standInCheckout()
    // A stray local.json is never read.
    const stray = join(cwd, 'local.json')
    writeFileSync(
      stray,
      JSON.stringify({ maestroClientRoot: '/stray/mason-cli' })
    )
    process.env.E2E_LOCAL_SETTINGS = stray
    process.env.MASON_CLI_ROOT = '/runner/mason-cli'
    const name = `mason-${process.pid}-${Date.now()}`
    expect(
      await chatFixtureEnv(cwd, name, { runner: 'web', scenario: 'one' }, stack)
    ).deep.equals({ CHAT_ROOT: '/runner/mason-cli' })
    delete process.env.MASON_CLI_ROOT
    expect(
      await chatFixtureEnv(
        cwd,
        name,
        { runner: 'web', scenario: 'two', surface: 'ios' },
        stack
      )
    ).deep.equals({ CHAT_ROOT: 'none' })
  })

  it("says only that the producer failed, with its error file's first line", async function () {
    const cwd = standInCheckout()
    const error = await chatFixtureEnv(
      cwd,
      `mason-fail-${process.pid}-${Date.now()}`,
      { runner: 'chat2', scenario: 'fails' },
      stack
    ).then(
      () => '',
      (caught: unknown) => String(caught)
    )
    expect(error).includes('the chat2 fails fixture failed: the seed refused')
    expect(error).not.includes('more')
  })
})
