import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  appendTail,
  harnessDisabled,
  harnessFailure,
  harnessRuns,
  type ManifestScenario,
  sweepStatus
} from './harnessSweep'

const scenario = (
  id: string,
  surfaces: string[],
  stack = 'isolated'
): ManifestScenario => ({
  id,
  file: `e2e/tests/${id.split('#')[0]}.e2e.ts`,
  stack,
  minutes: 3,
  surfaces: Object.fromEntries(surfaces.map(surface => [surface, {}]))
})

describe('the sweep of harness scenarios', function () {
  it('runs each scenario of the file on Chromium, and lists every other surface as waiting for its device', function () {
    const runs = harnessRuns('e2e/tests/assistant/chat/split-view.e2e.ts', [
      scenario('assistant/chat/split-view#opens-beside', [
        'web-chromium',
        'ios-app'
      ]),
      scenario('assistant/chat/composer#types', ['web-chromium'])
    ])
    expect(runs.map(run => [run.id, run.surface, run.skip])).deep.equals([
      ['assistant/chat/split-view#opens-beside', 'web-chromium', undefined],
      [
        'assistant/chat/split-view#opens-beside',
        'ios-app',
        'ios-app needs its device, which this sweep has none of'
      ]
    ])
  })

  it('lists a scenario that runs against a deployed seat as waiting for one', function () {
    const [run] = harnessRuns('e2e/tests/account/sign-in/password.e2e.ts', [
      scenario(
        'account/sign-in/password#own-team-only',
        ['web-chromium'],
        'seat'
      )
    ])
    expect(run.skip).equals(
      'runs against a deployed seat, which this sweep has none of'
    )
  })

  it("lists a scenario that plays the app's HEVC video as waiting for a machine that decodes it", function () {
    const [run] = harnessRuns('e2e/tests/assistant/chat/split-view.e2e.ts', [
      scenario('assistant/chat/split-view#video-keeps-playing', [
        'web-chromium'
      ])
    ])
    expect(run.skip).equals(
      "plays the app's HEVC video, which this sweep's Chrome cannot decode"
    )
  })

  it('leaves the streaming scenarios to their own sweep, unless E2E_STREAMING=1', function () {
    const file = 'e2e/tests/streaming/targeted/drift.e2e.ts'
    expect(harnessDisabled(file, {})).includes('streaming')
    expect(harnessDisabled(file, { E2E_STREAMING: '1' })).equals(null)
  })

  it('lists every other spec as run by teamstation-devops, as `e2e run` refuses it', function () {
    for (const file of [
      'e2e/tests/platform/browser/observation.integration.ts',
      'e2e/tests/assistant/chat/split-view.e2e.ts'
    ])
      for (const env of [{}, { E2E_STREAMING: '1' }])
        expect(harnessDisabled(file, env), file).equals(
          `runs through teamstation-devops: npm run e2e -- run ${file}`
        )
  })

  it('leaves a file under e2e/tests that is no spec to the sweep, which names it', function () {
    expect(harnessDisabled('e2e/tests/assistant/chat/helpers.ts', {})).equals(
      null
    )
  })

  it('runs a legacy script, which is no spec', function () {
    expect(harnessDisabled('src/app/accountSettings.e2e.ts', {})).equals(null)
  })

  it('says why a run left no result: how it ended, and the last line it printed', function () {
    const refused =
      'run platform/browser/observation#network: runs through teamstation-devops: npm run e2e -- run e2e/tests/platform/browser/observation.integration.ts'
    const end = { code: null, signal: null, timedOut: false, stderr: '' }
    expect(
      harnessFailure(
        { ...end, code: 3, stderr: `starting\n${refused}\n` },
        600_000
      )
    ).equals(`exit 3, no result.json: ${refused}`)
    expect(harnessFailure({ ...end, code: 1 }, 600_000)).equals(
      'exit 1, no result.json'
    )
    expect(
      harnessFailure(
        {
          ...end,
          signal: 'SIGKILL',
          timedOut: true,
          stderr: 'still waiting\n'
        },
        600_000
      )
    ).equals('stopped after 10 min: still waiting')
    expect(
      harnessFailure({ ...end, signal: 'SIGKILL', timedOut: true }, 600_000)
    ).equals('stopped after 10 min')
    // Killed by something other than the sweep's limit: not a timeout.
    expect(harnessFailure({ ...end, signal: 'SIGSEGV' }, 600_000)).equals(
      'ended by SIGSEGV, no result.json'
    )
    expect(
      harnessFailure({ ...end, stderr: '\nspawn node ENOENT' }, 600_000)
    ).equals('did not start: spawn node ENOENT')
  })

  it('reads past the stack and the Node.js version line an uncaught exception ends with', function () {
    const crash =
      "/x/cli.ts:3\n  throw new Error('boom')\n  ^\n\nError: boom\n    at run (/x/cli.ts:3:9)\n    at node:internal/main:1:1\n\nNode.js v24.22.3\n"
    expect(
      harnessFailure(
        { code: 1, signal: null, timedOut: false, stderr: crash },
        600_000
      )
    ).equals('exit 1, no result.json: Error: boom')
  })

  it('reads a system error past its frames, its properties and their closing brace', function () {
    const crash = [
      'node:fs:573',
      '  return binding.open(',
      '                 ^',
      '',
      "Error: ENOENT: no such file or directory, open '/nonexistent'",
      '    at Object.openSync (node:fs:573:18)',
      '    at Object.readFileSync (node:fs:452:35)',
      '    at [eval]:1:15 {',
      '  errno: -2,',
      "  code: 'ENOENT',",
      "  syscall: 'open',",
      "  path: '/nonexistent'",
      '}',
      '',
      'Node.js v24.22.3',
      ''
    ].join('\n')
    expect(
      harnessFailure(
        { code: 1, signal: null, timedOut: false, stderr: crash },
        600_000
      )
    ).equals(
      "exit 1, no result.json: Error: ENOENT: no such file or directory, open '/nonexistent'"
    )
  })

  it('keeps a message that starts with "at" and ends in parentheses', function () {
    expect(
      harnessFailure(
        {
          code: 1,
          signal: null,
          timedOut: false,
          stderr: 'at least one device is required (web-chromium)\n'
        },
        600_000
      )
    ).equals(
      'exit 1, no result.json: at least one device is required (web-chromium)'
    )
  })

  it('counts a run with an exit code of its own as exited, though its limit fired as it ended', function () {
    expect(
      harnessFailure(
        { code: 1, signal: null, timedOut: true, stderr: '' },
        600_000
      )
    ).equals('exit 1, no result.json')
  })

  it('names a limit under a minute in seconds', function () {
    expect(
      harnessFailure(
        { code: null, signal: 'SIGKILL', timedOut: true, stderr: '' },
        5000
      )
    ).equals('stopped after 5 s')
  })

  it('keeps the tail of stderr, dropping a line the cut began inside', function () {
    expect(appendTail('first\n', 'second\n')).equals('first\nsecond\n')
    const kept = appendTail('', `${'x'.repeat(5000)}\nError: boom\n`)
    expect(kept).equals('Error: boom\n')
  })

  it('keeps a message that only starts with "at"', function () {
    expect(
      harnessFailure(
        {
          code: 1,
          signal: null,
          timedOut: false,
          stderr: 'at least one device is required for web-chromium\n'
        },
        600_000
      )
    ).equals(
      'exit 1, no result.json: at least one device is required for web-chromium'
    )
  })

  it('counts a run as passed only when it passed', function () {
    expect(sweepStatus('passed')).equals('passed')
    expect(sweepStatus('passed-degraded')).equals('passed')
    expect(sweepStatus('blocked')).equals('blocked')
    for (const status of [
      'failed',
      'quarantined',
      'needs-review',
      'unbaselined',
      undefined
    ])
      expect(sweepStatus(status), String(status)).equals('failed')
  })
})
