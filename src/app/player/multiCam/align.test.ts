import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { WallAnchor } from '../../../common/wallTimeline'
import { LIVE_DELAY_SEC } from '../liveDelay'
import type { AngleVideo } from '../wallClock'
import { fromAnchors } from '../wallMapping'
import {
  correctionFor,
  endFor,
  everythingEnded,
  farSideOfHole,
  type FootageSeen,
  footageSeen,
  hasStalled,
  hasStopped,
  holdExpired,
  isFinished,
  isOurSilence,
  joinBrings,
  joinLeadSec,
  LANDING_JOIN_SEC,
  LANDING_MS,
  landingStep,
  LIVE_OPEN_WAIT_MS,
  liveOpeningMs,
  masterOf,
  NUDGE_LIMIT,
  nudgeRate,
  type Placeable,
  SEEKABLE_SLACK_SEC,
  STOPPED_MS,
  worthCorrecting
} from './align'

const at = (
  startAt: string | null,
  durationSec: number | null = 3600,
  syncOffsetSec = 0
): AngleVideo => ({ startAt, syncOffsetSec, durationSec })

const wall = (iso: string): number => Date.parse(iso)

describe('keeping the tiles on one moment', function () {
  const video = at('2026-05-01T18:00:00.000Z')

  it('holds a tile that is already there', function () {
    const correction = correctionFor({
      wallMs: wall('2026-05-01T18:10:00.000Z'),
      follower: { video, atSec: 600.02 }
    })
    expect(correction.kind).equals('hold')
  })

  it('seeks a tile that is out by more than the tolerance', function () {
    const correction = correctionFor({
      wallMs: wall('2026-05-01T18:10:00.000Z'),
      follower: { video, atSec: 590 }
    })
    expect(correction).deep.equals({ kind: 'seek', toSec: 600 })
  })

  it('parks a camera that was not running yet', function () {
    const late = at('2026-05-01T18:30:00.000Z')
    const correction = correctionFor({
      wallMs: wall('2026-05-01T18:10:00.000Z'),
      follower: { video: late, atSec: 0 }
    })
    expect(correction).deep.equals({ kind: 'park', reason: 'beforeStart' })
  })

  it('believes the file about its own length, not the row', function () {
    // A real recording here declares 7344 seconds and holds 7337.9. Waiting
    // for the declared end means waiting for a moment that never arrives.
    const overstated = at('2026-05-01T18:00:00.000Z', 7344)
    const correction = correctionFor({
      wallMs: wall('2026-05-01T20:02:21.000Z'),
      follower: { video: overstated, atSec: 7337, mediaSec: 7337.9 }
    })
    expect(correction).deep.equals({ kind: 'park', reason: 'afterEnd' })
  })

  it('parks a camera that had already stopped', function () {
    const short = at('2026-05-01T18:00:00.000Z', 300)
    const correction = correctionFor({
      wallMs: wall('2026-05-01T18:10:00.000Z'),
      follower: { video: short, atSec: 300 }
    })
    expect(correction).deep.equals({ kind: 'park', reason: 'afterEnd' })
  })

  it('leaves a recording it cannot place alone', function () {
    const correction = correctionFor({
      wallMs: wall('2026-05-01T18:10:00.000Z'),
      follower: { video: at(null), atSec: 12 }
    })
    expect(correction.kind).equals('hold')
  })

  it('allows for a recording own clock correction', function () {
    const corrected = at('2026-05-01T18:00:00.000Z', 3600, 5)
    const correction = correctionFor({
      wallMs: wall('2026-05-01T18:10:00.000Z'),
      follower: { video: corrected, atSec: 0 }
    })
    expect(correction).deep.equals({ kind: 'seek', toSec: 605 })
  })
})

