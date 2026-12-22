import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import {
  judgeReadout,
  liveEdgeSec,
  parseReadout,
  type Readout,
  READOUT_REFRESH_MS,
  readoutEnd,
  readoutLines,
  readoutStart,
  SINGLE_PLAYER
} from './readout'
import { judgeStep } from './verdict'

function tile(name: string, atSec: number, playing = true): string {
  return `${name.padEnd(9)} buf 3.2s  ready 4  at ${atSec.toFixed(1)}  to ${atSec.toFixed(1)}  ${playing ? 'playing' : 'paused'}  ok`
}

/** Snapshots every 500 ms of one tile at the given positions. */
function snapshots(positions: number[], held: boolean[] = []): Readout[] {
  return positions.map((atSec, index) =>
    parseReadout(
      [
        tile('1st', atSec),
        `clock ${atSec.toFixed(1)}s  ${held[index] ? 'held' : 'playing'}  ahead ≤ 30s`
      ],
      index * 500
    )
  )
}

describe('playback probe: readout', function () {
  it('parses tile lines, the clock line and the gate, and skips everything else', function () {
    const readout = parseReadout(
      [
        'Demo Hawks 11U',
        '1st       buf 0.0s  ready 1  at 2729.3  to —  paused  stalled 4.2s  parked notYet  left out',
        'Home      buf 12.5s  ready 4  at 2731.0  to 2731.0  playing  ok  waits short 4.1s',
        'clock 812.4s  held  ahead ≤ 30s  heard 1st  gate all-short 4.1s'
      ],
      1234
    )
    assert.equal(readout.atMs, 1234)
    assert.deepEqual(readout.tiles[0], {
      name: '1st',
      bufSec: 0,
      ready: 1,
      atSec: 2729.3,
      toSec: null,
      endSec: null,
      playing: false,
      stalledSec: 4.2,
      parked: 'notYet',
      leftOut: true
    })
    assert.equal(readout.tiles[1].playing, true)
    assert.equal(readout.tiles[1].stalledSec, null)
    assert.equal(readout.tiles[1].leftOut, false)
    assert.deepEqual(readout.clock, {
      clockSec: 812.4,
      held: true,
      gate: 'all-short 4.1s'
    })
    assert.equal(
      parseReadout(['clock 1.0s  playing  ahead ≤ 30s'], 0).clock?.gate,
      null
    )
    assert.equal(parseReadout([], 0).clock, null)
  })

  it("parses the player's current tile line, with end, net and seeking before playing or paused", function () {
    // As `useMultiCam`'s `showReadout` builds it: the name padded to 9, then
    // buf, ready, at, to, end, net (when known), seeking (while it is), then
    // playing or paused and the stall, then the named fields.
    const appLine = (
      name: string,
      fields: { end: string; net?: number; seeking?: boolean; paused: boolean }
    ): string =>
      `${name.padEnd(9)} ` +
      'buf 3.2s  ' +
      'ready 4  ' +
      `at ${(2729.31).toFixed(1)}  ` +
      `to ${(2731.04).toFixed(1)}  ` +
      `end ${fields.end}  ` +
      (fields.net == null ? '' : `net ${fields.net}  `) +
      (fields.seeking === true ? 'seeking  ' : '') +
      `${fields.paused ? 'paused' : 'playing'}  ok` +
      '  parked notYet' +
      '  short 4.1s' +
      '  sent 2731.0' +
      '  map hls'
    const readout = parseReadout(
      [
        appLine('Primary', { end: '5630.3', net: 2, paused: false }),
        appLine('Home', { end: '—', net: 1, seeking: true, paused: true }),
        appLine('1st', { end: '5630.3', paused: false })
      ],
      0
    )
    assert.deepEqual(readout.tiles[0], {
      name: 'Primary',
      bufSec: 3.2,
      ready: 4,
      atSec: 2729.3,
      toSec: 2731,
      endSec: 5630.3,
      playing: true,
      stalledSec: null,
      parked: 'notYet',
      leftOut: false
    })
    assert.equal(readout.tiles[1].name, 'Home')
    assert.equal(readout.tiles[1].endSec, null)
    assert.equal(readout.tiles[1].playing, false)
    assert.equal(readout.tiles[2].playing, true)
    assert.equal(readout.tiles.length, 3)
  })

  it('reads a tile landing a seek as paused, its parked field still read (U7)', function () {
    // `showReadout` for a held tile that plays, muted, only to finish a seek.
    const line =
      'Primary   buf 0.4s  ready 3  at 51.9  to 51.9  end 165.0  net 2  ' +
      'seeking  paused  ok  landing  parked notYet  short 1.2s  map hls'
    const readout = parseReadout(
      [
        line,
        'clock 51.9s  held  ahead ≤ 30s  heard Primary  gate 1 short 1.2s'
      ],
      0
    )
    assert.equal(readout.tiles.length, 1)
    assert.equal(readout.tiles[0].playing, false)
    assert.equal(readout.tiles[0].stalledSec, null)
    assert.equal(readout.tiles[0].parked, 'notYet')
    assert.equal(readout.clock?.held, true)
  })

  it('passes a tile moving at real speed with the grid playing', function () {
    const verdict = judgeReadout(snapshots([100, 100.5, 101, 101.5, 102]))
    assert.equal(verdict.pass, true)
    assert.equal(verdict.rates['1st'], 1)
    assert.equal(verdict.heldMs, 0)
  })

  it('fails a tile that stands still for seconds, in the middle or to the end', function () {
    // Every 500 ms: still from 1000 to 4000 in the middle, from 1500 to the end.
    const middle = judgeReadout(
      snapshots([100, 100.5, 101, 101, 101, 101, 101, 101, 101, 101.5, 102])
    )
    assert.deepEqual(middle.freezes, [
      { tile: '1st', fromMs: 1000, toMs: 4000 }
    ])
    const end = judgeReadout(
      snapshots([
        100, 100.5, 101, 101.5, 101.5, 101.5, 101.5, 101.5, 101.5, 101.5
      ])
    )
    assert.deepEqual(end.freezes, [{ tile: '1st', fromMs: 1500, toMs: 4500 }])
    assert.equal(end.pass, false)
  })

  it('does not call one late redraw of the readout a freeze', function () {
    // The readout redraws once a second; two reads either side of one late
    // redraw show the same position over a picture that kept moving.
    const late = judgeReadout(
      snapshots([100, 100.5, 101.5, 101.5, 101.5, 102.5, 103])
    )
    assert.deepEqual(late.freezes, [])
  })

  it('allows a rate a second short over a window, the readout being up to a second old', function () {
    // 7 s of reads, 6.1 s of position: 0.87×, within a second of stale.
    const reads = [100, 101, 102, 103, 104.2, 105.2, 106.1].map(
      (atSec, index) =>
        parseReadout(
          [`1st  buf 3.2s  ready 4  at ${atSec}  to ${atSec}  playing  ok`],
          index * 1167
        )
    )
    assert.equal(judgeReadout(reads).pass, true)
  })

  it('leaves out a landing the readout had not caught up with in its first second', function () {
    // A scrub back from 313 s to 59 s: two stale held reads, then playing.
    const landing = judgeReadout(
      snapshots(
        [313.2, 313.2, 59.4, 59.9, 60.4, 60.9, 61.4],
        [true, true, false, false, false, false, false]
      )
    )
    assert.equal(landing.pass, true, landing.reasons.join())
    // Held past the first second is a hold, and still fails.
    const long = judgeReadout(
      snapshots(
        [313.2, 313.2, 313.2, 313.2, 59.4, 59.9, 60.4],
        [true, true, true, true, false, false, false]
      )
    )
    assert.equal(long.pass, false)
    assert.match(long.reasons.join(), /held for/)
  })

  it('ignores the pre-seek playing readout only for the first second after a seek', function () {
    const reads = snapshots([80, 80, 20, 20.5, 21, 21.5, 22])
    assert.equal(judgeReadout(reads, undefined, true).pass, true)
    assert.equal(judgeReadout(reads).pass, false)
    const lateRewind = snapshots([80, 80, 81, 81.5, 20, 20.5, 21])
    assert.equal(judgeReadout(lateRewind, undefined, true).pass, false)
    const frozen = snapshots(Array(12).fill(20))
    assert.equal(judgeReadout(frozen, undefined, true).pass, false)
  })

  it('fails slow playback and a grid held across two reads', function () {
    const slow = judgeReadout(snapshots([100, 100.2, 100.4, 100.6, 100.8]))
    assert.match(slow.reasons.join(), /0\.40× real time/)
    const held = judgeReadout(
      snapshots([100, 100.5, 101, 101.5], [false, true, true, false])
    )
    assert.equal(held.heldMs, 500)
    assert.match(held.reasons.join(), /held for 500 ms/)
    const once = judgeReadout(
      snapshots([100, 100.5, 101, 101.5], [false, true, false, false])
    )
    assert.equal(once.heldMs, 0)
  })

  it('fails when there was no readout to read', function () {
    const verdict = judgeReadout([parseReadout(['nothing here'], 0)])
    assert.equal(verdict.pass, false)
    assert.deepEqual(verdict.reasons, ['no readout lines'])
    assert.equal(judgeReadout(snapshots([100])).rates['1st'], null)
  })

  it("reads the game page's own player's position, as Safari on an iPhone draws it over the counter", function () {
    const texts = [
      'Harbor Hawks',
      'playing ready 4 net 2 at 29.1 seekable 0.0–5630.3 buf 24.3–96.0',
      'recovering false wants true suspended false',
      'play@0 waiting@0 seeking@0 seeked@1 canplay@1 playing@1'
    ]
    const lines = readoutLines(texts)
    assert.deepEqual(lines, [texts[1]])
    const readout = parseReadout(lines, 1000)
    assert.deepEqual(readout.tiles, [
      {
        name: SINGLE_PLAYER,
        bufSec: 96.0 - 29.1,
        ready: 4,
        atSec: 29.1,
        toSec: null,
        endSec: 5630.3,
        playing: true,
        stalledSec: null,
        parked: null,
        leftOut: false
      }
    ])
    assert.equal(readout.clock, null)
    const seeking = parseReadout(
      ['paused ready 1 net 2 seeking at 0.0 seekable — buf — error 4'],
      0
    ).tiles[0]
    assert.equal(seeking.playing, false)
    assert.equal(seeking.bufSec, 0)
    assert.equal(seeking.atSec, 0)
    assert.equal(seeking.endSec, null)
  })

  it("judges the page's own player from its position, and leaves it out under a grid", function () {
    const at = (sec: number, playing = 'playing'): string =>
      `${playing} ready 4 net 2 at ${sec.toFixed(1)} seekable 0.0–5630.3 buf 0.0–90.0`
    const steady = [0, 1, 2, 3, 4, 5].map(index =>
      parseReadout([at(29 + index * 2)], index * 2000)
    )
    assert.equal(judgeReadout(steady).pass, true)
    const stuck = [0, 1, 2, 3, 4, 5].map(index =>
      parseReadout([at(index < 2 ? 29 + index * 2 : 31)], index * 2000)
    )
    const verdict = judgeReadout(stuck)
    assert.equal(verdict.pass, false)
    assert.match(verdict.reasons.join(), /player stood still for 8000 ms/)
    // Under the grid, the page's player waits paused: only the grid counts.
    const under = parseReadout([at(31, 'paused'), tile('1st', 12)], 0)
    assert.deepEqual(
      under.tiles.map(one => one.name),
      ['1st']
    )
  })

  it("reads the take's length from a tile's end or the single player's seekable range, never a zero", function () {
    assert.equal(
      readoutEnd([
        'Home  buf 55.5s  ready 4  at 142.5  to 142.5  end 5630.3  net 2  playing  ok  map timeline',
        'clock 142.5s  playing  ahead ≤ 30s  heard Home'
      ]),
      5630.3
    )
    assert.equal(
      readoutEnd([
        'playing ready 4 net 2 at 29.1 seekable 0.0–5630.3 buf 29.1–60.0'
      ]),
      5630.3
    )
    assert.equal(
      readoutEnd([
        '1st  buf 3.2s  ready 4  at 0.0  to 1.0  end 0  net 2  paused  ok',
        'clock 1.0s  playing'
      ]),
      null
    )
    assert.equal(readoutEnd(['Position in the game', '0:00']), null)
  })
  it('dates the last paused read no later than its ask less the refresh, sparing a player that started in time', function () {
    const single = (playing: boolean): string =>
      `${playing ? 'playing' : 'paused'} ready 4 net 2 at 29.1 seekable 0.0–5630.3 buf 24.3–96.0`
    // Safari on an iPhone: a read asked at 1.8 s returns at 6.4 s, stamped
    // 4.1 s, with a line sampled before the play; the next read says playing.
    const reads: Readout[] = [
      { ...parseReadout([single(false)], 4100), askedMs: 1800 },
      { ...parseReadout([single(true)], 8000), askedMs: 6400 }
    ]
    const start = readoutStart(reads, 0, 6000)
    assert.equal(READOUT_REFRESH_MS, 1000)
    assert.equal(start.startMs, 800)
    assert.equal(start.heldUntilMs, 800)
    assert.equal(start.playingByMs, 8000)
    // With the pictures starting at 2.2 s, the step passes.
    const step = judgeStep({
      step: 'Watch',
      content: 'tp',
      tiles: [
        {
          tile: 'player',
          motion: { startMs: 2200, freezes: [], longestFreezeMs: 0 }
        }
      ],
      readoutStartMs: start.startMs
    })
    assert.deepEqual(step.reasons, [])
    // Paused even as dated earliest past the budget: late.
    const late = readoutStart(
      [
        { ...parseReadout([single(false)], 7000), askedMs: 6000 },
        { ...parseReadout([single(true)], 9000), askedMs: 8000 }
      ],
      0,
      6000
    )
    assert.equal(late.startMs, 5000)
    // A read with no ask time is dated by its stamp; none said playing, null;
    // no snapshots, undefined.
    assert.equal(
      readoutStart(
        [
          parseReadout([single(false)], 3000),
          parseReadout([single(true)], 3500)
        ],
        0,
        6000
      ).startMs,
      3000
    )
    assert.equal(
      readoutStart([parseReadout([single(false)], 3000)], 0, 6000).startMs,
      null
    )
    assert.equal(readoutStart([], 0, 6000).startMs, undefined)
  })

  describe('the live edge', function () {
    const line = (
      name: string,
      at: string,
      to: string,
      end: string,
      named = name
    ): string =>
      `${named.padEnd(9)} buf 3.2s  ready 4  at ${at}  to ${to}  end ${end}  net 2  playing  ok  map timeline`

    it("reads a tile's end field, and none from an end of —", function () {
      const readout = parseReadout(
        [
          line('Primary', '210.2', '210.2', '341.9'),
          line('Home', '12.0', '12.0', '—'),
          'clock 210.2s  playing  ahead ≤ 30s'
        ],
        0
      )
      assert.equal(readout.tiles[0].endSec, 341.9)
      assert.equal(readout.tiles[1].endSec, null)
    })

    it('reads no end from a name that holds the word', function () {
      const readout = parseReadout([line('x', '1.0', '1.0', '—', 'end 99')], 0)
      assert.equal(readout.tiles[0].name, 'end 99')
      assert.equal(readout.tiles[0].endSec, null)
    })

    it('is the clock plus end − to on one tile', function () {
      const readout = parseReadout(
        [
          line('Primary', '120.0', '120.0', '124.5'),
          'clock 120.0s  playing  ahead ≤ 30s'
        ],
        0
      )
      assert.equal(liveEdgeSec(readout), 124.5)
    })

    it('is the furthest across the tiles', function () {
      const readout = parseReadout(
        [
          line('Primary', '100.0', '100.0', '103.0'),
          line('Home', '50.0', '50.0', '58.0'),
          'clock 100.0s  playing  ahead ≤ 30s'
        ],
        0
      )
      assert.equal(liveEdgeSec(readout), 108)
    })

    it('reads a held snapshot from to, not from at', function () {
      // Held after a scrub: the clock is drawn at the target, the element
      // still elsewhere.
      const readout = parseReadout(
        [
          line('Primary', '120.0', '300.0', '342.0'),
          'clock 300.0s  held  ahead ≤ 30s'
        ],
        0
      )
      assert.equal(liveEdgeSec(readout), 342)
    })

    it('leaves out a tile whose to is —, however far behind its end', function () {
      const readout = parseReadout(
        [
          line('Primary', '200.0', '200.0', '204.0'),
          line('Home', '50.0', '—', '90.0'),
          'clock 200.0s  playing  ahead ≤ 30s'
        ],
        0
      )
      assert.equal(liveEdgeSec(readout), 204)
      assert.equal(
        liveEdgeSec(
          parseReadout(
            [
              line('Primary', '200.0', '—', '204.0'),
              'clock 200.0s  playing  ahead ≤ 30s'
            ],
            0
          )
        ),
        null
      )
    })

    it('leaves out the single player, which is not on the clock', function () {
      // No grid tile: the single player is the snapshot's one tile.
      const readout = parseReadout(
        [
          'playing ready 4 net 2 at 29.1 seekable 0.0–5630.3 buf 24.3–96.0',
          'clock 29.1s  playing  ahead ≤ 30s'
        ],
        0
      )
      assert.equal(readout.tiles[0].name, SINGLE_PLAYER)
      assert.equal(liveEdgeSec(readout), null)
    })

    it('reads the single player from its seekable range', function () {
      const readout = parseReadout(
        ['playing ready 4 net 2 at 29.1 seekable 0.0–5630.3 buf 24.3–96.0'],
        0
      )
      assert.equal(readout.tiles[0].endSec, 5630.3)
    })

    it('is null with no clock, or with no tile giving an end', function () {
      assert.equal(
        liveEdgeSec(parseReadout([line('Primary', '1.0', '1.0', '9.0')], 0)),
        null
      )
      assert.equal(
        liveEdgeSec(
          parseReadout(
            [
              line('Primary', '1.0', '1.0', '—'),
              'clock 1.0s  playing  ahead ≤ 30s'
            ],
            0
          )
        ),
        null
      )
    })
  })
})

