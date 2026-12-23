import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TOOL_TEXT_CAP } from './cappedText'
import { localExec, makeLocalExec, THIS_MACHINE } from './localExec'

describe('a command run on this machine', function () {
  it('holds its output to the tool text cap and answers its stdout', async function () {
    const calls: Array<{ command: string; args: string[]; maxBuffer: number }> =
      []
    const exec = makeLocalExec(async (command, args, options) => {
      calls.push({ command, args, maxBuffer: options.maxBuffer })
      return { stdout: 'PID %CPU\n1 0.5\n' }
    })
    expect(await exec('ps', ['-o', 'pid,%cpu'])).equals('PID %CPU\n1 0.5\n')
    expect(calls).deep.equals([
      { command: 'ps', args: ['-o', 'pid,%cpu'], maxBuffer: TOOL_TEXT_CAP }
    ])
    expect(localExec).a('function')
    expect(THIS_MACHINE.cores).greaterThan(0)
  })
})
