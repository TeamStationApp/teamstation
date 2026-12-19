import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  cleanReadings,
  type CounterReading,
  endsWithinReadings,
  firstShowing,
  judgeCounter,
  landedAtEnd,
  MAX_INTERVAL_RATIO,
  stoppedAtEnd,
  TAKE_END_SLACK_MS,
  takeEndAt,
  takeEndRules,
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
  it('keeps a real step back between a short interval and a long one, where the order test cannot tell', function () {
    // 964 0.4 s after 1000, then 1144 3 s later: the neighbours agree at
    // 0.7 of real speed, and 964 is within 90 frames of their line.
    const reads = recorded([
      [0, 1000],
      [400, 964],
      [3400, 1144]
    ])
    assert.equal(
      withoutMisreads(reads as Array<{ atMs: number; frame: number }>).length,
      3
    )
    // Alike intervals either side: the same step back is a misread.
    const even = recorded([
      [0, 1000],
      [400, 964],
      [800, 1048]
    ])
    assert.equal(
      withoutMisreads(even as Array<{ atMs: number; frame: number }>).length,
      2
    )
    assert.equal(MAX_INTERVAL_RATIO, 2)
  })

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

  it('takes a scrub that lands on the take end itself as shown there, as an Android scrub to 100 % showed', function () {
    // run-20261219-002447-75139, 10-1-scrub-3-to-100-: the scrub landed on
    // 337817, the take's last frame, and the app said every angle had ended.
    const readings = recorded([
      [0, 5653],
      [1675, 5653],
      [2794, 337817],
      [4027, 337817],
      [5297, null],
      [6547, 337817],
      [7656, 337816]
    ])
    const last = 337817
    assert.equal(landedAtEnd(readings, 0, last), 2794)
    assert.equal(stoppedAtEnd(readings, 2794, last), null)
    // A landing short of the end plays on: not a landing on the end.
    const short = recorded([
      [0, 5653],
      [1277, 337517],
      [2676, 337586]
    ])
    assert.equal(landedAtEnd(short, 0, last), null)
    // Shown the end, then elsewhere (looped): not a landing on the end.
    assert.equal(
      landedAtEnd([...readings, { atMs: 9000, frame: 120 }], 0, last),
      null
    )
    // Nothing read from the start on: nothing to say.
    assert.equal(landedAtEnd(readings, 8000, last), null)
    // One end frame, then black: no landing, whatever was shown once.
    const black = recorded([
      [0, 5653],
      [2794, 337817],
      [4027, null],
      [5297, null],
      [6547, null]
    ])
    assert.equal(landedAtEnd(black, 0, last), null)
    // One end frame and nothing after it: nothing shows it stayed.
    assert.equal(landedAtEnd(black.slice(0, 2), 0, last), null)
  })

  it('fails a crawl through most of the window whose steady run only finishes after it', function () {
    // 0.3× until 7.8 s, then real speed: the run that starts at 7.8 s needs
    // pictures after the 10 s window to finish, so the window is timed whole.
    let frame = 1000
    const readings: CounterReading[] = []
    for (let atMs = 0; atMs <= 13_000; atMs += 1300) {
      readings.push({ atMs, frame })
      frame += Math.round(1.3 * 60 * (atMs < 7800 ? 0.3 : 1))
    }
    const verdict = judgeCounter(readings, undefined, 60, {
      cleaned: true,
      rateUntilMs: 10_000
    })
    assert.equal(verdict.pass, false)
    assert.deepEqual(verdict.reasons, ['played at 0.40× real time'])
  })

  it('asks no more readings of a play that reaches the take end than pictures were taken before it', function () {
    // A start at 1000 that reaches the end 2 s later, with two pictures
    // before it and the last frame standing after.
    const last = 5000
    const readings = recorded([
      [1000, last - 120],
      [2300, last - 42],
      [3600, last],
      [4900, last],
      [6200, last]
    ])
    const endAt = takeEndAt(readings, 1000, last) ?? 0
    assert.equal(endAt, 1000 + 2000 - TAKE_END_SLACK_MS)
    const played = playWindow(readings, 1000, endAt - 1000)
    assert.equal(played.length, 2)
    const rules = takeEndRules(readings, 1000, endAt)
    assert.equal(rules.minReadable, 2)
    const cleaned = { cleaned: true }
    assert.equal(judgeCounter(played, rules, 60, cleaned).pass, true)
    // Asked the full window's four, the same play would fail on the count.
    assert.deepEqual(judgeCounter(played, undefined, 60, cleaned).reasons, [
      'only 2 readable counter samples'
    ])
    // A long play keeps the full count.
    assert.equal(
      takeEndRules(apart([1, 2, 3, 4, 5, 6], 1000), 0, 6000).minReadable,
      4
    )
  })

  it('fails a crawl through the whole play window that reaches real speed only after it', function () {
    // 0.3× real time for the 10 s window, then real speed in the step's
    // last seconds: steady play begins after the window, and the window's
    // own rate is the crawl's.
    let frame = 1000
    const readings: CounterReading[] = []
    for (let atMs = 0; atMs <= 15_600; atMs += 1300) {
      readings.push({ atMs, frame })
      frame += Math.round(1.3 * 60 * (atMs < 10_000 ? 0.3 : 1))
    }
    const verdict = judgeCounter(readings, undefined, 60, {
      cleaned: true,
      rateUntilMs: 10_000
    })
    assert.equal(verdict.pass, false)
    // 23 frames each 1.3 s (rounded from 23.4): 0.29× over the window.
    assert.deepEqual(verdict.reasons, ['played at 0.29× real time'])
  })

  it('judges an end past the play window but inside the step as the take end', function () {
    // A 0.8 s start that reaches the take's end 11 s later, past the 10 s
    // play window, then stands on the last frame until the step's last
    // picture: the app stopped as it should, and that is no freeze.
    const from = 800
    const first = 1000
    const playing: CounterReading[] = [
      0, 1300, 2600, 3900, 5200, 6500, 7800, 9100, 10_400
    ].map(after => ({
      atMs: from + after,
      frame: first + Math.round((after / 1000) * 60)
    }))
    const last = first + Math.round(11.25 * 60)
    const still: CounterReading[] = [12_100, 13_400, 14_700].map(atMs => ({
      atMs,
      frame: last
    }))
    const readings = [...playing, ...still]
    const endAt = takeEndAt(readings, from, last)
    assert.equal(endAt, from + 11_000)
    assert.ok((endAt ?? 0) > from + 10_000, 'past the play window')
    assert.equal(endsWithinReadings(readings, endAt), true)
    assert.equal(stoppedAtEnd(readings, endAt ?? 0, last), null)
    assert.equal(
      judgeCounter(
        playWindow(readings, from, (endAt ?? 0) - from),
        undefined,
        60,
        {
          cleaned: true,
          rateUntilMs: from + 10_000
        }
      ).pass,
      true
    )
    // Judged as playback to the step's end, the still tail fails a right app.
    assert.equal(
      judgeCounter(readings, undefined, 60, {
        cleaned: true,
        rateUntilMs: from + 10_000
      }).pass,
      false
    )
    // An end after the last picture is not judged as one; nor is none.
    assert.equal(endsWithinReadings(playing, endAt), false)
    assert.equal(endsWithinReadings(readings, null), false)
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
