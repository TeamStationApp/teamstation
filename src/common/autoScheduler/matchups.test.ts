import { expect } from 'chai'
import { describe, it } from 'mocha'

import { division, fixedGame, PARTICIPANTS } from './fixtures.test'
import {
  buildMatchups,
  divisionNeeds,
  divisionTeams,
  fixedCounts,
  keyMatchups,
  type Matchup,
  orient,
  regularPairs
} from './matchups'
import { mulberry32 } from './random'
import type { EngineDivision, FixedGame } from './types'

function matchups(
  of: EngineDivision,
  fixed: FixedGame[] = [],
  active: Set<string> | null = null,
  seed = 1
): Matchup[] {
  return buildMatchups(
    of,
    { regular: of.settings.regularGames },
    fixed,
    active,
    mulberry32(seed)
  )
}

function gamesOf(list: Matchup[], team: string): number {
  return list.filter(
    game => game.homeTeamId === team || game.awayTeamId === team
  ).length
}

function meetings(list: Matchup[]): Map<string, number> {
  const met = new Map<string, number>()
  for (const game of list) {
    const key = [game.homeTeamId, game.awayTeamId].sort().join('|')
    met.set(key, (met.get(key) ?? 0) + 1)
  }
  return met
}

const teams = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `tem_${i}`)

describe('buildMatchups', () => {
  it('gives every participant its games, all regular-season games', () => {
    const list = matchups(division())
    expect(list).length(14)
    for (const team of PARTICIPANTS) expect(gamesOf(list, team)).equals(4)
    expect(list.every(game => !game.exhibition)).equals(true)
  })

  it('gives a team once flagged for exhibition the same games as the rest', () => {
    const flagged = [...PARTICIPANTS, 'tem_otters']
    const list = matchups(division({}, { participants: flagged }))
    expect(list).length(16)
    for (const team of flagged) expect(gamesOf(list, team)).equals(4)
    expect(list.every(game => !game.exhibition)).equals(true)
  })

  it('keeps opponents even within one', () => {
    for (const [n, games] of [
      [7, 4],
      [8, 10],
      [6, 7],
      [10, 12]
    ]) {
      for (const seed of [1, 2, 3]) {
        const list = matchups(
          division({ regularGames: games }, { participants: teams(n) }),
          [],
          null,
          seed
        )
        const low = Math.floor(games / (n - 1))
        const high = Math.ceil(games / (n - 1))
        const met = meetings(list)
        const counts: number[] = []
        for (let a = 0; a < n; a++)
          for (let b = a + 1; b < n; b++)
            counts.push(met.get(`tem_${a}|tem_${b}`) ?? 0)
        expect(Math.min(...counts), `${n}×${games}`).at.least(low)
        expect(Math.max(...counts), `${n}×${games}`).at.most(high)
        for (const team of teams(n)) expect(gamesOf(list, team)).equals(games)
      }
    }
  })

  it('balances home and away within one for every team', () => {
    for (const [n, games] of [
      [7, 4],
      [8, 9],
      [5, 6]
    ]) {
      const list = matchups(
        division({ regularGames: games }, { participants: teams(n) })
      )
      for (const team of teams(n)) {
        const home = list.filter(game => game.homeTeamId === team).length
        const away = list.filter(game => game.awayTeamId === team).length
        expect(Math.abs(home - away), team).at.most(1)
      }
    }
  })

  it('counts fixed regular games toward the need, and fixed exhibition games toward none', () => {
    const fixed = [
      fixedGame('g1', 'tem_hawks', 'tem_owls', '2027-04-10T15:00:00Z'),
      fixedGame('g2', 'tem_hawks', 'tem_otters', '2027-04-17T15:00:00Z', 90, {
        exhibition: true
      }),
      fixedGame('g3', 'tem_bears', 'tem_owls', '2027-04-17T15:00:00Z', 90, {
        divisionId: 'sea_other'
      })
    ]
    const list = matchups(division(), fixed)
    expect(gamesOf(list, 'tem_hawks')).equals(3)
    expect(gamesOf(list, 'tem_owls')).equals(3)
    expect(gamesOf(list, 'tem_bears')).equals(4)
    expect(list.every(game => !game.exhibition)).equals(true)
    // The fixed exhibition game with the Otters met nobody it counts for.
    expect(fixedCounts(division(), fixed).get('tem_hawks')).deep.equals({
      regular: 1
    })
    // Hawks and Owls already met, so they don't meet again.
    expect(meetings(list).get('tem_hawks|tem_owls') ?? 0).equals(0)
  })

  it('gives teams left out of a partial run no new games', () => {
    const active = new Set(['tem_hawks', 'tem_owls', 'tem_bears'])
    const list = matchups(division({ regularGames: 2 }), [], active)
    for (const game of list) {
      expect(active.has(game.homeTeamId)).equals(true)
      expect(active.has(game.awayTeamId)).equals(true)
    }
    expect(gamesOf(list, 'tem_hawks')).equals(2)
    expect(gamesOf(list, 'tem_owls')).equals(2)
    expect(gamesOf(list, 'tem_bears')).equals(2)
  })

  it('keys games stably and repeats for the same seed', () => {
    const list = matchups(
      division({ regularGames: 6 }, { participants: teams(3) })
    )
    expect(new Set(list.map(game => game.key)).size).equals(list.length)
    expect(list[0].key).match(/^sea_demo:tem_\d:tem_\d:1$/)
    expect(list.some(game => game.key.endsWith(':2'))).equals(true)
    expect(matchups(division(), [], null, 5)).deep.equals(
      matchups(division(), [], null, 5)
    )
  })
})

