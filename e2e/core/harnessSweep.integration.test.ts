import { type ChildProcess, spawn } from 'node:child_process'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { awaitHarnessRun, harnessFailure } from './harnessSweep'

describe('a run whose grandchild holds its stderr open, as a streaming run’s screen capture can', function () {
  const grandchildren: number[] = []

  afterEach(function () {
    for (const pid of grandchildren.splice(0)) {
      try {
        process.kill(pid)
      } catch {}
    }
  })

  /** A run that starts a grandchild sharing its stderr for 30 s, prints, then exits 3 or hangs. */
  function runWithGrandchild(then: 'exit' | 'hang'): ChildProcess {
    const script = `
      const { spawn } = require('node:child_process')
      const held = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: ['ignore', 'ignore', 'inherit']
      })
      process.stderr.write('grandchild ' + held.pid + '\\nlast line\\n', () => {
        ${then === 'exit' ? 'process.exit(3)' : 'setInterval(() => {}, 1000)'}
      })
    `
    const child = spawn(process.execPath, ['-e', script], {
      stdio: ['ignore', 'ignore', 'pipe']
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const pid = /grandchild (\d+)/.exec(chunk.toString('utf8'))?.[1]
      if (pid != null) grandchildren.push(Number(pid))
    })
    return child
  }

  it('ends with the run’s exit, and keeps what it printed', async function () {
    this.timeout(10_000)
    const ended = await awaitHarnessRun(runWithGrandchild('exit'), 60_000)
    expect(ended).to.include({ code: 3, signal: null, timedOut: false })
    expect(ended.stderr).includes('last line')
  })

  it('ends a run past its limit as stopped, and keeps what it printed', async function () {
    this.timeout(20_000)
    // Well past Node's start, however loaded the machine.
    const ended = await awaitHarnessRun(runWithGrandchild('hang'), 5000)
    expect(ended).to.include({ code: null, signal: 'SIGKILL', timedOut: true })
    expect(ended.stderr).includes('last line')
  })

  it('counts a run that exited before its limit as exited, though its grace outlasts the limit', async function () {
    this.timeout(20_000)
    // The run exits well inside 3 s; the 5 s grace would carry past the limit.
    const ended = await awaitHarnessRun(runWithGrandchild('exit'), 3000, 5000)
    expect(ended).to.include({ code: 3, signal: null, timedOut: false })
  })

  it('ends a run that could not start at once, saying why', async function () {
    this.timeout(10_000)
    const ended = await awaitHarnessRun(
      spawn('/nonexistent/e2e-run', [], {
        stdio: ['ignore', 'ignore', 'pipe']
      }),
      60_000
    )
    expect(ended).to.include({ code: null, timedOut: false })
    expect(harnessFailure(ended, 60_000)).matches(/^did not start: .*ENOENT/)
  })
})
