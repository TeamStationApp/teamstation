import assert from 'node:assert/strict'
import Module from 'node:module'

import { afterEach, describe, it } from 'mocha'

import type * as PresenceMotionModule from './presenceMotion'

type Call = [name: string, value: unknown]

/** A builder that keeps what it was given, in the order given. */
class Builder {
  static duration(ms: number): Builder {
    return new this().duration(ms)
  }

  calls: Call[] = []

  duration(ms: number): this {
    return this.given('duration', ms)
  }

  easing(curve: unknown): this {
    return this.given('easing', curve)
  }

  reduceMotion(motion: unknown): this {
    return this.given('reduceMotion', motion)
  }

  private given(name: string, value: unknown): this {
    this.calls.push([name, value])
    return this
  }
}

// It chooses by platform as it loads, so each test loads it afresh.
describe('what fades in place, by platform', () => {
  const component = require.resolve('./presenceMotion')
  const runtimes: Record<string, (os: string) => unknown> = {
    'react-native': os => ({ Platform: { OS: os }, AccessibilityInfo: {} }),
    'react-native-reanimated': () => ({
      Easing: { bezier: () => ({}), bezierFn: () => (at: number) => at },
      FadeIn: class extends Builder {
        static presetName = 'FadeIn'
      },
      FadeOut: class extends Builder {},
      FadingTransition: class extends Builder {},
      LinearTransition: class extends Builder {},
      ReduceMotion: { Never: 'never' }
    }),
    'react-native-worklets': () => ({})
  }
  const stoodIn = Object.keys(runtimes).map(id => require.resolve(id))
  // These load with the stand-ins, so they are loaded afresh too.
  const loadedWith = ['./pacedMotion', './useMotionPreference'].map(id =>
    require.resolve(id)
  )
  const resolved = [component, ...stoodIn, ...loadedWith]
  const saved = resolved.map(path => require.cache[path])

  function loadedOn(os: string): typeof PresenceMotionModule {
    for (const path of [component, ...loadedWith])
      Reflect.deleteProperty(require.cache, path)
    Object.values(runtimes).forEach((exportsOn, at) => {
      const runtime = new Module(stoodIn[at])
      runtime.exports = exportsOn(os)
      runtime.loaded = true
      require.cache[stoodIn[at]] = runtime
    })
    return require('./presenceMotion')
  }

  afterEach(() => {
    resolved.forEach((path, index) => {
      if (saved[index] == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = saved[index]
    })
  })

  const callsOf = (fade: unknown): Call[] => (fade as Builder).calls

  for (const os of ['ios', 'android'])
    it(`keeps the phone's own curve coming and ends early going on ${os}`, () => {
      const { ENDS_EARLY, FADE_IN, FADE_OUT } = loadedOn(os)
      assert.deepEqual(callsOf(FADE_IN), [
        ['duration', 160],
        ['reduceMotion', 'never']
      ])
      assert.deepEqual(callsOf(FADE_OUT), [
        ['duration', 120],
        ['reduceMotion', 'never'],
        ['easing', ENDS_EARLY]
      ])
    })

  it('is given one curve in a browser, the same both ways', () => {
    const { FADE_IN, FADE_OUT } = loadedOn('web')
    const curves = [FADE_IN, FADE_OUT].map(fade =>
      callsOf(fade).filter(([name]) => name === 'easing')
    )
    assert.deepEqual(
      curves.map(calls => calls.length),
      [1, 1]
    )
    assert.ok(curves[0][0][1] != null)
    assert.equal(curves[0][0][1], curves[1][0][1])
  })
})
