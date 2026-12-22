import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  analyzeMotion,
  type Box,
  type MotionFlag,
  type MotionSamples
} from '../../core/motion'
import { drawnTooSlowly } from './heroMotionLogic'

const whole = (top: number, opacity = 1): Box => [0, top, 100, 20, opacity, 1]

/** A page that draws `Score` as given at each time, and `Replay` from `come` on. */
function drawn(
  steps: Array<[number, Box | null]>,
  come: number
): MotionSamples {
  return {
    viewport: { width: 400, height: 800 },
    tracks: {
      a: { label: 'Score', text: true },
      b: { label: 'Replay', text: true }
    },
    frames: steps.map(([t, box], index) => ({
      t,
      boxes: {
        ...(box == null ? {} : { a: box }),
        ...(index >= come ? { b: whole(300, 0.5) } : {})
      }
    }))
  }
}
const flagsOf = (samples: MotionSamples): MotionFlag[] =>
  analyzeMotion(samples).filter(({ elements }) => elements.includes('Score'))
const excused = (samples: MotionSamples): boolean[] =>
  flagsOf(samples).map(flag => drawnTooSlowly(flag, samples))

describe('a flag raised by a machine too slow to draw the motion', function () {
  it('is a fade whose frames were held up after the change was drawn', function () {
    const samples = drawn(
      [
        [0, whole(100)],
        [200, whole(100)],
        [300, whole(100, 0)],
        [317, whole(100, 0)]
      ],
      1
    )
    expect(flagsOf(samples).map(({ kind }) => kind)).deep.equals(['pop-out'])
    expect(excused(samples)).deep.equals([true])
  })

  it('is not one that goes in the frame that draws the change, however late, or between frames on time', function () {
    expect(
      excused(
        drawn(
          [
            [0, whole(100)],
            [200, whole(100, 0)],
            [217, whole(100, 0)]
          ],
          1
        )
      )
    ).deep.equals([false])
    expect(
      excused(
        drawn(
          [
            [0, whole(100)],
            [16, whole(100)],
            [32, whole(100)],
            [48, whole(100, 0)],
            [64, whole(100, 0)]
          ],
          1
        )
      )
    ).deep.equals([false])
  })

  it('is a fade seen midway as a frame was dropped, not one seen only gone', function () {
    // Cut off by its box, what fades is out of sight before it has faded.
    const cut = (opacity: number): Box => [0, 100, 100, 20, opacity, 0]
    const fade = (midway: number, ms: number): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [32, whole(100)],
          [32 + ms, cut(midway)],
          [64 + ms, cut(0)]
        ],
        1
      )
    for (const samples of [fade(0.2, 25), fade(0.2, 16), fade(0, 25)])
      expect(flagsOf(samples).length).greaterThan(0)
    expect(excused(fade(0.2, 25)).every(Boolean)).equals(true)
    expect(excused(fade(0.2, 16)).some(Boolean)).equals(false)
    expect(excused(fade(0, 25)).some(Boolean)).equals(false)
  })

  it('is a fade two late frames missed between them, not one the change was drawn in', function () {
    const late = (ms: number, come = 1): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [16, whole(100)],
          [16 + ms, whole(100)],
          [16 + 2 * ms, whole(100, 0)],
          [32 + 2 * ms, whole(100, 0)]
        ],
        come
      )
    for (const samples of [late(36), late(25), late(36, 2), late(36, 3)])
      expect(flagsOf(samples).map(({ kind }) => kind)).deep.equals(['pop-out'])
    expect(excused(late(36))).deep.equals([true])
    expect(excused(late(25))).deep.equals([false])
    expect(excused(late(36, 2))).deep.equals([false])
    expect(excused(late(36, 3))).deep.equals([false])
  })

  it('is a jump that is part of the way it goes, not a hop there and back', function () {
    const path = (tops: number[]): MotionSamples =>
      drawn(
        tops.map((top, index) => [index * 100, whole(top)]),
        1
      )
    const way = path([100, 100, 180, 180, 180, 180, 180, 185, 190])
    expect(flagsOf(way).length).greaterThan(0)
    expect(excused(way).every(Boolean)).equals(true)
    const nearly = path([100, 100, 100, 163.95, 164, 164])
    expect(flagsOf(nearly).length).greaterThan(0)
    expect(excused(nearly).every(Boolean)).equals(true)
    const snap = path([100, 100, 100, 164, 164, 164])
    expect(flagsOf(snap).length).greaterThan(0)
    expect(excused(snap).some(Boolean)).equals(false)
    const hop = path([100, 100, 164, 164, 100, 100])
    expect(flagsOf(hop).length).greaterThan(0)
    expect(excused(hop).some(Boolean)).equals(false)
  })

  it('is a jump to where it stays only when one frame outlasted the whole ease', function () {
    const held = (ms: number, come = 1): MotionSamples =>
      drawn(
        [
          [0, whole(100)],
          [50, whole(100)],
          [50 + ms, whole(100)],
          [94 + ms, whole(164)],
          [110 + ms, whole(164)],
          [126 + ms, whole(164)]
        ],
        come
      )
    for (const samples of [held(548), held(100), held(548, 2), held(548, 3)])
      expect(flagsOf(samples).length).greaterThan(0)
    expect(excused(held(548)).every(Boolean)).equals(true)
    expect(excused(held(100)).some(Boolean)).equals(false)
    // Held up by the change itself, before it was drawn.
    expect(excused(held(548, 2)).some(Boolean)).equals(false)
    expect(excused(held(548, 3)).some(Boolean)).equals(false)
  })
})
