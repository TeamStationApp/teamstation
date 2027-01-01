import { expect } from 'chai'
import { describe, it } from 'mocha'

import { ipride, softballGame, usaSoftball } from '../test/softballRules'
import { BASEBALL_GAME_RULES, type GameRulesForGame } from './gameRules/forGame'
import { resolveGameRules } from './gameRules/resolve'
import { rulesSummary } from './gameRules/summary'
import type { RuleLevel } from './gameRules/types'
import { asGroupDetail } from './publicGroups'
import {
  asGameRulesAnswer,
  asServedGameRules,
  asTeamRulesAnswer,
  checkHomeRunAnswer,
  checkStoredGameRules,
  foldsAlike,
  foldsLikeBaseball,
  sameJson,
  servedGameRules
} from './servedGameRules'

const C = softballGame({ homeRunLimit: 1 })
const RESOLVED = resolveGameRules([
  { level: 'league', stored: { set: 'ipride' } },
  { level: 'division', stored: { homeRunLimit: 2 } }
])

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The same value with every object's keys written in reverse order. */
const reversed = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(reversed)
    : value != null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, reversed(item)])
        )
      : value

describe('a group’s served rules', function () {
  it('carry their summary and the level each came from, and read back', function () {
    const served = servedGameRules(RESOLVED)
    expect(served).deep.equals({
      summary: rulesSummary(RESOLVED.rules),
      rules: ipride({ homeRunLimit: 2 }),
      source: RESOLVED.source
    })
    expect(served.source.set).equals('league')
    expect(served.source.homeRunLimit).equals('division')
    expect(asServedGameRules(copy(served))).deep.equals(served)
    const baseball = servedGameRules(resolveGameRules([]))
    expect(asServedGameRules(copy(baseball))).deep.equals({
      summary: 'Baseball rules',
      rules: { set: 'baseball' },
      source: { set: null }
    })
  })

  it('read as undefined where a value is bad', function () {
    const served = copy(servedGameRules(RESOLVED))
    for (const raw of [
      null,
      'ipride',
      { ...served, summary: 3 },
      { ...served, source: null },
      { ...served, rules: { ...served.rules, fielders: 12 } },
      { ...served, rules: { ...served.rules, set: 'cricket' } },
      { ...served, source: { ...served.source, set: 'club' } },
      { ...served, source: { ...served.source, fielders: 'game' } }
    ])
      expect(asServedGameRules(raw), JSON.stringify(raw)).equals(undefined)
  })
})

describe('a rules answer', function () {
  it('is cleaned strictly for a game', function () {
    const answer = { locked: true, rules: C, summary: rulesSummary(C.rules) }
    expect(asGameRulesAnswer(copy(answer))).deep.equals(answer)
    for (const [raw, problem] of [
      [[], 'must be an object'],
      [{ ...answer, locked: 'yes' }, 'locked'],
      [{ ...answer, summary: null }, 'summary'],
      [{ ...answer, rules: { ...C, rules: { set: 'cricket' } } }, 'set']
    ] as const)
      expect(() => asGameRulesAnswer(raw), problem).throws(TypeError, problem)
  })

  it('is cleaned strictly for a team', function () {
    const answer = { rules: ipride({ homeRunLimit: 1 }) }
    expect(asTeamRulesAnswer(copy(answer))).deep.equals(answer)
    expect(() => asTeamRulesAnswer({ rules: { set: 'cricket' } })).throws(
      TypeError,
      'set'
    )
    expect(() => asTeamRulesAnswer(null)).throws(TypeError)
  })
})

describe('whether two games’ rules fold alike', function () {
  it('they do whatever the order of the keys, the answer that gave the limits and the name of the set', function () {
    expect(foldsAlike(C, reversed(copy(C)) as GameRulesForGame)).equals(true)
    expect(foldsAlike(C, { ...C, answer: 'lower' })).equals(true)
    const named = { ...C, rules: { ...C.rules, set: 'usaSoftball' as const } }
    expect(foldsAlike(C, named as GameRulesForGame)).equals(true)
  })

  it('they do not where a setting, a limit or the open question differs', function () {
    for (const other of [
      softballGame({ homeRunLimit: 1, overLimit: 'out' }),
      softballGame({ homeRunLimit: 1, twoStrikeFoul: 'out' }),
      softballGame({ homeRunLimit: 1, startCount: '0-0' }),
      softballGame({ homeRunLimit: 1, fielders: 9 }),
      softballGame({ homeRunLimit: 1, missingBatter: 'skipped' }),
      { ...C, homeRunLimit: { home: 1, away: 4 } },
      { ...C, homeRunLimit: { home: 4, away: 1 } },
      { ...C, pending: ['homeRuns' as const] },
      BASEBALL_GAME_RULES
    ])
      expect(foldsAlike(C, other), JSON.stringify(other)).equals(false)
  })

  it('and only Baseball folds like Baseball', function () {
    expect(foldsLikeBaseball(BASEBALL_GAME_RULES)).equals(true)
    expect(foldsLikeBaseball(copy(BASEBALL_GAME_RULES))).equals(true)
    expect(foldsLikeBaseball(C)).equals(false)
    expect(
      foldsLikeBaseball(softballGame({ startCount: '0-0', fielders: 9 }))
    ).equals(false)
  })
})

