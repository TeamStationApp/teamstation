import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type FrameRegion,
  frameTimesMs,
  lastBefore,
  LATE_START,
  latestTimeMs,
  type LineFilm,
  meanDifference,
  type PitchFrame,
  pitchFrame,
  provenBefore,
  SETTLED_MS,
  settledIndex,
  STALL_ABSENT_MS,
  stallDeadline,
  type StallVerdict,
  SWAP_MS,
  swapFrame,
  TAG_CLOSE_MS,
  withinBudget
} from './timing'

/** A crop of `size` pixels all `value`. */
const flat = (value: number, size = 4): Uint8Array =>
  new Uint8Array(size).fill(value)

describe('timing', function () {
  describe('frame times against a tap', function () {
    const times = frameTimesMs(10_000, [0, 0.5, 1, 1.5, 2, 3, 4])

    it('places each frame at the start plus its presentation time', function () {
      expect(times).deep.equals([
        10_000, 10_500, 11_000, 11_500, 12_000, 13_000, 14_000
      ])
    })

    it('finds the last frame before the tap, and none before the first', function () {
      expect(lastBefore(times, 11_200)).equals(2)
      expect(lastBefore(times, 11_000)).equals(1)
      expect(lastBefore(times, 9_000)).equals(-1)
    })

    it('takes the last frame by the settle time as settled, or the last frame', function () {
      expect(settledIndex(times, 10_200, 2500)).equals(4)
      expect(settledIndex(times, 20_000)).equals(6)
    })
  })

  it('places a frame at the latest it can have been drawn', function () {
    const pts = [0, 0.5, 1, 4]
    expect(latestTimeMs(pts, 14_200, 1)).equals(10_700)
    // An iPhone's recording runs on past its last frame.
    expect(latestTimeMs(pts, 15_700, 1, 5.5)).equals(10_700)
    expect(latestTimeMs(pts, 14_200, 1, 3)).equals(10_700)
  })

  describe('provenBefore', function () {
    // Started answered at 10 s; frames every 500 ms; stop answered at 14.2 s.
    const pts = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]
    const times = frameTimesMs(10_000, pts)

    it('takes the last frame before the tap when the stop proves it', function () {
      // The last frame (pts 4) is drawn by 14.2 s, so frame 4 (pts 2) by
      // 12.2 s: the same frame the start puts last before the tap.
      expect(provenBefore(times, pts, 14_200, 12_300)).equals(4)
      expect(lastBefore(times, 12_300)).equals(4)
    })

    it('rejects a frame whose stop-anchored time is after the tap', function () {
      // From the start, frames 0 to 4 are before 12.3 s; from the stop
      // (16 s, a recording that began 2 s late) only frame 0 is.
      expect(provenBefore(times, pts, 16_000, 12_300)).equals(0)
      expect(provenBefore(times, pts, 16_000, 12_000)).equals(-1)
    })

    it('needs a frame before the tap by its start time as well', function () {
      // The stop proves every frame early, but none is before the tap from
      // the start.
      expect(provenBefore(times, pts, 4_000, 9_000)).equals(-1)
    })

    it("places frames back from the recording's end when it runs past its last frame", function () {
      // An iPhone's recording: frames to pts 4, the screen then still, the
      // container 5.5 s long; stop answered at 15.6 s, tap at 12.3 s.
      // Anchored on the last frame, frame 4 (pts 2) reads 13.6 s, after the
      // tap, and only frame 1 is proven; on the end, it reads 12.1 s.
      expect(provenBefore(times, pts, 15_600, 12_300)).equals(1)
      expect(provenBefore(times, pts, 15_600, 12_300, 5.5)).equals(4)
    })

    it('keeps the last frame as the end when the length given is shorter', function () {
      expect(provenBefore(times, pts, 14_200, 12_300, 3)).equals(4)
      expect(provenBefore(times, pts, 16_000, 12_000, 3)).equals(-1)
    })

    it('needs one presentation time per frame time', function () {
      expect(() => provenBefore(times, pts.slice(1), 14_000, 12_000)).to.throw(
        '9 frame times for 8 presentation times'
      )
    })
  })

  describe('meanDifference', function () {
    it('is the mean absolute difference, 0 for empty crops', function () {
      expect(meanDifference(flat(10), flat(14))).equals(4)
      expect(
        meanDifference(new Uint8Array([0, 10]), new Uint8Array([10, 0]))
      ).equals(10)
      expect(meanDifference(new Uint8Array(0), new Uint8Array(0))).equals(0)
    })

    it('refuses crops of different sizes', function () {
      expect(() => meanDifference(flat(0, 2), flat(0, 3))).to.throw('size')
    })
  })

  describe('swapFrame', function () {
    // Frames every 100 ms from 0; the tap at 250 ms.
    const times = Array.from({ length: 30 }, (_, i) => i * 100)
    const region = (values: number[], mustChange = true): FrameRegion => ({
      what: 'the sheet area',
      mustChange,
      crops: values.map(value => flat(value))
    })
    const swappedFrom = (index: number): number[] =>
      times.map((_, i) => (i < index ? 0 : 100))

    it('finds the first frame after the tap that matches the settled frame', function () {
      const found = swapFrame(times, 250, [region(swappedFrom(8))])
      expect(found.index).equals(8)
      expect(found.ms).equals(550)
      expect(withinBudget(found.ms, 1000)).equals(true)
    })

    it('reads a swap drawn too late as over its budget', function () {
      const found = swapFrame(times, 250, [region(swappedFrom(20))])
      expect(found.ms).equals(1750)
      expect(withinBudget(found.ms, 1000)).equals(false)
    })

    it('says so when a region that must change did not', function () {
      const found = swapFrame(times, 250, [region(times.map(() => 5))])
      expect(found.ms).equals(undefined)
      expect(found.detail).includes('does not show the swap')
    })

    it('says so when a region was not cropped from every frame', function () {
      // Settled at frame 27 (2.5 s after the tap); 28 and 29 differ again,
      // and nothing after the tap matches until the settled frame itself.
      const values = times.map((_, i) => (i < 27 ? 0 : i === 27 ? 100 : 0))
      const found = swapFrame(times, 250, [region(values)])
      expect(found.index).equals(27)
      const none = swapFrame(times, 250, [
        region(swappedFrom(8)),
        { what: 'a plate', mustChange: false, crops: [] }
      ])
      expect(none.ms).equals(undefined)
      expect(none.detail).includes('0 crops for 30 frames')
    })

    it('compares with the proven frame, and times the frames after the tap from the start', function () {
      // Frame 0 is proven; frames 1 and 2 are before the tap only by the
      // start and are already half drawn.
      const values = times.map((_, i) => (i === 0 ? 0 : i < 8 ? 50 : 100))
      const found = swapFrame(times, 250, [region(values)], SETTLED_MS, 0)
      expect(found.index).equals(8)
      expect(found.ms).equals(550)
      expect(found.detail).includes('frame 0 was the last proven before it')
      // Against frame 2, the half-drawn frame, the same frames settle at 8
      // too, but the detail names the last frame before the tap.
      expect(swapFrame(times, 250, [region(values)]).detail).includes(
        'frame 2 was the last before it'
      )
    })

    it('answers the late-start reason when no frame is proven before the tap', function () {
      const late = swapFrame(
        times,
        250,
        [region(swappedFrom(8))],
        SETTLED_MS,
        -1
      )
      expect(late).deep.equals({ lateStart: true, detail: LATE_START })
      expect(LATE_START).equals(
        'no frame is proven before the tap: the recording started late, or its stop was answered late'
      )
    })

    it('needs frames before the tap and after it', function () {
      expect(swapFrame(times, -1, [region(swappedFrom(8))]).detail).includes(
        '0 frames before the tap'
      )
      expect(swapFrame(times, 2_850, [region(swappedFrom(8))]).detail).includes(
        '1 after'
      )
    })

    it('takes the settled frame itself when nothing before it settles', function () {
      // A flicker: odd frames lit, even dark, from the tap on.
      const values = times.map((_, i) => (i < 3 ? 0 : i % 2 === 0 ? 0 : 100))
      expect(
        swapFrame(times, 250, [region(values, false)], 2_400).index
      ).equals(4)
      const late = swapFrame(
        times,
        250,
        [
          region(values, false),
          {
            what: 'the scoreboard',
            mustChange: false,
            crops: times.map((_, i) =>
              flat(i === 29 ? 50 : i % 2 === 0 ? 0 : 100)
            )
          }
        ],
        5_000
      )
      expect(late.index).equals(29)
      expect(late.ms).equals(2650)
    })
  })

  describe('the stall deadline', function () {
    /**
     * The stall is answered at 100,000 and the tap sent there; the tap is
     * answered 300 ms later. The pitch is drawn `drawn` ms after the tap.
     */
    const at = {
      stalledAtMs: 100_000,
      tappedAtMs: 100_000,
      pitchedAtMs: 100_300
    }
    const QUIET = flat(20)
    const PITCHED = flat(45)

    /**
     * A film of frames at `frames` seconds after the tap. The recording began
     * 3 s before the tap and ends 16.5 s after it, its stop answered
     * `stopLateMs` later.
     */
    const film = (
      frames: Array<[second: number, lit: number, card?: Uint8Array]>,
      {
        stopLateMs = 0,
        beganS = -3,
        endShot = { askedAtMs: 116_300, tookMs: 100, lit: 0.9 },
        earlyShot = { askedAtMs: 109_000, tookMs: 3000, lit: 0.9 }
      }: {
        stopLateMs?: number
        beganS?: number
        endShot?: LineFilm['endShot']
        earlyShot?: LineFilm['earlyShot']
      } = {}
    ): LineFilm => ({
      ptsSeconds: frames.map(([second]) => second - beganS),
      lit: frames.map(([, lit]) => lit),
      card: frames.map(
        ([second, , card]) => card ?? (second < 0.2 ? QUIET : PITCHED)
      ),
      // Asked for 200 ms before the first moment the film can have.
      startAskedAtMs: 99_800 + beganS * 1000,
      stoppedAtMs: 116_500 + stopLateMs,
      endSeconds: 16.5 - beganS,
      endShot,
      earlyShot
    })

    const EARLY_DARK = { askedAtMs: 109_000, tookMs: 900, lit: 0.1 }
    const END_DARK = { askedAtMs: 116_300, tookMs: 100, lit: 0.1 }

    const IN_TIME: Array<[number, number]> = [
      [-3, 0],
      [-1.5, 0],
      [0.2, 0],
      [10.3, 0.1],
      [10.35, 0.9],
      [10.5, 1]
    ]

    it('holds with the line in time and the stop answered a second late', function () {
      const verdict = stallDeadline(film(IN_TIME, { stopLateMs: 1000 }), at)
      expect(verdict.absentEarly).equals(true)
      expect(verdict.shownInTime).equals(true)
      expect(verdict.unproven).equals(undefined)
      expect(verdict.pitchFrame).deep.equals({
        index: 2,
        still: 0,
        changed: 25
      })
      expect(verdict.lastWithout).deep.equals({
        index: 3,
        stall: { earliest: 10_100, latest: 11_300 },
        pitch: { earliest: 9800, latest: 11_000 }
      })
      expect(verdict.firstWith).deep.equals({
        index: 4,
        stall: { earliest: 10_150, latest: 11_350 },
        pitch: { earliest: 9850, latest: 11_050 }
      })
    })

    it('does not depend on when the recording began', function () {
      const verdict = stallDeadline(film(IN_TIME), at)
      for (const beganS of [-4, -2])
        expect(
          stallDeadline(
            film([[beganS, 0], ...IN_TIME.slice(1)], { beganS }),
            at
          )
        ).deep.equals(verdict)
      const replayed = stallDeadline(
        film([[-3, 0], [-2.999, 0], [-2.998, 0], ...IN_TIME.slice(1)]),
        at
      )
      expect(replayed.absentEarly).equals(true)
      expect(replayed.shownInTime).equals(true)
      expect(replayed.firstWith?.stall).deep.equals(verdict.firstWith?.stall)
    })

    it('is broken by a line shown early', function () {
      const verdict = stallDeadline(
        film([
          [-1, 0],
          [0.2, 0],
          [6, 0],
          [6.05, 0.9]
        ]),
        at
      )
      expect(verdict.absentEarly).equals(false)
      expect(verdict.shownInTime).equals(true)
      expect(verdict.unproven).equals(undefined)
    })

    it('is broken by a line shown late', function () {
      const verdict = stallDeadline(
        film(
          [
            [-1, 0],
            [0.2, 0],
            [14.2, 0],
            [14.25, 0.9]
          ],
          { earlyShot: EARLY_DARK }
        ),
        at
      )
      expect(verdict.absentEarly).equals(true)
      expect(verdict.shownInTime).equals(false)
      expect(verdict.unproven).equals(undefined)
    })

    it('keeps an early line a failure when the late side is unproven', function () {
      const verdict = stallDeadline(
        film([
          [-1, 0],
          [0.2, 0],
          [6.05, 0.9]
        ]),
        at,
        { shownMs: 5000 }
      )
      expect(verdict.absentEarly).equals(false)
      expect(verdict.shownInTime).equals(undefined)
      expect(verdict.unproven).includes('shows by 5000 ms')
    })

    describe('with a line in no frame', function () {
      const dark: Array<[number, number]> = [
        [-1, 0],
        [0.2, 0]
      ]

      it('is late when the screenshot past the limit is dark', function () {
        const verdict = stallDeadline(
          film(dark, { earlyShot: EARLY_DARK, endShot: END_DARK }),
          at
        )
        expect(verdict.absentEarly).equals(true)
        expect(verdict.shownInTime).equals(false)
        expect(verdict.firstWith).equals(undefined)
        expect(verdict.lastWithout).deep.equals({
          stall: { earliest: 16_300 },
          pitch: { earliest: 16_000 }
        })
        expect(verdict.detail)
          .includes('the screenshot at the end, 16300 ms or more')
          .and.includes('no first with the line')
      })

      it('is unproven when that screenshot was asked for before the limit', function () {
        const verdict = stallDeadline(
          film(dark, {
            earlyShot: EARLY_DARK,
            endShot: { ...END_DARK, askedAtMs: 113_300 }
          }),
          at
        )
        expect(verdict.absentEarly).equals(true)
        expect(verdict.shownInTime).equals(undefined)
      })

      it('is unproven when the screenshot shows the line the frames lost', function () {
        // The recording's sound runs on past the limit, after its last frame.
        const verdict = stallDeadline(film(dark, { earlyShot: EARLY_DARK }), at)
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.shownInTime).equals(undefined)
        expect(verdict.unproven).includes('the recording lost it')
      })

      it('is late when a frame past the limit is dark, though the recording then lost it', function () {
        const verdict = stallDeadline(
          film([...dark, [14.2, 0]], { earlyShot: EARLY_DARK }),
          at
        )
        expect(verdict.shownInTime).equals(false)
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.firstWith).equals(undefined)
        expect(verdict.lastWithout).deep.equals({
          index: 2,
          stall: { earliest: 14_000, latest: 14_200 },
          pitch: { earliest: 13_700, latest: 13_900 }
        })
        expect(verdict.detail).includes('last without the line: frame 2')
      })

      it('proves nothing more by a lost line: a dark frame up to the limit leaves both open', function () {
        // Drawn 13,000 ms after the pitch at the earliest, and past it at the latest.
        const verdict = stallDeadline(
          film([...dark, [13.5, 0]], { earlyShot: EARLY_DARK }),
          at
        )
        expect(verdict.lastWithout?.pitch).deep.equals({
          earliest: 13_000,
          latest: 13_200
        })
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.shownInTime).equals(undefined)
        expect(verdict.unproven).includes('the recording lost it')
      })
    })

    it('is unproven across a gap of 3 s, early or late', function () {
      const early = stallDeadline(
        film([
          [-1, 0],
          [0.2, 0],
          [7.5, 0],
          [10.5, 0.9]
        ]),
        at
      )
      expect(early.absentEarly).equals(undefined)
      expect(early.shownInTime).equals(true)
      expect(early.unproven).includes('absent until 9000 ms')
      const late = stallDeadline(
        film([
          [-1, 0],
          [0.2, 0],
          [10.6, 0],
          [13.6, 0.9]
        ]),
        at
      )
      expect(late.absentEarly).equals(true)
      expect(late.shownInTime).equals(undefined)
      expect(late.unproven).includes('shows by 13000 ms')
    })

    it('is unproven by a first frame with the line on either side of a limit', function () {
      // The stop is answered a second late, so each frame spans 1.2 s.
      const early = stallDeadline(
        film(
          [
            [-1.5, 0],
            [0.2, 0],
            [8.85, 0],
            [8.9, 0.9]
          ],
          { stopLateMs: 1000 }
        ),
        at
      )
      expect(early.firstWith?.stall).deep.equals({
        earliest: 8700,
        latest: 9900
      })
      expect(early.absentEarly).equals(undefined)
      expect(early.shownInTime).equals(true)
      const late = stallDeadline(
        film(
          [
            [-1.5, 0],
            [0.2, 0],
            [12.95, 0],
            [13, 0.9]
          ],
          { stopLateMs: 1000, earlyShot: EARLY_DARK }
        ),
        at
      )
      expect(late.firstWith?.pitch).deep.equals({
        earliest: 12_500,
        latest: 13_700
      })
      expect(late.absentEarly).equals(true)
      expect(late.shownInTime).equals(undefined)
    })

    describe('with no frame for 2 s before the line', function () {
      const GAP: Array<[number, number]> = [
        [-1, 0],
        [0.2, 0],
        [8.3, 0],
        [10.3, 0.9],
        [10.5, 1]
      ]
      const dark = EARLY_DARK

      it('holds when the early screenshot is dark', function () {
        const verdict = stallDeadline(film(GAP, { earlyShot: dark }), at)
        expect(verdict.absentEarly).equals(true)
        expect(verdict.shownInTime).equals(true)
        expect(verdict.unproven).equals(undefined)
        expect(verdict.lastWithout).deep.equals({
          stall: { earliest: 9000 },
          pitch: { earliest: 8700 }
        })
        expect(verdict.detail)
          .includes('last without the line: frame 2, 8100 to 8300 ms')
          .and.includes('the early screenshot, 9000 ms or more')
      })

      it('is unproven when it was asked for too soon, or is lit', function () {
        for (const earlyShot of [
          { ...dark, askedAtMs: 108_999 },
          { ...dark, lit: 0.9 }
        ]) {
          const verdict = stallDeadline(film(GAP, { earlyShot }), at)
          expect(verdict.absentEarly).equals(undefined)
          expect(verdict.shownInTime).equals(true)
          expect(verdict.unproven).includes('absent until 9000 ms')
        }
      })

      it('is broken when a frame proves the line early all the same', function () {
        const verdict = stallDeadline(
          film(
            [
              [-1, 0],
              [0.2, 0],
              [6, 0],
              [6.05, 0.9],
              [10.5, 1]
            ],
            { earlyShot: dark }
          ),
          at
        )
        expect(verdict.absentEarly).equals(false)
      })

      it('is unproven when the line goes away in a later frame', function () {
        const verdict = stallDeadline(
          film(
            [
              [-1, 0],
              [0.2, 0],
              [7.2, 0],
              [9.2, 0.9],
              [9.3, 0],
              [10.5, 1]
            ],
            { earlyShot: dark }
          ),
          at
        )
        expect(verdict.lastWithout?.index).equals(2)
        expect(verdict.absentEarly).equals(undefined)
      })

      it('is unproven when the line has gone by the screenshot at the end', function () {
        const verdict = stallDeadline(
          film(GAP, { earlyShot: dark, endShot: END_DARK }),
          at
        )
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.shownInTime).equals(true)
        expect(verdict.lastWithout?.index).equals(2)
      })

      it('is unproven when a frame had the line before it was asked for', function () {
        // The line is drawn 9,300 ms after the stall at the latest.
        const verdict = stallDeadline(
          film([...GAP.slice(0, 3), [9.3, 0.9], [10.5, 1]], {
            earlyShot: { ...dark, askedAtMs: 109_301 }
          }),
          at
        )
        expect(verdict.firstWith?.stall.latest).equals(9300)
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.lastWithout?.index).equals(2)
      })

      it('changes nothing where the frames prove it themselves', function () {
        expect(
          stallDeadline(film(IN_TIME, { earlyShot: dark }), at)
        ).deep.equals(stallDeadline(film(IN_TIME), at))
      })

      it('changes nothing on the late side', function () {
        const late: Array<[number, number]> = [
          [-1, 0],
          [0.2, 0],
          [10.6, 0],
          [13.6, 0.9]
        ]
        const verdict = stallDeadline(
          film(late, { earlyShot: { ...dark, askedAtMs: 113_400 } }),
          at
        )
        expect(verdict.absentEarly).equals(true)
        expect(verdict.shownInTime).equals(undefined)
      })
    })

    it('has no frame without the line when the first one shows it', function () {
      const verdict = stallDeadline(
        film([
          [-1, 0.9],
          [0.2, 0.9],
          [15, 0.9]
        ]),
        at,
        {
          absentMs: -5000
        }
      )
      expect(verdict.lastWithout).equals(undefined)
      expect(verdict.absentEarly).equals(undefined)
      expect(verdict.detail).includes('no last without the line')
    })

    it('holds at its edges', function () {
      const verdict = stallDeadline(
        film([
          [-1, 0],
          [0.2, 0],
          [9.2, 0],
          [13.3, 0.9]
        ]),
        at
      )
      expect(verdict.lastWithout?.stall.earliest).equals(9000)
      expect(verdict.firstWith?.pitch.latest).equals(13_000)
      expect(verdict.absentEarly).equals(true)
      expect(verdict.shownInTime).equals(true)
    })

    it('takes a share of exactly a half for no line', function () {
      const verdict = stallDeadline(
        film([
          [-1, 0],
          [0.2, 0],
          [10.3, 0.5],
          [10.35, 0.51]
        ]),
        at
      )
      expect(verdict.firstWith?.index).equals(3)
    })

    it('names both frames and both limits', function () {
      expect(stallDeadline(film(IN_TIME), at).detail)
        .includes("the pitch's first frame is 2 of 6, its undo card 25.0")
        .and.includes('last without the line: frame 3, 10100 to 10300 ms')
        .and.includes('first with the line: frame 4, 10150 to 10350 ms')
        .and.includes('absent until 9000 ms after the stall')
        .and.includes('shown by 13000 ms after the pitch')
    })

    describe('whatever was seen of the pitch, the line and the screenshots', function () {
      type Answer = boolean | undefined
      interface Row {
        what: string
        frames: Array<[second: number, lit: number]>
        /** What the early screenshot and the one at the end show. */
        lit: [early: boolean, end: boolean]
        want: [absentEarly: Answer, shownInTime: Answer]
        /** The same without the pitch's first frame. */
        noPitch?: [absentEarly: Answer, shownInTime: Answer]
        why?: string
        /** When the last screenshot was asked for and answered. */
        endShot?: { askedAtMs: number; tookMs: number }
      }
      const open: [Answer, Answer] = [undefined, undefined]
      const LEAD: Array<[number, number]> = [
        [-3, 0],
        [-1, 0],
        [0.2, 0]
      ]
      const BOTH: Array<[boolean, boolean]> = [
        [false, false],
        [false, true],
        [true, false],
        [true, true]
      ]
      const LOST = 'the recording lost it'
      const NO_FRAME = 'no frame shows the line and a screenshot does'
      const rows: Row[] = [
        // No frame has the line.
        {
          what: 'no line anywhere',
          frames: LEAD,
          lit: [false, false],
          want: [true, false]
        },
        ...BOTH.slice(1).map((lit): Row => ({
          what: 'a line only a screenshot shows',
          frames: LEAD,
          lit,
          want: open,
          why: NO_FRAME
        })),
        {
          what: 'no line anywhere, a dark frame past the late limit',
          frames: [...LEAD, [14.2, 0]],
          lit: [false, false],
          want: [true, false]
        },
        {
          what: 'a dark frame past the late limit and a line only at the end',
          frames: [...LEAD, [14.2, 0]],
          lit: [false, true],
          want: [undefined, false],
          why: NO_FRAME
        },
        // The early screenshot, answered at 9.9 s, had the line before it.
        ...[true, false].map((end): Row => ({
          what: 'a dark frame past the late limit, after a lit screenshot',
          frames: [...LEAD, [14.2, 0]],
          lit: [true, end],
          want: open,
          why: NO_FRAME
        })),
        // The film was lit before the stall: nothing is proven, whatever
        // the later frames and the screenshots show.
        ...BOTH.flatMap((lit): Row[] =>
          (
            [
              ['gone before the stall', [...LEAD, [10.3, 0], [10.35, 0.9]]],
              ['and no line after it', LEAD],
              ['and a line too early', [...LEAD, [3, 0.9]]],
              ['and a line too late', [...LEAD, [14.2, 0], [14.25, 0.9]]]
            ] as Array<[string, Array<[number, number]>]>
          ).map(([what, frames]) => ({
            what: `a notice up before the stall, ${what}`,
            frames: [[-3, 0], [-2, 0.9], ...frames.slice(1)],
            lit,
            want: open,
            why: 'was up before the link stalled'
          }))
        ),
        // A frame after the stall has it.
        ...BOTH.map((lit): Row => ({
          what: 'a line too early',
          frames: [...LEAD, [3, 0], [3.05, 0.9]],
          lit,
          want: [false, true],
          noPitch: [false, undefined]
        })),
        ...BOTH.slice(0, 2).map((lit): Row => ({
          what: 'a line in time, last without it past the early limit',
          frames: [...LEAD, [10.3, 0], [10.35, 0.9]],
          lit,
          want: [true, true]
        })),
        // Seen by 9.9 s and not drawn at 10.1 s: a line had come and gone.
        ...BOTH.slice(2).map((lit): Row => ({
          what: 'a line in time, last without it past the early limit, after a lit screenshot',
          frames: [...LEAD, [10.3, 0], [10.35, 0.9]],
          lit,
          want: [undefined, true],
          why: LOST
        })),
        // No frame for 2 s before it: only a line that stays lets a dark early
        // screenshot stand in for one.
        ...BOTH.map((lit): Row => ({
          what: 'a line in time, last without it before the early limit',
          frames: [...LEAD, [8.3, 0], [10.35, 0.9]],
          lit,
          want: [!lit[0] && lit[1] ? true : undefined, true],
          why: !lit[0] && lit[1] ? undefined : 'absent until 9000 ms'
        })),
        // Drawn 13,000 ms after the pitch at the earliest, past it at the latest.
        ...BOTH.slice(0, 2).map((lit): Row => ({
          what: 'a last frame without the line on either side of the late limit, the line after it',
          frames: [...LEAD, [13.5, 0], [13.55, 0.9]],
          lit,
          want: [true, undefined],
          why: 'shows by 13000 ms'
        })),
        ...BOTH.slice(2).map((lit): Row => ({
          what: 'a last frame without the line on either side of the late limit, the line after it, after a lit screenshot',
          frames: [...LEAD, [13.5, 0], [13.55, 0.9]],
          lit,
          want: open,
          why: LOST
        })),
        ...BOTH.map((lit): Row => ({
          what: 'a last frame without the line before the late limit, the line after it',
          frames: [...LEAD, [8.3, 0], [13.6, 0.9]],
          lit,
          want: [!lit[0] && lit[1] ? true : undefined, undefined],
          why: 'shows by 13000 ms'
        })),
        // Drawn 8,900 ms after the stall at the earliest, 9,100 at the latest.
        ...BOTH.map((lit): Row => ({
          what: 'a first frame with the line on either side of the early limit',
          frames: [...LEAD, [9.05, 0], [9.1, 0.9]],
          lit,
          want: [!lit[0] && lit[1] ? true : undefined, true],
          why: !lit[0] && lit[1] ? undefined : 'absent until 9000 ms'
        })),
        // The last screenshot, answered at 16.2 s, came before the last frame.
        ...BOTH.slice(1).map((lit): Row => ({
          what: 'a dark frame after the last screenshot',
          frames: [...LEAD, [16.5, 0]],
          endShot: { askedAtMs: 116_000, tookMs: 200 },
          lit,
          want: open,
          why: NO_FRAME
        })),
        ...BOTH.slice(0, 2).map((lit): Row => ({
          what: 'a line too late',
          frames: [...LEAD, [14.2, 0], [14.25, 0.9]],
          lit,
          want: [true, false]
        })),
        ...BOTH.slice(2).map((lit): Row => ({
          what: 'a line too late, after a lit screenshot',
          frames: [...LEAD, [14.2, 0], [14.25, 0.9]],
          lit,
          want: open,
          why: LOST
        }))
      ]
      for (const {
        what,
        frames,
        lit,
        want,
        noPitch = open,
        why,
        endShot = END_DARK
      } of rows)
        for (const pitched of [true, false])
          it(`${what}; the early screenshot ${lit[0] ? 'lit' : 'dark'}, the last ${lit[1] ? 'lit' : 'dark'}; the pitch ${pitched ? 'found' : 'not found'}`, function () {
            const verdict = stallDeadline(
              film(
                frames.map(([second, share]) => [
                  second,
                  share,
                  second < 0.2 || !pitched ? QUIET : PITCHED
                ]),
                {
                  earlyShot: { ...EARLY_DARK, lit: lit[0] ? 0.9 : 0 },
                  endShot: { ...endShot, lit: lit[1] ? 0.9 : 0 }
                }
              ),
              at
            )
            expect([verdict.absentEarly, verdict.shownInTime]).deep.equals(
              pitched ? want : noPitch
            )
            // Which frame comes after a screenshot is known by the pitch alone.
            if (
              why != null &&
              (pitched || why.includes('up before') || why === NO_FRAME)
            )
              expect(verdict.unproven).includes(why)
            if (!pitched)
              expect(verdict.unproven).includes(
                'the pitch never changed the undo card'
              )
          })
    })

    it('says when an early line came without the first frame of the pitch', function () {
      const verdict = stallDeadline(
        film([
          [-1, 0, flat(30)],
          [-0.5, 0, QUIET],
          [3, 0],
          [3.05, 0.9]
        ]),
        at
      )
      expect(verdict.absentEarly).equals(false)
      expect(verdict.shownInTime).equals(undefined)
      expect(verdict.pitchFrame.index).equals(undefined)
      expect(verdict.unproven).includes('moved by 10.0 before the pitch')
      expect(verdict.firstWith).deep.equals({
        index: 3,
        stall: { latest: 3050 },
        pitch: { latest: 2750 }
      })
      expect(verdict.detail)
        .includes('no first frame of the pitch: the undo card moved by 10.0')
        .and.includes(
          'first with the line: frame 3, 3050 ms at the latest after the stall'
        )
    })

    describe('with a line that may have been up before the stall', function () {
      const MAY = 'may have been up before the link stalled'

      it('is unproven when the stop was answered late', function () {
        // Drawn 400 ms before the stall, and up to 600 ms after it at the latest.
        for (const pitched of [QUIET, PITCHED]) {
          const verdict = stallDeadline(
            film(
              [
                [-3, 0],
                [-2, 0],
                [-0.4, 0.9],
                [0.5, 0.9, pitched]
              ],
              { stopLateMs: 1000 }
            ),
            at
          )
          expect(verdict.firstWith?.stall.latest).equals(600)
          expect(verdict.absentEarly).equals(undefined)
          expect(verdict.shownInTime).equals(undefined)
          expect(verdict.unproven).includes(MAY)
        }
      })

      it('is unproven when the recording begins with it', function () {
        const verdict = stallDeadline(
          film(
            [
              [1, 0.9],
              [3, 0.9]
            ],
            { beganS: 1 }
          ),
          at
        )
        expect(verdict.firstWith?.stall.latest).equals(1000)
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.unproven).includes(LATE_START).and.includes(MAY)
      })

      it('is unproven when it came in frames lost across the stall', function () {
        // A notice from 1 s before the stall, in no frame until the pitch's.
        for (const pitched of [QUIET, PITCHED]) {
          const verdict = stallDeadline(
            film([
              [-3, 0],
              [0.2, 0.9, pitched],
              [3, 0.9]
            ]),
            at
          )
          expect(verdict.firstWith?.stall.latest).equals(200)
          expect(verdict.absentEarly).equals(undefined)
          expect(verdict.shownInTime).equals(undefined)
          expect(verdict.unproven).includes(MAY)
        }
      })

      it('is broken when the pitch places the last frame without it at the stall', function () {
        const shown = (tappedAtMs: number): StallVerdict =>
          stallDeadline(
            {
              ...film([
                [-1, 0],
                [0.2, 0],
                [0.25, 0.9]
              ]),
              startAskedAtMs: 0
            },
            { ...at, tappedAtMs }
          )
        expect(shown(100_000).absentEarly).equals(false)
        expect(shown(99_999).absentEarly).equals(undefined)
        expect(shown(99_999).unproven).includes(MAY)
      })

      it("is broken when the recording's start places that frame at the stall", function () {
        const shown = (startAskedAtMs: number): StallVerdict =>
          stallDeadline(
            {
              ...film([
                [-3, 0],
                [0.2, 0, QUIET],
                [0.25, 0.9, QUIET]
              ]),
              startAskedAtMs
            },
            at
          )
        expect(shown(96_800).absentEarly).equals(false)
        expect(shown(96_799).absentEarly).equals(undefined)
        expect(shown(96_799).unproven).includes(MAY)
      })
    })

    describe('with a lit screenshot beside a later frame without the line', function () {
      const LATE: Array<[number, number]> = [
        [-1, 0],
        [0.2, 0],
        [14.2, 0],
        [14.25, 0.9]
      ]

      it('still fails a late line when it may have been taken after that frame', function () {
        // Answered 14,000 ms after the stall, when the frame was drawn at the soonest.
        const shown = (tookMs: number): StallVerdict =>
          stallDeadline(
            film(LATE, { earlyShot: { askedAtMs: 109_000, tookMs, lit: 0.9 } }),
            at
          )
        expect(shown(5000).shownInTime).equals(false)
        expect(shown(4999).shownInTime).equals(undefined)
        expect(shown(4999).unproven).includes(
          'a screenshot shows the line before a frame without it'
        )
      })

      it('proves nothing by a dark frame after the one at the end', function () {
        const verdict = stallDeadline(
          film([...LATE.slice(0, 2), [16.5, 0]], {
            earlyShot: EARLY_DARK,
            endShot: { askedAtMs: 116_000, tookMs: 200, lit: 0.9 }
          }),
          at
        )
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.shownInTime).equals(undefined)
        expect(verdict.unproven).includes('the recording lost it')
      })
    })

    it('proves nothing by frames with no sure time, an early line included', function () {
      const early = film([
        [-1, 0],
        [0.2, 0],
        [3.05, 0.9]
      ])
      for (const broken of [
        { ...early, lit: early.lit.slice(1) },
        { ...early, card: early.card.slice(1) },
        { ...early, ptsSeconds: early.ptsSeconds.slice(1) },
        film([])
      ]) {
        const verdict = stallDeadline(broken, at)
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.shownInTime).equals(undefined)
        expect(verdict.unproven).match(/presentation times|no frames/)
        expect(verdict.detail).includes('no first frame of the pitch')
      }
    })

    describe('the first frame of the pitch', function () {
      const read = (...cards: number[]): PitchFrame =>
        pitchFrame(
          film(cards.map((value, i) => [i < 3 ? i - 3 : i, 0, flat(value)])),
          at.tappedAtMs
        )

      it('is the first with its card changed by more than the threshold', function () {
        expect(read(20, 20, 20, 24, 25, 40)).deep.equals({
          index: 4,
          still: 0,
          changed: 5
        })
      })

      it('allows the card to drift before the tap', function () {
        // By 1, 1, 1 and 2 of 255: 1.25 on the mean.
        const drifted = Uint8Array.from([21, 21, 21, 22])
        const found = pitchFrame(
          film([
            [-2, 0, QUIET],
            [-1, 0, drifted],
            [0.5, 0, PITCHED]
          ]),
          at.tappedAtMs
        )
        expect(found.index).equals(2)
        expect(found.still).equals(1.25)
      })

      it('is unproven with no frame proven before the tap', function () {
        const verdict = stallDeadline(
          film(IN_TIME.slice(2), { beganS: 0.2 }),
          at
        )
        expect(verdict.pitchFrame.unproven).equals(LATE_START)
        expect(verdict.unproven).equals(LATE_START)
        expect(verdict.absentEarly).equals(undefined)
        expect(verdict.shownInTime).equals(undefined)
        expect(verdict.detail).includes(LATE_START)
      })

      it('is unproven with a card that moved before the tap', function () {
        const found = read(30, 20, 20, 45, 45)
        expect(found.index).equals(undefined)
        expect(found.still).equals(10)
        expect(found.unproven).includes('moved by 10.0 before the pitch')
      })

      it('is unproven with a card that never changes', function () {
        const found = read(20, 20, 20, 24, 24)
        expect(found.index).equals(undefined)
        expect(found.unproven).includes('differs by 4.0 at most')
        expect(read(20, 20, 20).unproven).includes('differs by 0.0 at most')
      })

      it('is unproven with a card that changes back', function () {
        const found = read(20, 20, 20, 45, 22)
        expect(found.index).equals(undefined)
        expect(found.changed).equals(25)
        expect(found.unproven).includes('went back to within 2.0')
      })

      it('is unproven with a share, a crop or a time too many, or no frames', function () {
        const whole = film(IN_TIME)
        for (const broken of [
          { ...whole, lit: whole.lit.slice(1) },
          { ...whole, card: whole.card.slice(1) },
          { ...whole, ptsSeconds: whole.ptsSeconds.slice(1) }
        ])
          expect(pitchFrame(broken, at.tappedAtMs).unproven).includes(
            'presentation times'
          )
        expect(pitchFrame(film([]), at.tappedAtMs).unproven).includes(
          'no frames'
        )
      })
    })
  })

  describe('withinBudget', function () {
    it('needs a measured time from 0 to the budget', function () {
      expect(withinBudget(undefined, 1000)).equals(false)
      expect(withinBudget(-1, 1000)).equals(false)
      expect(withinBudget(1000, 1000)).equals(true)
    })
  })

  describe('SWAP_MS', function () {
    it("lets a swap drawn from the phone's own copy pass on a slower phone", function () {
      // develop's own median on a bench iOS 27 phone: a speed, not a wait.
      expect(withinBudget(1017, SWAP_MS)).equals(true)
    })

    it('is a bound the recording can see: no later than the settled frame', function () {
      expect(SWAP_MS).at.most(SETTLED_MS)
    })

    it('still fails a swap that waited out the dropped or stalled link', function () {
      expect(withinBudget(STALL_ABSENT_MS, SWAP_MS)).equals(false)
    })
  })

  describe('TAG_CLOSE_MS', function () {
    it('passes an editor gone by a second read of a slow phone', function () {
      // The bench iOS 27 phone took up to 5,234 ms for one read.
      expect(withinBudget(2 * 5234, TAG_CLOSE_MS)).equals(true)
    })

    it('still fails a save that waited out the 30 s stall', function () {
      expect(withinBudget(30000, TAG_CLOSE_MS)).equals(false)
    })
  })
})
