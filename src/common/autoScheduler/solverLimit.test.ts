import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PracticeInput } from '../practiceScheduler/types'
import { WINDOW_PRACTICE } from '../practiceSettings'
import { division, input, PARTICIPANTS } from './fixtures.test'
import {
  gameSolverLimitMs,
  gamesToPlace,
  practiceSolverLimitMs,
  practicesToPlace
} from './solverLimit'
import type { FixedGame } from './types'

const fixed = (
  divisionId: string,
  changes: Partial<FixedGame> = {}
): FixedGame => ({
  key: 'g1',
  divisionId,
  homeTeamId: 'tem_hawks',
  awayTeamId: 'tem_owls',
  exhibition: false,
  fieldId: null,
  size: null,
  start: 0,
  end: 1,
  ...changes
})

describe('the time limit of a build, from what it has to place', () => {
  it('gives a game build 30 s and half a second a game, from 1 to 10 minutes', () => {
    expect(
      [0, 10, 60, 150, 338, 1000, 1140, 5000].map(gameSolverLimitMs)
    ).deep.equals([
      60_000, 60_000, 60_000, 105_000, 199_000, 530_000, 600_000, 600_000
    ])
  })

  it('gives a practice build 30 s and a quarter of a second a practice, from 1 to 10 minutes', () => {
    expect([0, 100, 400, 960, 3000].map(practiceSolverLimitMs)).deep.equals([
      60_000, 60_000, 130_000, 270_000, 600_000
    ])
  })

  it('counts half each division’s team games, rounded up, over every division', () => {
    // Seven teams of 4 games: 14. Five of 5: 12.5, so 13.
    const other = division(
      { regularGames: 5 },
      { id: 'sea_other', participants: PARTICIPANTS.slice(0, 5) }
    )
    expect(gamesToPlace(input({ divisions: [division()] }))).equals(14)
    expect(gamesToPlace(input({ divisions: [division(), other] }))).equals(27)
    expect(gamesToPlace(input({ divisions: [] }))).equals(0)
  })

  it('takes off a division’s own fixed games, never an exhibition or another division’s, and adds the required ones', () => {
    const { id } = division()
    const other = division({ regularGames: 0 }, { id: 'sea_other' })
    const run = input({
      divisions: [division(), other],
      fixed: [
        fixed(id),
        fixed(id, { key: 'g2' }),
        fixed(id, { key: 'g3', exhibition: true }),
        // More than it asks: it takes nothing off the other division.
        fixed('sea_other', { key: 'g4' })
      ]
    })
    expect(gamesToPlace(run)).equals(12)
    const required = [1, 2, 3].map(n => ({
      key: `r${n}`,
      divisionId: id,
      homeTeamId: 'tem_hawks',
      awayTeamId: 'tem_owls',
      exhibition: false
    }))
    expect(gamesToPlace({ ...run, required })).equals(15)
    // Every game fixed already, and more: none, never fewer.
    expect(
      gamesToPlace({
        ...run,
        fixed: Array.from({ length: 20 }, (_, n) => fixed(id, { key: `f${n}` }))
      })
    ).equals(0)
  })

  /** Two teams, two weekday practices and one weekend one, over two weeks from a Monday. */
  const practices = (
    changes: Partial<PracticeInput['divisions'][number]> = {}
  ): PracticeInput => ({
    divisions: [
      {
        id: 's',
        timezone: 'UTC',
        teamIds: ['hawks', 'owls'],
        settings: {
          fieldIds: ['north'],
          blocks: [
            {
              ...WINDOW_PRACTICE,
              from: '2027-03-01',
              until: '2027-03-14',
              hours: [{ weekday: 1, start: '16:00', end: '20:00' }],
              weekdayPractices: 2,
              weekendPractices: 1
            }
          ],
          blackouts: [],
          timedBlackouts: [],
          teamPreferences: {}
        },
        ...changes
      }
    ],
    fields: [],
    fieldBusy: [],
    teamBusy: [],
    gameDays: {},
    headCoaches: {},
    notBefore: Date.parse('2027-01-01T00:00:00Z')
  })

  it('counts each team’s practices of each week, less those scheduled', () => {
    expect(practicesToPlace(practices())).equals(12)
    expect(
      practicesToPlace(
        practices({
          practiceDates: {
            hawks: ['2027-03-02', '2027-03-07'],
            // More than a week wants takes nothing off another.
            owls: ['2027-03-01', '2027-03-02', '2027-03-03'],
            // Not a team of this build.
            foxes: ['2027-03-02']
          }
        })
      )
    ).equals(8)
  })

  it('leaves out the weeks already past', () => {
    expect(
      practicesToPlace({
        ...practices(),
        notBefore: Date.parse('2027-03-08T12:00:00Z')
      })
    ).equals(6)
  })
})
