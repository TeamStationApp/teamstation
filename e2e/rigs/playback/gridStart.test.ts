import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { FALSE_START_SLACK_MS, fromGridStart } from './gridStart'
import type { MotionVerdict } from './motion'

/** The release, in the films' own clock. */
const RELEASE = 10_000
/** CAMERA_MOTION_RULES.freezeMs. */
const FREEZE_MS = 1000

/**
 * A filmed tile: its start and freezes in ms after the release, and a
 * picture every 100 ms from the start that changed except while it froze.
 */
const tile = (
  name: string,
  startMs: number,
  freezes: Array<[number, number]> = [],
  untilMs = 14_000
): { tile: string; motion: MotionVerdict } => {
  const movedMs: number[] = []
  for (let atMs = startMs; atMs <= untilMs; atMs += 100) {
    if (!freezes.some(([from, to]) => atMs > from && atMs <= to)) {
      movedMs.push(atMs)
    }
  }
  return {
    tile: name,
    motion: {
      startMs,
      freezes: freezes.map(([from, to]) => ({
        fromMs: RELEASE + from,
        toMs: RELEASE + to
      })),
      longestFreezeMs: Math.max(0, ...freezes.map(([from, to]) => to - from)),
      coverage: {
        shots: 140,
        shotsMs: [],
        tooFew: false,
        gaps: [],
        movedMs
      }
    }
  }
}