describe('playback probe: the readout’s trace lines', function () {
  const traced = [
    'Primary   buf 0.0s  ready 1  at 51.9  to 51.9  end 240.0  net 2  seeking  paused  ok  map hls',
    'clock 51.9s  held  ahead ≤ 30s  heard Primary  gate 1 short 3.1s',
    'trace Primary  -900 pause():hold 165.0 r4  +0 seek:exact 51.9 r1  +6 seeking 51.9 r1  +3010 reload 51.9 r1'
  ]

  it('keeps each trace line apart from the tiles and the clock, which parse as before', function () {
    const readout = parseReadout(traced, 1000)
    const plain = parseReadout(traced.slice(0, 2), 1000)
    assert.deepEqual(readout.tiles, plain.tiles)
    assert.deepEqual(readout.clock, plain.clock)
    assert.deepEqual(readout.trace, [traced[2]])
    assert.deepEqual(plain.trace, [])
  })

  it('never reads a trace line as a tile or the clock, whatever it carries', function () {
    const lookalike =
      'trace Primary  +0 seek:exact 51.9 r1  buf 3.2s  ready 4  at 9.0  to 9.0  playing  ok  clock 9.0s  playing'
    const readout = parseReadout([lookalike, 'clock 12.0s  held'], 0)
    assert.deepEqual(readout.tiles, [])
    assert.deepEqual(readout.clock, { clockSec: 12, held: true, gate: null })
    assert.deepEqual(readout.trace, [lookalike])
  })

  it('keeps the trace lines through `readoutLines`, as the scenario reads the screen, one text or a line each', function () {
    const texts = [
      'Demo Hawks 11U',
      traced[0],
      traced[1],
      // Drawn as one text, a line for each tile.
      `${traced[2]}\ntrace Second  +0 seek:held 50.0 r1`
    ]
    const lines = readoutLines(texts)
    assert.deepEqual(lines, [
      traced[0],
      traced[1],
      traced[2],
      'trace Second  +0 seek:held 50.0 r1'
    ])
    const readout = parseReadout(lines, 0)
    assert.equal(readout.tiles.length, 1)
    assert.deepEqual(readout.trace, [
      traced[2],
      'trace Second  +0 seek:held 50.0 r1'
    ])
  })

  it("reads the take's length from the tile's own end, never from a trace's numbers", function () {
    assert.equal(
      readoutEnd([
        traced[0],
        'trace Primary  +0 seek:exact 999.0 r1  end 999  seekable 0.0–999.0'
      ]),
      240
    )
  })
})
