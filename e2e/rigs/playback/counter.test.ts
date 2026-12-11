import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { type CounterReading, judgeCounter, withoutMisreads } from './counter'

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
})
