import { expect } from 'chai'
import { describe, it } from 'mocha'

import { keepsPerson } from './gather'

describe('keepsPerson', function () {
  it('keeps for Add Existing Player only somebody every typed word found', function () {
    // "Jose Ramirez": "jose" finds Jose Altuve, "ramirez" finds nobody.
    expect(keepsPerson(['jose', 'ramirez'], ['jose'], true)).equals(false)
    expect(keepsPerson(['jose', 'ramirez'], [], true)).equals(false)
    expect(keepsPerson(['jose', 'ramirez'], ['jose', 'ramirez'], true)).equals(
      true
    )
  })

  it('keeps for Add Existing Player somebody one typed word alone found', function () {
    expect(keepsPerson(['jose'], ['jose'], true)).equals(true)
    expect(keepsPerson(['jose'], [], true)).equals(false)
  })

  it('keeps everybody listed with nothing typed', function () {
    expect(keepsPerson([], [], true)).equals(true)
    expect(keepsPerson([], [], false)).equals(true)
  })

  it('keeps for the search elsewhere anybody one typed word found', function () {
    expect(keepsPerson(['jose', 'ramirez'], ['jose'], false)).equals(true)
    expect(keepsPerson(['jose', 'ramirez'], [], false)).equals(false)
  })
})
