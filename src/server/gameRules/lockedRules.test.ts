import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { ipride, softballGame } from '../../test/softballRules'
import { isLocked, lockedRulesOf, readLock } from './lockedRules'

const IPRIDE = softballGame({ homeRunLimit: 1, fielders: 9 })

/** The lock as stored and read back from jsonb. */
const stored = (rules: unknown): unknown => JSON.parse(JSON.stringify(rules))

describe('a game’s lock, as it is read', function () {
  it('reads a lock that checks as it is, with no problem', function () {
    for (const rules of [IPRIDE, BASEBALL_GAME_RULES])
      expect(readLock(stored(rules))).deep.equals({ rules })
  })

  it('keeps every part of a lock that still reads, and takes its set’s own value for the rest', function () {
    // As a lock written before a setting was added reads after it.
    const { missingBatter: _missing, ...older } = ipride({
      homeRunLimit: 1,
      fielders: 9
    })
    const read = readLock(stored({ ...IPRIDE, rules: older }))
    expect(read.problem).equals('rules.missingBatter is missing')
    expect(read.rules).deep.equals(IPRIDE)

    const odd = readLock(
      stored({
        rules: { ...IPRIDE.rules, startCount: '2-2' },
        homeRunLimit: { home: 'one', away: 4 },
        pending: ['homeRuns', 'homeRuns', 'later'],
        answer: 'most'
      })
    )
    expect(odd.problem).not.equals(undefined)
    expect(odd.rules).deep.equals({
      rules: IPRIDE.rules,
      homeRunLimit: { home: null, away: 4 },
      pending: ['homeRuns'],
      answer: null
    })
    // The answer is kept where it reads.
    expect(
      readLock(stored({ ...IPRIDE, rules: older, answer: 'lower' })).rules
        .answer
    ).equals('lower')
  })

  it('reads a lock with no set it knows as Baseball', function () {
    for (const raw of ['nonsense', 7, [], null])
      expect(readLock(raw).rules, JSON.stringify(raw)).equals(
        BASEBALL_GAME_RULES
      )
    for (const raw of [{}, { rules: { set: 'cricket' } }, { rules: 'none' }])
      expect(readLock(raw).rules, JSON.stringify(raw)).deep.equals(
        BASEBALL_GAME_RULES
      )
  })

  it('is locked while either lock column is set, and only then has locked rules', function () {
    const now = new Date()
    expect(isLocked({ locked_rules: null, locked_at: null })).equals(false)
    expect(
      lockedRulesOf('gam_a', { locked_rules: null, locked_at: null })
    ).equals(null)
    expect(
      lockedRulesOf('gam_a', { locked_rules: stored(IPRIDE), locked_at: now })
    ).deep.equals(IPRIDE)
    // Never resolved again: a lock column with nothing readable is Baseball.
    expect(isLocked({ locked_rules: null, locked_at: now })).equals(true)
    expect(
      lockedRulesOf('gam_b', { locked_rules: null, locked_at: now })
    ).equals(BASEBALL_GAME_RULES)
    expect(
      lockedRulesOf('gam_c', { locked_rules: 'nonsense', locked_at: null })
    ).equals(BASEBALL_GAME_RULES)
  })
})
