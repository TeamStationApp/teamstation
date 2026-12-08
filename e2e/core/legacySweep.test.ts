import type { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { requireMailbox } from './fixtures'
import {
  type DaemonDeps,
  daemonPid,
  endedSweep,
  restartDaemon
} from './legacySweep'
import { withFakeMasonHomes } from './masonHomeFakes'
import { BlockedError, HarnessError } from './result'
import { inRun } from './runScope'
import { loadSettings, requireMasonBin, UNDER_RUNNER } from './settings'

const UNSET = `MASON_CLI_BIN is not set: ${UNDER_RUNNER}`

interface Call {
  args: string[]
  env?: NodeJS.ProcessEnv
}

/** A `mason` that answers `daemon status` from `statuses` in turn. */
function fakeMason(options: {
  statuses: Array<{ status: number; stdout: string }>
  start?: { status: number; stderr: string }
  alive?: (pid: number) => boolean
}): { deps: DaemonDeps; calls: Call[]; kills: Array<[number, unknown]> } {
  const calls: Call[] = []
  const kills: Array<[number, unknown]> = []
  const statuses = [...options.statuses]
  const fake = (
    _bin: string,
    args: readonly string[],
    spawnOptions?: { env?: NodeJS.ProcessEnv }
  ): { status: number; stdout: string; stderr: string } => {
    calls.push({ args: [...args], env: spawnOptions?.env })
    if (args[1] === 'status') {
      const next = statuses.shift() ?? { status: 3, stdout: '' }
      return { ...next, stderr: '' }
    }
    if (args[1] === 'start') {
      return { stdout: '', ...(options.start ?? { status: 0, stderr: '' }) }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  return {
    deps: {
      spawnSync: fake as unknown as typeof spawnSync,
      kill: (pid, signal) => {
        kills.push([pid, signal])
        if (signal === 0 && options.alive?.(pid) !== true) {
          throw new Error('ESRCH')
        }
        return true
      }
    },
    calls,
    kills
  }
}

describe('the legacy sweep on Mason', function () {
  // The run's Mason homes, as the runner hands them: never ~/.mason.
  const masonHomes = withFakeMasonHomes()
  let original: NodeJS.ProcessEnv
  beforeEach(function () {
    original = process.env
    process.env = { ...original }
  })
  afterEach(function () {
    process.env = original
  })

  it('takes the binary from MASON_CLI_BIN, and refuses to run without it', function () {
    process.env.MASON_CLI_BIN = '/runner/mason/bin/mason'
    expect(requireMasonBin()).equals('/runner/mason/bin/mason')
    for (const unset of [undefined, '']) {
      if (unset == null) delete process.env.MASON_CLI_BIN
      else process.env.MASON_CLI_BIN = unset
      process.env.PATH = '/usr/local/bin'
      expect(() => requireMasonBin()).throws(BlockedError, UNSET)
    }
  })

  it("reads a running daemon's pid from `mason daemon status`", function () {
    const { deps, calls } = fakeMason({
      statuses: [
        {
          status: 0,
          stdout: 'daemon "web" running (pid 4242, socket /tmp/web.sock)\n'
        },
        { status: 3, stdout: '' }
      ]
    })
    expect(daemonPid('mason', 'web', deps)).equals(4242)
    expect(daemonPid('mason', 'web', deps)).equals(undefined)
    expect(calls.map(call => call.args)).deep.equals([
      ['daemon', 'status', '--daemon', 'web'],
      ['daemon', 'status', '--daemon', 'web']
    ])
    // Looked for in the run's daemon home, never ~/.mason's.
    expect(calls[0].env?.MASON_DAEMON_HOME).equals(masonHomes.MASON_DAEMON_HOME)
  })

  it('stops a running daemon, kills it if it outlives the stop, and starts it with the daemon home', function () {
    process.env.MASON_DAEMON_HOME = '/runner/mason/daemon'
    const { deps, calls, kills } = fakeMason({
      statuses: [{ status: 0, stdout: 'running (pid 77, socket s)' }],
      alive: pid => pid === 77
    })
    restartDaemon('mason', 'ios', deps)
    expect(calls.map(call => call.args)).deep.equals([
      ['daemon', 'status', '--daemon', 'ios'],
      ['daemon', 'stop', '--daemon', 'ios'],
      ['daemon', 'start', '--daemon', 'ios', '--idle-timeout', '0']
    ])
    expect(kills).deep.equals([
      [77, 0],
      [77, 'SIGKILL']
    ])
    const env = calls[2].env ?? {}
    expect(env.MASON_DAEMON_HOME).equals('/runner/mason/daemon')
    // Status, stop and start each in the run's homes; a daemon keeps the real HOME.
    for (const call of calls) {
      expect(call.env?.MASON_DAEMON_HOME).equals('/runner/mason/daemon')
      expect(call.env?.MASON_CONFIG).equals(masonHomes.MASON_CONFIG)
      expect(call.env?.TS_E2E_MASON_HOME).equals(masonHomes.TS_E2E_MASON_HOME)
      expect(call.env?.HOME).equals(process.env.HOME)
    }
    expect(
      Object.keys(env).filter(key => key.includes('RUNNER_HOME'))
    ).deep.equals([])
  })

  it('leaves a daemon that the stop ended, and starts one that was not running', function () {
    const stopped = fakeMason({
      statuses: [{ status: 0, stdout: 'running (pid 78, socket s)' }]
    })
    restartDaemon('mason', 'android', stopped.deps)
    expect(stopped.kills).deep.equals([[78, 0]])
    const idle = fakeMason({ statuses: [{ status: 3, stdout: '' }] })
    restartDaemon('mason', 'android', idle.deps)
    expect(idle.calls.map(call => call.args[1])).deep.equals([
      'status',
      'start'
    ])
    expect(idle.kills).deep.equals([])
  })

  it('names the daemon when it will not start', function () {
    const { deps } = fakeMason({
      statuses: [],
      start: { status: 1, stderr: 'no socket' }
    })
    expect(() => {
      restartDaemon('mason', 'web-1', deps)
    }).throws('mason daemon start web-1 failed: no socket')
  })

  it("starts a daemon in the run's environment, with its MASON_DAEMON_HOME", function () {
    const { deps, calls } = fakeMason({ statuses: [] })
    inRun({ env: { MASON_DAEMON_HOME: '/runner/run-1/home' } }, () => {
      restartDaemon('mason', 'web-1', deps)
    })
    expect(calls[1].env?.MASON_DAEMON_HOME).equals('/runner/run-1/home')
    expect(process.env.MASON_DAEMON_HOME).not.equals('/runner/run-1/home')
  })

  it("refuses to look for, stop or start a daemon without the run's Mason homes, or with one in ~/.mason", function () {
    const { deps, calls } = fakeMason({ statuses: [] })
    expect(() => {
      inRun({ env: { MASON_DAEMON_HOME: null } }, () => {
        restartDaemon('mason', 'web-1', deps)
      })
    }).throws(BlockedError, 'MASON_DAEMON_HOME is not set')
    const home = mkdtempSync(join(tmpdir(), 'sweep-home-'))
    expect(() =>
      inRun(
        {
          env: { HOME: home, MASON_DAEMON_HOME: join(home, '.mason', 'daemon') }
        },
        () => daemonPid('mason', 'web-1', deps)
      )
    ).throws(BlockedError, `inside ${join(realpathSync(home), '.mason')}`)
    // And a sweep run by hand without them refuses before anything starts.
    process.env.MASON_CLI_BIN = '/runner/mason/bin/mason'
    delete process.env.MASON_CONFIG
    expect(() => requireMasonBin()).throws(
      BlockedError,
      'MASON_CONFIG is not set'
    )
    expect(calls).deep.equals([])
  })

  it('reads the mailbox from the handover, never a local.json, and is Blocked without one', function () {
    expect(requireMailbox({ mailbox: 'e2e@example.test' })).equals(
      'e2e@example.test'
    )
    process.env.E2E_LOCAL_SETTINGS = '/stray/local.json'
    delete process.env.TS_E2E_HANDOVER
    expect(() => requireMailbox(loadSettings())).throws(
      BlockedError,
      'no test mailbox: the handed settings have no mailbox'
    )
  })
})

describe('a sweep on an attached stack whose forward ends mid-sweep', function () {
  const why =
    'forward to tm-abcdefgh23 ended: mason ssh exited 1: machine gone; restarted 5 times, not again'

  it('goes on while the forward holds, whatever a file did', function () {
    const holds = (): undefined => undefined
    expect(endedSweep('failed\t1\ta.e2e.ts\tECONNREFUSED', holds)).equals(
      undefined
    )
    expect(endedSweep('error\t-\ta.e2e.ts\tECONNREFUSED', holds)).equals(
      undefined
    )
  })

  it('stops after a file that did not pass, naming why the forward ended', function () {
    const ended = (): string => why
    for (const line of [
      'failed\t1\ta.e2e.ts\tconnect ECONNREFUSED 127.0.0.1:40123',
      'error\t-\ta.e2e.ts\tconnect ECONNREFUSED 127.0.0.1:40123',
      'blocked\t2\ta.e2e.ts\tno phone'
    ]) {
      const stop = endedSweep(line, ended)
      expect(stop).instanceOf(HarnessError)
      expect(stop?.message).equals(why)
    }
  })

  it('lets a pass or a disabled file through: the next failure stops it', function () {
    let asked = 0
    const ended = (): string => {
      asked++
      return why
    }
    expect(endedSweep('passed\t0\ta.e2e.ts\t', ended)).equals(undefined)
    expect(endedSweep('disabled\t-\ta.e2e.ts\toff\t0s', ended)).equals(
      undefined
    )
    expect(asked).equals(0)
  })
})