describe('a group detail’s Game Rules', function () {
  const detail = {
    group: {
      kind: 'division',
      id: 'div_a',
      name: 'Majors',
      imageUrl: null,
      locality: null
    },
    parents: [],
    children: [],
    participatingDivisions: [],
    competingTeams: [],
    staff: [],
    games: [],
    nonMemberView: false,
    canManage: true
  }

  it('are read where served, and left out where not', function () {
    const resolved = servedGameRules(RESOLVED)
    const read = asGroupDetail({
      ...detail,
      gameRules: { homeRunLimit: 2, unknown: true },
      leagueGameRules: { set: 'ipride', betweenDivisions: 'choose' },
      resolvedGameRules: resolved
    })
    expect(read.gameRules).deep.equals({ homeRunLimit: 2 })
    expect(read.leagueGameRules).deep.equals({
      set: 'ipride',
      betweenDivisions: 'choose'
    })
    expect(read.resolvedGameRules).deep.equals(resolved)
    const none = asGroupDetail({
      ...detail,
      gameRules: null,
      leagueGameRules: null
    })
    expect(none.gameRules).equals(null)
    expect(none.leagueGameRules).equals(null)
    for (const absent of [
      asGroupDetail(detail),
      // Rules this app cannot read are left out, never refused.
      asGroupDetail({ ...detail, resolvedGameRules: { summary: 'x' } })
    ])
      for (const key of ['gameRules', 'leagueGameRules', 'resolvedGameRules'])
        expect(key in absent, key).equals(false)
  })
})

/** The message a strict cleaner refuses `raw` with. */
const refusal = (check: (raw: unknown) => unknown, raw: unknown): string => {
  try {
    check(raw)
  } catch (error) {
    expect(error).instanceOf(TypeError)
    return (error as TypeError).message
  }
  throw new Error(`${JSON.stringify(raw)} was not refused`)
}

describe('Game Rules as a write takes them', function () {
  const at =
    (level: RuleLevel) =>
    (raw: unknown): unknown =>
      checkStoredGameRules(raw, level)

  it('compares JSON whatever the order of its keys', function () {
    expect(
      sameJson({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })
    ).equals(true)
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).equals(false)
    expect(sameJson([1, 2], [2, 1])).equals(false)
    expect(sameJson(null, null)).equals(true)
  })

  it('takes a level’s set and settings exactly as sent', function () {
    const { set: _set, ...settings } = usaSoftball({ homeRunLimit: 3 })
    for (const raw of [
      {},
      { set: 'baseball' },
      { homeRunLimit: null },
      { set: 'usaSoftball', ...settings }
    ])
      for (const level of ['league', 'division', 'team'] as const)
        expect(at(level)(raw)).deep.equals(raw)
    const between = { set: 'ipride', betweenDivisions: 'choose' }
    expect(at('league')(between)).deep.equals(between)
  })

  it('refuses whatever a lenient read would drop, naming it', function () {
    for (const [raw, message] of [
      ['ipride', 'gameRules must be an object or null'],
      [[], 'gameRules must be an object or null'],
      [{ set: 'iPride' }, 'gameRules.set is not valid'],
      [{ set: null }, 'gameRules.set is not valid'],
      [{ fielders: 12 }, 'gameRules.fielders is not valid'],
      [{ homeRunLimit: -1 }, 'gameRules.homeRunLimit is not valid'],
      [{ overLimit: null }, 'gameRules.overLimit is not valid'],
      [{ betweenDivisions: 'most' }, 'gameRules.betweenDivisions is not valid'],
      [{ stealing: true }, 'gameRules.stealing is not a field here']
    ] as const)
      expect(refusal(at('league'), raw), JSON.stringify(raw)).equals(message)
    // Only a league says whose limit applies between its divisions.
    for (const level of ['division', 'team'] as const)
      expect(refusal(at(level), { betweenDivisions: 'own' })).equals(
        'gameRules.betweenDivisions is not a field here'
      )
    expect(
      refusal(raw => checkStoredGameRules(raw, 'team', 'rules'), { set: 'x' })
    ).equals('rules.set is not valid')
  })

  it('takes the answer a league leaves to game start, exactly as sent', function () {
    for (const homeRuns of ['own', 'home', 'lower', 'higher'])
      expect(checkHomeRunAnswer({ homeRuns })).equals(homeRuns)
    for (const [raw, message] of [
      [{ homeRuns: 'choose' }, 'homeRuns is not valid'],
      [{}, 'homeRuns is not valid'],
      [{ homeRuns: 'own', runLimit: true }, 'runLimit is not a field here'],
      ['lower', 'The answer must be an object']
    ] as const)
      expect(refusal(checkHomeRunAnswer, raw), JSON.stringify(raw)).equals(
        message
      )
  })
})
