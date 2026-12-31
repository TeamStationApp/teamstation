import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type RecapClipEvent, recapClips, type RecapClipVideo } from './clips'

const START = Date.parse('2026-04-18T18:00:00Z')
const settings = {
  lagSec: 2,
  leadSec: 5,
  leadSecByEventType: { home_run: 8 },
  mergeWithinSec: 3,
  tailSec: 5
}
/** A play tapped so many seconds after the recording began. */
const play = (
  atBatIndex: number,
  tapSec: number | null,
  over: Partial<RecapClipEvent> = {}
): RecapClipEvent => ({
  atBatIndex,
  startTime: null,
  endTime: tapSec == null ? null : new Date(START + tapSec * 1000),
  eventType: 'single',
  timeNudgeSec: 0,
  isScoringPlay: false,
  hidden: false,
  ...over
})
const scoring = (
  atBatIndex: number,
  tapSec: number,
  over: Partial<RecapClipEvent> = {}
): RecapClipEvent => play(atBatIndex, tapSec, { isScoringPlay: true, ...over })
const video = (over: Partial<RecapClipVideo> = {}): RecapClipVideo => ({
  id: 'vid_a',
  kind: 'program',
  start_at: new Date(START),
  sync_offset_sec: 0,
  duration_sec: 1000,
  ...over
})
const clip = (start: number, end: number, videoId = 'vid_a'): unknown => ({
  videoId,
  start,
  end
})
const clips = (
  events: RecapClipEvent[],
  videos: RecapClipVideo[] = [video()]
): unknown => recapClips(events, videos, settings)

describe('recap clips', function () {
  it('runs from the play’s lead to five seconds before the next scoring play', function () {
    // Given in any order; each moment is the tap less two seconds of lag.
    expect(clips([scoring(4, 302), play(1, 102), play(2, 152)])).deep.equals({
      1: clip(95, 295),
      2: clip(145, 295),
      4: clip(295, 312)
    })
  })

  it('passes over a scoring play too close to leave any time', function () {
    // At 100 and 101 seconds: the later one's cutoff, 96, is before the first.
    expect(clips([scoring(1, 102), scoring(2, 103)])).deep.equals({
      1: clip(95, 112),
      2: clip(96, 113)
    })
    // The same moment, and a cutoff at the play's own moment, are too close.
    expect(
      clips([
        scoring(1, 102),
        scoring(2, 102),
        scoring(3, 107),
        scoring(4, 202)
      ])
    ).deep.equals({
      1: clip(95, 195),
      2: clip(95, 195),
      3: clip(100, 195),
      4: clip(195, 212)
    })
  })

  it('stops with the recording, and starts no earlier than it', function () {
    expect(clips([play(1, 5), play(2, 997), scoring(3, 2002)])).deep.equals({
      1: clip(0, 1000),
      2: clip(990, 1000)
    })
  })

  it('follows each correction, and the lead of the kind of play', function () {
    expect(
      clips([play(1, 102, { timeNudgeSec: 10, eventType: 'home_run' })])
    ).deep.equals({ 1: clip(102, 122) })
    expect(
      clips([play(1, 102)], [video({ sync_offset_sec: -20 })])
    ).deep.equals({ 1: clip(75, 92) })
    // With no tap, when it began.
    expect(
      clips([play(1, null, { startTime: new Date(START + 102_000) })])
    ).deep.equals({ 1: clip(95, 112) })
  })

  it('has none for a play nobody can be shown', function () {
    expect(
      clips([
        // Before the recording, after it, never timed, and hidden.
        play(1, 1),
        play(2, 1100),
        play(3, null),
        play(4, 300, { hidden: true }),
        // The "Game over" row, which also ends no other play's clip.
        play(5, 502),
        scoring(6, 552, { eventType: 'final_score' })
      ])
    ).deep.equals({ 5: clip(495, 512) })
    // A hidden scoring play is still when the score changed.
    expect(
      clips([play(1, 102), scoring(2, 202, { hidden: true })])
    ).deep.equals({ 1: clip(95, 195) })
    expect(clips([play(1, 102)], [])).deep.equals({})
    expect(clips([play(1, 102)], [video({ start_at: null })])).deep.equals({})
    // The play is the recording's very last moment, and has no lead.
    expect(
      recapClips([play(1, 102)], [video({ duration_sec: 100 })], {
        ...settings,
        leadSec: 0
      })
    ).deep.equals({})
  })

  it('takes a play from the program file, then by kind, then by id, however they come', function () {
    const program = video({ id: 'vid_z', duration_sec: 150 })
    const live = video({ id: 'vid_b', kind: 'live' })
    const live2 = video({ id: 'vid_c', kind: 'live' })
    const angle = video({ id: 'vid_d', kind: 'angle' })
    for (const videos of [
      [live, live2, program, angle],
      [angle, program, live2, live],
      [live2, angle, live, program]
    ])
      // The second play is after the program file ends.
      expect(clips([play(1, 102), play(2, 202)], videos)).deep.equals({
        1: clip(95, 112, 'vid_z'),
        2: clip(195, 212, 'vid_d')
      })
    expect(clips([play(1, 102)], [live2, live])).deep.equals({
      1: clip(95, 112, 'vid_b')
    })
    // A length nobody has read yet cuts nothing off.
    expect(clips([play(1, 5002)], [video({ duration_sec: null })])).deep.equals(
      { 1: clip(4995, 5012) }
    )
  })
})
