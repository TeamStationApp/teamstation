import { expect } from 'chai'
import { describe, it } from 'mocha'

import { faultProblems, FAULTS } from './catalogue'

const ALL = Object.keys(FAULTS)
const CATEGORIES = ['people', 'umpires']

describe('faultProblems', function () {
  it('holds a converted category to every fault its specs do not name', function () {
    expect(
      faultProblems({ people: ['api-500'] }, [], {}, CATEGORIES)
    ).deep.equals(
      ALL.filter(fault => fault !== 'api-500').map(
        fault =>
          `people: no spec names "${fault}", and the catalogue excuses it nowhere`
      )
    )
  })

  it('skips a pending category', function () {
    expect(
      faultProblems({ people: ['api-500'] }, ['people'], {}, CATEGORIES)
    ).deep.equals([])
  })

  it('skips a category that is not a module, which excuseProblems reports', function () {
    expect(
      faultProblems({ peopel: ['api-500'] }, [], {}, CATEGORIES)
    ).deep.equals([])
  })

  it('still reports an unknown fault in a category that is not a module', function () {
    expect(
      faultProblems({ peopel: ['api_500'] }, [], {}, CATEGORIES)
    ).deep.equals(['peopel: unknown fault "api_500"'])
  })
})
