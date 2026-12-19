import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { phoneSampling } from './sampling'

describe('phoneSampling', () => {
  it('films a scenario that asks for it on the Android app', () => {
    assert.equal(phoneSampling('android-app', true), 'recording')
  })

  it('keeps screenshots on Android when the scenario does not ask', () => {
    assert.equal(phoneSampling('android-app', false), 'screenshots')
  })

  it('keeps screenshots on every other surface, even when asked', () => {
    for (const surface of [
      'ios-app',
      'web-chrome-android',
      'web-safari-ios'
    ] as const) {
      assert.equal(phoneSampling(surface, true), 'screenshots', surface)
    }
  })
})
