import { expect } from 'chai'
import { describe, it } from 'mocha'

import { runCli } from './cli'

describe('the fixtures CLI', function () {
  it('answers a bad world on its error stream, and leaves console.log as it found it', async function () {
    const log = console.log
    const printed: string[] = []
    const failed: string[] = []
    const code = await runCli(['no-such-world', '--json'], {
      log: (...line: unknown[]) => printed.push(line.join(' ')),
      error: (...line: unknown[]) => failed.push(line.join(' '))
    })
    expect(code).equals(1)
    expect(printed).deep.equals([])
    expect(failed.length).equals(1)
    expect(console.log).equals(log)
  })
})
