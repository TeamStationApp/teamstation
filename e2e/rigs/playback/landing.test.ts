import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  BAR_EDGE_AGREE_SEC,
  barEdgeNote,
  LIVE_SEGMENT_SEC,
  liveLanding,
  type LiveLandingInput,
  playShortfallSec,
  stepLiveLanding
} from './landing'
import { parseReadout, type Readout } from './readout'

/** One tile's snapshot at `atMs`: the clock at `clock`, the element at `at`/`to`, its seekable end at `end`. */
function snap(
  atMs: number,
  clock: number,
  end: number | null,
  at = clock,
  to: number | null = clock,
  held = false
): Readout {
  return parseReadout(
    [
      `Primary   buf 3.2s  ready 4  at ${at.toFixed(1)}  to ${to == null ? '—' : to.toFixed(1)}  end ${end == null ? '—' : end.toFixed(1)}  net 2  ${held ? 'paused' : 'playing'}  ok`,
      `clock ${clock.toFixed(1)}s  ${held ? 'held' : 'playing'}  ahead ≤ 30s`
    ],
    atMs
  )
}

function input(over: Partial<LiveLandingInput>): LiveLandingInput {
  return {
    fraction: 0.5,
    trackWidthPt: 800,
    snapshots: [],
    releaseAtMs: 10_000,
    heldUntilMs: 0,
    playingByMs: 0,
    playFromMs: 10_000,
    ...over
  }
}

function landed(over: Partial<LiveLandingInput>): {
  wantSec: number
  toleranceSec: number
  terms: {
    trackSec: number
    edgeSec: number
    readSec: number
    windowSec: number
  }
  edgeAgeMs: number
} {
  const result = liveLanding(input(over))
  if ('reason' in result) throw new Error(result.reason)
  return result
}

describe('playback probe: live landing', function () {
  it('reads the total from the snapshot nearest the release, after it', function () {
    // Edges 200 (3 s after) and 500 (8 s after): the nearer one counts.
    const got = landed({
      snapshots: [snap(13_000, 196, 200), snap(18_000, 400, 500)],
      fraction: 0.5
    })
    assert.equal(got.edgeAgeMs, 3000)
    // 200 at 3 s after the release: 197 at the release.
    assert.equal(got.wantSec, 0.5 * 197)
  })

  it('reads the total from the snapshot nearest the release, before it', function () {
    const got = landed({
      snapshots: [snap(9_000, 296, 300), snap(14_000, 400, 900)],
      fraction: 1
    })
    assert.equal(got.edgeAgeMs, 1000)
    // 300 one second before the release: 301 at it.
    assert.equal(got.wantSec, 301)
  })

  it('wants the fraction of the total', function () {
    const got = landed({ snapshots: [snap(10_000, 396, 400)], fraction: 0.25 })
    assert.equal(got.wantSec, 100)
  })

  it('computes each term from its inputs', function () {
    // Track 800 pt at 400 s: 0.5 s a point.
    const track = landed({
      snapshots: [snap(10_000, 396, 400)],
      trackWidthPt: 800
    })
    assert.equal(track.terms.trackSec, 0.5)
    // Fraction 0.9, edge read 1 500 ms from the release: 0.9 × (4 + 1.5).
    const edge = landed({
      snapshots: [snap(11_500, 396, 400)],
      fraction: 0.9
    })
    assert.ok(Math.abs(edge.terms.edgeSec - 4.95) < 1e-9)
    assert.equal(edge.terms.edgeSec, 0.9 * (LIVE_SEGMENT_SEC + 1.5))
    // A 2 s start span plus the readout's 1 s age.
    const read = landed({
      snapshots: [snap(10_000, 396, 400)],
      heldUntilMs: 600,
      playingByMs: 2600
    })
    assert.equal(read.terms.readSec, 3)
    assert.equal(read.terms.windowSec, 0)
    assert.equal(
      read.toleranceSec,
      read.terms.trackSec + read.terms.edgeSec + read.terms.readSec
    )
  })

  it('widens the tolerance by the seconds the clock lost while playing', function () {
    // Played 10 s from 11 000 ms while the clock went 100 → 108.5: 1.5 s lost.
    const got = landed({
      snapshots: [snap(11_000, 100, 104), snap(21_000, 108.5, 114)],
      fraction: 0.5,
      playFromMs: 11_000
    })
    assert.equal(got.terms.windowSec, 1.5)
    assert.equal(
      got.toleranceSec,
      got.terms.trackSec +
        got.terms.edgeSec +
        got.terms.readSec +
        got.terms.windowSec
    )
  })

  it('never gives a tolerance under 1 s', function () {
    const got = landed({
      snapshots: [snap(10_000, 0, 0.2)],
      fraction: 0,
      trackWidthPt: 800,
      playingByMs: 0
    })
    // The terms: 0.00025 + 0 + 1 = about 1, and the floor holds it at 1.
    assert.ok(got.toleranceSec >= 1)
    const none = liveLanding(
      input({
        snapshots: [snap(10_000, 0, 0)],
        fraction: 0,
        trackWidthPt: 800
      })
    )
    assert.ok(!('reason' in none))
    if (!('reason' in none)) {
      assert.ok(none.terms.trackSec + none.terms.edgeSec < 1)
      assert.equal(none.toleranceSec, 1)
    }
  })

  it('reads a held snapshot from to, the clock at the target', function () {
    // Held at the target 300 while the element is still at 120: the edge
    // is 342, not 522.
    const got = landed({
      snapshots: [snap(10_000, 300, 342, 120, 300, true)],
      fraction: 1
    })
    assert.equal(got.wantSec, 342)
  })

  it('gives a reason, never the old tolerance, when no snapshot has an edge', function () {
    const result = liveLanding(input({ snapshots: [snap(10_000, 100, null)] }))
    assert.deepEqual(result, {
      reason: "the live bar's total could not be read from the readout"
    })
    assert.deepEqual(liveLanding(input({ snapshots: [] })), {
      reason: "the live bar's total could not be read from the readout"
    })
  })

  it('measures nothing on a filmed step that read no readout, never failing it', function () {
    // live-one-angle-filmed on a browser's tree: no snapshot, no clock.
    assert.equal(
      stepLiveLanding(input({ snapshots: [] }), {
        filming: true,
        gotSec: null
      }),
      null
    )
  })

  it('still judges a filmed step that read a clock, and an unfilmed one as before', function () {
    const snapshots = [snap(10_000, 396, 400)]
    const filmed = stepLiveLanding(input({ snapshots }), {
      filming: true,
      gotSec: 396
    })
    assert.deepEqual(filmed, liveLanding(input({ snapshots })))
    assert.deepEqual(
      stepLiveLanding(input({ snapshots: [] }), {
        filming: false,
        gotSec: null
      }),
      { reason: "the live bar's total could not be read from the readout" }
    )
  })

  it('counts no start span when the player never said it was playing', function () {
    const got = landed({
      snapshots: [snap(10_000, 396, 400)],
      heldUntilMs: 500,
      playingByMs: null
    })
    assert.equal(got.terms.readSec, 1)
  })

  it('counts no start span when the first read already said playing', function () {
    const got = landed({
      snapshots: [snap(10_000, 396, 400)],
      heldUntilMs: 3000,
      playingByMs: 2000
    })
    assert.equal(got.terms.readSec, 1)
  })
})