describe('matchup helpers', () => {
  it('lists the division’s teams and counts its fixed games', () => {
    expect(divisionTeams(division())).deep.equals(PARTICIPANTS)
    const counts = fixedCounts(division(), [
      fixedGame('g1', 'tem_hawks', 'tem_outside', '2027-04-10T15:00:00Z')
    ])
    expect(counts.get('tem_hawks')).deep.equals({ regular: 1 })
    expect(counts.has('tem_outside')).equals(false)
  })

  it('never lets a fixed count make a need negative', () => {
    const counts = new Map([['tem_hawks', { regular: 6 }]])
    const needs = divisionNeeds(division(), { regular: 4 }, counts, null)
    expect(needs.get('tem_hawks')).deep.equals({ regular: 0 })
    expect(needs.get('tem_owls')).deep.equals({ regular: 4 })
    const partial = divisionNeeds(
      division(),
      { regular: 4 },
      new Map(),
      new Set(['tem_owls'])
    )
    expect(partial.get('tem_hawks')).deep.equals({ regular: 0 })
  })

  it('stops pairing when only one team still needs games', () => {
    const pairs = regularPairs(
      ['a', 'b', 'c'],
      new Map([
        ['a', 3],
        ['b', 1],
        ['c', 0]
      ]),
      new Map(),
      1
    )
    expect(pairs).deep.equals([['a', 'b']])
  })

  it('keys oriented pairs as regular-season matchups', () => {
    expect(
      keyMatchups('sea_demo', [
        ['a', 'b'],
        ['a', 'b']
      ])
    ).deep.equals([
      {
        key: 'sea_demo:a:b:1',
        divisionId: 'sea_demo',
        homeTeamId: 'a',
        awayTeamId: 'b',
        exhibition: false
      },
      {
        key: 'sea_demo:a:b:2',
        divisionId: 'sea_demo',
        homeTeamId: 'a',
        awayTeamId: 'b',
        exhibition: false
      }
    ])
  })

  it('evens out hosting, counting fixed games', () => {
    const oriented = orient(
      [
        ['a', 'b'],
        ['a', 'c']
      ],
      [fixedGame('g1', 'a', 'b', '2027-04-10T15:00:00Z')]
    )
    expect(oriented).deep.equals([
      ['b', 'a'],
      ['a', 'c']
    ])
    // Fixed games can lean a team further than new games can even out.
    const lopsided = [1, 2, 3].map(i =>
      fixedGame(`g${i}`, 'a', 'b', '2027-04-10T15:00:00Z')
    )
    expect(orient([['c', 'd']], lopsided)).deep.equals([['c', 'd']])
  })
})
