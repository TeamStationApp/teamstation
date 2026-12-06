import { expect } from 'chai'
import { describe, it } from 'mocha'

import { MODULES } from '../core/modules'
import { EXCUSED, FAULTS } from './catalogue'
import { excuseProblems } from './excuseProblems'

const ALL = Object.keys(FAULTS)
const CATEGORIES = ['people', 'umpires']

describe('excuseProblems', function () {
  it("finds the catalogue's own excuses all known, reasoned and current", function () {
    expect(excuseProblems({}, [...MODULES])).deep.equals([])
    expect(Object.keys(EXCUSED).length).greaterThan(0)
  })

  it('reports an excuse for a category that is not a module', function () {
    const excused = { peoples: { 'no-audio': 'misspelled category' } }
    expect(excuseProblems({}, [...MODULES], excused)).deep.equals([
      'EXCUSED names an unknown category "peoples"'
    ])
  })

  it('reports an excuse for a fault the catalogue does not have', function () {
    const excused = { people: { frozen_video: 'misspelled fault' } }
    expect(excuseProblems({}, CATEGORIES, excused, CATEGORIES)).deep.equals([
      'people: EXCUSED names an unknown fault "frozen_video"'
    ])
  })

  it('reports an excuse that gives no reason', function () {
    const excused = { people: { 'no-audio': '  ' } }
    expect(excuseProblems({}, CATEGORIES, excused, CATEGORIES)).deep.equals([
      'people: EXCUSED gives no reason for "no-audio"'
    ])
  })

  it("reports an excuse for a fault the category's specs name", function () {
    const excused = { people: { 'no-audio': 'people plays no sound' } }
    expect(
      excuseProblems({ people: ['no-audio'] }, CATEGORIES, excused, CATEGORIES)
    ).deep.equals(['people: EXCUSED excuses "no-audio", which a spec names'])
  })

  it('reports a spec id whose category is not a module', function () {
    expect(
      excuseProblems({ peopel: ['api-500'] }, CATEGORIES, {}, CATEGORIES)
    ).deep.equals(['a spec id names an unknown category "peopel"'])
  })

  it('holds a converted category none of whose specs loaded to every fault', function () {
    expect(excuseProblems({}, ['umpires'], {}, CATEGORIES)).deep.equals(
      ALL.map(
        fault =>
          `people: no spec names "${fault}", and the catalogue excuses it nowhere`
      )
    )
  })

  it('leaves a converted category whose specs loaded to faultProblems', function () {
    expect(
      excuseProblems({ people: ['api-500'] }, ['umpires'], {}, CATEGORIES)
    ).deep.equals([])
  })

  it('takes an excuse in place of a spec for a converted category', function () {
    const excused = {
      people: Object.fromEntries(ALL.map(fault => [fault, 'cannot reach it']))
    }
    expect(excuseProblems({}, ['umpires'], excused, CATEGORIES)).deep.equals([])
  })

  it('skips the converted check when pendingCategories is missing', function () {
    expect(excuseProblems({}, undefined, {}, CATEGORIES)).deep.equals([])
  })
})
