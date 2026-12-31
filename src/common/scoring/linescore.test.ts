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
