import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BASEBALL_GAME_RULES, rulesForGame } from './gameRules/forGame'
import { PRESETS } from './gameRules/presets'
import {
  asStatFlags,
  BASEBALL_STAT_FLAGS,
  type StatFlags,
  statFlagsOf,
  unionStatFlags
} from './statFlags'

const IPRIDE_C = rulesForGame({
  homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
  awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
})

describe('stat flags', function () {
  it('gives Baseball’s rules Baseball’s flags', function () {
    expect(
      statFlagsOf(BASEBALL_GAME_RULES.rules, BASEBALL_GAME_RULES.homeRunLimit)
    ).deep.equals(BASEBALL_STAT_FLAGS)
    expect(statFlagsOf(BASEBALL_GAME_RULES.rules)).deep.equals(
      BASEBALL_STAT_FLAGS
    )
  })

  it('gives iPride C the slowpitch columns', function () {
    expect(statFlagsOf(IPRIDE_C.rules, IPRIDE_C.homeRunLimit)).deep.equals({
      stealing: false,
      hitBatter: false,
      bunting: false,
      balk: false,
      wildPitch: false,
      illegalPitch: true,
      homeRunLimit: true,
      sacrificeSlap: false,
      mba: true
    })
  })

  it('shows HRX when either team has a limit', function () {
    expect(
      statFlagsOf(BASEBALL_GAME_RULES.rules, { home: null, away: 3 })
        .homeRunLimit
    ).equals(true)
    expect(
      statFlagsOf(BASEBALL_GAME_RULES.rules, { home: null, away: null })
        .homeRunLimit
    ).equals(false)
    // Without the limits, the rules' own (the home team's) limit.
    expect(statFlagsOf({ homeRunLimit: 1 }).homeRunLimit).equals(true)
  })

  it('reads a missing or malformed switch as Baseball’s', function () {
    expect(statFlagsOf(null)).deep.equals(BASEBALL_STAT_FLAGS)
    expect(statFlagsOf('rules', 'limits')).deep.equals(BASEBALL_STAT_FLAGS)
    expect(
      statFlagsOf({
        stealing: 'no',
        hitBatter: 'sometimes',
        infraction: 7,
        mba: 1,
        sacrificeSlap: true
      })
    ).deep.equals({ ...BASEBALL_STAT_FLAGS, sacrificeSlap: true })
    // A prototype's key is not the rules'.
    expect(statFlagsOf(Object.create({ stealing: false }))).deep.equals(
      BASEBALL_STAT_FLAGS
    )
  })

  it('ORs each flag over a union, and gives Baseball’s for none', function () {
    const ipride = statFlagsOf(IPRIDE_C.rules, IPRIDE_C.homeRunLimit)
    const union = unionStatFlags([BASEBALL_STAT_FLAGS, ipride])
    expect(union).deep.equals({
      stealing: true,
      hitBatter: true,
      bunting: true,
      balk: true,
      wildPitch: true,
      illegalPitch: true,
      homeRunLimit: true,
      sacrificeSlap: false,
      mba: true
    })
    expect(unionStatFlags([])).deep.equals(BASEBALL_STAT_FLAGS)
    expect(unionStatFlags([ipride])).deep.equals(ipride)
    // The union is a fresh object: the flags given are not changed.
    const first: StatFlags = { ...ipride }
    unionStatFlags([first, BASEBALL_STAT_FLAGS])
    expect(first).deep.equals(ipride)
  })

  it('cleans an answer’s flags, and none as Baseball’s', function () {
    expect(asStatFlags(undefined)).deep.equals(BASEBALL_STAT_FLAGS)
    expect(asStatFlags(null)).deep.equals(BASEBALL_STAT_FLAGS)
    const ipride = statFlagsOf(IPRIDE_C.rules, IPRIDE_C.homeRunLimit)
    expect(asStatFlags({ ...ipride })).deep.equals(ipride)
    expect(() => asStatFlags({ stealing: true })).throws(TypeError)
  })
})
