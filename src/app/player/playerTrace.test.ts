import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { playerDebug } from './debugFlag'
import {
  setTracing,
  trace,
  TRACE_SIZE,
  traceLine,
  traceOf,
  tracing
} from './playerTrace'

/** An element as the trace reads it. */
function element(
  currentTime = 0,
  readyState = 0
): {
  currentTime: number
  readyState: number
} {
  return { currentTime, readyState }
}

describe('what a tile’s player did, for the ?debug=1 readout (U1)', function () {
  afterEach(function () {
    setTracing(undefined)
  })

  it('keeps nothing with the readout off', function () {
    setTracing(false)
    const video = element(12, 4)
    expect(traceOf(video)).equals(undefined)
    trace(video, 'seeking')
    setTracing(true)
    expect(traceLine('Primary', video)).equals(null)
    expect(traceOf(video)?.entries()).deep.equals([])
  })

  it('reads the tab’s flag once, and afresh when told to forget it', function () {
    setTracing(true)
    expect(tracing()).equals(true)
    setTracing(undefined)
    expect(tracing()).equals(playerDebug())
  })

  it('keeps the last entries in order, with where the element stood', function () {
    setTracing(true)
    const video = element()
    for (let index = 0; index < TRACE_SIZE + 4; index++) {
      video.currentTime = index
      video.readyState = index % 5
      trace(video, `step${index}`, { atMs: 1000 + index })
    }
    const entries = traceOf(video)?.entries() ?? []
    expect(entries.length).equals(TRACE_SIZE)
    expect(entries.map(entry => entry.what)).deep.equals(
      Array.from({ length: TRACE_SIZE }, (_, index) => `step${index + 4}`)
    )
    expect(entries[0]).deep.include({ atMs: 1004, sec: 4, ready: 4 })
  })

  it('counts progress events in a row as one entry, at the last of them', function () {
    setTracing(true)
    const video = element(50, 1)
    trace(video, 'seeking', { atMs: 0 })
    trace(video, 'progress', { atMs: 100 })
    video.readyState = 2
    trace(video, 'progress', { atMs: 400 })
    trace(video, 'progress', { atMs: 900 })
    trace(video, 'canplay', { atMs: 1000 })
    trace(video, 'progress', { atMs: 1100 })
    const entries = traceOf(video)?.entries() ?? []
    expect(entries.map(entry => [entry.what, entry.count])).deep.equals([
      ['seeking', 1],
      ['progress', 3],
      ['canplay', 1],
      ['progress', 1]
    ])
    expect(entries[1]).deep.include({ atMs: 900, ready: 2 })
    // Only progress collapses.
    trace(video, 'waiting', { atMs: 1200 })
    trace(video, 'waiting', { atMs: 1300 })
    expect(traceOf(video)?.entries().length).equals(6)
  })

  it('prints a line timed from the newest seek of the viewer or the grid', function () {
    setTracing(true)
    const video = element(165, 4)
    trace(video, 'pause():hold', { atMs: 9100 })
    video.currentTime = 40
    trace(video, 'seek:exact', { atMs: 10_000, seek: true })
    video.currentTime = 51.9
    video.readyState = 1
    trace(video, 'seek:held', { atMs: 10_200, seek: true })
    trace(video, 'seeking', { atMs: 10_206 })
    trace(video, 'progress', { atMs: 10_500 })
    trace(video, 'progress', { atMs: 10_800 })
    trace(video, 'seekTo:stall_recovery', { atMs: 13_210 })
    expect(traceLine('Primary', video)).equals(
      'trace Primary  -1100 pause():hold 165.0 r4  -200 seek:exact 40.0 r4  ' +
        '+0 seek:held 51.9 r1  +6 seeking 51.9 r1  +600 progress*2 51.9 r1  ' +
        '+3010 seekTo:stall_recovery 51.9 r1'
    )
  })

  it('times a line with no seek from its oldest entry, and prints none for a tile with none', function () {
    setTracing(true)
    const video = element(3, 4)
    trace(video, 'play', { atMs: 500 })
    trace(video, 'playing', { atMs: 650 })
    expect(traceLine('B', video)).equals(
      'trace B  +0 play 3.0 r4  +150 playing 3.0 r4'
    )
    expect(traceLine('C', element())).equals(null)
  })
})
