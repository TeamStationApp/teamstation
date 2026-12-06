import { expect } from 'chai'
import { describe, it } from 'mocha'

import { EXCUSED, faultProblems, FAULTS } from './catalogue'

const ALL = Object.keys(FAULTS)
const CATEGORIES = ['people', 'umpires']

describe('faultProblems', function () {
  it('accepts a converted category whose specs name every fault', function () {
    expect(faultProblems({ people: ALL }, [], {}, CATEGORIES)).deep.equals([])
  })

  it('reports a fault a converted category neither names nor excuses', function () {
    const named = { people: ALL.filter(fault => fault !== 'no-audio') }
    expect(faultProblems(named, [], {}, CATEGORIES)).deep.equals([
      'people: no spec names "no-audio", and the catalogue excuses it nowhere'
    ])
  })

  it('takes an excuse in place of a spec naming the fault', function () {
    const named = { people: ALL.filter(fault => fault !== 'no-audio') }
    const excused = { people: { 'no-audio': 'people plays no sound' } }
    expect(faultProblems(named, [], excused, CATEGORIES)).deep.equals([])
  })

  it('holds a pending category to nothing but known fault names', function () {
    expect(
      faultProblems({ umpires: ['api-500', 'not-a-fault'] }, ['umpires'], {})
    ).deep.equals(['umpires: unknown fault "not-a-fault"'])
  })

  it('reports an excuse for a fault the catalogue does not have', function () {
    const excused = { people: { frozen_video: 'misspelled' } }
    expect(faultProblems({}, [], excused, CATEGORIES)).deep.equals([
      'people: EXCUSED names an unknown fault "frozen_video"'
    ])
  })

  it('reports an excuse for a category that is not a module', function () {
    const excused = { umpire: { 'no-audio': 'misspelled category' } }
    expect(faultProblems({}, [], excused, CATEGORIES)).deep.equals([
      'EXCUSED names an unknown category "umpire"'
    ])
  })

  it('leaves categories unchecked when no module list is given', function () {
    expect(
      faultProblems({}, [], { anything: { 'no-audio': 'x' } })
    ).deep.equals([])
  })

  it("finds the catalogue's own excuses all known", function () {
    expect(faultProblems({}, [], EXCUSED, Object.keys(EXCUSED))).deep.equals([])
  })
})
