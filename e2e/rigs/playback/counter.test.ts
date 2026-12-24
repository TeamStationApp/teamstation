import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  captureWindowMs,
  cleanReadings,
  countedRules,
  COUNTER_RULES,
  type CounterReading,
  endsWithinReadings,
  firstShowing,
  judgeCounter,
  landedAtEnd,
  MAX_CAPTURE_WINDOW_MS,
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

  it("asks a filmed scrub's screenshots for two readings at least, so one cannot pass", function () {
    assert.equal(countedRules(6).minReadable, COUNTER_RULES.minReadable)
    assert.equal(countedRules(3).minReadable, 3)
    assert.equal(countedRules(1).minReadable, 2)
    assert.equal(countedRules(0).minReadable, 2)
    // One reading, from a slow screenshot call: no repeat, no rate, and
    // not a pass.
    const one = judgeCounter([{ atMs: 0, frame: 120 }], countedRules(1), 60, {
      cleaned: true
    })
    assert.equal(one.pass, false)
    assert.deepEqual(one.reasons, ['only 1 readable counter samples'])
    // Two that move on at real speed pass.
    const two = judgeCounter(
      [
        { atMs: 0, frame: 120 },
        { atMs: 1000, frame: 180 }
      ],
      countedRules(2),
      60,
      { cleaned: true }
    )
    assert.equal(two.pass, true)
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

  describe('capture windows', function () {
    /**
     * A screenshot asked for at `askedMs` that came back at `returnedMs`,
     * whose glass was read at `glassMs`, of a picture playing at `speed`×
     * real time at 60 fps from frame 1000 at 0 ms.
     */
    function shot(
      askedMs: number,
      returnedMs: number,
      glassMs: number,
      speed = 1
    ): CounterReading {
      return {
        atMs: Math.round((askedMs + returnedMs) / 2),
        askedMs,
        returnedMs,
        frame: 1000 + Math.round((glassMs / 1000) * 60 * speed)
      }
    }

    it('passes steady play across a 3 s screenshot gap, as a Safari scrub to 40 % showed', function () {
      // run-20261222-080716-5482, web-safari-ios, scrub 3 to 40 %: "played
      // at 0.89×" over a 3 s screenshot while the player said 0.97×.
      const readings = [
        shot(0, 300, 150),
        shot(500, 800, 650),
        shot(1000, 1300, 1150),
        shot(1500, 1800, 1650),
        // Asked at 2000, back at 5000: the glass was read as it was asked.
        shot(2000, 5000, 2050)
      ]
      const legacy = judgeCounter(
        readings.map(({ atMs, frame }) => ({ atMs, frame }))
      )
      assert.equal(legacy.pass, false)
      assert.match(legacy.reasons.join(), /played at 0\.\d\d× real time/)
      const verdict = judgeCounter(readings)
      assert.deepEqual(verdict.reasons, [])
      assert.equal(verdict.pass, true)
      assert.equal(verdict.rateTiming, 'window')
      assert.ok(verdict.rate != null && Math.abs(verdict.rate - 1) < 0.01)
      assert.equal(verdict.readable, readings.length)
    })

    it('times the rate by the fastest the windows allow', function () {
      // The first picture read late in its window and the last early: the
      // middles stretch the time by most of a window at each end.
      const readings = [
        shot(0, 900, 850),
        shot(1000, 1900, 1450),
        shot(2000, 2900, 2450),
        shot(3000, 3900, 3450),
        shot(4000, 4900, 4050)
      ]
      const verdict = judgeCounter(readings)
      assert.ok(verdict.rate != null && verdict.rate < 0.9)
      assert.ok(verdict.fastestRate != null && verdict.fastestRate > 1)
      assert.equal(verdict.pass, true)
      assert.equal(verdict.rateTiming, 'window')
    })

    it('still fails real half-speed play seen through narrow windows', function () {
      const readings = Array.from({ length: 10 }, (_, index) =>
        shot(index * 500, index * 500 + 200, index * 500 + 100, 0.5)
      )
      const verdict = judgeCounter(readings)
      assert.equal(verdict.pass, false)
      assert.ok(verdict.fastestRate != null && verdict.fastestRate < 0.6)
      assert.deepEqual(verdict.reasons, [
        `played at 0.50× real time (at most ${verdict.fastestRate.toFixed(2)}× over the screenshots' capture windows)`
      ])
    })

    it('takes no wide-window reading as an end point or as standing still', function () {
      assert.equal(
        captureWindowMs(shot(0, MAX_CAPTURE_WINDOW_MS + 1, 0)),
        MAX_CAPTURE_WINDOW_MS + 1
      )
      // A stale capture: the last picture shows the frame of the one before.
      const before = shot(1500, 1800, 1650)
      const readings = [
        shot(0, 300, 150),
        shot(500, 800, 650),
        shot(1000, 1300, 1150),
        before,
        { atMs: 3500, askedMs: 2000, returnedMs: 5000, frame: before.frame }
      ]
      const verdict = judgeCounter(readings)
      assert.deepEqual(verdict.repeats, [])
      assert.equal(verdict.pass, true)
      assert.ok(verdict.rate != null && Math.abs(verdict.rate - 1) < 0.01)
      // Two narrow readings of the same frame still stood still.
      const stood = [
        ...readings.slice(0, 4),
        { ...before, atMs: 2150, askedMs: 2000, returnedMs: 2300 }
      ]
      assert.deepEqual(judgeCounter(stood).repeats, [
        { fromMs: before.atMs, toMs: 2150, frame: before.frame }
      ])
    })

    it('uses every reading as end points when fewer than two are narrow', function () {
      const readings = [
        shot(0, 2000, 1000),
        shot(2000, 4000, 3000),
        shot(4000, 6000, 5000),
        shot(6000, 8000, 7000)
      ]
      const verdict = judgeCounter(readings)
      assert.ok(verdict.rate != null && Math.abs(verdict.rate - 1) < 0.01)
      assert.ok(verdict.fastestRate != null && verdict.fastestRate > 1)
      assert.equal(verdict.pass, true)
    })

    it('times narrow readings clustered at the start through every reading', function () {
      // Two narrow shots of 1× play, then 1.5 s captures of 0.5× play to
      // the window's end: the narrow pair spans half a second of ten.
      const glassAt = (ms: number): number =>
        ms <= 500 ? ms : 500 + (ms - 500) * 0.5
      const at = (
        asked: number,
        returned: number,
        glass: number
      ): CounterReading => ({
        ...shot(asked, returned, 0),
        frame: 1000 + Math.round((glassAt(glass) / 1000) * 60)
      })
      const readings = [
        at(-50, 50, 0),
        at(450, 550, 500),
        ...Array.from({ length: 6 }, (_, index) => {
          const asked = 2000 + index * 1600
          return at(asked, asked + 1500, asked + 750)
        })
      ]
      const verdict = judgeCounter(readings)
      assert.ok(verdict.fastestRate != null && verdict.fastestRate < 0.9)
      assert.equal(verdict.pass, false)
      assert.match(verdict.reasons.join(), /played at 0\.\d\d× real time/)
    })

    it('times sustained slow play the late wide readings see', function () {
      // Narrow shots of 1× play for two seconds, then wide ones of 0.7×.
      const glassAt = (ms: number): number =>
        ms <= 2000 ? ms : 2000 + (ms - 2000) * 0.7
      const at = (
        asked: number,
        returned: number,
        glass: number
      ): CounterReading => ({
        ...shot(asked, returned, 0),
        frame: 1000 + Math.round((glassAt(glass) / 1000) * 60)
      })
      const readings = [
        ...Array.from({ length: 5 }, (_, index) =>
          at(index * 500, index * 500 + 200, index * 500 + 100)
        ),
        ...Array.from({ length: 6 }, (_, index) => {
          const asked = 3000 + index * 2000
          return at(asked, asked + 1800, asked + 900)
        })
      ]
      const verdict = judgeCounter(readings)
      assert.equal(verdict.pass, false)
      assert.ok(verdict.fastestRate != null && verdict.fastestRate < 0.9)
    })

    it('finds a picture standing still between wide windows that do not overlap', function () {
      // Every capture takes 2 s, as on a cloud iPhone; the frame shown in
      // the one back at 3 s is still showing in the one asked at 7 s.
      const readings = [
        { atMs: 0, askedMs: -1000, returnedMs: 1000, frame: 1000 },
        { atMs: 2000, askedMs: 1000, returnedMs: 3000, frame: 1120 },
        { atMs: 8000, askedMs: 7000, returnedMs: 9000, frame: 1120 },
        { atMs: 11000, askedMs: 10000, returnedMs: 12000, frame: 1300 },
        { atMs: 14000, askedMs: 13000, returnedMs: 15000, frame: 1480 }
      ]
      const verdict = judgeCounter(readings)
      assert.deepEqual(verdict.repeats, [
        { fromMs: 3000, toMs: 7000, frame: 1120 }
      ])
      assert.equal(verdict.pass, false)
      // Windows that overlap, or are less than the bound apart, prove nothing.
      const near = readings.map((reading, index) =>
        index === 2 ? { ...reading, askedMs: 3500, atMs: 6250 } : reading
      )
      assert.deepEqual(judgeCounter(near).repeats, [])
    })

    it('finds a picture standing still through back-to-back wide windows', function () {
      // The sampler asks again as soon as a 2 s capture comes back, so
      // neighbours leave no gap; the first was read by 2 s and the third
      // at 4 s or later.
      const readings = [
        { atMs: 1000, askedMs: 0, returnedMs: 2000, frame: 900 },
        { atMs: 3000, askedMs: 2000, returnedMs: 4000, frame: 900 },
        { atMs: 5000, askedMs: 4000, returnedMs: 6000, frame: 900 },
        { atMs: 7000, askedMs: 6000, returnedMs: 8000, frame: 1020 }
      ]
      const verdict = judgeCounter(readings, { minRate: 0.9, minReadable: 2 })
      assert.deepEqual(verdict.repeats, [
        { fromMs: 2000, toMs: 4000, frame: 900 }
      ])
      assert.equal(verdict.pass, false)
      // Two back-to-back wide readings of one frame prove nothing.
      assert.deepEqual(
        judgeCounter(
          readings.filter((_, index) => index !== 2),
          { minRate: 0.9, minReadable: 2 }
        ).repeats,
        []
      )
    })

    it("judges no rate when the end points' windows overlap", function () {
      const readings = [
        { atMs: 0, askedMs: -50, returnedMs: 50, frame: 100 },
        { atMs: 40, askedMs: 30, returnedMs: 50, frame: 100 }
      ]
      const verdict = judgeCounter(readings, { minRate: 0.9, minReadable: 2 })
      assert.equal(verdict.fastestRate, null)
      assert.ok(!verdict.reasons.some(reason => reason.startsWith('played')))
    })

    it("takes a driver's capture time as exact", function () {
      const readings = Array.from({ length: 6 }, (_, index) => ({
        atMs: index * 500,
        askedMs: index * 500 - 400,
        returnedMs: index * 500 + 2000,
        capturedMs: index * 500,
        frame: 1000 + index * 24
      }))
      assert.equal(captureWindowMs(readings[0]), 0)
      const verdict = judgeCounter(readings)
      assert.equal(verdict.rateTiming, 'capture')
      assert.equal(verdict.fastestRate, verdict.rate)
      assert.deepEqual(verdict.reasons, [
        "played at 0.80× real time (by the driver's capture times)"
      ])
    })

    it('judges readings with no window by their middles, as before', function () {
      const verdict = judgeCounter(apart([0, 15, 30, 45, 60, 75], 500))
      assert.equal(verdict.rateTiming, 'midpoint')
      assert.equal(verdict.fastestRate, verdict.rate)
      assert.deepEqual(verdict.reasons, ['played at 0.50× real time'])
      assert.equal(captureWindowMs({ atMs: 0, frame: 1 }), 0)
    })

    it("keeps a misread's capture window when it turns it unread", function () {
      const readings = [
        shot(0, 300, 150),
        shot(500, 800, 650),
        { ...shot(1000, 1300, 1150), frame: 5000 },
        shot(1500, 1800, 1650),
        shot(2000, 2300, 2150)
      ]
      assert.deepEqual(cleanReadings(readings)[2], {
        atMs: 1150,
        askedMs: 1000,
        returnedMs: 1300,
        frame: null
      })
    })
  })
})
