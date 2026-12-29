import { expect } from 'chai'
import { describe, it } from 'mocha'

import { RULE_SETS, SETTING_KEYS } from '../../common/gameRules/types'
import { ipride } from '../../test/softballRules'
import {
  controlValue,
  GAME_RULE_ROWS,
  optionsFor,
  RULE_SET_NAMES,
  ruleSetName,
  settingOf,
  settingText
} from './gameRuleRows'

const row = (key: string): (typeof GAME_RULE_ROWS)[number] =>
  GAME_RULE_ROWS.find(each => each.key === key)!

describe('Game Rules rows', () => {
  it('has one row for each setting, and a name for each set', () => {
    expect(GAME_RULE_ROWS.map(({ key }) => key).sort()).deep.equals(
      [...SETTING_KEYS].sort()
    )
    expect(RULE_SETS.map(set => RULE_SET_NAMES[set])).deep.equals([
      'Baseball',
      'USA Softball',
      'iPride'
    ])
    expect(ruleSetName({ set: 'baseball' })).equals('Baseball')
  })

  it('holds no limit as a value of its own, and gives it back as null', () => {
    const unlimited = controlValue(ipride(), 'homeRunLimit')
    expect(unlimited).not.equals(null)
    expect(settingOf(unlimited)).equals(null)
    const limited = controlValue(ipride({ homeRunLimit: 3 }), 'homeRunLimit')
    expect(settingOf(limited)).equals(3)
    expect(settingOf(controlValue(ipride(), 'overLimit'))).equals('endsInning')
  })

  it('says each value in words', () => {
    const rules = ipride({ homeRunLimit: 3 })
    expect(
      GAME_RULE_ROWS.map(each => `${each.label}: ${settingText(each, rules)}`)
    ).deep.equals([
      'Home run limit: 3',
      'Home run over the limit: Ends inning',
      'Foul with two strikes: One free foul',
      'Starting count: 1-1',
      'Fielders: 10',
      'Missing batter: Out'
    ])
    expect(settingText(row('homeRunLimit'), ipride())).equals('Unlimited')
  })

  it('steps past the highest limit offered only where one is stored, before Unlimited', () => {
    const limits = row('homeRunLimit')
    expect(optionsFor(limits, ipride({ homeRunLimit: 12 }))).equals(
      limits.options
    )
    const stored = ipride({ homeRunLimit: 20 })
    expect(
      optionsFor(limits, stored)
        .slice(-3)
        .map(({ label }) => label)
    ).deep.equals(['12', '20', 'Unlimited'])
    expect(settingText(limits, stored)).equals('20')
  })
})
