import { expect } from 'chai'
import { describe, it } from 'mocha'
import { Platform } from 'react-native'
import { ReduceMotion, withTiming } from 'react-native-reanimated'

import { fromFirstFrame } from './fromFirstFrame'

interface Running {
  current: number
  onStart: (self: Running, from: number, now: number, before?: unknown) => void
  onFrame: (self: Running, now: number) => boolean
}

const fade = (): number =>
  withTiming(1, { duration: 100, reduceMotion: ReduceMotion.Never })

/** What a value set to `animation` at `setAt` shows as it is set and at each of `frames`. */
function shows(animation: unknown, frames: number[], setAt = 1000): number[] {
  const running = (
    typeof animation === 'function' ? animation() : animation
  ) as Running
  running.onStart(running, 0, setAt, undefined)
  return [setAt, ...frames].map(now => {
    running.onFrame(running, now)
    return running.current
  })
}

describe('an animation that starts with the first frame drawn', function () {
  it('loses none of itself to a commit longer than it, as one that starts when it is set does', function () {
    const frames = [1300, 1350, 1400]
    expect(shows(fade(), frames)).deep.equals([0, 1, 1, 1])
    const [set, first, midway, last] = shows(fromFirstFrame(fade()), frames)
    expect([set, first, last]).deep.equals([0, 0, 1])
    expect(midway).within(0.1, 0.9)
  })

  it('starts with all that its commit set, in a frame stamped before the commit had set it', function () {
    const frames = [1004, 1020, 1036]
    const early = shows(fromFirstFrame(fade()), frames, 1000)
    expect(shows(fromFirstFrame(fade()), frames, 1008)).deep.equals(early)
    expect(early[2], 'under way by the second frame').above(0)
  })

  it('loses none of itself to a slow commit whose frame was stamped before it was over, in step with all it set', function () {
    const running = [1000, 1080].map(setAt => {
      const animation = (fromFirstFrame(fade()) as unknown as () => Running)()
      animation.onStart(animation, 0, setAt)
      animation.onFrame(animation, setAt)
      return animation
    })
    const [first, second, third, last] = [1004, 1104, 1120, 1300].map(now =>
      running.map(animation => {
        animation.onFrame(animation, now)
        return animation.current
      })
    )
    expect([first, last]).deep.equals([
      [0, 0],
      [1, 1]
    ])
    for (const [earlier, later] of [second, third]) {
      expect(earlier).equals(later)
      expect(earlier).within(0.01, 0.5)
    }
  })

  it('is left as it is on a phone', function () {
    const { OS } = Platform
    try {
      Platform.OS = 'ios'
      const animation = fade()
      expect(fromFirstFrame(animation)).equals(animation)
    } finally {
      Platform.OS = OS
    }
  })
})
