import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame,
  rulesForGame
} from './gameRules/forGame'
import type { DivisionPair } from './gameRules/pairs'
import { type PresetId, PRESETS } from './gameRules/presets'
import { type ResolvedGameRules, resolveGameRules } from './gameRules/resolve'
import { rulesSummary } from './gameRules/summary'
import { asGroupDetail } from './publicGroups'
import {
  asGameRulesAnswer,
  asServedGameRules,
  asTeamRulesAnswer,
  checkDivisionPairs,
  checkGameChoices,
  checkStoredGameRules,
  foldsAlike,
  foldsLikeBaseball,
  NON_FOLDING_RULE_KEYS,
  ownGameRules,
  sameJson,
  servedGameRules
} from './servedGameRules'

const chain = (presetId: PresetId): ResolvedGameRules =>
  resolveGameRules([{ level: 'division', stored: { preset: presetId } }])

const gameOf = (presetId: PresetId): GameRulesForGame =>
  rulesForGame({ homeRules: chain(presetId), awayRules: chain(presetId) })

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

const DIVISIONS: GameRulesForGame['divisions'] = {
  home: { id: 'div_a', class: 'A' },
  away: { id: 'div_b', class: 'B' }
}

describe('servedGameRules', () => {
  it('serves resolved rules with their summary', () => {
    const resolved = chain('ipride.C')
    const served = servedGameRules(resolved)
    expect(served).to.deep.equal({
      presetId: 'ipride.C',
      summary: rulesSummary(resolved.rules),
      rules: resolved.rules,
      source: resolved.source
    })
    expect(served.summary).to.contain('HR limit 1')
  })

  it('reads served rules back and gives undefined for a bad value', () => {
    const served = copy(servedGameRules(chain('ipride.A')))
    expect(asServedGameRules(served)).to.deep.equal(served)
    expect(asServedGameRules(null)).to.equal(undefined)
    expect(asServedGameRules('ipride.A')).to.equal(undefined)
    expect(asServedGameRules({ ...served, presetId: 'cricket' })).to.equal(
      undefined
    )
    expect(asServedGameRules({ ...served, summary: 3 })).to.equal(undefined)
    expect(asServedGameRules({ ...served, source: null })).to.equal(undefined)
    expect(
      asServedGameRules({ ...served, rules: { ...served.rules, fielders: 12 } })
    ).to.equal(undefined)
    expect(
      asServedGameRules({
        ...served,
        source: {
          ...served.source,
          stealing: { level: 'club', kind: 'preset' }
        }
      })
    ).to.equal(undefined)
    expect(
      asServedGameRules({
        ...served,
        source: { ...served.source, stealing: 'preset' }
      })
    ).to.equal(undefined)
  })

  it('cleans a game rules answer, and throws on bad rules', () => {
    const rules = { ...copy(gameOf('ipride.C')), divisions: DIVISIONS }
    const answer = {
      locked: true,
      rules,
      summary: rulesSummary(rules.rules),
      divisions: DIVISIONS,
      mayEdit: false,
      own: null
    }
    expect(asGameRulesAnswer(copy(answer))).to.deep.equal(answer)
    expect(
      asGameRulesAnswer({ ...copy(answer), divisions: undefined }).divisions
    ).to.deep.equal(DIVISIONS)
    expect(() =>
      asGameRulesAnswer({ ...answer, rules: { ...rules, presetId: 'cricket' } })
    ).to.throw(TypeError, 'presetId')
    expect(() => asGameRulesAnswer({ ...answer, locked: 'yes' })).to.throw(
      TypeError,
      'locked'
    )
    expect(() => asGameRulesAnswer({ ...answer, summary: null })).to.throw(
      TypeError,
      'summary'
    )
    expect(() =>
      asGameRulesAnswer({
        ...answer,
        divisions: { home: { id: '' }, away: null }
      })
    ).to.throw(TypeError, 'divisions.home')
    expect(() => asGameRulesAnswer([])).to.throw(TypeError)
  })
})

