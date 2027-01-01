import { expect } from 'chai'
import { describe, it } from 'mocha'

import { ipride } from '../test/softballRules'
import { BASEBALL_GAME_RULES } from './gameRules/forGame'
import {
  asStatFlags,
  BASEBALL_STAT_FLAGS,
  type StatFlags,
  statFlagsOf,
  unionStatFlags
} from './statFlags'

const LIMITED = ipride({ homeRunLimit: 1 })
const SOFTBALL: StatFlags = {
  stealing: false,
  hitBatter: false,
  bunting: false,
  balk: false,
  wildPitch: false,
  illegalPitch: true,
  homeRunLimit: true,
  mba: true
}

describe('stat flags', function () {
  it('gives Baseball’s rules Baseball’s flags, whatever limits come with them', function () {
    const { rules, homeRunLimit } = BASEBALL_GAME_RULES
    expect(statFlagsOf(rules, homeRunLimit)).deep.equals(BASEBALL_STAT_FLAGS)
    expect(statFlagsOf(rules, { home: null, away: 3 })).deep.equals(
      BASEBALL_STAT_FLAGS
    )
  })

  it('gives softball its columns, and HRX where either team has a limit', function () {
    expect(statFlagsOf(LIMITED)).deep.equals(SOFTBALL)
    expect(statFlagsOf(LIMITED, { home: null, away: 3 })).deep.equals(SOFTBALL)
    expect(statFlagsOf(LIMITED, { home: null, away: null })).deep.equals({
      ...SOFTBALL,
      homeRunLimit: false
    })
    expect(statFlagsOf(ipride()).homeRunLimit).equals(false)
  })

  it('reads rules that do not check as Baseball’s', function () {
    for (const raw of [null, 'rules', { set: 'ipride' }, { set: 'cricket' }])
      expect(statFlagsOf(raw), JSON.stringify(raw)).deep.equals(
        BASEBALL_STAT_FLAGS
      )
  })

  it('ORs each flag over a union, and gives Baseball’s for none', function () {
    const first = { ...SOFTBALL }
    expect(unionStatFlags([first, BASEBALL_STAT_FLAGS])).deep.equals({
      stealing: true,
      hitBatter: true,
      bunting: true,
      balk: true,
      wildPitch: true,
      illegalPitch: true,
      homeRunLimit: true,
      mba: true
    })
    // The union is a fresh object: the flags given are not changed.
    expect(first).deep.equals(SOFTBALL)
    expect(unionStatFlags([])).deep.equals(BASEBALL_STAT_FLAGS)
    expect(unionStatFlags([SOFTBALL])).deep.equals(SOFTBALL)
  })

  it('cleans an answer’s flags, and none as Baseball’s', function () {
    expect(asStatFlags(undefined)).deep.equals(BASEBALL_STAT_FLAGS)
    expect(asStatFlags(null)).deep.equals(BASEBALL_STAT_FLAGS)
    expect(asStatFlags({ ...SOFTBALL })).deep.equals(SOFTBALL)
    expect(() => asStatFlags({ stealing: true })).throws(TypeError)
  })
})
