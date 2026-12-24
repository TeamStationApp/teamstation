import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  coverageOf,
  HOLE_MS,
  holesOf,
  joinCoverage,
  mediaAt,
  SEGMENT_MS,
  splitsAt,
  type WallAnchor,
  wallAt,
  type WallSpan
} from './wallTimeline'

describe('the wall time of a position in a video (U21)', function () {
  const T0 = 1_791_800_000_000
  // A stream that ran 60 s, dropped out for 20 s and came back: media time
  // carries on from 60 s while the wall clock has moved on 80 s.
  const anchors: WallAnchor[] = [
    [0, T0],
    [500, T0 + 500],
    [60_000, T0 + 80_000]
  ]

  it('is the anchor itself on an anchor', function () {
    expect(wallAt(anchors, 0)).equals(T0)
    expect(wallAt(anchors, 60_000)).equals(T0 + 80_000)
  })

  it('runs at 1× from the last anchor at or before it', function () {
    expect(wallAt(anchors, 250)).equals(T0 + 250)
    expect(wallAt(anchors, 59_999)).equals(T0 + 59_999)
  })

  it('jumps across the outage at the anchor after it', function () {
    expect(wallAt(anchors, 60_001)).equals(T0 + 80_001)
    expect(wallAt(anchors, 90_000)).equals(T0 + 110_000)
    expect(wallAt(anchors, 60_000)! - wallAt(anchors, 59_999)!).equals(20_001)
  })

  it('runs back from the first anchor before it', function () {
    expect(wallAt([[2_000, T0]], 500)).equals(T0 - 1_500)
  })

  it('has nothing to say without an anchor', function () {
    expect(wallAt([], 1_000)).equals(null)
  })

  it('finds its anchor among many', function () {
    const many: WallAnchor[] = Array.from({ length: 10_000 }, (_, i) => [
      i * 500,
      T0 + i * 500 + (i >= 5_000 ? 20_000 : 0)
    ])
    expect(wallAt(many, 2_499_999)).equals(T0 + 2_499_999)
    expect(wallAt(many, 2_500_000)).equals(T0 + 2_520_000)
    expect(wallAt(many, 10_000_000)).equals(T0 + 10_020_000)
  })
})

describe('the position in a video of a wall time, the inverse (U20)', function () {
  // Ten seconds from the wall's 1000, then a 34 s gap, then on.
  const anchors: WallAnchor[] = [
    [0, 1000],
    [10_000, 45_000]
  ]

  it('inverts wallAt inside each stretch', function () {
    for (const ms of [0, 2500, 9999, 10_000, 30_000])
      expect(mediaAt(anchors, wallAt(anchors, ms)!)).equals(ms)
  })

  it('puts a wall time in the gap at the first picture after it, and extrapolates outside', function () {
    expect(mediaAt(anchors, 20_000)).equals(10_000)
    expect(mediaAt(anchors, 500)).equals(-500)
    expect(mediaAt([], 500)).equals(null)
  })
})