describe('playback probe: a filmed grid judged from its start', function () {
  it('drops the controls fading over a loading tile at a grid opening', function () {
    // Three angles opened: Primary's pixels moved at 62 ms as the single
    // player's controls faded over "Camera loading…", then it held its
    // landing frame until all three played at ~3.4 s.
    const judged = fromGridStart(
      [
        tile('Primary', 62, [[262, 3262]]),
        tile('Home', 3362),
        tile('1st', 3362)
      ],
      RELEASE,
      FREEZE_MS
    )
    assert.equal(judged.gridStartMs, 3362)
    assert.deepEqual(judged.redates, [
      { tile: 'Primary', fromMs: 62, toMs: 3362 }
    ])
    assert.deepEqual(
      judged.tiles.map(one => [one.motion.startMs, one.motion.freezes]),
      [
        [3362, []],
        [3362, []],
        [3362, []]
      ]
    )
  })

  it('drops the notice sliding in over the top tile after a scrub', function () {
    // Four angles scrubbed: the grid's notice slid over Primary at ~0.5 s,
    // which stood on its frame from before the scrub until all four played
    // at 3.6 s.
    const judged = fromGridStart(
      [
        tile('Primary', 497, [[697, 3497]]),
        tile('3rd', 3597),
        tile('1st', 3597),
        tile('Home', 3597)
      ],
      RELEASE,
      FREEZE_MS
    )
    assert.equal(judged.gridStartMs, 3597)
    assert.deepEqual(judged.redates, [
      { tile: 'Primary', fromMs: 497, toMs: 3597 }
    ])
    assert.ok(judged.tiles.every(one => one.motion.freezes.length === 0))
    assert.ok(judged.tiles.every(one => one.motion.longestFreezeMs === 0))
  })

  it('drops a landing frame fading in when every tile was dated by the controls', function () {
    // Three angles opened: the controls fading out moved all three tiles at
    // 33 ms; 1st's landing frame then held, dimmed, until the grid played at
    // 2.43 s. The others' fading "Camera loading…" never stood still.
    const judged = fromGridStart(
      [tile('1st', 33, [[1033, 2333]]), tile('Primary', 33), tile('Home', 33)],
      RELEASE,
      FREEZE_MS
    )
    assert.equal(judged.gridStartMs, 2433)
    assert.deepEqual(judged.redates, [{ tile: '1st', fromMs: 33, toMs: 2433 }])
    assert.ok(judged.tiles.every(one => one.motion.freezes.length === 0))
  })

  it('judges every tile dated by the controls and held until the grid played as a stall', function () {
    // The controls fading out moved all three tiles at 33 ms, and each then
    // held a landing frame until the grid played at 2.43 s. On film that is
    // a grid that played 200 ms and stopped: judged a stall, never re-dated.
    const judged = fromGridStart(
      [
        tile('1st', 33, [[233, 2433]]),
        tile('Primary', 33, [[233, 2433]]),
        tile('Home', 33, [[233, 2433]])
      ],
      RELEASE,
      FREEZE_MS
    )
    assert.deepEqual(judged.redates, [])
    assert.equal(judged.gridStartMs, 33)
    for (const one of judged.tiles) {
      assert.deepEqual(one.motion.freezes, [
        { fromMs: RELEASE + 233, toMs: RELEASE + 2433 }
      ])
      assert.equal(one.motion.longestFreezeMs, 2200)
    }
  })

  it('counts a stall after the grid played', function () {
    // Two angles played together at 2 s; at 6 s the grid stopped both for
    // 1.5 s while one refilled.
    const judged = fromGridStart(
      [
        tile('Primary', 2000, [[6000, 7500]]),
        tile('Home', 2000, [[6000, 7500]])
      ],
      RELEASE,
      FREEZE_MS
    )
    assert.equal(judged.gridStartMs, 2000)
    assert.deepEqual(judged.redates, [])
    for (const one of judged.tiles) {
      assert.deepEqual(one.motion.freezes, [
        { fromMs: RELEASE + 6000, toMs: RELEASE + 7500 }
      ])
      assert.equal(one.motion.longestFreezeMs, 1500)
    }
  })

  it('counts a stall soon after every tile started together', function () {
    // Both played at 0.5 s; the grid stopped both from 1.5 s to 3 s while
    // one ran dry, within the slack of their start.
    const judged = fromGridStart(
      [tile('Primary', 500, [[1500, 3000]]), tile('Home', 500, [[1500, 3000]])],
      RELEASE,
      FREEZE_MS
    )
    assert.ok(1500 - 500 <= FALSE_START_SLACK_MS)
    assert.equal(judged.gridStartMs, 500)
    assert.deepEqual(judged.redates, [])
    for (const one of judged.tiles) {
      assert.deepEqual(one.motion.freezes, [
        { fromMs: RELEASE + 1500, toMs: RELEASE + 3000 }
      ])
      assert.equal(one.motion.longestFreezeMs, 1500)
    }
  })

  it('counts a grid that froze right after every tile started, each seen a little apart', function () {
    // Every tile started at 2.6 s and the grid froze them from about 2.8 s
    // to 3.85 s, each film's freeze dated a frame or two apart.
    const judged = fromGridStart(
      [
        tile('Primary', 2600, [[2800, 3850]]),
        tile('Home', 2600, [[2900, 3950]]),
        tile('1st', 2700, [[2850, 3950]])
      ],
      RELEASE,
      FREEZE_MS
    )
    assert.deepEqual(judged.redates, [])
    assert.equal(judged.gridStartMs, 2700)
    assert.ok(judged.tiles.every(one => one.motion.freezes.length === 1))
  })

  it('keeps the part of a hold that runs on past the grid start', function () {
    // Home started at 1 s and stood still past the slack's reach, from
    // 2.8 s to 5 s, while Primary started at 3 s: only 3–5 s is after the
    // grid's start, and it is long enough to count.
    const judged = fromGridStart(
      [tile('Home', 1000, [[2800, 5000]]), tile('Primary', 3000)],
      RELEASE,
      FREEZE_MS
    )
    assert.ok(2800 - 1000 > FALSE_START_SLACK_MS)
    assert.equal(judged.gridStartMs, 3000)
    assert.deepEqual(judged.tiles[0].motion.freezes, [
      { fromMs: RELEASE + 3000, toMs: RELEASE + 5000 }
    ])
  })

  it('drops the part of a hold too short after the grid start', function () {
    const judged = fromGridStart(
      [tile('Home', 1000, [[2800, 3500]]), tile('Primary', 3000)],
      RELEASE,
      FREEZE_MS
    )
    assert.deepEqual(judged.tiles[0].motion.freezes, [])
  })

  it('leaves a tile that never started, and a lone tile, as they were', function () {
    const never = tile('Home', 0)
    never.motion.startMs = null
    const two = [tile('Primary', 62, [[262, 3300]]), never]
    assert.deepEqual(fromGridStart(two, RELEASE, FREEZE_MS), {
      tiles: two,
      redates: [],
      gridStartMs: null
    })
    const one = [tile('card', 62, [[262, 3300]])]
    assert.deepEqual(fromGridStart(one, RELEASE, FREEZE_MS).tiles, one)
  })

  it('starts a tile where the frame list ends when nothing changed after', function () {
    const judged = fromGridStart(
      [tile('Primary', 62, [[262, 3300]], 3300), tile('Home', 3400)],
      RELEASE,
      FREEZE_MS
    )
    assert.deepEqual(judged.redates, [
      { tile: 'Primary', fromMs: 62, toMs: 3300 }
    ])
  })
})
