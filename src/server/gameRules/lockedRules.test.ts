import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { resolveGameRules } from '../../common/gameRules/resolve'
import { isLocked, lockedRulesOf, readLock } from './lockedRules'

/** iPride C on both sides, ten fielders, between two divisions. */
const IPRIDE: GameRulesForGame = (() => {
  const chain = resolveGameRules([
    { level: 'division', stored: { preset: 'ipride.C' } },
    { level: 'team', stored: { overrides: { fielders: 10 } } }
  ])
  return rulesForGame({
    homeRules: chain,
    awayRules: chain,
    divisions: {
      home: { id: 'div_a', class: 'C' },
      away: { id: 'div_b', class: 'C' }
    }
  })
})()

/** The lock as stored and read back from jsonb. */
const stored = (rules: unknown): unknown => JSON.parse(JSON.stringify(rules))

describe('a game’s lock, as it is read', function () {
  it('reads a lock that checks as it is, with no problem', function () {
    expect(readLock(stored(IPRIDE))).deep.equals({ rules: IPRIDE })
  })

  it('keeps every part of a lock that no longer checks that still reads, and takes Baseball’s for the rest', function () {
    // As a lock written before a switch was added reads after it.
    const { fielders: _fielders, ...older } = IPRIDE.rules
    const read = readLock(stored({ ...IPRIDE, rules: older }))
    expect(read.problem).equals('rules.fielders is missing')
    expect(read.rules).deep.equals({
      ...IPRIDE,
      rules: { ...IPRIDE.rules, fielders: BASEBALL_GAME_RULES.rules.fielders }
    })

    // A value it no longer reads takes Baseball’s; a null that reads is kept.
    const odd = readLock(
      stored({
        ...IPRIDE,
        presetId: 'ipride.Z',
        homeRunLimit: { home: 'one', away: null },
        exhibition: 'no',
        pending: ['homeRuns', 'homeRuns', 'later'],
        divisions: { home: { id: '' }, away: IPRIDE.divisions.away }
      })
    )
    expect(odd.problem).equals('presetId is not valid')
    expect(odd.rules).deep.equals({
      ...IPRIDE,
      presetId: 'baseball',
      homeRunLimit: { home: null, away: null },
      exhibition: false,
      pending: ['homeRuns'],
      divisions: { home: null, away: IPRIDE.divisions.away }
    })
  })

  it('reads a lock that is not an object as Baseball', function () {
    for (const raw of ['nonsense', 7, [], null])
      expect(readLock(raw).rules, JSON.stringify(raw)).equals(
        BASEBALL_GAME_RULES
      )
  })

  it('is locked while either lock column is set, and only then has locked rules', function () {
    expect(isLocked({ locked_rules: null, locked_at: null })).equals(false)
    expect(
      lockedRulesOf('gam_a', { locked_rules: null, locked_at: null })
    ).equals(null)
    expect(
      lockedRulesOf('gam_a', {
        locked_rules: stored(IPRIDE),
        locked_at: new Date()
      })
    ).deep.equals(IPRIDE)
    // Never resolved again: a lock column with nothing readable is Baseball.
    expect(isLocked({ locked_rules: null, locked_at: new Date() })).equals(true)
    expect(
      lockedRulesOf('gam_b', { locked_rules: null, locked_at: new Date() })
    ).equals(BASEBALL_GAME_RULES)
    expect(
      lockedRulesOf('gam_c', { locked_rules: 'nonsense', locked_at: null })
    ).equals(BASEBALL_GAME_RULES)
  })
})