describe("playback probe: the play window's clock shortfall", function () {
  it('is the time passed less the clock advance, first playing to last', function () {
    assert.equal(
      playShortfallSec([snap(1000, 10, 20), snap(11_000, 18, 30)], 1000),
      2
    )
  })

  it('starts at the first snapshot at or after the play, not a held one', function () {
    const snapshots = [
      snap(500, 0, 20),
      snap(1000, 50, 60, 10, 50, true),
      snap(2000, 50, 60),
      snap(12_000, 60, 70)
    ]
    assert.equal(playShortfallSec(snapshots, 800), 0)
  })

  it('skips a stale read at the old place before a backward landing', function () {
    // Scrubbed from 180 s back to 20 s: the first read after the release
    // still shows the old place playing, and no read caught the hold.
    const snapshots = [snap(10_500, 180, 200), snap(13_500, 21, 200)]
    assert.equal(playShortfallSec(snapshots, 10_000), 0)
    const got = landed({ snapshots, fraction: 0.1, playFromMs: 10_000 })
    assert.equal(got.terms.windowSec, 0)
  })

  it("skips the window's stale first second while a later read is left", function () {
    // The read at 10 200 ms is the old place a second ahead; from 11 500 ms
    // the clock lost 1 s over 10 s.
    const snapshots = [
      snap(10_200, 31, 60),
      snap(11_500, 30, 61),
      snap(21_500, 39, 71)
    ]
    assert.equal(playShortfallSec(snapshots, 10_000), 1)
  })

  it('is never below 0, and 0 without two snapshots', function () {
    assert.equal(
      playShortfallSec([snap(1000, 10, 20), snap(2000, 12, 22)], 0),
      0
    )
    assert.equal(playShortfallSec([snap(1000, 10, 20)], 0), 0)
    assert.equal(playShortfallSec([], 0), 0)
    assert.equal(playShortfallSec([snap(1000, 10, 20)], 5000), 0)
  })
})

describe('playback probe: the bar against the readout edge', function () {
  it('says how far apart they are, the edge grown to the bar read', function () {
    // Edge 130 at 2 s before the bar read: 132 at the read; the bar 133.
    const note = barEdgeNote({
      totalSec: 133,
      from: 'bar',
      totalReadAt: 20_000,
      snapshots: [snap(10_000, 100, 110), snap(18_000, 126, 130)]
    })
    assert.equal(
      note,
      'bar 133.0 s from bar; readout edge 132.0 s (snapshot 2.0 s before the bar read); apart 1.0 s'
    )
  })

  it('says so when they are further apart than they can be', function () {
    const note = barEdgeNote({
      totalSec: 342,
      from: 'readout',
      totalReadAt: 20_000,
      snapshots: [snap(18_000, 126, 130)]
    })
    assert.equal(
      note,
      `bar 342.0 s from readout; readout edge 132.0 s (snapshot 2.0 s before the bar read); apart 210.0 s (more than ${BAR_EDGE_AGREE_SEC.toFixed(1)} s)`
    )
  })

  it('says when no snapshot had an edge', function () {
    assert.equal(
      barEdgeNote({
        totalSec: 90,
        from: 'bar',
        totalReadAt: 1000,
        snapshots: [snap(0, 10, null)]
      }),
      'bar 90.0 s from bar; no readout edge to check it against'
    )
  })
})
