import { expect } from 'chai'
import { describe, it } from 'mocha'
import {
  type AnimationObject,
  Easing,
  ReduceMotion,
  withTiming
} from 'react-native-reanimated'

import { FIRST_STEPS, ONE_FRAME, paced } from './pacedMotion'

/** A 200 ms animation from 0 to 1 at a constant rate, started at `at`. */
function started(
  at: number,
  done?: (finished?: boolean) => void,
  most?: number,
  first?: readonly number[]
): (now: number) => { finished: boolean; value: number } {
  const made = paced(
    withTiming(
      1,
      {
        duration: 200,
        easing: Easing.linear,
        reduceMotion: ReduceMotion.Never
      },
      done
    ),
    most,
    first
  ) as unknown as AnimationObject<number> | (() => AnimationObject<number>)
  const animation = typeof made === 'function' ? made() : made
  animation.onStart(animation, 0, at, null)
  return now => {
    const finished = animation.onFrame(animation, now)
    if (finished) animation.callback?.(true)
    return { finished, value: Number(animation.current) }
  }
}

describe('an animation paced by its frames', () => {
  it('keeps its own time while frames come', () => {
    const frame = started(1000)
    expect(frame(1016).value).closeTo(0.08, 0.001)
    for (let now = 1032; now < 1100; now += 16) frame(now)
    expect(frame(1100).value).closeTo(0.5, 0.001)
  })

  it('goes on from where it was seen after a stall, and ends once', () => {
    let ends = 0
    const frame = started(1000, finished => {
      if (finished === true) ends++
    })
    frame(1016)
    const after = frame(1400)
    expect(after.finished).equals(false)
    expect(after.value).closeTo(0.25, 0.001)
    let now = 1400
    let last = after
    while (!last.finished && now < 2000) last = frame((now += 16))
    expect(last).deep.equals({ finished: true, value: 1 })
    expect(now - 1400).closeTo(160, 16)
    expect(ends).equals(1)
  })

  it('takes no more of its time in a frame than it is told', () => {
    const frame = started(1000, undefined, ONE_FRAME)
    // Two frames late, it goes on by one.
    expect(frame(1050).value).closeTo(0.085, 0.001)
    expect(frame(1100).value).closeTo(0.17, 0.001)
  })

  it('takes less in its first frames, told to: they may not be seen', () => {
    const frame = started(1000, undefined, ONE_FRAME, FIRST_STEPS)
    // Drawn at once where it stands, it has played nothing yet.
    expect(frame(1000).value).equals(0)
    expect(frame(1016).value).closeTo(0.025, 0.001)
    expect(frame(1032).value).closeTo(0.05, 0.001)
    expect(frame(1048).value).closeTo(0.075, 0.001)
    expect(frame(1064).value).closeTo(0.125, 0.001)
    expect(frame(1114).value).closeTo(0.21, 0.001)
  })

  it('keeps what one render gave level, however far apart it was given', () => {
    // The first frame is timed from 1003: after two of them were given, and
    // before the last was.
    const given = [1000, 1002, 1004]
    const frames = given.map(at => {
      const frame = started(at, undefined, ONE_FRAME, FIRST_STEPS)
      expect(frame(at).value).equals(0)
      return frame
    })
    for (const [now, value] of [
      [1003, 0.025],
      [1011, 0.05],
      [1019, 0.075],
      [1027, 0.115],
      [1035, 0.155]
    ])
      for (const frame of frames)
        expect(frame(now).value).closeTo(value, 0.0001)
  })
})
