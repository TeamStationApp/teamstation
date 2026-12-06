import { expect } from 'chai'
import { describe, it } from 'mocha'

import { MODULES } from '../core/moduleNames'
import { EXCUSED, faultProblems, FAULTS } from './catalogue'

const ALL = Object.keys(FAULTS)
const CATEGORIES = ['people', 'umpires']
/** Every category but `people` pending, so a test holds only `people` to the catalogue. */
const OTHERS = ['umpires']

describe('faultProblems', function () {
  it('accepts a converted category whose specs name every fault', function () {
    expect(faultProblems({ people: ALL }, OTHERS, {}, CATEGORIES)).deep.equals(
      []
    )
  })

  it('reports a fault a converted category neither names nor excuses', function () {
    const named = { people: ALL.filter(fault => fault !== 'no-audio') }
    expect(faultProblems(named, OTHERS, {}, CATEGORIES)).deep.equals([
      'people: no spec names "no-audio", and the catalogue excuses it nowhere'
    ])
  })

  it('takes an excuse in place of a spec naming the fault', function () {
    const named = { people: ALL.filter(fault => fault !== 'no-audio') }
    const excused = { people: { 'no-audio': 'people plays no sound' } }
    expect(faultProblems(named, OTHERS, excused, CATEGORIES)).deep.equals([])
  })

  it('holds a converted category with no loaded specs to every fault', function () {
    expect(faultProblems({}, OTHERS, {}, CATEGORIES)).deep.equals(
      ALL.map(
        fault =>
          `people: no spec names "${fault}", and the catalogue excuses it nowhere`
      )
    )
  })

  it('holds a pending category to nothing but known fault names', function () {
    expect(
      faultProblems(
        { umpires: ['api-500', 'not-a-fault'] },
        CATEGORIES,
        {},
        CATEGORIES
      )
    ).deep.equals(['umpires: unknown fault "not-a-fault"'])
  })

  it('reports an excuse for a fault the catalogue does not have', function () {
    const excused = { people: { frozen_video: 'misspelled' } }
    expect(faultProblems({}, CATEGORIES, excused, CATEGORIES)).deep.equals([
      'people: EXCUSED names an unknown fault "frozen_video"'
    ])
  })

  it('reports an excuse that gives no reason', function () {
    const excused = { people: { 'no-audio': '  ' } }
    expect(faultProblems({}, CATEGORIES, excused, CATEGORIES)).deep.equals([
      'people: EXCUSED gives no reason for "no-audio"'
    ])
  })

  it("reports an excuse for a fault the category's specs name", function () {
    const excused = { people: { 'no-audio': 'people plays no sound' } }
    expect(
      faultProblems({ people: ALL }, OTHERS, excused, CATEGORIES)
    ).deep.equals(['people: EXCUSED excuses "no-audio", which a spec names'])
  })

  it('reports an excuse for a category that is not a module', function () {
    const excused = { umpire: { 'no-audio': 'misspelled category' } }
    expect(faultProblems({}, CATEGORIES, excused, CATEGORIES)).deep.equals([
      'EXCUSED names an unknown category "umpire"'
    ])
  })

  it('checks categories against MODULES by default', function () {
    const excused = { peoples: { 'no-audio': 'misspelled category' } }
    expect(faultProblems({}, [...MODULES], excused)).deep.equals([
      'EXCUSED names an unknown category "peoples"'
    ])
  })

  it("finds the catalogue's own excuses all known modules and faults", function () {
    expect(faultProblems({}, [...MODULES], EXCUSED, MODULES)).deep.equals([])
  })
})
