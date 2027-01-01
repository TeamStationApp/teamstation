import assert from 'node:assert/strict'
import Module from 'node:module'

import { afterEach, describe, it } from 'mocha'

import type * as ExpandingModule from './Expanding'

// It chooses by platform as it loads, so each test loads it afresh.
describe('how a box at a height in pixels clips', () => {
  const component = require.resolve('./Expanding')
  const runtimes = [
    'react-native',
    'react-native-reanimated',
    'react-native-worklets',
    './stateMotion'
  ].map(id => require.resolve(id))
  const resolved = [component, ...runtimes]
  const saved = resolved.map(path => require.cache[path])

  function loadedOn(os: string): typeof ExpandingModule {
    Reflect.deleteProperty(require.cache, component)
    for (const path of runtimes) {
      const runtime = new Module(path)
      runtime.exports = { Platform: { OS: os } }
      runtime.loaded = true
      require.cache[path] = runtime
    }
    return require('./Expanding')
  }

  afterEach(() => {
    resolved.forEach((path, index) => {
      if (saved[index] == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = saved[index]
    })
  })

  for (const os of ['ios', 'android'] as const) {
    it(`scrolls on ${os}, and never stands at none, so that a text in it is laid out at its own height`, () => {
      const { clipping, LEAST_HEIGHT } = loadedOn(os)
      assert.equal(clipping.overflow, 'scroll')
      assert.ok(LEAST_HEIGHT > 0 && LEAST_HEIGHT < 0.34)
    })

    it(`clips on ${os} at rest too around words that may wrap, and else only as it moves`, () => {
      const { clipsOn } = loadedOn(os)
      assert.equal(clipsOn(os, false, true), true)
      assert.equal(clipsOn(os, false, false), false)
      assert.equal(clipsOn(os, true, false), true)
    })
  }

  it('hides its overflow in a browser as it moves, down to no height', () => {
    const { clipping, clipsOn, LEAST_HEIGHT } = loadedOn('web')
    assert.equal(clipping.overflow, 'hidden')
    assert.equal(LEAST_HEIGHT, 0)
    assert.equal(clipsOn('web', false, true), false)
    assert.equal(clipsOn('web', true, true), true)
  })
})
