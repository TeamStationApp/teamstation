import { expect } from 'chai'
import { describe, it } from 'mocha'

import { compareIds, compareNames, compareText } from './nameOrder'

describe('the order of names', () => {
  it('reads a number in a name as a number', () => {
    expect(
      ['Majors', '12U', '8U', 'U10', '10U', 'U8'].toSorted(compareNames)
    ).deep.equals(['8U', '10U', '12U', 'Majors', 'U8', 'U10'])
  })

  it('ignores case, yet tells two spellings apart, so the order is total', () => {
    expect(['minors', 'Majors', 'AAA'].toSorted(compareNames)).deep.equals([
      'AAA',
      'Majors',
      'minors'
    ])
    expect(compareNames('Majors', 'Majors')).equals(0)
    expect(compareNames('Majors', 'majors')).equals(-1)
    expect(compareNames('majors', 'Majors')).equals(1)
  })

  it('orders text as localeCompare does, and ids any one way', () => {
    const names = ['Trout', 'trout', 'Áaron', 'Aaron', 'Judge 10', 'Judge 9']
    expect(names.toSorted(compareText)).deep.equals(
      names.toSorted((a, b) => a.localeCompare(b))
    )
    expect(['usr_b', 'usr_B', 'usr_a'].toSorted(compareIds)).deep.equals([
      'usr_B',
      'usr_a',
      'usr_b'
    ])
    expect(compareIds('usr_a', 'usr_a')).equals(0)
  })
})
