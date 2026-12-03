import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  clockSeconds,
  holdMs,
  landedReads,
  newestEvent,
  playbackEvents,
  type PlayPoint,
  reportedBounds,
  type ReportedEvent,
  reportedPositions,
  shownPlayhead,
  stretchBounds,
  tells,
  timed,
  trackOf,
  type TransportNode,
  transportOf,
  watchWindow
} from './watchWindow'

const at = (
  after: number,
  by: number,
  playhead?: [number, number]
): PlayPoint => ({
  after,
  by,
  ...(playhead == null ? {} : { playhead })
})

describe('watchWindow', () => {
  it('times a step on the given clock', async () => {
    const clock = [100, 350]
    const step = await timed(
      async () => 'done',
      () => clock.shift() ?? 0
    )
    expect(step).deep.equals({ value: 'done', after: 100, by: 350 })
  })

  it('reads transport clocks and nothing else', () => {
    expect(clockSeconds('0:23')).equals(23)
    expect(clockSeconds('12:05')).equals(725)
    expect(clockSeconds(' 1:02:03 ')).equals(3723)
    expect(clockSeconds('Close')).equals(null)
    expect(clockSeconds('1:2')).equals(null)
    expect(shownPlayhead(20)).deep.equals([19.5, 21])
  })

  it('bounds a stretch by the clock alone when no playhead is read', () => {
    const bounds = stretchBounds([at(1000, 1500), at(9000, 9800)], 0)
    expect(bounds).deep.equals({ min: 0, max: 8800 })
  })

  it('narrows a stretch by the playhead read at its ends and inside', () => {
    // Played from a pause at 20 s, read at 26 s, ended at a pause at 30 s,
    // with slow steps around it.
    const bounds = stretchBounds(
      [
        at(0, 2000, [20, 20]),
        at(7000, 8000, [26, 26]),
        at(12_000, 15_000, [30, 30])
      ],
      0
    )
    expect(bounds).deep.equals({ min: 10_000, max: 10_000 })
  })

  it('takes the clock to a read and the playhead after it', () => {
    // Began when the viewer opened (somewhere from 0 s), read at 20 s, and
    // paused at 25 s: at most 25 s however slow the steps were, and at least
    // the 5 s seen.
    const bounds = stretchBounds(
      [
        at(0, 10_000, [0, Infinity]),
        at(30_000, 31_000, shownPlayhead(20)),
        at(40_000, 42_000, [25, 25])
      ],
      1000
    )
    expect(bounds.min).equals(4000)
    expect(bounds.max).equals(26_000)
  })

  it('bounds an open end by the clock after the last read', () => {
    // Resumed at 25 s, read at 31 s, left with nothing read after.
    const bounds = stretchBounds(
      [at(0, 1000, [25, 25]), at(8000, 9000, [31, 31]), at(10_000, 12_000)],
      500
    )
    expect(bounds.min).equals(6000)
    expect(bounds.max).equals(6000 + 4000 + 500)
  })

  it('needs a start and an end', () => {
    expect(() => stretchBounds([at(0, 1)])).to.throw('a start and an end')
  })

  it('adds stretches, and tells time that would show from time that would not', () => {
    const window = watchWindow([
      { min: 19_000, max: 22_000 },
      { min: 5000, max: 9000 }
    ])
    expect(window).deep.equals({ min: 24_000, max: 31_000 })
    expect(tells(window, 7001)).equals(true)
    expect(tells(window, 7000)).equals(false)
  })

  it('holds for a quarter of the play or the width, whichever is longer', () => {
    expect(holdMs([{ min: 20_000, max: 22_000 }], 1, 0)).equals(5000)
    // One stretch of two, 9 s wide: each is taken to be up to 18 s wide.
    expect(holdMs([{ min: 20_000, max: 29_000 }], 2, 1000)).equals(37_000)
    expect(
      holdMs(
        [
          { min: 19_000, max: 21_000 },
          { min: 5000, max: 9000 }
        ],
        4,
        0
      )
    ).equals(32_000)
    expect(() => holdMs([], 2)).to.throw('after some play')
  })

  it('keeps the reads after a seek from the first that shows it landed', () => {
    const before = at(0, 1000, [34.5, 36])
    const reads = [
      at(3000, 3500, [35.5, 37]),
      at(4000, 4500, [53.5, 55]),
      at(6000, 6500, [55.5, 57])
    ]
    expect(landedReads(reads, before)).deep.equals(reads.slice(1))
    expect(landedReads(reads.slice(0, 1), before)).deep.equals([])
    expect(landedReads(reads, at(0, 1000))).deep.equals([])
  })

  it('finds the playhead and the length beside the track', () => {
    const root: TransportNode = {
      children: [
        { text: '0:42', bounds: { x: 10, y: 10, width: 30, height: 16 } },
        {
          children: [
            { text: '0:23', bounds: { x: 8, y: 700, width: 30, height: 16 } },
            {
              text: 'Position in the game',
              bounds: { x: 44, y: 696, width: 280, height: 24 }
            },
            { text: '1:00', bounds: { x: 330, y: 700, width: 30, height: 16 } }
          ]
        }
      ]
    }
    expect(transportOf(root)).deep.equals({
      at: 23,
      length: 60,
      track: { x: 44, y: 696, width: 280, height: 24 }
    })
  })

  it('finds an Android seek bar, and nothing when the transport is hidden', () => {
    const shown: TransportNode = {
      children: [
        { text: '0:05', bounds: { x: 8, y: 700, width: 30, height: 16 } },
        {
          type: 'android.widget.SeekBar',
          bounds: { x: 44, y: 696, width: 280, height: 24 }
        },
        { text: '1:00', bounds: { x: 330, y: 700, width: 30, height: 16 } }
      ]
    }
    expect(transportOf(shown)?.at).equals(5)
    expect(trackOf(shown)?.width).equals(280)
    expect(trackOf({ children: [{ text: '0:05' }] })).equals(null)
    expect(
      transportOf({
        children: [
          { text: '0:05', bounds: { x: 8, y: 700, width: 30, height: 16 } }
        ]
      })
    ).equals(null)
    expect(
      transportOf({ children: [shown.children?.[1] ?? {}] }),
      'a track without its clocks'
    ).equals(null)
  })

  it('reads the stored playback events in order, without progress', () => {
    const row = (
      event: string,
      pos?: unknown
    ): { event_name: string; properties: Record<string, unknown> } => ({
      event_name: event,
      properties: pos === undefined ? {} : { pos, ms: 100 }
    })
    const events = playbackEvents([
      row('video_started', 0.2),
      row('watch_progress', 20.4),
      row('video_paused', 20.4),
      row('video_buffering_started', 20.4),
      row('video_seeked'),
      row('video_resumed', '20.4')
    ])
    expect(events).deep.equals([
      { event: 'video_started', pos: 0.2 },
      { event: 'video_paused', pos: 20.4 },
      { event: 'video_resumed', pos: 20.4 }
    ])
    expect(newestEvent(events)?.event).equals('video_resumed')
    expect(newestEvent([])).equals(undefined)
  })

  it('finds the phone scenario’s turns in the stored playback', () => {
    const one = (event: string, pos: number): ReportedEvent => ({
      event,
      pos
    })
    const turns = [
      one('video_started', 0.1),
      one('video_paused', 20.3),
      one('video_resumed', 20.3),
      // The app's own pause and resume while away.
      one('video_paused', 27.9),
      one('video_resumed', 27.9),
      one('video_paused', 34.2),
      one('video_seeked', 50.0),
      one('video_seeked', 50.0),
      one('video_resumed', 49.6),
      one('video_completed', 60.0)
    ]
    expect(reportedPositions(turns)).deep.equals({
      started: 0.1,
      paused: 20.3,
      resumed: 20.3,
      beforeSeek: 34.2,
      seeked: 50.0,
      resumedAfterSeek: 49.6,
      completed: 60.0
    })
    expect(() => reportedPositions(turns.slice(0, 3))).to.throw('no completion')
    expect(() =>
      reportedPositions([
        one('video_started', 0),
        one('video_paused', 20),
        one('video_resumed', 20),
        one('video_seeked', 50),
        one('video_resumed', 50),
        one('video_completed', 60)
      ])
    ).to.throw('no pause between the resume and the seek')
  })

  it('bounds a stretch by reported positions, less time away, within the clock', () => {
    expect(reportedBounds(20, 34, 30_000, 0, 1, 0)).deep.equals({
      min: 13_000,
      max: 15_000
    })
    // Away for 9 s: the playhead may have moved that much uncounted.
    expect(reportedBounds(20, 34, 30_000, 9000, 1, 500)).deep.equals({
      min: 4000,
      max: 15_500
    })
    // The runner's clock says less than the positions do.
    expect(reportedBounds(0, 20, 12_000, 0, 1, 0)).deep.equals({
      min: 19_000,
      max: 19_000
    })
  })
})
