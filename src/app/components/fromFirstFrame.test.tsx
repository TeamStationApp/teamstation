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

/** What a value set to `animation` at 1000 shows as it is set and at each of `frames`. */
function shows(animation: unknown, frames: number[]): number[] {
  const running = (
    typeof animation === 'function' ? animation() : animation
  ) as Running
  running.onStart(running, 0, 1000, undefined)
  return [1000, ...frames].map(now => {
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