describe('the end of what a recording holds', function () {
  it('is its media, less the slack an element stops short by', function () {
    expect(endFor(7337.9)).equals(7337.65)
    expect(endFor(null)).equals(null)
  })

  it('counts a tile finished when it says so itself', function () {
    expect(isFinished({ ended: true, atSec: 12, mediaSec: 7337.9 })).equals(
      true
    )
  })

  it('counts one finished that stopped a fraction short and said nothing', function () {
    // The case that wedged the clock twice: an element that stops 0.16 s from
    // its own last frame and never fires `ended`.
    expect(
      isFinished({ ended: false, atSec: 7337.74, mediaSec: 7337.9 })
    ).equals(true)
  })

  it('leaves a live recording unfinished, having no end to reach', function () {
    expect(isFinished({ ended: false, atSec: 99999, mediaSec: null })).equals(
      false
    )
  })

  it('agrees with the parking rule about the same moment', function () {
    // The two questions — has it finished, and does the take still expect a
    // picture from it — must answer the same way, or the clock waits for a
    // tile that has nothing left to give.
    const video = at('2026-05-01T18:00:00.000Z', 7344)
    const mediaSec = endFor(7337.9)
    const wallMs = Date.parse('2026-05-01T18:00:00.000Z') + 7337.8 * 1000
    expect(
      correctionFor({ wallMs, follower: { video, atSec: 7337.8, mediaSec } })
    ).deep.equals({ kind: 'park', reason: 'afterEnd' })
    expect(
      isFinished({ ended: false, atSec: 7337.8, mediaSec: 7337.9 })
    ).equals(true)
  })
})

describe('which tile the others follow', function () {
  const tiles = (): Placeable[] => [
    { id: 'short', video: at('2026-05-01T18:00:00.000Z', 600), playable: true },
    { id: 'long', video: at('2026-05-01T18:00:00.000Z', 6000), playable: true },
    { id: 'lost', video: at(null, 9000), playable: true }
  ]

  it('is the longest that can be placed on the clock', function () {
    expect(masterOf(tiles())).equals('long')
  })

  it('never a tile with no start, however long it is', function () {
    const only = [{ id: 'lost', video: at(null, 9000), playable: true }]
    expect(masterOf(only)).equals(null)
  })

  it('hands over when the master ends', function () {
    const after = tiles().map(tile =>
      tile.id === 'long' ? { ...tile, ended: true } : tile
    )
    expect(masterOf(after)).equals('short')
  })

  it('prefers a live tile, which has no length to beat', function () {
    const withLive = [
      ...tiles(),
      {
        id: 'live',
        video: at('2026-05-01T18:00:00.000Z', null),
        playable: true
      }
    ]
    expect(masterOf(withLive)).equals('live')
  })

  it('is whichever tile the viewer is listening to', function () {
    // Never corrected, so its sound never breaks.
    expect(masterOf(tiles(), 'short')).equals('short')
  })

  it('falls back to the longest when the sound is on a tile it cannot be', function () {
    const ended = tiles().map(tile =>
      tile.id === 'short' ? { ...tile, ended: true } : tile
    )
    expect(masterOf(ended, 'short')).equals('long')
    // And a tile with no start cannot hold the clock, sound or not.
    expect(masterOf(tiles(), 'lost')).equals('long')
    expect(masterOf(tiles(), 'gone')).equals('long')
  })

  it('says when there is nothing left rather than parking in silence', function () {
    const ended = tiles().map(tile => ({ ...tile, ended: true }))
    expect(everythingEnded(ended)).equals(true)
    expect(everythingEnded(tiles())).equals(false)
    expect(everythingEnded([])).equals(false)
  })
})

describe('a stall, by what has been drawn', function () {
  const base = { paused: false, progressed: false, unchangedForMs: 300 }

  it('is a tile that is meant to be playing and is drawing nothing', function () {
    expect(hasStalled(base)).equals(true)
  })

  it('is not a pause the viewer asked for', function () {
    expect(hasStalled({ ...base, paused: true })).equals(false)
  })

  it('is not a tile that is putting pictures up', function () {
    expect(hasStalled({ ...base, progressed: true })).equals(false)
  })

  it('is not a stumble, until it has gone on', function () {
    expect(hasStalled({ ...base, unchangedForMs: 100 })).equals(false)
    expect(holdExpired(500)).equals(false)
    expect(holdExpired(2500)).equals(true)
  })

  it('is not fooled by the clock the alignment moves itself', function () {
    // A starved tile is seeked forward by the view on every tick, so its
    // position changes while nothing at all is drawn.
    expect(
      hasStalled({ paused: false, progressed: false, unchangedForMs: 1000 })
    ).equals(true)
  })
})