describe('foldsAlike', () => {
  it('holds for a set and itself with its keys in another order', () => {
    const rules = gameOf('ipride.C')
    expect(
      foldsAlike(rules, reversed(copy(rules)) as GameRulesForGame)
    ).to.equal(true)
  })

  it('holds for sets that differ only in what folds nothing', () => {
    const rules = gameOf('ipride.A')
    for (const other of [
      { ...rules, presetId: 'ipride.B' as PresetId },
      { ...rules, exhibition: true },
      { ...rules, choices: { homeRuns: 'lower' as const } },
      { ...rules, divisions: DIVISIONS }
    ]) {
      expect(foldsAlike(rules, other)).to.equal(true)
    }
  })

  it('fails when a switch, a home-run limit, the run limit or a pending choice differs', () => {
    const rules = gameOf('ipride.A')
    for (const other of [
      { ...rules, rules: { ...rules.rules, stealing: !rules.rules.stealing } },
      { ...rules, homeRunLimit: { ...rules.homeRunLimit, home: 4 } },
      { ...rules, homeRunLimit: { ...rules.homeRunLimit, away: 4 } },
      {
        ...rules,
        runsPerHalfInning: {
          runs: 5,
          innings: 'all' as const,
          exemptLastAndExtra: false
        }
      },
      { ...rules, pending: ['homeRuns' as const] }
    ]) {
      expect(foldsAlike(rules, other)).to.equal(false)
    }
    expect(foldsAlike(gameOf('ipride.C'), gameOf('ipride.A'))).to.equal(false)
  })
})

/** Baseball with each switch that folds no play set otherwise, one at a time. */
const nonFolding = (): GameRulesForGame[] => {
  const base = BASEBALL_GAME_RULES
  const changed: Partial<GameRulesForGame['rules']> = {
    forfeitScore: { winner: 7, loser: 0 },
    doubleForfeit: 'noResult',
    tiesAllowed: false,
    eraInnings: 7,
    decisions: 'ncaa',
    winStarterInnings: { full: 5, shortGame: 4 },
    mba: !base.rules.mba,
    foulOutIsStrikeout: !base.rules.foulOutIsStrikeout
  }
  return NON_FOLDING_RULE_KEYS.map(key => ({
    ...base,
    rules: { ...base.rules, [key]: changed[key] }
  }))
}

describe('the rules that fold no play', () => {
  it('are exactly the eight result and statistics switches', () => {
    expect([...NON_FOLDING_RULE_KEYS]).deep.equals([
      'forfeitScore',
      'doubleForfeit',
      'tiesAllowed',
      'eraInnings',
      'decisions',
      'winStarterInnings',
      'mba',
      'foulOutIsStrikeout'
    ])
  })

  it('leave Baseball folding alike when any one of them changes', () => {
    for (const other of nonFolding()) {
      expect(JSON.stringify(other.rules)).not.equals(
        JSON.stringify(BASEBALL_GAME_RULES.rules)
      )
      expect(foldsAlike(BASEBALL_GAME_RULES, other)).to.equal(true)
      expect(foldsLikeBaseball(other)).to.equal(true)
    }
  })

  it('still tell apart the switches that fold: walks, the placed runner, home-run limits', () => {
    const base = BASEBALL_GAME_RULES
    for (const other of [
      { ...base, rules: { ...base.rules, ballsForWalk: 3 } },
      {
        ...base,
        rules: {
          ...base.rules,
          tiebreakerRunChargedToTeam: !base.rules.tiebreakerRunChargedToTeam
        }
      },
      { ...base, rules: { ...base.rules, homeRunLimit: 2 } }
    ])
      expect(foldsAlike(base, other)).to.equal(false)
  })

  it('make Baseball with no ties still Baseball, and iPride C not', () => {
    expect(
      foldsLikeBaseball({
        ...BASEBALL_GAME_RULES,
        rules: { ...BASEBALL_GAME_RULES.rules, tiesAllowed: false }
      })
    ).to.equal(true)
    expect(foldsLikeBaseball(gameOf('ipride.C'))).to.equal(false)
  })
})

describe('foldsLikeBaseball', () => {
  it('holds for Baseball, whatever folds nothing and the order of its keys', () => {
    expect(foldsLikeBaseball(BASEBALL_GAME_RULES)).to.equal(true)
    for (const other of [
      { ...BASEBALL_GAME_RULES, exhibition: true },
      { ...BASEBALL_GAME_RULES, divisions: DIVISIONS },
      { ...BASEBALL_GAME_RULES, presetId: 'ipride.C' as PresetId },
      { ...BASEBALL_GAME_RULES, choices: { runLimit: true } },
      reversed(copy(BASEBALL_GAME_RULES)) as GameRulesForGame
    ]) {
      expect(foldsLikeBaseball(other)).to.equal(true)
    }
  })

  it('fails for rules that fold otherwise', () => {
    const pair: DivisionPair = {
      a: 'div_a',
      b: 'div_b',
      homeRuns: 'choose',
      runLimit: 'off',
      exhibition: false
    }
    for (const other of [
      gameOf('ipride.C'),
      {
        ...BASEBALL_GAME_RULES,
        homeRunLimit: { home: null, away: 3 }
      },
      {
        ...BASEBALL_GAME_RULES,
        runsPerHalfInning: {
          runs: 5,
          innings: 'all' as const,
          exemptLastAndExtra: false
        }
      },
      rulesForGame({
        homeRules: { presetId: 'baseball', rules: PRESETS.baseball.rules },
        awayRules: { presetId: 'baseball', rules: PRESETS.baseball.rules },
        pair
      })
    ]) {
      expect(foldsLikeBaseball(other)).to.equal(false)
    }
  })
})

