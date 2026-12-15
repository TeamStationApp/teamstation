import { expect } from 'chai'
import { describe, it } from 'mocha'

import { PRESETS } from './presets'
import {
  asGameRules,
  deepFreeze,
  GAME_RULE_KEYS,
  type GameRules
} from './types'

const complete = (): GameRules =>
  JSON.parse(JSON.stringify(PRESETS['ipride.C'].rules)) as GameRules

const withValue = (key: string, value: unknown): Record<string, unknown> => ({
  ...complete(),
  [key]: value
})

describe('game rules', function () {
  it('lists 42 switches', function () {
    expect(GAME_RULE_KEYS).to.have.length(42)
    expect(Object.keys(complete())).to.have.members([...GAME_RULE_KEYS])
  })

  it('returns an equal copy of a complete set that shares nothing with it', function () {
    const raw = complete()
    const rules = asGameRules(raw)
    expect(rules).deep.equals(raw)
    expect(rules.runAhead).not.equal(raw.runAhead)
    expect(rules.runAhead[0]).not.equal(raw.runAhead[0])
    expect(rules.forfeitScore).not.equal(raw.forfeitScore)
    expect(rules.twoStrikeFoul).not.equal(raw.twoStrikeFoul)
    expect(rules.outReasons).not.equal(raw.outReasons)
    expect(rules.winStarterInnings).not.equal(raw.winStarterInnings)
  })

  it('drops an unknown key, and one inside a switch', function () {
    const rules = asGameRules({
      ...withValue('runsPerHalfInning', {
        runs: 5,
        innings: [1, 2],
        exemptLastAndExtra: true,
        extra: 1
      }),
      nextYear: true
    })
    expect(rules).not.have.property('nextYear')
    expect(rules.runsPerHalfInning).deep.equals({
      runs: 5,
      innings: [1, 2],
      exemptLastAndExtra: true
    })
  })

  it('takes the values each kind of switch allows', function () {
    const rules = asGameRules({
      ...complete(),
      scheduledInnings: null,
      homeRunLimit: 0,
      runsPerHalfInning: { runs: 5, innings: 'all', exemptLastAndExtra: false },
      extraInningRunner: { fromInning: 8 },
      twoStrikeFoul: 'stays',
      outReasons: [],
      fielders: 11
    })
    expect(rules.scheduledInnings).equals(null)
    expect(rules.homeRunLimit).equals(0)
    expect(rules.runsPerHalfInning?.innings).equals('all')
    expect(rules.extraInningRunner).deep.equals({ fromInning: 8 })
    expect(rules.fielders).equals(11)
  })

  it('names a missing switch', function () {
    const raw: Partial<GameRules> = complete()
    delete raw.stealing
    expect(() => asGameRules(raw)).to.throw(TypeError, 'stealing is missing')
  })

  const bad: Array<[string, unknown]> = [
    ['scheduledInnings', 0],
    ['scheduledInnings', 6.5],
    ['homeRunLimit', -1],
    ['startBalls', -1],
    ['ballsForWalk', 0],
    ['strikesForOut', null],
    ['stealing', 'no'],
    ['infraction', 'foul'],
    ['fielders', 8],
    ['runAhead', [{ afterInning: 3, lead: 0 }]],
    ['runAhead', 'none'],
    ['runsPerHalfInning', { runs: 5, innings: [], exemptLastAndExtra: false }],
    ['runsPerHalfInning', { runs: 5, innings: [0], exemptLastAndExtra: false }],
    ['twoStrikeFoul', { courtesyFouls: 0 }],
    ['outReasons', ['leftBaseEarly', 'leftBaseEarly']],
    ['forfeitScore', { winner: 7 }],
    ['extraInningRunner', { fromInning: 0 }],
    ['winStarterInnings', { full: 4, shortGame: '3' }]
  ]
  for (const [key, value] of bad) {
    it(`names ${key} ${JSON.stringify(value)} as not valid`, function () {
      expect(() => asGameRules(withValue(key, value))).to.throw(
        TypeError,
        `${key} is not valid`
      )
    })
  }

  it('refuses a value that is not an object', function () {
    for (const raw of [null, [], 'baseball', undefined]) {
      expect(() => asGameRules(raw), String(raw)).to.throw(
        TypeError,
        'Game rules must be an object'
      )
    }
  })

  it('freezes a constant through an already frozen part', function () {
    const value = deepFreeze({ a: Object.freeze({ b: [1] }) })
    expect(Object.isFrozen(value.a.b)).equals(true)
  })
})
