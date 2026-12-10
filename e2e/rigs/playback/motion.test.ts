import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  analyzeMotion,
  counterPlayed,
  type FrameReading,
  type MotionSample,
  PLAYING_ADVANCE
} from './motion'

/** Diffs every 400 ms: a number is the luma difference, the first null. */
function series(diffs: number[], stepMs = 400): MotionSample[] {
  return [
    { atMs: 0, diff: null },
    ...diffs.map((diff, index) => ({ atMs: (index + 1) * stepMs, diff }))
  ]
}

/** The counter read from each picture, playing at `rate` of 60 fps. */
function counted(samples: MotionSample[], rate = 1): FrameReading[] {
  return samples.map(sample => ({
    atMs: sample.atMs,
    frame: 1000 + Math.round((sample.atMs / 1000) * 60 * rate)
  }))
}

describe('playback probe: motion against the counter', function () {
  it('says the counter played only at about real speed, read at both ends', function () {
    const frames = new Map<number, number | null>([
      [0, 1000],
      [400, 1024],
      [800, 1024],
      [1200, null],
      [1600, 1072],
      [2000, 1248]
    ])
    assert.equal(counterPlayed(frames, 0, 400, 60), true)
    assert.equal(counterPlayed(frames, 400, 800, 60), false)
    assert.equal(counterPlayed(frames, 800, 1200, 60), false)
    assert.equal(counterPlayed(frames, 0, 2400, 60), false)
    assert.equal(counterPlayed(frames, 400, 0, 60), false)
    // 176 frames over 400 ms is 7× real time: a jump, not playback.
    assert.equal(counterPlayed(frames, 1600, 2000, 60), false)
    assert.equal(counterPlayed(frames, 800, 1600, 60), true)
    assert.ok(PLAYING_ADVANCE.min <= 1 && PLAYING_ADVANCE.max >= 1)
  })

  it('reports no freeze over pictures the luma calls the same while the counter played', function () {
    // Three 400 ms pairs at or below 0.6 in a row: 1200 ms still to the luma.
    const samples = series([12, 12, 12, 0.5, 0.4, 0.3, 12, 12])
    const lumaOnly = analyzeMotion(samples, 0)
    assert.deepEqual(lumaOnly.freezes, [{ fromMs: 1200, toMs: 2400 }])
    const withCounter = analyzeMotion(samples, 0, undefined, counted(samples))
    assert.deepEqual(withCounter.freezes, [])
    assert.equal(withCounter.startMs, lumaOnly.startMs)
  })

  it('keeps the freeze where the counter stood still or could not be read', function () {
    const samples = series([12, 12, 12, 0.5, 0.4, 0.3, 12, 12])
    const stood = counted(samples).map(reading =>
      reading.atMs >= 1200 && reading.atMs <= 2400
        ? { ...reading, frame: 1072 }
        : reading
    )
    assert.deepEqual(analyzeMotion(samples, 0, undefined, stood).freezes, [
      { fromMs: 1200, toMs: 2400 }
    ])
    const unread = counted(samples).map(reading =>
      reading.atMs >= 1600 && reading.atMs <= 2000
        ? { ...reading, frame: null }
        : reading
    )
    assert.deepEqual(analyzeMotion(samples, 0, undefined, unread).freezes, [
      { fromMs: 1200, toMs: 2400 }
    ])
  })

  it('keeps a freeze running to the end unless the counter played through it', function () {
    const samples = series([12, 12, 12, 0.2, 0.2, 0.2])
    assert.deepEqual(analyzeMotion(samples, 0).freezes, [
      { fromMs: 1200, toMs: 2400 }
    ])
    assert.deepEqual(
      analyzeMotion(samples, 0, undefined, counted(samples)).freezes,
      []
    )
    // A counter at a quarter of real speed is no excuse.
    assert.deepEqual(
      analyzeMotion(samples, 0, undefined, counted(samples, 0.25)).freezes,
      [{ fromMs: 1200, toMs: 2400 }]
    )
  })
})
