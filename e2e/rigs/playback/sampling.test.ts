import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { countsAfterFilm, filmsStep, phoneSampling } from './sampling'

describe('phoneSampling', () => {
  it('films the scrubs of a scenario that asks for it on the Android app', () => {
    assert.equal(phoneSampling('android-app', true), 'recordingScrubs')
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

describe('filmsStep', () => {
  it('films only the scrubs when the scrubs are filmed', () => {
    assert.equal(filmsStep('recordingScrubs', true), true)
    assert.equal(filmsStep('recordingScrubs', false), false)
  })

  it('films every step of a filmed run', () => {
    assert.equal(filmsStep('recording', true), true)
    assert.equal(filmsStep('recording', false), true)
  })

  it('films nothing of a run on screenshots', () => {
    assert.equal(filmsStep('screenshots', true), false)
    assert.equal(filmsStep('screenshots', false), false)
  })
})

describe('countsAfterFilm', () => {
  it('reads a filmed scrub’s counter after its film', () => {
    assert.equal(countsAfterFilm('recordingScrubs', true), true)
  })

  it('takes no screenshot where every step is filmed, nor off a scrub', () => {
    assert.equal(countsAfterFilm('recording', true), false)
    assert.equal(countsAfterFilm('recordingScrubs', false), false)
    assert.equal(countsAfterFilm('screenshots', true), false)
  })
})
