import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  RESULT_PLAYERS_MAX,
  resultPlayers,
  resultsMine
} from './leagueAssessments'

describe('the results collection’s player filter', () => {
  it('is left out unless the caller sends it', () => {
    expect(resultPlayers(undefined, undefined)).eq(undefined)
    expect(resultPlayers(undefined, 'csv')).eq(undefined)
  })

  it('takes one id or a repeated one, once each', () => {
    expect(resultPlayers('usr_a', undefined)).deep.eq(['usr_a'])
    expect(resultPlayers(['usr_a', 'usr_b', 'usr_a'], 'json')).deep.eq([
      'usr_a',
      'usr_b'
    ])
  })

  it('refuses an empty, odd or oversized filter, and one on an export', () => {
    for (const value of ['', [], ['usr_a', ''], { a: 'b' }, [['usr_a']]])
      expect(() => resultPlayers(value, undefined)).to.throw(
        'Choose each player by id'
      )
    const many = Array.from(
      { length: RESULT_PLAYERS_MAX + 1 },
      (_, i) => 'usr_' + i
    )
    expect(() => resultPlayers(many, undefined)).to.throw('at most')
    expect(resultPlayers(many.slice(1), undefined)).length(RESULT_PLAYERS_MAX)
    for (const format of ['csv', 'csv-json'])
      expect(() => resultPlayers('usr_a', format)).to.throw('JSON only')
  })
})

describe('the results collection’s assessor filter', () => {
  it('is the caller alone, and never on an export', () => {
    expect(resultsMine(undefined, 'csv')).eq(false)
    expect(resultsMine('me', undefined)).eq(true)
    expect(resultsMine('me', 'json')).eq(true)
    for (const other of ['usr_a', '', ['me', 'me']])
      expect(() => resultsMine(other, undefined)).to.throw('can only be me')
    expect(() => resultsMine('me', 'csv')).to.throw('JSON only')
  })
})
