import { expect } from 'chai'

import {
  asStoredGameRules,
  BETWEEN_DIVISIONS,
  isBetweenDivisions,
  isHomeRunAnswer
} from './stored'

describe('stored game rules', function () {
  it('keeps what a level sets and nothing else', function () {
    expect(
      asStoredGameRules({
        set: 'ipride',
        homeRunLimit: null,
        fielders: 9,
        betweenDivisions: 'choose',
        preset: 'ipride.C'
      })
    ).deep.equals({
      set: 'ipride',
      homeRunLimit: null,
      fielders: 9,
      betweenDivisions: 'choose'
    })
  })

  it('drops bad values and never throws', function () {
    expect(
      asStoredGameRules({
        set: 'cricket',
        homeRunLimit: -1,
        fielders: 11,
        startCount: null,
        betweenDivisions: 'both'
      })
    ).deep.equals({})
    for (const raw of [null, undefined, 'x', 3, []])
      expect(asStoredGameRules(raw)).deep.equals({})
    expect(asStoredGameRules(Object.create({ set: 'ipride' }))).deep.equals({})
  })

  it('tells an answer from the setting that asks for one', function () {
    for (const value of BETWEEN_DIVISIONS) {
      expect(isBetweenDivisions(value), value).equals(true)
      expect(isHomeRunAnswer(value), value).equals(value !== 'choose')
    }
    expect(isHomeRunAnswer(null)).equals(false)
  })
})
