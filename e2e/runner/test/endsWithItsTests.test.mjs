import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HOOK = new URL('./endsWithItsTests.mjs', import.meta.url).href
const FIXTURE = fileURLToPath(new URL('./fixtures/hangs.mjs', import.meta.url))

/** `node --test` of the fixture hanging as `hangs` says, with short limits; `linger` is how long its file may take to end. */
const run = (hangs, linger = 300) => {
  const env = {
    ...process.env,
    HANGS: hangs,
    TS_E2E_TEST_LINGER_MS: String(linger)
  }
  // Set, it would make this a file of the outer run, not a run of its own.
  delete env.NODE_TEST_CONTEXT
  const { status, signal, stdout } = spawnSync(
    process.execPath,
    [
      '--import',
      HOOK,
      '--test',
      '--test-timeout=1000',
      '--test-reporter=tap',
      FIXTURE
    ],
    { env, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' }
  )
  return { status, signal, stdout }
}

describe('a test file that hangs', () => {
  it('ends with the name of a test that never does', () => {
    const { status, signal, stdout } = run('never-ends')
    assert.deepEqual([status, signal], [1, null], stdout)
    assert.match(stdout, /not ok \d+ - never ends/)
    assert.match(stdout, /test timed out after 1000ms/)
    assert.match(stdout, /^ *ok \d+ - ends/m)
  })

  it('ends with the name of a test that failed and left a timer', () => {
    const { status, signal, stdout } = run('fails-first')
    assert.deepEqual([status, signal], [1, null], stdout)
    assert.match(stdout, /not ok \d+ - fails before it clears its timer/)
    assert.match(stdout, /the check before the end/)
  })

  it('fails when its tests pass and leave a timer, saying what keeps it', () => {
    const { status, signal, stdout } = run('passes')
    assert.deepEqual([status, signal], [1, null], stdout)
    assert.match(stdout, /^ *ok \d+ - passes and leaves a timer/m)
    assert.match(
      stdout,
      /hangs\.mjs: still running 300 ms after its tests ended, kept by .*Timeout/
    )
  })

  it('is left alone when it ends by itself', () => {
    // Long enough that a slow machine never takes it for a hang.
    const { status, stdout } = run('', 30_000)
    assert.equal(status, 0, stdout)
    assert.doesNotMatch(stdout, /still running/)
  })
})