describe('telling our own doing from a tile that has stopped', function () {
  it('forgives the silence just after this view moved it', function () {
    expect(isOurSilence(10_000, 9_400)).equals(true)
  })

  it('stops forgiving it, so a stall can be seen at all', function () {
    // The amnesty has to end. A starved tile is exactly the one the alignment
    // keeps seeking, so an unbounded forgiveness means its stall is wiped on
    // every tick and the view never drops it or says anything.
    expect(isOurSilence(10_000, 8_000)).equals(false)
    expect(isOurSilence(10_000, undefined)).equals(false)
  })

  it('does not chase the drift of a tile that has nothing to show', function () {
    expect(worthCorrecting(1, 0.4)).equals(false)
    expect(worthCorrecting(1, 1.2)).equals(false)
  })

  it('still sends that tile somewhere else entirely', function () {
    // A scrub, or coming back from the end of its own recording: a new place
    // to buffer rather than a nudge it cannot act on.
    expect(worthCorrecting(1, -3544)).equals(true)
    expect(worthCorrecting(0, 120)).equals(true)
  })

  it('moves a tile that has pictures, however small the correction', function () {
    expect(worthCorrecting(2, 0.2)).equals(true)
    expect(worthCorrecting(4, 0.2)).equals(true)
  })
})

describe('bringing a phone tile back by speed', function () {
  it('runs at normal speed within the tolerance', function () {
    expect(nudgeRate(0)).equals(1)
    expect(nudgeRate(0.08)).equals(1)
    expect(nudgeRate(-0.1)).equals(1)
  })

  it('runs faster when behind and slower when ahead, in proportion', function () {
    expect(nudgeRate(0.5)).closeTo(1.1, 1e-9)
    expect(nudgeRate(-0.25)).closeTo(0.95, 1e-9)
  })

  it('never moves the speed further than the limit', function () {
    expect(nudgeRate(1)).equals(1 + NUDGE_LIMIT)
    expect(nudgeRate(-3)).equals(1 - NUDGE_LIMIT)
  })
})

describe('the moment a live grid opens on', function () {
  it('has none until a live tile has a picture', function () {
    expect(liveOpeningMs([], 0)).equals(null)
    expect(liveOpeningMs([null, null], 60_000)).equals(null)
  })

  it('is 45 s behind the newest footage of the slowest tile (U25)', function () {
    expect(liveOpeningMs([500_000, 300_000, 400_000], 0)).equals(255_000)
  })

  it('waits up to three seconds for every tile, then leaves out one that never maps (U25)', function () {
    expect(LIVE_OPEN_WAIT_MS).equals(3000)
    expect(liveOpeningMs([500_000, null], LIVE_OPEN_WAIT_MS - 1)).equals(null)
    expect(liveOpeningMs([null, 500_000], LIVE_OPEN_WAIT_MS)).equals(455_000)
  })
})

