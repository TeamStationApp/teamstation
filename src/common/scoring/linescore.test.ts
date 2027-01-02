import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { GumboPlay } from '../gumboPlay'
import { leftOnBase, lineScoreOfPlays } from './linescore'
import { carriedScore } from './reopenEffect'

const play = (
  atBatIndex: number,
  ...runners: Array<{ id: number; end: string; eventType: string }>
): GumboPlay =>
  ({
    about: { atBatIndex, inning: 8, halfInning: 'top' },
    result: { eventType: 'single' },
    teamStation: { version: 2, actions: [] },
    runners: runners.map(({ id, end, eventType }) => ({
      movement: { start: null, end, isOut: false },
      details: { eventType, runner: { id } }
    }))
  }) as unknown as GumboPlay

describe('the runners a half left on base', function () {
  it('counts each runner once, a placed one and one put on his base after him included', function () {
    expect(
      leftOnBase([
        play(0, { id: 1, end: '2B', eventType: 'runner_placed' }),
        play(1, { id: 2, end: '1B', eventType: 'single' })
      ])
    ).equals(2)
    expect(
      leftOnBase([
        play(0, { id: 1, end: '2B', eventType: 'runner_placed' }),
        play(1, { id: 2, end: '2B', eventType: 'runner_placed' })
      ])
    ).equals(2)
  })
})

