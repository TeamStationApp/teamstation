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
  foldsAlike,
  foldsLikeBaseball,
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
      divisions: DIVISIONS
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
