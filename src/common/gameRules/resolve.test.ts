import { expect } from 'chai'
import { describe, it } from 'mocha'

import { PRESETS } from './presets'
import { resolveGameRules, type RuleSource } from './resolve'
import { GAME_RULE_KEYS, type GameRules } from './types'

const everySource = (source: RuleSource): Record<keyof GameRules, RuleSource> =>
  Object.fromEntries(GAME_RULE_KEYS.map(key => [key, source])) as Record<
    keyof GameRules,
    RuleSource
  >

const DEFAULT: RuleSource = { level: null, kind: 'default' }

describe('resolving game rules', function () {
  it('empty chain → presetId baseball, every switch default from baseball', function () {
    const resolved = resolveGameRules([])
    expect(resolved.presetId).equals('baseball')
    expect(resolved.rules).deep.equals(PRESETS.baseball.rules)
    expect(resolved.source).deep.equals(everySource(DEFAULT))
  })

  it('league, season, division, team and game all unset → presetId baseball, every switch default from baseball', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: null },
      { level: 'season', stored: {} },
      { level: 'division', stored: null },
      { level: 'team', stored: {} },
      { level: 'game', stored: null }
    ])
    expect(resolved.presetId).equals('baseball')
    expect(resolved.rules).deep.equals(PRESETS.baseball.rules)
    expect(resolved.source).deep.equals(everySource(DEFAULT))
  })

  it('league ipride.C → presetId ipride.C, homeRunLimit 1 from league preset', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } }
    ])
    expect(resolved.presetId).equals('ipride.C')
    expect(resolved.rules.homeRunLimit).equals(1)
    expect(resolved.source.homeRunLimit).deep.equals({
      level: 'league',
      kind: 'preset'
    })
  })

  it('league ipride.C, division override homeRunLimit 2 → homeRunLimit 2 from division override', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      { level: 'division', stored: { overrides: { homeRunLimit: 2 } } }
    ])
    expect(resolved.presetId).equals('ipride.C')
    expect(resolved.rules.homeRunLimit).equals(2)
    expect(resolved.source.homeRunLimit).deep.equals({
      level: 'division',
      kind: 'override'
    })
  })

  it('league ipride.C, team preset usaSoftball.slowpitch.mens.A → presetId usaSoftball.slowpitch.mens.A, homeRunLimit 10 from team preset', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      { level: 'team', stored: { preset: 'usaSoftball.slowpitch.mens.A' } }
    ])
    expect(resolved.presetId).equals('usaSoftball.slowpitch.mens.A')
    expect(resolved.rules).deep.equals(
      PRESETS['usaSoftball.slowpitch.mens.A'].rules
    )
    expect(resolved.rules.homeRunLimit).equals(10)
    expect(resolved.source).deep.equals(
      everySource({ level: 'team', kind: 'preset' })
    )
  })

  it('league ipride.C, division override homeRunLimit 2, game override homeRunLimit 4 → homeRunLimit 4 from game override', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      { level: 'division', stored: { overrides: { homeRunLimit: 2 } } },
      { level: 'game', stored: { overrides: { homeRunLimit: 4 } } }
    ])
    expect(resolved.rules.homeRunLimit).equals(4)
    expect(resolved.source.homeRunLimit).deep.equals({
      level: 'game',
      kind: 'override'
    })
  })

  it('league ipride.C with override homeRunLimit 3, division preset ipride.A → homeRunLimit 3 from league override, stealing false from division preset', function () {
    const resolved = resolveGameRules([
      {
        level: 'league',
        stored: { preset: 'ipride.C', overrides: { homeRunLimit: 3 } }
      },
      { level: 'division', stored: { preset: 'ipride.A' } }
    ])
    expect(resolved.presetId).equals('ipride.A')
    expect(resolved.rules.homeRunLimit).equals(3)
    expect(resolved.source.homeRunLimit).deep.equals({
      level: 'league',
      kind: 'override'
    })
    expect(resolved.rules.stealing).equals(false)
    expect(resolved.source.stealing).deep.equals({
      level: 'division',
      kind: 'preset'
    })
  })

  it('league ipride.C, division override homeRunLimit 2, team override stealing true → homeRunLimit from division override, stealing from team override, the other 40 switches from league preset', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      { level: 'division', stored: { overrides: { homeRunLimit: 2 } } },
      { level: 'team', stored: { overrides: { stealing: true } } }
    ])
    expect(resolved.rules).deep.equals({
      ...PRESETS['ipride.C'].rules,
      homeRunLimit: 2,
      stealing: true
    })
    expect(resolved.source).deep.equals({
      ...everySource({ level: 'league', kind: 'preset' }),
      homeRunLimit: { level: 'division', kind: 'override' },
      stealing: { level: 'team', kind: 'override' }
    })
  })

  it('division override stealing false, no preset → presetId baseball, stealing false from division override, the other 41 switches default from baseball', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: {} },
      { level: 'division', stored: { overrides: { stealing: false } } }
    ])
    expect(resolved.presetId).equals('baseball')
    expect(resolved.rules).deep.equals({
      ...PRESETS.baseball.rules,
      stealing: false
    })
    expect(resolved.source).deep.equals({
      ...everySource(DEFAULT),
      stealing: { level: 'division', kind: 'override' }
    })
  })

  it('league ipride.C, season override tiesAllowed false and extraInningRunner from inning 8 → both from season override', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      {
        level: 'season',
        stored: {
          overrides: {
            tiesAllowed: false,
            extraInningRunner: { fromInning: 8 }
          }
        }
      },
      { level: 'division', stored: null }
    ])
    expect(resolved.rules.tiesAllowed).equals(false)
    expect(resolved.rules.extraInningRunner).deep.equals({ fromInning: 8 })
    for (const key of ['tiesAllowed', 'extraInningRunner'] as const) {
      expect(resolved.source[key]).deep.equals({
        level: 'season',
        kind: 'override'
      })
    }
  })

  it('league ipride.C, division preset ipride.B with override homeRunLimit 3 → presetId ipride.B, homeRunLimit 3 from division override', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      {
        level: 'division',
        stored: { preset: 'ipride.B', overrides: { homeRunLimit: 3 } }
      }
    ])
    expect(resolved.presetId).equals('ipride.B')
    expect(resolved.rules.homeRunLimit).equals(3)
    expect(resolved.source.homeRunLimit).deep.equals({
      level: 'division',
      kind: 'override'
    })
    expect(resolved.source.twoStrikeFoul).deep.equals({
      level: 'division',
      kind: 'preset'
    })
  })

  it('game choices homeRuns home → ignored by resolution, rules equal league ipride.C’s', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      { level: 'game', stored: { choices: { homeRuns: 'home' } } }
    ])
    expect(resolved.rules).deep.equals(PRESETS['ipride.C'].rules)
    expect(resolved.source).deep.equals(
      everySource({ level: 'league', kind: 'preset' })
    )
  })

  it('league ipride.C → a copy: changing the resolved runAhead leaves PRESETS[ipride.C] unchanged', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } }
    ])
    resolved.rules.runAhead.push({ afterInning: 6, lead: 5 })
    resolved.rules.stealing = true
    expect(PRESETS['ipride.C'].rules.runAhead).to.have.length(3)
    expect(PRESETS['ipride.C'].rules.stealing).equals(false)
  })

  it('league ipride.C, division override homeRunLimit null → homeRunLimit null from division override', function () {
    const resolved = resolveGameRules([
      { level: 'league', stored: { preset: 'ipride.C' } },
      { level: 'division', stored: { overrides: { homeRunLimit: null } } }
    ])
    expect(resolved.rules.homeRunLimit).equals(null)
    expect(resolved.source.homeRunLimit).deep.equals({
      level: 'division',
      kind: 'override'
    })
  })

  it('league override homeRunLimit -1 (not cleaned) → ignored, homeRunLimit null default from baseball', function () {
    const resolved = resolveGameRules([
      {
        level: 'league',
        stored: { overrides: { homeRunLimit: -1 } }
      }
    ])
    expect(resolved.rules.homeRunLimit).equals(null)
    expect(resolved.source.homeRunLimit).deep.equals(DEFAULT)
  })
})
