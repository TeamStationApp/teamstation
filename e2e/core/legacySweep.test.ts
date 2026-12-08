import { expect } from 'chai'
import { describe, it } from 'mocha'

import { endedSweep } from './legacySweep'
import { HarnessError } from './result'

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