describe('asGroupDetail', () => {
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

  it('reads the stored and resolved Game Rules, and leaves both out when absent', () => {
    const resolved = servedGameRules(
      resolveGameRules([
        { level: 'league', stored: { preset: 'ipride.C' } },
        { level: 'division', stored: { overrides: { homeRunLimit: 2 } } }
      ])
    )
    const read = asGroupDetail({
      ...detail,
      gameRules: { overrides: { homeRunLimit: 2, unknown: true } },
      resolvedGameRules: resolved
    })
    expect(read.gameRules).deep.equals({ overrides: { homeRunLimit: 2 } })
    expect(read.resolvedGameRules).deep.equals(resolved)
    expect(read.resolvedGameRules?.source.homeRunLimit).deep.equals({
      level: 'division',
      kind: 'override'
    })
    expect(asGroupDetail({ ...detail, gameRules: null }).gameRules).equals(null)
    const absent = asGroupDetail(detail)
    expect('gameRules' in absent).equals(false)
    expect('resolvedGameRules' in absent).equals(false)
    // Served rules this app cannot read are left out, never refused.
    expect(
      'resolvedGameRules' in
        asGroupDetail({ ...detail, resolvedGameRules: { presetId: 'x' } })
    ).equals(false)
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
  it('compares JSON whatever the order of its keys', function () {
    expect(
      sameJson({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })
    ).equals(true)
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).equals(false)
    expect(sameJson([1, 2], [2, 1])).equals(false)
    expect(sameJson(null, null)).equals(true)
  })

  it('takes a level’s preset and overrides exactly as sent', function () {
    expect(
      checkStoredGameRules({
        preset: 'ipride.C',
        overrides: {
          homeRunLimit: null,
          fielders: 10,
          runsPerHalfInning: {
            exemptLastAndExtra: false,
            runs: 5,
            innings: 'all'
          }
        }
      })
    ).deep.equals({
      preset: 'ipride.C',
      overrides: {
        homeRunLimit: null,
        fielders: 10,
        runsPerHalfInning: {
          runs: 5,
          innings: 'all',
          exemptLastAndExtra: false
        }
      }
    })
    // Neither, or no override, stores nothing.
    expect(checkStoredGameRules({})).deep.equals({})
    expect(checkStoredGameRules({ overrides: {} })).deep.equals({})
  })

  it('refuses whatever a lenient read would drop, naming it', function () {
    for (const [raw, message] of [
      ['ipride.C', 'gameRules must be an object or null'],
      [[], 'gameRules must be an object or null'],
      [{ preset: 'ipride.c' }, 'gameRules.preset is not a preset'],
      [{ preset: null }, 'gameRules.preset is not a preset'],
      [{ overrides: [] }, 'gameRules.overrides must be an object'],
      [
        { overrides: { stealing: 'yes' } },
        'gameRules.overrides.stealing is not valid'
      ],
      [
        { overrides: { fielders: 12 } },
        'gameRules.overrides.fielders is not valid'
      ],
      [
        { overrides: { unknown: 1 } },
        'gameRules.overrides.unknown is not a switch'
      ],
      // A shape with a key the switch does not take.
      [
        { overrides: { extraInningRunner: { fromInning: 8, base: 2 } } },
        'gameRules.overrides.extraInningRunner is not valid'
      ],
      [
        { choices: { homeRuns: 'lower' } },
        'gameRules.choices is not a field here'
      ]
    ] as const)
      expect(refusal(checkStoredGameRules, raw), JSON.stringify(raw)).equals(
        message
      )
    expect(
      refusal(raw => checkStoredGameRules(raw, 'rules'), { preset: 'x' })
    ).equals('rules.preset is not a preset')
  })

  it('takes a game’s choices exactly as sent', function () {
    expect(
      checkGameChoices({ homeRuns: 'lower', runLimit: false })
    ).deep.equals({ homeRuns: 'lower', runLimit: false })
    expect(checkGameChoices({})).deep.equals({})
    for (const [raw, message] of [
      [{ homeRuns: 'Lower' }, 'choices.homeRuns is not valid'],
      [{ runLimit: 'yes' }, 'choices.runLimit is not valid'],
      [{ homeRuns: null }, 'choices.homeRuns is not valid'],
      [{ innings: 3 }, 'choices.innings is not a field here'],
      [null, 'Game choices must be an object'],
      ['lower', 'Game choices must be an object']
    ] as const)
      expect(refusal(checkGameChoices, raw), JSON.stringify(raw)).equals(
        message
      )
  })

  it('takes a season’s division pairs exactly as sent', function () {
    const pair: DivisionPair = {
      a: 'div_a',
      b: 'div_b',
      homeRuns: 'choose',
      runLimit: { runs: 5 },
      exhibition: false
    }
    const other: DivisionPair = {
      a: 'div_a',
      b: 'div_c',
      homeRuns: 'lower',
      runLimit: 'off',
      exhibition: true
    }
    expect(checkDivisionPairs([pair, other])).deep.equals([pair, other])
    expect(checkDivisionPairs([])).deep.equals([])
    for (const [raw, message] of [
      ['none', 'divisionPairs must be an array or null'],
      [['pair'], 'divisionPairs[0] must be an object'],
      [[pair, { ...other, a: '' }], 'divisionPairs[1].a must be a division id'],
      [
        [{ ...pair, b: 'div_a' }],
        'divisionPairs[0].b must be another division'
      ],
      [
        [{ ...pair, homeRuns: 'most' }],
        'divisionPairs[0].homeRuns is not valid'
      ],
      [
        [{ ...pair, runLimit: { runs: 0 } }],
        'divisionPairs[0].runLimit is not valid'
      ],
      [
        [{ ...pair, runLimit: { runs: 5, innings: 'all' } }],
        'divisionPairs[0].runLimit is not valid'
      ],
      [[{ ...pair, runLimit: 'on' }], 'divisionPairs[0].runLimit is not valid'],
      [
        [{ ...pair, exhibition: 'no' }],
        'divisionPairs[0].exhibition is not valid'
      ],
      [
        [{ a: 'div_a', b: 'div_b', homeRuns: 'own', runLimit: 'off' }],
        'divisionPairs[0].exhibition is not valid'
      ],
      [[{ ...pair, note: 'x' }], 'divisionPairs[0].note is not a field here'],
      [
        [pair, { ...other, a: 'div_b', b: 'div_a' }],
        'divisionPairs[1] joins divisions an earlier pair joins'
      ]
    ] as const)
      expect(refusal(checkDivisionPairs, raw), JSON.stringify(raw)).equals(
        message
      )
  })

  it("reads mayEdit and own on a rules answer, an older server's as not editable and owning nothing, and throws on a wrong type", () => {
    const rules = { ...copy(gameOf('ipride.C')), divisions: DIVISIONS }
    const older = {
      locked: false,
      rules,
      summary: rulesSummary(rules.rules),
      divisions: DIVISIONS
    }
    expect(asGameRulesAnswer(copy(older))).to.deep.include({
      mayEdit: false,
      own: null
    })
    const own = {
      preset: 'ipride.A',
      overrides: { ballsForWalk: 3 },
      choices: { runLimit: true }
    }
    expect(
      asGameRulesAnswer({ ...copy(older), mayEdit: true, own })
    ).to.deep.include({ mayEdit: true, own })
    // What does not clean is dropped; nothing left is null.
    expect(
      asGameRulesAnswer({
        ...copy(older),
        mayEdit: false,
        own: { preset: 'cricket', overrides: { nonsense: 1 } }
      }).own
    ).to.equal(null)
    expect(() => asGameRulesAnswer({ ...older, mayEdit: 'yes' })).to.throw(
      TypeError,
      'mayEdit'
    )
    expect(() => asGameRulesAnswer({ ...older, own: 'ipride.A' })).to.throw(
      TypeError,
      'own'
    )
    expect(ownGameRules(null)).to.equal(null)
    expect(ownGameRules({ preset: 'ipride.C' })).to.deep.equal({
      preset: 'ipride.C'
    })
  })

  it('checks a team rules answer: a preset and its rules', () => {
    const resolved = chain('ipride.C')
    const answer = { presetId: resolved.presetId, rules: resolved.rules }
    expect(asTeamRulesAnswer(copy(answer))).to.deep.equal(answer)
    expect(asTeamRulesAnswer(copy(answer)).rules.fielders).to.equal(10)
    expect(() =>
      asTeamRulesAnswer({ ...answer, presetId: 'cricket' })
    ).to.throw(TypeError, 'presetId')
    expect(() => asTeamRulesAnswer(null)).to.throw(TypeError)
  })
})
