import { expect } from 'chai'

import { resolveGameRules } from './resolve'
import { SET_SETTINGS } from './sets'

describe('resolved game rules', function () {
  it('is Baseball where no level names a set, with no settings', function () {
    const baseball = { rules: { set: 'baseball' }, source: { set: null } }
    expect(resolveGameRules([])).deep.equals(baseball)
    expect(
      resolveGameRules([{ level: 'league', stored: { homeRunLimit: 3 } }])
    ).deep.equals(baseball)
    expect(
      resolveGameRules([
        { level: 'league', stored: { set: 'ipride' } },
        { level: 'division', stored: { set: 'baseball' } }
      ])
    ).deep.equals({
      rules: { set: 'baseball' },
      source: { set: 'division' }
    })
  })

  it('takes a division that sets nothing from its league', function () {
    const { rules, source } = resolveGameRules([
      { level: 'league', stored: { set: 'ipride', fielders: 9 } },
      { level: 'division', stored: null }
    ])
    expect(rules).deep.equals({
      set: 'ipride',
      ...SET_SETTINGS.ipride,
      fielders: 9
    })
    expect(source).deep.equals({
      set: 'league',
      homeRunLimit: null,
      overLimit: null,
      twoStrikeFoul: null,
      startCount: null,
      fielders: 'league',
      missingBatter: null
    })
  })

  it("keeps a league's setting under a division's own set", function () {
    const { rules, source } = resolveGameRules([
      {
        level: 'league',
        stored: { set: 'usaSoftball', homeRunLimit: 3, startCount: '0-0' }
      },
      { level: 'division', stored: { set: 'ipride', homeRunLimit: null } }
    ])
    expect(rules).deep.equals({
      set: 'ipride',
      ...SET_SETTINGS.ipride,
      startCount: '0-0'
    })
    expect(source).include({
      set: 'division',
      homeRunLimit: 'division',
      startCount: 'league',
      overLimit: null
    })
  })

  it('goes back to the league once a division gives its setting up', function () {
    const league = {
      level: 'league' as const,
      stored: { set: 'ipride' as const, homeRunLimit: 3 }
    }
    const limit = (stored: { homeRunLimit?: number }): unknown => {
      const { rules } = resolveGameRules([
        league,
        { level: 'division', stored }
      ])
      return rules.set === 'baseball' ? undefined : rules.homeRunLimit
    }
    expect(limit({ homeRunLimit: 1 })).equals(1)
    expect(limit({})).equals(3)
  })

  it('ignores a bad value', function () {
    const { rules } = resolveGameRules([
      { level: 'team', stored: { set: 'ipride', fielders: 12 as 9 } }
    ])
    expect(rules).deep.equals({ set: 'ipride', ...SET_SETTINGS.ipride })
  })
})
