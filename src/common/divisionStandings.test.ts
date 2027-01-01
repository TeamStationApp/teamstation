import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type DivisionResult,
  divisionStandings,
  type DivisionTeam
} from './divisionStandings'
import type { OfficialResult } from './officialResult'

const teams: DivisionTeam[] = ['A', 'B', 'C', 'Idle'].map(id => ({
  id,
  name: id,
  kind: id === 'C' ? 'external' : 'full',
  logoPath: null
}))
const game = (
  id: string,
  homeTeamId: string,
  awayTeamId: string,
  homeScore: number | null,
  awayScore: number | null,
  exhibition = false,
  status = 'final',
  side: DivisionResult['side'] = null
): DivisionResult => ({
  id,
  homeTeamId,
  awayTeamId,
  homeScore,
  awayScore,
  exhibition,
  status,
  side,
  startAt: '2027-04-01T12:00:00Z',
  officialResult: null
})

/** A final game holding an official result, its scores the official ones. */
const official = (
  id: string,
  homeTeamId: string,
  awayTeamId: string,
  result: OfficialResult
): DivisionResult => ({
  ...game(id, homeTeamId, awayTeamId, result.homeScore, result.awayScore),
  officialResult: result
})

describe('division standings arithmetic', () => {
  it('counts ties as half a win, GB, run differential, split records and deterministic streaks', () => {
    const rows = divisionStandings(teams, [
      game('1', 'A', 'B', 5, 2),
      game('2', 'B', 'A', 2, 2),
      game('3', 'C', 'A', 0, 4)
    ])
    expect(rows.map(row => row.teamId)).deep.equals(['A', 'B', 'C', 'Idle'])
    expect(rows[0]).deep.include({
      w: 2,
      l: 0,
      t: 1,
      winningPct: 0.833,
      runsFor: 11,
      runsAgainst: 4,
      runDifferential: 7,
      gamesBehind: 0,
      streak: 'W1'
    })
    expect(rows[0].home).deep.equals({ w: 1, l: 0, t: 0 })
    expect(rows[0].away).deep.equals({ w: 1, l: 0, t: 1 })
    expect(rows[1]).deep.include({
      winningPct: 0.25,
      gamesBehind: 1.5,
      streak: 'T1'
    })
    expect(rows[2]).deep.include({ teamKind: 'external', streak: 'L1' })
    expect(rows[3]).deep.include({
      winningPct: null,
      gamesBehind: null,
      streak: null
    })
  })
  it('keeps classification independent of team kind and ignores canceled, unfinished and scoreless results', () => {
    const games = [
      game('1', 'C', 'A', 7, 1),
      game('2', 'A', 'B', 9, 0, true),
      game('3', 'A', 'B', 10, 0, false, 'cancelled'),
      game('4', 'A', 'B', null, 0),
      game('5', 'A', 'B', 10, 0, false, 'scheduled'),
      game('6', 'A', 'B', 10, 0, false, 'inProgress')
    ]
    expect(
      divisionStandings(teams, games, false).find(row => row.teamId === 'A')
    ).deep.include({ w: 0, l: 1, played: 1 })
    expect(
      divisionStandings(teams, games).find(row => row.teamId === 'A')
    ).deep.include({ w: 1, l: 1, played: 2 })
  })
  it('counts a crossover for the division’s own side alone, though the other team is listed here too', () => {
    const sided = (side: DivisionResult['side']): DivisionResult[] => [
      game('1', 'A', 'B', 5, 2, false, 'final', side)
    ]
    const records = (
      side: DivisionResult['side'],
      listed = teams
    ): Record<string, [number, number, number]> =>
      Object.fromEntries(
        divisionStandings(listed, sided(side))
          .filter(row => row.played > 0)
          .map(row => [row.teamId, [row.w, row.l, row.runDifferential]])
      )
    expect(records('home')).deep.equals({ A: [1, 0, 3] })
    expect(records('away')).deep.equals({ B: [0, 1, -3] })
    expect(records(null)).deep.equals({ A: [1, 0, 3], B: [0, 1, -3] })
    // Its own side not listed (a team merged away) credits nobody else.
    expect(
      records(
        'home',
        teams.filter(({ id }) => id !== 'A')
      )
    ).deep.equals({})
    // A visitor keeps what it won here in a game entered by hand.
    const both = divisionStandings(teams, [
      ...sided('home'),
      game('2', 'A', 'B', 0, 4)
    ])
    expect(both.find(row => row.teamId === 'B')).deep.include({
      w: 1,
      l: 0,
      played: 1,
      runsFor: 4,
      streak: 'W1'
    })
    expect(both.find(row => row.teamId === 'A')).deep.include({ w: 1, l: 1 })
  })
  it('orders equal records by differential, then name and ID; handles consecutive outcomes and an empty division', () => {
    const tied = [...teams, { ...teams[0], id: 'A2' }]
    expect(divisionStandings(tied, []).map(row => row.teamId)).deep.equals([
      'A',
      'A2',
      'B',
      'C',
      'Idle'
    ])
    expect(divisionStandings([], [])).deep.equals([])
    const games = [
      game('3', 'A', 'B', 0, 3),
      game('1', 'A', 'B', 0, 3),
      game('2', 'A', 'B', 0, 3)
    ]
    expect(
      divisionStandings(teams, games).find(row => row.teamId === 'A')?.streak
    ).equals('L3')
  })
  it('counts a forfeit as a win and a loss with its official runs, whatever they compare as', () => {
    const rows = divisionStandings(teams, [
      official('1', 'A', 'B', {
        kind: 'forfeit',
        forfeitingTeamId: 'B',
        homeScore: 7,
        awayScore: 0
      }),
      official('2', 'A', 'B', {
        kind: 'forfeit',
        forfeitingTeamId: 'A',
        homeScore: 0,
        awayScore: 0
      })
    ])
    const a = rows.find(row => row.teamId === 'A')
    const b = rows.find(row => row.teamId === 'B')
    expect(a).deep.include({ w: 1, l: 1, t: 0, runsFor: 7, runsAgainst: 0 })
    expect(a?.home).deep.equals({ w: 1, l: 1, t: 0 })
    expect(b).deep.include({ w: 1, l: 1, t: 0, runsFor: 0, runsAgainst: 7 })
    expect(b?.streak).equals('W1')
  })
  it('counts a forfeited crossover for the division’s own side alone', () => {
    const rows = divisionStandings(teams, [
      {
        ...official('1', 'A', 'B', {
          kind: 'forfeit',
          forfeitingTeamId: 'A',
          homeScore: 0,
          awayScore: 7
        }),
        side: 'away'
      }
    ])
    expect(
      rows.filter(row => row.played > 0).map(row => [row.teamId, row.w, row.l])
    ).deep.equals([['B', 1, 0]])
  })
  it('counts a double forfeit as a loss for both', () => {
    const counted = divisionStandings(teams, [
      game('1', 'A', 'B', 3, 3),
      official('2', 'A', 'B', {
        kind: 'doubleForfeit',
        forfeitingTeamId: null,
        homeScore: 0,
        awayScore: 0
      })
    ])
    for (const id of ['A', 'B'])
      expect(counted.find(row => row.teamId === id)).deep.include({
        w: 0,
        l: 1,
        t: 1,
        played: 2,
        runsFor: 3,
        runsAgainst: 3,
        winningPct: 0.25,
        streak: 'L1'
      })
  })
})
