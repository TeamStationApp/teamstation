import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asGumboPlay, type GumboPlay } from '../../common/gumboPlay'
import {
  lopsidedGame,
  recapInputOf,
  tieGame,
  walkOffGame
} from '../../test/recapGames'
import { type RecapFacts, recapFacts, scoresAfter } from './facts'

type Told = [half: 'top' | 'bottom', inning: number, away: number, home: number]

const playsOf = (told: Told[], eventType = 'single'): GumboPlay[] =>
  told.map(([halfInning, inning, awayScore, homeScore], atBatIndex) =>
    asGumboPlay({
      about: { atBatIndex, halfInning, inning },
      result: { eventType, awayScore, homeScore }
    })
  )
function factsOf(told: Told[], eventType?: string): RecapFacts {
  const plays = playsOf(told, eventType)
  const last = scoresAfter(plays).at(-1)!
  return recapFacts(plays, {
    away: { name: 'Hawks', teamId: 'tem_a', score: last.away },
    home: { name: 'Pines', teamId: 'tem_h', score: last.home },
    lines: null,
    nameOf: () => undefined
  })
}

describe('recap facts', function () {
  it('calls a walk-off by a hit, a walk or a home run', function () {
    for (const type of ['single', 'walk'])
      expect(
        factsOf(
          [
            ['top', 6, 3, 3],
            ['bottom', 6, 3, 4]
          ],
          type
        ).walkOff,
        type
      ).equals(true)
    expect(
      factsOf(
        [
          ['top', 6, 3, 1],
          ['bottom', 6, 3, 5]
        ],
        'home_run'
      ).walkOff
    ).equals(true)
    // The game's only play.
    expect(factsOf([['bottom', 1, 0, 1]]).walkOff).equals(true)
  })

  it('calls no other home win one', function () {
    const cases: Record<string, Told[]> = {
      'ahead already': [
        ['top', 6, 3, 4],
        ['bottom', 6, 3, 5]
      ],
      'the last run scored earlier': [
        ['bottom', 5, 3, 4],
        ['top', 6, 3, 4]
      ],
      'the go-ahead run, with more outs after it': [
        ['top', 6, 3, 3],
        ['bottom', 6, 3, 4],
        ['bottom', 6, 3, 4]
      ],
      'a tie': [
        ['top', 6, 4, 3],
        ['bottom', 6, 4, 4]
      ],
      'the visitors’ win': [['top', 6, 4, 3]]
    }
    for (const [why, told] of Object.entries(cases))
      expect(factsOf(told).walkOff, why).equals(false)
    // A final score typed over the plays' own is not what the play made.
    expect(
      recapFacts(playsOf([['bottom', 6, 3, 4]]), {
        away: { name: 'Hawks', teamId: 'tem_a', score: 3 },
        home: { name: 'Pines', teamId: 'tem_h', score: 9 },
        lines: null,
        nameOf: () => undefined
      }).walkOff
    ).equals(false)
  })

  it('counts lead changes, ties and the most each side trailed by', function () {
    const facts = factsOf([
      ['top', 1, 0, 0],
      ['top', 1, 2, 0],
      ['bottom', 1, 2, 2],
      ['bottom', 1, 2, 3],
      ['bottom', 1, 2, 3],
      ['top', 2, 3, 3],
      ['bottom', 2, 3, 6],
      ['top', 3, 7, 6]
    ])
    expect(facts).deep.include({
      winner: 'Hawks',
      leadChanges: 2,
      timesTied: 2,
      largestDeficitFaced: { away: 3, home: 2 },
      lastPlay: 'top 3'
    })
  })

  it('gives runs by inning, with none for a half that was not played', function () {
    const facts = factsOf([
      ['top', 1, 1, 0],
      ['bottom', 1, 1, 2],
      ['top', 2, 1, 2]
    ])
    expect(facts.runsByInning.away).deep.equals([1, 0])
    expect(facts.runsByInning.home[0]).equals(2)
    expect(facts.runsByInning.home[1] ?? null).equals(null)
    expect(facts.winner).equals('Pines')
    expect(facts.boxScore).deep.equals({})
  })

  it('keeps the last score through a play stored without one', function () {
    const plays = [
      ...playsOf([['top', 1, 2, 0]]),
      asGumboPlay({ about: { atBatIndex: 1 }, result: { eventType: 'walk' } })
    ]
    expect(scoresAfter(plays)).deep.equals([
      { away: 2, home: 0 },
      { away: 2, home: 0 }
    ])
    expect(
      recapFacts([], {
        away: { name: 'Hawks', teamId: 'tem_a', score: 0 },
        home: { name: 'Pines', teamId: 'tem_h', score: 0 },
        lines: [],
        nameOf: () => undefined
      })
    ).deep.include({ winner: 'tie', walkOff: false, lastPlay: '' })
  })

  it('tells a tie scored in the engine', async function () {
    const { facts } = recapInputOf(await tieGame())
    expect(facts).deep.include({
      winner: 'tie',
      walkOff: false,
      leadChanges: 2,
      timesTied: 1,
      largestDeficitFaced: { away: 1, home: 1 },
      lastPlay: 'bottom 6'
    })
    expect(facts.runsByInning).deep.equals({
      away: [1, 2, 0, 0, 0, 0],
      home: [2, 1, 0, 0, 0, 0]
    })
  })

  it('tells a walk-off, with a box score of both sides', async function () {
    const { facts } = recapInputOf(await walkOffGame())
    expect(facts).deep.include({
      winner: 'Valley Pines',
      walkOff: true,
      leadChanges: 3,
      lastPlay: 'bottom 6'
    })
    const { away, home } = facts.boxScore
    expect(home?.batting.find(({ name }) => name === 'Shohei O')).deep.equals({
      name: 'Shohei O',
      line: '2-for-3',
      runs: 2,
      rbi: 2,
      homeRuns: 1
    })
    expect(home?.batting[0].name).equals('Mookie B')
    expect(
      home?.batting.find(({ name }) => name === 'Teoscar H')?.stolenBases
    ).equals(3)
    expect(away?.pitching).lengthOf(1)
    // Four innings and five, then one out in the last.
    expect(away?.pitching[0]).deep.include({
      name: 'Gerrit C',
      started: true,
      innings: '5 1/3'
    })
    expect(home?.pitching[0]).deep.include({ name: 'Tyler G', innings: '6' })
  })

  it('tells a lopsided game', async function () {
    const { facts } = recapInputOf(await lopsidedGame())
    expect(facts).deep.include({
      winner: 'Harbor Hawks',
      walkOff: false,
      leadChanges: 0,
      timesTied: 0,
      largestDeficitFaced: { away: 0, home: 8 }
    })
  })
})