describe('the line score of a game reopened with its score', function () {
  /** One scoreless play in each half given, as `1T`, after the plays before. */
  const scoredOn = (
    before: GumboPlay[],
    halves: string[],
    score: { awayScore: number; homeScore: number }
  ): GumboPlay[] => [
    ...before,
    ...halves.map(
      (half, index) =>
        ({
          about: {
            atBatIndex: before.length + index,
            inning: Number(half.slice(0, -1)),
            halfInning: half.endsWith('T') ? 'top' : 'bottom'
          },
          result: { eventType: 'field_out', ...score }
        }) as unknown as GumboPlay
    )
  ]
  const runs = (plays: GumboPlay[]): number[][] => {
    const { away, home } = lineScoreOfPlays(plays)
    return [away.runs, home.runs]
  }

  it('keeps both totals in the 1st, however far it is scored on', function () {
    const score = { awayScore: 5, homeScore: 3 }
    const carried = carriedScore({ linescore: null, ...score })
    expect(runs(carried)).deep.equals([[5], [3]])
    const halves = ['1T', '1B', '2T', '2B', '3T', '3B']
    const lines = halves.map((_, index) =>
      runs(scoredOn(carried, halves.slice(0, index + 1), score))
    )
    expect(lines).deep.equals([
      [[5], [3]],
      [[5], [3]],
      [[5, 0], [3]],
      [
        [5, 0],
        [3, 0]
      ],
      [
        [5, 0, 0],
        [3, 0]
      ],
      [
        [5, 0, 0],
        [3, 0, 0]
      ]
    ])
  })

  it('leaves runs its innings do not add up to where the score opened', function () {
    const score = { awayScore: 5, homeScore: 7 }
    const carried = carriedScore({
      linescore: {
        innings: [
          { num: 1, away: { runs: 1 }, home: { runs: 0 } },
          { num: 2, away: { runs: 1 }, home: { runs: 0 } }
        ]
      },
      ...score
    })
    const opened = [
      [1, 4],
      [0, 7]
    ]
    expect(runs(carried)).deep.equals(opened)
    expect(runs(scoredOn(carried, ['2B', '3T', '3B'], score))).deep.equals(
      opened.map(side => [...side, 0])
    )
  })

  /** The runs of each inning as the board shows them: `away/home`. */
  const board = (plays: GumboPlay[]): string[] =>
    lineScoreOfPlays(plays).innings.map(
      ({ num, away, home }) => `${num}: ${away.runs ?? '-'}/${home.runs ?? '-'}`
    )
  const TOTALS = { awayScore: 2, homeScore: 6 }

  it('keeps both totals in the 1st once its inning is corrected to a later one', function () {
    const carried = carriedScore({ linescore: null, ...TOTALS })
    for (const halves of [['6T'], ['6T', '6B'], ['6T', '6B', '7T']])
      expect(board(scoredOn(carried, halves, TOTALS))[0]).equals('1: 2/6')
    expect(board(scoredOn(carried, ['6T', '6B'], TOTALS))).deep.equals([
      '1: 2/6',
      '6: 0/0'
    ])
    expect(board(scoredOn(carried, ['3B'], TOTALS))).deep.equals([
      '1: 2/6',
      '3: -/0'
    ])
  })

  it('gives a half only what was scored in it once its inning is corrected to an earlier one', function () {
    const away = [1, 0, 2, 0, 0, 1]
    const home = [3, 0, 0, 4, 1, 1]
    const linescore = {
      innings: away.map((runs, index) => ({
        num: index + 1,
        away: { runs },
        home: { runs: home[index] }
      }))
    }
    const carried = carriedScore({ linescore, awayScore: 4, homeScore: 9 })
    const before = ['1: 1/3', '2: 0/0', '3: 2/0', '4: 0/4']
    expect(board(carried)).deep.equals([...before, '5: 0/1', '6: 1/1'])
    // Back half an inning, a run a side; then back to the 2nd, one each again.
    for (const [halves, after] of [
      [
        ['6T', '6B'],
        [...before, '5: 0/1', '6: 2/2']
      ],
      [
        ['2T', '2B'],
        ['1: 1/3', '2: 1/1', '3: 2/0', '4: 0/4', '5: 0/1', '6: 1/1']
      ]
    ]) {
      const top = scoredOn(carried, [halves[0]], { awayScore: 5, homeScore: 9 })
      const plays = scoredOn(top, [halves[1]], { awayScore: 5, homeScore: 10 })
      expect(board(plays)).deep.equals(after)
    }
  })

  it('gives the side in the field the runs the score holds for it: in its last half, or in that inning', function () {
    const opened = (side: 'away' | 'home'): GumboPlay[] =>
      carriedScore({
        linescore: {
          innings: [1, 2].map(num => ({ num, [side]: { runs: 1 } }))
        },
        awayScore: 4,
        homeScore: 4
      })
    expect(board(opened('home'))).deep.equals(['1: -/1', '2: 4/3'])
    // The bottom of the 2nd is still to come: no half has the runs yet.
    expect(board(opened('away'))).deep.equals(['1: 1/-', '2: 3/-'])
    expect(
      board(scoredOn(opened('away'), ['2B'], { awayScore: 4, homeScore: 5 }))
    ).deep.equals(['1: 1/-', '2: 3/5'])
  })

  it('passes over a play with no half and one with no score', function () {
    const carried = carriedScore({ linescore: null, ...TOTALS })
    const [nowhere, unscored] = scoredOn(carried, ['1T', '1T'], TOTALS).slice(1)
    nowhere.about.halfInning = undefined
    nowhere.result.homeScore = 9
    unscored.result.awayScore = undefined
    unscored.result.homeScore = undefined
    const plays = [...carried, nowhere, unscored]
    expect(board(scoredOn(plays, ['1B'], TOTALS))).deep.equals(['1: 2/6'])
  })

  it('keeps a score put right while the other side bats in the half that side last batted in', function () {
    const carried = carriedScore({
      linescore: {
        innings: [1, 2].map(num => ({ num, away: { runs: 2 }, home: {} }))
      },
      awayScore: 4,
      homeScore: 0
    })
    const played = scoredOn(carried, ['3T'], { awayScore: 4, homeScore: 0 })
    const right = { awayScore: 5, homeScore: 0 }
    const halves = ['3B', '4T', '4B', '5T']
    for (let count = 1; count <= halves.length; count++)
      expect(
        runs(scoredOn(played, halves.slice(0, count), right))[0].slice(0, 3)
      ).deep.equals([2, 2, 1])
  })

  it('reads a correction an import opens with as it did before', function () {
    const score = { awayScore: 0, homeScore: 4 }
    const [{ about, result }] = carriedScore({ linescore: null, ...score })
    const { carried: _, ...unmarked } = result
    const plays = scoredOn(
      [{ about, result: unmarked }],
      ['1T', '1B', '2T', '2B'],
      score
    )
    expect(runs(plays)).deep.equals([
      [0, 0],
      [0, 4]
    ])
  })
})
