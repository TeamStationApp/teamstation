import { expect } from 'chai'

import { SET_SETTINGS } from './sets'
import {
  cleanGameRules,
  cleanSetting,
  deepFreeze,
  isRuleSet,
  isSoftball,
  SETTING_KEYS
} from './types'

const IPRIDE = { set: 'ipride', ...SET_SETTINGS.ipride } as const

describe('game rules', function () {
  it('knows the three sets, and no prototype name', function () {
    for (const set of ['baseball', 'usaSoftball', 'ipride'])
      expect(isRuleSet(set), set).equals(true)
    for (const set of ['toString', '', null, 1])
      expect(isRuleSet(set), String(set)).equals(false)
  })

  it('asks for softball before a setting', function () {
    expect(isSoftball({ set: 'baseball' })).equals(false)
    expect(isSoftball(IPRIDE)).equals(true)
  })

  it('starts each softball set from its own settings', function () {
    expect(SET_SETTINGS.usaSoftball).deep.equals({
      homeRunLimit: null,
      overLimit: 'out',
      twoStrikeFoul: 'out',
      startCount: '1-1',
      fielders: 10,
      missingBatter: 'out'
    })
    expect(SET_SETTINGS.ipride).deep.equals({
      homeRunLimit: null,
      overLimit: 'endsInning',
      twoStrikeFoul: 'oneFree',
      startCount: '1-1',
      fielders: 10,
      missingBatter: 'out'
    })
  })

  it('takes a null limit and no other null', function () {
    expect(cleanSetting('homeRunLimit', null)).equals(null)
    expect(cleanSetting('homeRunLimit', 0)).equals(0)
    for (const bad of [-1, 1.5, '1', undefined])
      expect(cleanSetting('homeRunLimit', bad)).equals(undefined)
    for (const key of SETTING_KEYS)
      if (key !== 'homeRunLimit')
        expect(cleanSetting(key, null), key).equals(undefined)
    expect(cleanSetting('fielders', 11)).equals(undefined)
  })

  it('cleans a complete set, dropping what it does not know', function () {
    expect(cleanGameRules({ ...IPRIDE, runAhead: [] })).deep.equals(IPRIDE)
    expect(cleanGameRules({ set: 'baseball', fielders: 10 })).deep.equals({
      set: 'baseball'
    })
  })

  it('names what is wrong', function () {
    const { fielders: _fielders, ...missing } = IPRIDE
    expect(() => cleanGameRules(null)).throws('Game rules must be an object')
    expect(() => cleanGameRules([], 'rules.')).throws('rules must be an object')
    expect(() => cleanGameRules({ set: 'x' }, 'rules.')).throws(
      'rules.set is not valid'
    )
    expect(() => cleanGameRules(missing, 'rules.')).throws(
      'rules.fielders is missing'
    )
    expect(() => cleanGameRules({ ...IPRIDE, startCount: '2-1' })).throws(
      'startCount is not valid'
    )
  })

  it('freezes everything in a constant', function () {
    const inner = { list: [{ x: 1 }] }
    const value = deepFreeze({ inner, again: inner })
    expect(Object.isFrozen(value.inner.list[0])).equals(true)
  })
})
