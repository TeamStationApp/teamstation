import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asGameRulesForGame,
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  type GameRulesForGame,
  rulesForGame,
  type RulesForGameInput
} from './forGame'
import type { DivisionPair } from './pairs'
import { type PresetId, PRESETS } from './presets'
import { type ResolvedGameRules, resolveGameRules } from './resolve'
import { rulesSummary } from './summary'
import type { GameRules } from './types'

const chain = (
  presetId: PresetId,
  overrides: Partial<GameRules> = {}
): ResolvedGameRules =>
  resolveGameRules([
    { level: 'division', stored: { preset: presetId, overrides } }
  ])

const C = chain('ipride.C') // HR limit 1
const A = chain('ipride.A') // HR limit 5
const UNLIMITED = chain('baseball')

const pairOf = (rules: Partial<DivisionPair>): DivisionPair => ({
  a: 'div-c',
  b: 'div-a',
  homeRuns: 'own',
  runLimit: 'off',
  exhibition: false,
  ...rules
})

const forGame = (input: Partial<RulesForGameInput>): GameRulesForGame =>
  rulesForGame({ homeRules: C, awayRules: A, ...input })

const roundTrip = <T>(value: T): Record<string, any> =>
  JSON.parse(JSON.stringify(value))

describe('a game’s rules', function () {
  describe('home-run limits', function () {
    it('gives each team its own limit with no pair, or with own', function () {
      for (const pair of [null, pairOf({ homeRuns: 'own' })]) {
        expect(forGame({ pair }).homeRunLimit).deep.equals({
          home: 1,
          away: 5
        })
      }
    })

    it('gives both teams the home limit under home', function () {
      expect(
        forGame({ pair: pairOf({ homeRuns: 'home' }) }).homeRunLimit
      ).deep.equals({ home: 1, away: 1 })
    })

    it('picks by limit under lower and higher, an unlimited side included', function () {
      expect(
        forGame({ pair: pairOf({ homeRuns: 'lower' }) }).homeRunLimit
      ).deep.equals({ home: 1, away: 1 })
      expect(
        forGame({ pair: pairOf({ homeRuns: 'higher' }) }).homeRunLimit
      ).deep.equals({ home: 5, away: 5 })
      const unlimited = { homeRules: UNLIMITED, awayRules: A }
      expect(
        rulesForGame({ ...unlimited, pair: pairOf({ homeRuns: 'lower' }) })
          .homeRunLimit
      ).deep.equals({ home: 5, away: 5 })
      expect(
        rulesForGame({ ...unlimited, pair: pairOf({ homeRuns: 'higher' }) })
          .homeRunLimit
      ).deep.equals({ home: null, away: null })
    })
  })

  describe('choices', function () {
    it('leaves homeRuns pending until answered, each team keeping its own limit', function () {
      const game = forGame({ pair: pairOf({ homeRuns: 'choose' }) })
      expect(game.pending).deep.equals(['homeRuns'])
      expect(game.homeRunLimit).deep.equals({ home: 1, away: 5 })
      expect(game.choices).deep.equals({})
    })

    it('resolves an answered homeRuns choice', function () {
      const game = forGame({
        pair: pairOf({ homeRuns: 'choose' }),
        choices: { homeRuns: 'higher' }
      })
      expect(game.pending).deep.equals([])
      expect(game.homeRunLimit).deep.equals({ home: 5, away: 5 })
      expect(game.choices).deep.equals({ homeRuns: 'higher' })
    })

    it('drops an answer to a choice the pair does not leave open', function () {
      const game = forGame({
        pair: pairOf({ homeRuns: 'home' }),
        choices: { homeRuns: 'higher', runLimit: true }
      })
      expect(game.choices).deep.equals({})
      expect(game.homeRunLimit).deep.equals({ home: 1, away: 1 })
    })
  })

  describe('run limits', function () {
    const capped = chain('ipride.C', {
      runsPerHalfInning: {
        runs: 6,
        innings: [1, 2, 3],
        exemptLastAndExtra: true
      }
    })

    it('runLimit {runs: 5} limits every half inning to 5 runs', function () {
      expect(
        forGame({ pair: pairOf({ runLimit: { runs: 5 } }) }).runsPerHalfInning
      ).deep.equals({ runs: 5, innings: 'all', exemptLastAndExtra: false })
    })

    it('keeps the home chain’s run limit under off', function () {
      expect(
        rulesForGame({
          homeRules: capped,
          awayRules: A,
          pair: pairOf({ runLimit: 'off' })
        }).runsPerHalfInning
      ).deep.equals(capped.rules.runsPerHalfInning)
      expect(forGame({ pair: null }).runsPerHalfInning).equals(null)
    })

    it('leaves a run-limit choice pending until answered', function () {
      const game = rulesForGame({
        homeRules: capped,
        awayRules: A,
        pair: pairOf({ runLimit: 'choose' })
      })
      expect(game.pending).deep.equals(['runLimit'])
      expect(game.runsPerHalfInning).deep.equals(capped.rules.runsPerHalfInning)
    })

    it('applies the home chain’s limit, else the away chain’s, when answered yes, and none when answered no', function () {
      const pair = pairOf({ runLimit: 'choose' })
      expect(
        rulesForGame({
          homeRules: capped,
          awayRules: A,
          pair,
          choices: { runLimit: true }
        }).runsPerHalfInning
      ).deep.equals(capped.rules.runsPerHalfInning)
      expect(
        rulesForGame({
          homeRules: A,
          awayRules: capped,
          pair,
          choices: { runLimit: true }
        }).runsPerHalfInning
      ).deep.equals(capped.rules.runsPerHalfInning)
      const no = rulesForGame({
        homeRules: capped,
        awayRules: A,
        pair,
        choices: { runLimit: false }
      })
      expect(no.runsPerHalfInning).equals(null)
      expect(no.choices).deep.equals({ runLimit: false })
      expect(no.pending).deep.equals([])
    })

    it('lists both pending choices in order', function () {
      expect(
        rulesForGame({
          homeRules: capped,
          awayRules: A,
          pair: pairOf({ homeRuns: 'choose', runLimit: 'choose' })
        }).pending
      ).deep.equals(['homeRuns', 'runLimit'])
    })

    it('asks no run-limit choice when neither chain has a run limit, and drops its answer', function () {
      for (const choices of [{}, { runLimit: true }]) {
        const game = forGame({ pair: pairOf({ runLimit: 'choose' }), choices })
        expect(game.pending).deep.equals([])
        expect(game.choices).deep.equals({})
        expect(game.runsPerHalfInning).equals(null)
      }
    })
  })

  describe('the rest of the game’s rules', function () {
    it('puts the game’s home limit and run limit in its rules, so they read as the game from the home side', function () {
      const game = forGame({
        pair: pairOf({ homeRuns: 'higher', runLimit: { runs: 5 } })
      })
      expect(game.homeRunLimit).deep.equals({ home: 5, away: 5 })
      expect(game.rules.homeRunLimit).equals(5)
      expect(game.rules.runsPerHalfInning).deep.equals(game.runsPerHalfInning)
      expect(rulesSummary(game.rules)).to.include('HR limit 5')
      const own = forGame({ pair: null })
      expect(own.homeRunLimit).deep.equals({ home: 1, away: 5 })
      expect(own.rules.homeRunLimit).equals(1)
    })

    it('is an exhibition only when the pair says so', function () {
      expect(forGame({ pair: pairOf({ exhibition: true }) }).exhibition).equals(
        true
      )
      expect(forGame({ pair: null }).exhibition).equals(false)
    })

    it('takes the shared switches and preset from the home chain', function () {
      const game = rulesForGame({ homeRules: A, awayRules: C })
      expect(game.presetId).equals('ipride.A')
      expect(game.rules).deep.equals(PRESETS['ipride.A'].rules)
    })

    it('passes the divisions through, and shares nothing with its inputs', function () {
      const divisions = {
        home: { id: 'div-c', class: 'C' },
        away: { id: 'div-a', class: 'A' }
      }
      const pair = pairOf({ runLimit: { runs: 5 } })
      const game = forGame({ pair, divisions })
      expect(game.divisions).deep.equals(divisions)
      expect(game.divisions.home).not.equal(divisions.home)
      expect(game.rules).not.equal(C.rules)
      expect(game.rules.runAhead).not.equal(C.rules.runAhead)
      game.rules.runAhead.push({ afterInning: 6, lead: 1 })
      expect(C.rules.runAhead).to.have.length(3)
    })
  })

  describe('Baseball', function () {
    it('has no limits, nothing pending, no choices or divisions, and is frozen', function () {
      expect(BASEBALL_GAME_RULES).deep.equals({
        presetId: 'baseball',
        rules: PRESETS.baseball.rules,
        homeRunLimit: { home: null, away: null },
        runsPerHalfInning: null,
        exhibition: false,
        pending: [],
        choices: {},
        divisions: { home: null, away: null }
      })
      expect(Object.isFrozen(BASEBALL_GAME_RULES.rules.runAhead)).equals(true)
      expect(() => {
        BASEBALL_GAME_RULES.pending.push('homeRuns')
      }).to.throw(TypeError)
    })
  })

  describe('the strict check', function () {
    const game = forGame({
      pair: pairOf({ homeRuns: 'choose', runLimit: 'choose' }),
      choices: { homeRuns: 'lower' },
      divisions: { home: { id: 'div-c', class: 'C' }, away: null }
    })

    it('accepts a game’s rules and returns a copy', function () {
      expect(checkGameRulesForGame(BASEBALL_GAME_RULES)).deep.equals(
        BASEBALL_GAME_RULES
      )
      expect(checkGameRulesForGame(BASEBALL_GAME_RULES)).not.equal(
        BASEBALL_GAME_RULES
      )
      expect(checkGameRulesForGame(roundTrip(game))).deep.equals(game)
    })

    const broken: Array<
      [string, (raw: Record<string, any>) => unknown, string]
    > = [
      ['presetId', raw => ({ ...raw, presetId: 'toString' }), 'presetId'],
      [
        'rules.stealing',
        raw => ({ ...raw, rules: { ...raw.rules, stealing: 'no' } }),
        'rules.stealing'
      ],
      [
        'homeRunLimit.away',
        raw => ({ ...raw, homeRunLimit: { home: 1, away: -2 } }),
        'homeRunLimit.away'
      ],
      [
        'runsPerHalfInning',
        raw => ({ ...raw, runsPerHalfInning: { runs: 0 } }),
        'runsPerHalfInning'
      ],
      ['exhibition', raw => ({ ...raw, exhibition: 'no' }), 'exhibition'],
      [
        'a repeated pending entry',
        raw => ({ ...raw, pending: ['runLimit', 'runLimit'] }),
        'pending'
      ],
      [
        'choices.homeRuns',
        raw => ({ ...raw, choices: { homeRuns: 'choose' } }),
        'choices.homeRuns'
      ],
      [
        'divisions.home.id',
        raw => ({
          ...raw,
          divisions: { ...raw.divisions, home: { id: '', class: 'C' } }
        }),
        'divisions.home.id'
      ],
      [
        'a missing key',
        raw => {
          const { exhibition, ...rest } = raw
          return rest
        },
        'exhibition is missing'
      ],
      ['undefined', () => undefined, 'Game rules must be an object'],
      ['null', () => null, 'Game rules must be an object']
    ]
    for (const [what, breakIt, message] of broken) {
      it(`names ${what}`, function () {
        expect(() => checkGameRulesForGame(breakIt(roundTrip(game)))).to.throw(
          TypeError,
          message
        )
      })
    }

    it('names every other bad part', function () {
      const raw = roundTrip(game)
      const cases: Array<[unknown, string]> = [
        [{ ...raw, pending: 'homeRuns' }, 'pending must be an array'],
        [{ ...raw, choices: [] }, 'choices must be an object'],
        [
          { ...raw, divisions: { ...raw.divisions, away: 7 } },
          'divisions.away must be an object'
        ],
        [
          {
            ...raw,
            divisions: { ...raw.divisions, home: { id: 'div-c', class: 3 } }
          },
          'divisions.home.class is not valid'
        ],
        [{ ...raw, rules: 'baseball' }, 'rules must be an object']
      ]
      for (const [broken, message] of cases) {
        expect(() => checkGameRulesForGame(broken), message).to.throw(
          TypeError,
          message
        )
      }
    })
  })

  describe('the nullable cleaner', function () {
    it('returns an equal copy of a game’s rules', function () {
      expect(asGameRulesForGame(BASEBALL_GAME_RULES)).deep.equals(
        BASEBALL_GAME_RULES
      )
      const game = forGame({ pair: pairOf({ homeRuns: 'home' }) })
      expect(asGameRulesForGame(roundTrip(game))).deep.equals(game)
    })

    it('returns null without throwing for absent or bad rules', function () {
      const raw = roundTrip(BASEBALL_GAME_RULES)
      const { pending, ...missing } = raw
      for (const bad of [
        undefined,
        null,
        'baseball',
        missing,
        { ...raw, rules: { ...raw.rules, stealing: 'no' } },
        { ...raw, presetId: 'toString' }
      ]) {
        expect(asGameRulesForGame(bad)).equals(null)
      }
      expect(pending).deep.equals([])
    })

    it('falls back as a caller writes it', function () {
      expect(asGameRulesForGame(undefined) ?? BASEBALL_GAME_RULES).equals(
        BASEBALL_GAME_RULES
      )
    })
  })
})