describe('the wall spans a recording covers, and its holes', function () {
  const T0 = 1_791_800_000_000

  /** A point every `everyMs` of media over `[fromMs, toMs)`, at 1× from `wallMs`. */
  function points(
    fromMs: number,
    toMs: number,
    everyMs: number,
    wallMs: number
  ): WallAnchor[] {
    const out: WallAnchor[] = []
    for (let ms = fromMs; ms < toMs; ms += everyMs)
      out.push([Math.round(ms), Math.round(wallMs + (ms - fromMs))])
    return out
  }

  it('is one span with no gap', function () {
    const anchors = points(0, 60_000, 500, T0)
    expect(coverageOf({ anchors, source: 'sei' }, 60_000)).deep.equals([
      [T0, T0 + 60_000]
    ])
    expect(holesOf([[T0, T0 + 60_000]])).deep.equals([])
  })

  it('splits at a reconnect the recording closed: the wall beyond 1× by more than HOLE_MS', function () {
    // 60 s, a 20 s outage closed in the media, 30 s more.
    const anchors = [
      ...points(0, 60_000, 500, T0),
      ...points(60_000, 90_000, 500, T0 + 80_000)
    ]
    const spans = coverageOf({ anchors, source: 'sei' }, 90_000)
    expect(spans).deep.equals([
      [T0, T0 + 60_000],
      [T0 + 80_000, T0 + 110_000]
    ])
    expect(holesOf(spans)).deep.equals([[T0 + 60_000, T0 + 80_000]])
    expect(
      splitsAt([59_500, T0 + 59_500], [60_000, T0 + 80_000], 'sei')
    ).equals(true)
  })

  it('splits at a filled hole with no stamps: a gap in sei points over HOLE_MS', function () {
    // 60 s, then 20 s of black filler with no stamp, then 30 s more: the wall
    // keeps pace with the media, which has no point for 20 s.
    const anchors = [
      ...points(0, 60_000, 500, T0),
      ...points(80_000, 110_000, 500, T0 + 80_000)
    ]
    const spans = coverageOf({ anchors, source: 'sei' }, 110_000)
    // The pictures stop one kept point's spacing after the last stamp.
    expect(spans).deep.equals([
      [T0, T0 + 60_000],
      [T0 + 80_000, T0 + 110_000]
    ])
    expect(holesOf(spans)).deep.equals([[T0 + 60_000, T0 + 80_000]])
  })

  it('keeps an arrival-placed recording, a point every 3.95 s, as one span', function () {
    const anchors = points(0, 3_600_000, 3_950, T0)
    expect(coverageOf({ anchors, source: 'arrival' }, 3_600_000)).deep.equals([
      [T0, T0 + 3_600_000]
    ])
  })

  it('splits an arrival-placed recording at a filled hole longer than a segment plus HOLE_MS', function () {
    const gap = SEGMENT_MS + HOLE_MS + 1
    const anchors = [
      ...points(0, 39_500, 3_950, T0),
      ...points(35_550 + gap, 80_000, 3_950, T0 + 35_550 + gap)
    ]
    const spans = coverageOf({ anchors, source: 'arrival' }, 80_000)
    expect(spans).has.length(2)
    // The last segment before the hole runs its length.
    expect(spans[0]).deep.equals([T0, T0 + 35_550 + SEGMENT_MS])
    expect(spans[1][0]).equals(T0 + 35_550 + gap)
    // Just inside what a segment plus HOLE_MS allows, it does not.
    const near = [
      ...points(0, 39_500, 3_950, T0),
      ...points(35_550 + gap - 2, 80_000, 3_950, T0 + 35_550 + gap - 2)
    ]
    expect(coverageOf({ anchors: near, source: 'arrival' }, 80_000)).has.length(
      1
    )
  })

  it('keeps a start-placed recording as one span', function () {
    expect(
      coverageOf({ anchors: [[0, T0]], source: 'start' }, 5_400_000)
    ).deep.equals([[T0, T0 + 5_400_000]])
    expect(coverageOf({ anchors: [], source: 'start' }, 5_400_000)).deep.equals(
      []
    )
  })

  it('does not split at a jump just under HOLE_MS', function () {
    const anchors = [
      ...points(0, 60_000, 500, T0),
      ...points(60_000, 90_000, 500, T0 + 60_000 + HOLE_MS - 1)
    ]
    expect(coverageOf({ anchors, source: 'sei' }, 90_000)).deep.equals([
      [T0, T0 + 90_000 + HOLE_MS - 1]
    ])
    expect(
      splitsAt([0, T0], [500, T0 + 500 + HOLE_MS], 'sei'),
      'exactly HOLE_MS'
    ).equals(false)
    expect(splitsAt([0, T0], [HOLE_MS, T0 + HOLE_MS], 'sei')).equals(false)
    expect(splitsAt([0, T0], [HOLE_MS + 1, T0 + HOLE_MS + 1], 'sei')).equals(
      true
    )
  })

  it('starts at media zero from the first point, or at the first point from a cursor, and ends at its last point with no length', function () {
    const anchors: WallAnchor[] = [
      [2_000, T0 + 2_000],
      [2_500, T0 + 2_500]
    ]
    expect(coverageOf({ anchors, source: 'sei' }, null)).deep.equals([
      [T0, T0 + 2_500]
    ])
    expect(coverageOf({ anchors, source: 'sei' }, null, false)).deep.equals([
      [T0 + 2_000, T0 + 2_500]
    ])
    // A length short of the last point adds nothing.
    expect(coverageOf({ anchors, source: 'sei' }, 1_000)).deep.equals([
      [T0, T0 + 2_500]
    ])
  })

  it('joins a poll answered from the cursor to the spans held, as a whole read', function () {
    const before = points(0, 60_000, 500, T0)
    const after = [
      ...points(60_000, 70_000, 500, T0 + 60_000),
      ...points(70_000, 80_000, 500, T0 + 95_000)
    ]
    const whole = coverageOf(
      { anchors: [...before, ...after], source: 'sei' },
      80_000
    )
    const held = coverageOf({ anchors: before, source: 'sei' }, null)
    const cursor = before[before.length - 1]
    const fresh = coverageOf(
      { anchors: [cursor, ...after], source: 'sei' },
      80_000,
      false
    )
    expect(joinCoverage(held, fresh)).deep.equals(whole)
    expect(joinCoverage([], fresh)).deep.equals(fresh)
    expect(joinCoverage(held, [])).deep.equals(held)
    // A first span past the held one's end stands on its own.
    const apart: WallSpan[] = [[T0 + 100_000, T0 + 110_000]]
    expect(joinCoverage(held, apart)).deep.equals([...held, ...apart])
  })
})
