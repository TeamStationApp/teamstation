import { expect } from 'chai'

import {
  answeredRules,
  asGameRulesForGame,
  BASEBALL_GAME_RULES,
  checkGameRulesForGame,
  rulesForGame
} from './forGame'
import { SET_SETTINGS } from './sets'
import { HOME_RUN_ANSWERS } from './stored'
import type { SoftballRules } from './types'

const ipride = (homeRunLimit: number | null): SoftballRules => ({
  set: 'ipride',
  ...SET_SETTINGS.ipride,
  homeRunLimit
})
const BASEBALL = { set: 'baseball' } as const

describe('the rules of a game', function () {
  it('gives each team its own limit where the league says nothing', function () {
    expect(
      rulesForGame({ homeRules: ipride(1), awayRules: ipride(3) })
    ).deep.equals({
      rules: ipride(1),
      homeRunLimit: { home: 1, away: 3 },
      pending: [],
      answer: null
    })
  })

  const LIMITS: Array<
    [
      home: number | null,
      away: number | null,
      want: Record<
        'own' | 'home' | 'lower' | 'higher',
        [number | null, number | null]
      >
    ]
  > = [
    [1, 3, { own: [1, 3], home: [1, 1], lower: [1, 1], higher: [3, 3] }],
    [
      null,
      3,
      {
        own: [null, 3],
        home: [null, null],
        lower: [3, 3],
        higher: [null, null]
      }
    ],
    [
      null,
      null,
      {
        own: [null, null],
        home: [null, null],
        lower: [null, null],
        higher: [null, null]
      }
    ]
  ]
  for (const [home, away, want] of LIMITS)
    for (const mode of HOME_RUN_ANSWERS)
      it(`takes ${mode} of ${home} at home and ${away} away, set or answered`, function () {
        const [h, a] = want[mode]
        const input = { homeRules: ipride(home), awayRules: ipride(away) }
        const set = rulesForGame({ ...input, between: mode })
        expect(set.homeRunLimit).deep.equals({ home: h, away: a })
        expect(set.rules).deep.equals(ipride(h))
        expect(set.answer).equals(null)

        const asked = rulesForGame({ ...input, between: 'choose' })
        const answered = rulesForGame({
          ...input,
          between: 'choose',
          answer: mode
        })
        // The phone's answer comes to what the server resolves.
        expect(answeredRules(asked, mode)).deep.equals(answered)
        expect(answered.homeRunLimit).deep.equals({ home: h, away: a })
        expect(answered.pending).deep.equals([])
        expect(answered.answer).equals(home === away ? null : mode)
      })

  it('asks only where the league leaves it open and the limits differ', function () {
    const between = 'choose' as const
    expect(
      rulesForGame({ homeRules: ipride(1), awayRules: ipride(3), between })
    ).deep.include({
      pending: ['homeRuns'],
      homeRunLimit: { home: 1, away: 3 }
    })
    expect(
      rulesForGame({ homeRules: ipride(2), awayRules: ipride(2), between })
        .pending
    ).deep.equals([])
  })

  it('has no limits, question or answer under a Baseball home team', function () {
    expect(
      rulesForGame({
        homeRules: BASEBALL,
        awayRules: ipride(3),
        between: 'choose',
        answer: 'lower'
      })
    ).deep.equals(BASEBALL_GAME_RULES)
  })

  it('gives a Baseball visitor no limit of its own', function () {
    expect(
      rulesForGame({ homeRules: ipride(2), awayRules: BASEBALL }).homeRunLimit
    ).deep.equals({ home: 2, away: null })
  })

  it('leaves a game answered before as it is', function () {
    const answered = rulesForGame({
      homeRules: ipride(1),
      awayRules: ipride(3),
      between: 'choose',
      answer: 'own'
    })
    expect(answeredRules(answered, 'lower')).equals(answered)
  })
})

describe("a game's stored rules", function () {
  const stored = rulesForGame({
    homeRules: ipride(1),
    awayRules: ipride(3),
    between: 'choose'
  })

  it('reads back what it stored', function () {
    for (const game of [stored, answeredRules(stored, 'higher')])
      expect(
        checkGameRulesForGame(JSON.parse(JSON.stringify(game)))
      ).deep.equals(game)
    // What the migration locks a game already scored with.
    expect(
      checkGameRulesForGame({
        rules: { set: 'baseball' },
        homeRunLimit: { home: null, away: null },
        pending: [],
        answer: null
      })
    ).deep.equals(BASEBALL_GAME_RULES)
  })

  it('names what is wrong', function () {
    const { answer: _answer, ...unanswered } = stored
    for (const [raw, problem] of [
      [null, 'Game rules must be an object'],
      [unanswered, 'answer is missing'],
      [{ ...stored, answer: 'choose' }, 'answer is not valid'],
      [{ ...stored, pending: ['runLimit'] }, 'pending is not valid'],
      [
        { ...stored, pending: ['homeRuns', 'homeRuns'] },
        'pending is not valid'
      ],
      [{ ...stored, pending: 'homeRuns' }, 'pending is not valid'],
      [{ ...stored, homeRunLimit: 3 }, 'homeRunLimit must be an object'],
      [
        { ...stored, homeRunLimit: { home: 1 } },
        'homeRunLimit.away is missing'
      ],
      [
        { ...stored, homeRunLimit: { home: -1, away: 1 } },
        'homeRunLimit.home is not valid'
      ],
      [{ ...stored, rules: { set: 'ipride' } }, 'rules.homeRunLimit is missing']
    ] as const)
      expect(() => checkGameRulesForGame(raw), problem).throws(problem)
  })

  it('answers null for rules it cannot read, those of an older build included', function () {
    expect(asGameRulesForGame(undefined)).equals(null)
    expect(asGameRulesForGame({ presetId: 'ipride.C' })).equals(null)
    expect(asGameRulesForGame(stored)).deep.equals(stored)
  })
})
