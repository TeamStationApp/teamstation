import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  cleanReadings,
  type CounterReading,
  firstShowing,
  judgeCounter,
  stoppedAtEnd,
  TAKE_END_SLACK_MS,
  takeEndAt,
  withoutMisreads
} from './counter'
import { playWindow } from './motion'

/** Readings `stepMs` apart from 0. */
function apart(frames: number[], stepMs: number): CounterReading[] {
  return frames.map((frame, index) => ({ atMs: index * stepMs, frame }))
}

/** Readings at the times and frames a run recorded, as [atMs, frame] pairs. */
function recorded(pairs: Array<[number, number | null]>): CounterReading[] {
  return pairs.map(([atMs, frame]) => ({ atMs, frame }))
}

describe('playback probe: counter misreads', function () {
  it('counts one reading behind a steady run as unreadable, as an iPhone read 0006683 as 0006633', function () {
    // run-20261210-212309-48433, 7-3-3-angles, 1st: crop 14 reads 6633
    // between 6645 and 6733, which advance at real speed across it.
    const reads = recorded([
      [60985, 6246],
      [61643, 6288],
      [62233, 6324],
      [62813, 6359],
      [63403, 6393],
      [63998, 6430],
      [64582, 6465],
      [65173, 6500],
      [65766, 6536],
      [66365, 6572],
      [66981, 6608],
      [67605, 6645],
      [68208, 6633],
      [68961, 6733],
      [69719, 6773],
      [70316, 6810],
      [70927, 6844]
    ])
    const verdict = judgeCounter(reads)
    assert.equal(verdict.backwards, 0)
    assert.equal(verdict.unreadable, 1)
    assert.equal(verdict.pass, true)
  })

  it('counts a reading behind its neighbours at either end of a window as unreadable, as 6930 for 6980 and 7401 for 7461', function () {
    // run-20261210-220223-67482, 9-3-scrub-3-to-40-, 1st.
    const reads = recorded([
      [86889, 6948],
      [87456, 6930],
      [88124, 7020],
      [88803, 7053],
      [89381, 7091],
      [89960, 7119],
      [90546, 7153],
      [91129, 7189],
      [91709, 7220],
      [92301, 7257],
      [92888, 7289],
      [93472, 7328],
      [94059, 7358],
      [94647, 7395],
      [95219, 7429],
      [95811, 7401],
      [96520, 7500]
    ])
    const kept = withoutMisreads(
      reads as Array<{ atMs: number; frame: number }>
    ).map(read => read.frame)
    assert.ok(!kept.includes(6930))
    assert.ok(!kept.includes(7401))
    const verdict = judgeCounter(reads)
    assert.equal(verdict.backwards, 0)
    assert.equal(verdict.pass, true)
  })

  it('counts a reading past the one after it, on a steady run, as unreadable', function () {
    // 1108 read as 1168: within the tolerance of the line, but past 1144.
    const reads = apart([1000, 1036, 1072, 1168, 1144, 1180, 1216], 600)
    assert.deepEqual(
      withoutMisreads(reads as Array<{ atMs: number; frame: number }>).map(
        read => read.frame
      ),
      [1000, 1036, 1072, 1144, 1180, 1216]
    )
  })

  it('still fails a jump back that the readings after it carry on from', function () {
    // 84 frames back, then real speed from there.
    const big = judgeCounter(
      apart([1000, 1036, 1072, 1108, 1060, 1096, 1132, 1168], 600)
    )
    assert.equal(big.backwards, 1)
    assert.equal(big.pass, false)
    assert.match(big.reasons.join(), /backwards 1 times/)
    // Only 44 frames back, inside the misread tolerance: still a jump.
    const small = judgeCounter(
      apart([1000, 1036, 1072, 1108, 1100, 1136, 1172, 1208], 600)
    )
    assert.equal(small.backwards, 1)
    assert.equal(small.pass, false)
  })

  it('does not drop an end reading by a line drawn from readings far closer together than it is to them', function () {
    // run-20261210-231638-77470, 8-4-scrub-1-to-25-, Primary: the Pixel 8's
    // screenshots 2.5 s apart, one unread; the line through the first two,
    // carried 5.4 s on, missed the last by 98 frames.
    const reads = recorded([
      [1796944881667, 83343],
      [1796944884175, 83447],
      [1796944886882, null],
      [1796944889618, 83771]
    ])
    const verdict = judgeCounter(reads)
    assert.equal(verdict.readable, 3)
    assert.ok(verdict.rate != null && verdict.rate > 0.85)
    // An end reading as close to its two as they are to each other is held
    // to their line.
    assert.deepEqual(
      withoutMisreads([
        { atMs: 0, frame: 1000 },
        { atMs: 500, frame: 1030 },
        { atMs: 1000, frame: 1060 },
        { atMs: 1500, frame: 9090 }
      ]).map(read => read.frame),
      [1000, 1030, 1060]
    )
  })

  it('turns misreads unread and keeps one reading for each picture', function () {
    const raw: CounterReading[] = [
      { atMs: 0, frame: null },
      { atMs: 1000, frame: 1000 },
      { atMs: 2000, frame: 1060 },
      { atMs: 3000, frame: 1520 },
      { atMs: 4000, frame: 1180 },
      { atMs: 5000, frame: 1240 }
    ]
    const clean = cleanReadings(raw)
    assert.equal(clean.length, raw.length)
    assert.deepEqual(
      clean.map(one => one.frame),
      [null, 1000, 1060, null, 1180, 1240]
    )
    // Judged as cleaned, the same as judged raw: nothing thrown out twice.
    assert.deepEqual(
      judgeCounter(clean, undefined, 60, { cleaned: true }),
      judgeCounter(raw)
    )
  })

  it('judges the rate over the play window, not a slow screenshot after it, as a live iPhone Watch showed', function () {
    // run-20261211-022717-98945, 2-3-Watch, in ms after the first shot:
    // 0.91–1.09× for 10 s, then one screenshot took 2.6 s.
    const readings = recorded([
      [1559, 4801],
      [2240, 2836],
      [2879, 2871],
      [3417, 2902],
      [3940, 2935],
      [4478, 2969],
      [5019, 2998],
      [5539, 3030],
      [6050, 3061],
      [6677, 3102],
      [7321, 3136],
      [7844, 3169],
      [8355, 3199],
      [8968, 3238],
      [9587, 3273],
      [10108, 3304],
      [10623, 3335],
      [11237, 3373],
      [11844, 3409],
      [12611, 3439],
      [15209, 3512]
    ])
    const start = 2240
    const tail = judgeCounter(readings.filter(one => one.atMs >= start))
    assert.deepEqual(tail.reasons, ['played at 0.87× real time'])
    const after = readings.filter(one => one.atMs >= start)
    const window = judgeCounter(after, undefined, 60, {
      rateUntilMs: start + 10_000
    })
    assert.equal(window.pass, true)
    assert.ok(window.rate != null && window.rate > 0.9)
    // The tail still counts for its readings and any frame standing still.
    assert.equal(window.readable, after.length)
    const stood = [...after, { atMs: 16_000, frame: 3512 }]
    assert.equal(
      judgeCounter(stood, undefined, 60, { rateUntilMs: start + 10_000 })
        .repeats.length,
      1
    )
    // A slow play in the window still fails.
    const slow = readings.map(one => ({
      atMs: one.atMs,
      frame: 2836 + Math.round((one.atMs - start) * 0.05)
    }))
    assert.equal(
      judgeCounter(slow, undefined, 60, { rateUntilMs: start + 10_000 }).pass,
      false
    )
  })

  it('plays a landing near the take end to there, and wants it stopped, as an Android scrub to 100 % showed', function () {
    // run-20261211-031420-19385, 8-1-scrub-1-to-100-: 337815 is the last
    // frame the app shows.
    const readings = recorded([
      [0, 6907],
      [1277, 337517],
      [2676, 337586],
      [4068, 337676],
      [5478, 337760],
      [6929, 337815],
      [8256, 337815],
      [9526, 337815],
      [10810, 337815],
      [12121, 337815]
    ])
    const last = 337817
    const endAt = takeEndAt(readings, 1277, last)
    assert.equal(endAt, 1277 + 5000 - TAKE_END_SLACK_MS)
    assert.equal(stoppedAtEnd(readings, endAt ?? 0, last), null)
    const played = judgeCounter(playWindow(readings, 1277, (endAt ?? 0) - 1277))
    assert.equal(played.pass, true)
    // The same readings judged for 10 s stand still at the end.
    assert.equal(judgeCounter(playWindow(readings, 1277, 10_000)).pass, false)
    // Looped back to the start, or stopped short, it did not stop there.
    const looped = [...readings, { atMs: 13_000, frame: 120 }]
    assert.equal(
      stoppedAtEnd(looped, endAt ?? 0, last),
      "did not stop at the take's end (frame 337817): showed frame 120 6973 ms after it"
    )
    // Nothing read after the start: nothing to say.
    assert.equal(takeEndAt(readings, 13_000, last), null)
  })

  it('finds the first picture showing the chosen angle', function () {
    const seen = [
      { atMs: 0, angle: 'Primary' },
      { atMs: 100, angle: null },
      { atMs: 200, angle: '3rd' },
      { atMs: 300, angle: '3rd' }
    ]
    assert.equal(firstShowing(seen, '3rd'), 200)
    assert.equal(firstShowing(seen, 'Home'), null)
  })
})