describe('the far side of a hole in a recording', function () {
  const T0 = Date.parse('2026-05-01T18:00:00.000Z')
  const on = (anchors: WallAnchor[]): AngleVideo => {
    const mapping = fromAnchors(anchors)
    return {
      startAt: new Date(T0).toISOString(),
      syncOffsetSec: 0,
      durationSec: null,
      clock: () => mapping
    }
  }

  it('waits at the first picture after a camera’s 8 s hole', function () {
    const video = on([
      [0, T0],
      [100_000, T0 + 108_000]
    ])
    expect(farSideOfHole(video, T0 + 103_000)).equals(100)
    // Within a second of it, speed closes the rest.
    expect(farSideOfHole(video, T0 + 107_500)).equals(null)
    expect(farSideOfHole(video, T0 + 99_000)).equals(null)
    expect(farSideOfHole(video, T0 + 110_000)).equals(null)
  })

  it('finds no hole at one point out of line, which the recording runs back from', function () {
    // A frame whose own clock jumped 2 s on and came back half a second
    // later: the recording shows every moment, and none is behind a hole.
    const video = on([
      [0, T0],
      [200_000, T0 + 202_000],
      [200_500, T0 + 200_500]
    ])
    for (let at = 199_000; at < 203_000; at += 100) {
      expect(farSideOfHole(video, T0 + at), `at ${at}`).equals(null)
    }
  })

  it('finds none where the timeline runs on without a gap', function () {
    const video = on(
      Array.from({ length: 300 }, (unused, index): WallAnchor => [
        index * 2000,
        T0 + index * 2000
      ])
    )
    for (let at = 0; at < 600_000; at += 777) {
      expect(farSideOfHole(video, T0 + at), `at ${at}`).equals(null)
    }
  })
})

describe('landing the tiles after a viewer’s seek', function () {
  const step = (
    errorSec: number,
    options: Partial<Parameters<typeof landingStep>[0]> = {}
  ): string =>
    landingStep({
      errorSec,
      sinceSeekMs: null,
      joinedThisSeek: false,
      mode: 'settle',
      readyState: 4,
      ...options
    })

  it('keeps the steady rule, mode for mode, when there has been no seek', function () {
    expect(step(0.1)).equals('none')
    expect(step(-0.05, { mode: 'open' })).equals('none')
    expect(step(0.6)).equals('nudge')
    expect(step(0.6, { mode: 'open' })).equals('nudge')
    expect(step(1.2)).equals('join')
    expect(step(1.2, { mode: 'open' })).equals('seek')
  })

  it('joins a tile more than half a second out while landing', function () {
    const landing = { sinceSeekMs: 2000 }
    expect(step(0.6, landing)).equals('join')
    expect(step(-0.6, landing)).equals('join')
    expect(step(0.4, landing)).equals('nudge')
    expect(step(0.05, landing)).equals('none')
  })

  it('falls back to the steady rule once the tile has been joined for this seek', function () {
    const joined = { sinceSeekMs: 2000, joinedThisSeek: true }
    expect(step(0.6, joined)).equals('nudge')
    expect(step(0.6, { ...joined, mode: 'open' })).equals('nudge')
    expect(step(1.2, joined)).equals('join')
    expect(step(1.2, { ...joined, mode: 'open' })).equals('seek')
  })

  it('closes the window at LANDING_MS', function () {
    expect(step(0.7, { sinceSeekMs: LANDING_MS })).equals('nudge')
    expect(step(0.7, { sinceSeekMs: LANDING_MS + 5000 })).equals('nudge')
    expect(step(0.7, { sinceSeekMs: LANDING_MS - 1 })).equals('join')
    // An iPhone's tiles, in step after a scrub, that drift past half a
    // second from the fifth second on: never stopped for it.
    expect(step(0.52, { sinceSeekMs: 5200 })).equals('nudge')
  })

  it('joins only strictly past LANDING_JOIN_SEC, and honours a tolerance', function () {
    const landing = { sinceSeekMs: 2000 }
    expect(step(LANDING_JOIN_SEC, landing)).equals('nudge')
    expect(step(0.3, { ...landing, toleranceSec: 0.4 })).equals('none')
    expect(step(0.45, { ...landing, toleranceSec: 0.4 })).equals('nudge')
  })

  it('never joins a starved tile it is not worth moving', function () {
    const starved = { readyState: 1 }
    expect(step(0.6, { ...starved, sinceSeekMs: 2000 })).equals('nudge')
    expect(step(1.2, starved)).equals('seek')
    expect(step(3.5, starved)).equals('join')
  })

  it('joins in open while landing, rather than seeking', function () {
    const open = { sinceSeekMs: 2000, mode: 'open' as const }
    expect(step(0.6, open)).equals('join')
    expect(step(1.4, open)).equals('join')
  })
})

