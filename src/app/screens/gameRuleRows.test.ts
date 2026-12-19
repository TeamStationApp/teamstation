import { expect } from 'chai'
import { describe, it } from 'mocha'

import { PRESET_IDS, PRESETS } from '../../common/gameRules/presets'
import { GAME_RULE_KEYS, type GameRules } from '../../common/gameRules/types'
import {
  formatRunAhead,
  GAME_RULE_ROWS,
  GAME_RULE_SECTIONS,
  type GameRuleRow,
  ordinal,
  stepsWith
} from './gameRuleRows'

const rowOf = (key: keyof GameRules): GameRuleRow =>
  GAME_RULE_ROWS.find(row => row.key === key)!

describe('Game Rules rows', () => {
  it('has exactly one row for every switch, and rows in every section', () => {
    for (const key of GAME_RULE_KEYS)
      expect(GAME_RULE_ROWS.filter(row => row.key === key).length, key).equals(
        1
      )
    expect(GAME_RULE_ROWS.length).equals(GAME_RULE_KEYS.length)
    for (const section of GAME_RULE_SECTIONS)
      expect(
        GAME_RULE_ROWS.some(row => row.section === section),
        section
      ).equals(true)
  })

  it('maps each nullable and union value to its control and back', () => {
    const cases: Array<[keyof GameRules, unknown]> = [
      ['homeRunLimit', null],
      ['homeRunLimit', 0],
      ['homeRunLimit', 7],
      ['extraInningRunner', null],
      ['extraInningRunner', { fromInning: 8 }],
      ['twoStrikeFoul', 'stays'],
      ['twoStrikeFoul', 'out'],
      ['twoStrikeFoul', { courtesyFouls: 1 }],
      ['twoStrikeFoul', { courtesyFouls: 3 }],
      ['eraInnings', null],
      ['eraInnings', 7],
      ['scheduledInnings', null],
      ['stealing', true],
      ['stealing', false],
      ['fielders', 10],
      ['runAhead', [{ afterInning: 3, lead: 20 }]]
    ]
    for (const [key, value] of cases) {
      const row = rowOf(key)
      expect(row.fromControl(row.toControl(value)), key).deep.equals(value)
    }
  })

  it('formats every value', () => {
    const shows = (key: keyof GameRules, value: unknown): string =>
      rowOf(key).format(value)
    expect(
      formatRunAhead([
        { afterInning: 3, lead: 20 },
        { afterInning: 4, lead: 15 },
        { afterInning: 5, lead: 10 }
      ])
    ).equals('20 after 3, 15 after 4, 10 after 5')
    expect(shows('runAhead', [])).equals('Off')
    expect(shows('forfeitScore', { winner: 7, loser: 0 })).equals('7–0')
    expect(shows('runsPerHalfInning', null)).equals('Off')
    expect(
      shows('runsPerHalfInning', {
        runs: 5,
        innings: [1, 2],
        exemptLastAndExtra: true
      })
    ).equals('5 runs, innings 1, 2, not the last or extra innings')
    expect(
      shows('runsPerHalfInning', {
        runs: 4,
        innings: 'all',
        exemptLastAndExtra: false
      })
    ).equals('4 runs')
    expect(shows('winStarterInnings', null)).equals('Off')
    expect(shows('winStarterInnings', { full: 4, shortGame: 3 })).equals(
      '4 innings, 3 in a short game'
    )
    expect(shows('outReasons', [])).equals('None')
    expect(
      shows('outReasons', ['leftBaseEarly', 'lookBack', 'secondPlate'])
    ).equals('Left base early, Look-back, Second plate')
    expect(shows('homeRunLimit', null)).equals('Unlimited')
    expect(shows('homeRunLimit', 0)).equals('0')
    expect(shows('extraInningRunner', { fromInning: 8 })).equals('From the 8th')
    expect(shows('extraInningRunner', null)).equals('Off')
    expect(rowOf('extraInningRunner').formatControl!('off')).equals('Off')
    expect(rowOf('extraInningRunner').formatControl!(9)).equals('From the 9th')
    expect(shows('twoStrikeFoul', { courtesyFouls: 1 })).equals(
      '1 courtesy foul'
    )
    expect(shows('twoStrikeFoul', { courtesyFouls: 2 })).equals(
      '2 courtesy fouls'
    )
    expect(shows('twoStrikeFoul', 'stays')).equals('Count stays')
    expect(shows('stealing', true)).equals('On')
    expect(shows('stealing', false)).equals('Off')
    expect(shows('fielders', 10)).equals('10')
    expect(shows('startBalls', 1)).equals('1')
    expect(shows('overLimit', 'inningEndingOut')).equals('Ends inning')
    expect(shows('eraInnings', null)).equals('Default')
    expect(shows('eraInnings', 7)).equals('7')
    expect(
      rowOf('twoStrikeFoul').options!('courtesy3').map(o => o.label)
    ).deep.equals([
      'Count stays',
      'Out',
      '1 courtesy foul',
      '2 courtesy fouls',
      '3 courtesy fouls'
    ])
    expect(rowOf('fielders').options!(9).map(o => o.id)).deep.equals([
      9, 10, 11
    ])
    expect([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st'
    ]).deep.equals([1, 2, 3, 4, 11, 12, 13, 21].map(ordinal))
  })

  it('steps through every preset’s value, and a served value outside the range in order', () => {
    for (const row of GAME_RULE_ROWS.filter(row => row.control === 'stepper'))
      for (const id of PRESET_IDS) {
        const control = row.toControl(PRESETS[id].rules[row.key])
        expect(row.steps!(control), `${row.key} ${id}`).includes(control)
      }
    expect(rowOf('ballsForWalk').steps!(6)).deep.equals([1, 2, 3, 4, 6])
    expect(stepsWith([3, 4], 1, ['off'], ['end'])).deep.equals([
      'off',
      1,
      3,
      4,
      'end'
    ])
    const homeRuns = rowOf('homeRunLimit')
    expect(homeRuns.steps!('unlimited')).deep.equals([
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      'unlimited'
    ])
    expect(homeRuns.formatControl!('unlimited')).equals('Unlimited')
    for (const key of [
      'scheduledInnings',
      'regulationAfter',
      'eraInnings'
    ] as const) {
      const row = rowOf(key)
      expect(row.steps!('default')[0], key).equals('default')
      expect(row.formatControl!('default'), key).equals('Default')
    }
  })
})
