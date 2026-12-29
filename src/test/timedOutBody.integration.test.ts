import { spawnSync } from 'node:child_process'

import { expect } from 'chai'
import { describe, it } from 'mocha'

interface Reported {
  fullTitle: string
  err: { message?: string }
}

interface Report {
  passes: Reported[]
  failures: Reported[]
  pending: Reported[]
}

/**
 * How long one mocha of the fixture may take. This process waits for it with
 * its own timers stopped, so a test's limit cannot end one that hangs.
 */
const FIXTURE_MS = 120000

/** Runs the fixture in a real mocha with the setup every tier loads. */
function runFixture(control: boolean): { report: Report; stderr: string } {
  const { error, stdout, stderr } = spawnSync(
    process.execPath,
    [
      'node_modules/mocha/bin/mocha.js',
      '-r',
      'sucrase/register',
      '-r',
      './src/test/scoringDomSetup.cjs',
      '--extension',
      'ts',
      '--timeout',
      '20000',
      '--exit',
      '--reporter',
      'json',
      'src/test/timedOutBody.fixture.ts'
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, TIMED_OUT_BODY_CONTROL: control ? '1' : '' },
      killSignal: 'SIGKILL',
      timeout: FIXTURE_MS
    }
  )
  expect(error?.message, stderr).equals(undefined)
  expect(stdout, stderr).includes('"stats"')
  return {
    report: JSON.parse(stdout.slice(stdout.indexOf('{'))) as Report,
    stderr
  }
}

const titles = (tests: Reported[]): string[] =>
  tests.map(test => test.fullTitle)

describe('a test that runs out of time in a real mocha run', function () {
  // Each case is a mocha process that loads the setup, beside the rest of the
  // suite.
  this.timeout(FIXTURE_MS * 1.5)

  it('fails alone, with its timeout, and the tests after it pass', () => {
    const { report, stderr } = runFixture(false)
    expect(titles(report.failures)).deep.equals([
      'drawing runs out of time inside act',
      'late skip and throw runs out of time, then skips and throws'
    ])
    for (const { err } of report.failures) {
      expect(err.message).match(/^Timeout of 200ms exceeded\./)
    }
    expect(report.pending).deep.equals([])
    expect(titles(report.passes)).deep.equals([
      'drawing draws after it',
      'late skip and throw passes after it'
    ])
    expect(stderr).not.includes('overlapping act')
    // Thrown while the test was waited for: the timeout does not hide it.
    expect(stderr).includes(
      'failed after its timeout: late skip and throw runs out of time, then skips and throws\nError: late throw\n'
    )
  })

  it('fails the test that draws after it when mocha goes on at once', () => {
    const { report, stderr } = runFixture(true)
    expect(titles(report.failures)).includes('drawing draws after it')
    expect(stderr).includes('overlapping act')
  })
})
