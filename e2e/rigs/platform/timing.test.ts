import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type FrameRegion,
  frameTimesMs,
  lastBefore,
  LATE_START,
  latestTimeMs,
  meanDifference,
  provenBefore,
  SETTLED_MS,
  settledIndex,
  STALL_ABSENT_MS,
  stallDeadline,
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
    const sample = (
      stall: number,
      lit: number
    ): {
      stall: number
      pitch: number
      lit: number
    } => ({ stall, pitch: stall - 500, lit })

    it('is met: absent before 9 s after the stall, shown by 13 s after the pitch', function () {
      const verdict = stallDeadline([
        sample(1000, 0),
        sample(8900, 0.1),
        sample(10_500, 0.9)
      ])
      expect(verdict.absentEarly).equals(true)
      expect(verdict.shownInTime).equals(true)
      expect(verdict.firstShown?.stall).equals(10_500)
    })

    it('is missed when the line shows early', function () {
      const verdict = stallDeadline([sample(3000, 0.8), sample(10_000, 0.9)])
      expect(verdict.absentEarly).equals(false)
      expect(verdict.detail).includes('1 with the line')
    })

    it('is missed when the line never shows, or shows late', function () {
      expect(stallDeadline([sample(2000, 0)]).shownInTime).equals(false)
      expect(stallDeadline([sample(2000, 0)]).detail).includes('never shown')
      expect(
        stallDeadline([sample(2000, 0), sample(14_000, 0.9)]).shownInTime
      ).equals(false)
    })

    it('is met at its edges', function () {
      const verdict = stallDeadline([
        { stall: 8999, pitch: 8000, lit: 0.5 },
        { stall: 14_000, pitch: 13_000, lit: 0.51 }
      ])
      expect(verdict.absentEarly).equals(true)
      expect(verdict.shownInTime).equals(true)
    })

    it('needs a sample before the window ends to call the line absent', function () {
      expect(stallDeadline([sample(9500, 0.9)]).absentEarly).equals(false)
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