describe('the lead a joining tile is sent ahead by', function () {
  it('is the lead asked for when the player does not say where it ends', function () {
    expect(
      joinLeadSec({ targetSec: 100, leadSec: 1.5, seekableEndSec: null })
    ).equals(1.5)
  })

  it('is the lead asked for when there is room', function () {
    expect(
      joinLeadSec({ targetSec: 100, leadSec: 1.5, seekableEndSec: 140 })
    ).equals(1.5)
  })

  it('stops short of the seekable end, by the slack', function () {
    expect(
      joinLeadSec({ targetSec: 100, leadSec: 1.5, seekableEndSec: 101 })
    ).closeTo(1 - SEEKABLE_SLACK_SEC, 1e-9)
  })

  it('is nought at or past the end', function () {
    expect(
      joinLeadSec({ targetSec: 100, leadSec: 1.5, seekableEndSec: 100.1 })
    ).equals(0)
    expect(
      joinLeadSec({ targetSec: 100, leadSec: 1.5, seekableEndSec: 99 })
    ).equals(0)
  })
})

describe('joining again a tile its last join started late', function () {
  it('is no help where the footage gives it no longer a lead', function () {
    expect(joinBrings({ errorSec: 1.4, tookSec: 1.5, leadSec: 0.1 })).equals(
      false
    )
    // Nor a little further out than that, a look later.
    expect(joinBrings({ errorSec: 2.3, tookSec: 1.5, leadSec: 0.1 })).equals(
      false
    )
    expect(joinBrings({ errorSec: -1.4, tookSec: 1.5, leadSec: 0.1 })).equals(
      false
    )
  })

  it('helps once the lead covers what it took to load', function () {
    expect(joinBrings({ errorSec: 1.1, tookSec: 1.5, leadSec: 1.5 })).equals(
      true
    )
  })

  it('helps a tile much further out than it would start', function () {
    expect(joinBrings({ errorSec: 2.5, tookSec: 1.5, leadSec: 0.1 })).equals(
      true
    )
  })
})

describe('a live camera that has stopped sending', function () {
  const far = LIVE_DELAY_SEC * 1000 + 1
  /** A look at a camera this far behind the newest one, at this moment. */
  const look = (
    atMs: number,
    leadMs: number,
    behindMs: number
  ): FootageSeen => ({ atMs, leadMs, newestMs: leadMs - behindMs })
  const first = look(0, 500_000, far)

  it('is far behind the newest, and sent nothing while that one went on', function () {
    const later = { ...look(STOPPED_MS, 500_000 + STOPPED_MS, 0) }
    later.newestMs = first.newestMs
    expect(hasStopped(first, later)).equals(true)
    expect(hasStopped(first, { ...later, atMs: STOPPED_MS - 1 })).equals(false)
  })

  it('is not one that still sends, however far behind', function () {
    let seen = footageSeen(undefined, first)
    for (let step = 1; step <= 10; step++) {
      const next = look(step * 4000, 500_000 + step * 4000, 3 * far)
      expect(hasStopped(seen, next), `segment ${step}`).equals(false)
      seen = footageSeen(seen, next)
    }
  })

  it('is not one a few segments behind, nor one not looked at before', function () {
    const near = look(0, 500_000, 20_000)
    const later = { ...near, atMs: STOPPED_MS, leadMs: 500_000 + STOPPED_MS }
    expect(hasStopped(near, later)).equals(false)
    expect(hasStopped(undefined, look(0, 500_000, 10 * far))).equals(false)
  })

  it('is not one of several that all stand still, as in the viewer’s own outage', function () {
    expect(hasStopped(first, { ...first, atMs: 10 * STOPPED_MS })).equals(false)
    // Nor one looked at just as the newest leaps on.
    expect(hasStopped(first, { ...first, atMs: 1000, leadMs: 900_000 })).equals(
      false
    )
  })

  it('is looked at afresh once its place on the wall is worked out again', function () {
    const moved = look(1000, 500_000, far + STOPPED_MS + 1)
    expect(footageSeen(first, moved)).equals(moved)
    const wavered = look(1000, 500_000, far + 4000)
    expect(footageSeen(first, wavered)).equals(first)
  })
})
