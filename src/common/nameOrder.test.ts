import { expect } from 'chai'
import { describe, it } from 'mocha'

import { compareNames } from './nameOrder'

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
})
