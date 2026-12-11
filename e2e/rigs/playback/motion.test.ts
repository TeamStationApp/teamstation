import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  analyzeMotion,
  counterPlayed,
  counterStart,
  type FrameReading,
  judgedShots,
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
    // The luma cannot start at the first picture, which has none before it;
    // the counter, moving on at real speed from it, says it played there.
    assert.equal(lumaOnly.startMs, 400)
    assert.equal(withCounter.startMs, 0)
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

  it('says what the counter makes of a picture as a start', function () {
    const samples = series([12, 12, 12, 12, 12], 2500)
    const at = (frames: Array<number | null>): Map<number, number | null> =>
      new Map(samples.map((sample, i) => [sample.atMs, frames[i] ?? null]))
    // Not read in the picture or the next: the counter cannot say.
    assert.equal(counterStart(at([null, 100]), samples, 0, 60), undefined)
    assert.equal(counterStart(at([100, null]), samples, 0, 60), undefined)
    assert.equal(counterStart(at([100]), samples, 5, 60), undefined)
    // Stood still, went back, or leapt on: no start there.
    assert.equal(counterStart(at([100, 100]), samples, 0, 60), null)
    assert.equal(counterStart(at([100, 50]), samples, 0, 60), null)
    assert.equal(counterStart(at([0, 4642]), samples, 0, 60), null)
    // Playing from the picture on: it started there.
    assert.equal(counterStart(at([100, 250]), samples, 0, 60), 0)
    // Held, then 108 frames in the 2.5 s to the next: it began 1.8 s before it.
    assert.equal(counterStart(at([83343, 83451]), samples, 0, 60), 700)
  })

  it('starts a tile where its counter says, not where its picture first changed, as a Pixel 8 grid showed', function () {
    // run-20261210-230940-67231, 7-3-3-angles: screenshots 2.4 s apart. The
    // first after the release found 1st already playing and 3rd on the
    // take's first frame; by the next 3rd had arrived, playing.
    const samples = series([12, 12, 12, 12, 12], 2400)
    const tile = (frames: number[]): FrameReading[] =>
      samples.map((sample, i) => ({ atMs: sample.atMs, frame: frames[i] }))
    const first = analyzeMotion(
      samples,
      0,
      undefined,
      tile([4500, 4644, 4787, 4931, 5094, 5223])
    )
    assert.equal(first.startMs, 0)
    const third = analyzeMotion(
      samples,
      0,
      undefined,
      tile([0, 4642, 4784, 4928, 5091, 5220])
    )
    // 142 frames, 2.37 s of play, before the third picture at 4.8 s.
    assert.equal(third.startMs, 2433)
    // The luma alone could start neither before the second picture.
    assert.equal(analyzeMotion(samples, 0).startMs, 2400)
  })

  it('starts a held landing where the counter left it, between two pictures', function () {
    // run-20261210-231638-77470, 8-4-scrub-1-to-25-: every tile on the
    // landing's frame, then 108 frames in the next 2.5 s.
    const samples: MotionSample[] = [
      { atMs: 0, diff: null },
      { atMs: 3500, diff: 30 },
      { atMs: 6000, diff: 12 },
      { atMs: 8700, diff: 12 },
      { atMs: 11400, diff: 12 }
    ]
    const verdict = analyzeMotion(samples, 0, undefined, [
      { atMs: 3500, frame: 83343 },
      { atMs: 6000, frame: 83451 },
      { atMs: 8700, frame: 83609 },
      { atMs: 11400, frame: 83774 }
    ])
    assert.equal(verdict.startMs, 4200)
    assert.deepEqual(verdict.freezes, [])
  })

  it('falls back to the luma where the counter was not read, and finds no start without enough change after a counted one', function () {
    const samples = series([12, 12, 12, 12])
    const unread = analyzeMotion(samples, 0, undefined, [
      { atMs: 0, frame: null },
      { atMs: 400, frame: 1024 }
    ])
    assert.equal(unread.startMs, 400)
    // Counted to start at the first picture, then nothing moves.
    const still = series([0.1, 0.1, 0.1, 0.1])
    const stalled = analyzeMotion(still, 0, undefined, [
      { atMs: 0, frame: 1000 },
      { atMs: 400, frame: 1024 }
    ])
    assert.equal(stalled.startMs, null)
  })

  it('judges every picture from the release to the step end', function () {
    const shots = [0, 400, 800, 15_000].map(atMs => ({ atMs, file: `${atMs}` }))
    assert.deepEqual(
      judgedShots(shots, 400).map(shot => shot.atMs),
      [400, 800, 15_000]
    )
  })
})
