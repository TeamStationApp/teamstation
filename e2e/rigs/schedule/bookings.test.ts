import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { SchedulePreview } from '../../../src/common/schedulePreviews'
import {
  bookedGame,
  bookedPractice,
  type Booking,
  gameOver,
  meetings
} from './bookings'

const booking = (change: Partial<Booking>): Booking => ({
  id: 'a',
  teamIds: ['t1'],
  fieldId: 'f1',
  start: 0,
  end: 60,
  ...change
})

/** Monday, March 1, 2027, at an hour of the field's evening. */
const at = (time: string): string => `2027-03-02T${time}:00.000Z`

/** Four teams on one field in UTC-8, one of which practices at 5 PM. */
function preview(change: Partial<SchedulePreview> = {}): SchedulePreview {
  return {
    divisions: [
      {
        id: 'd1',
        name: 'Majors',
        participants: ['t1', 't2', 't3', 't4'],
        gameMinutes: 90,
        bufferMinutes: 15
      }
    ],
    fields: [{ id: 'f1', timezone: 'America/Los_Angeles' }],
    options: [
      {
        // On the Saturday, away from the practice.
        games: [
          {
            key: 'g1',
            divisionId: 'd1',
            homeTeamId: 't1',
            awayTeamId: 't2',
            fieldId: 'f1',
            size: '46/60',
            startAt: '2027-03-06T18:00:00.000Z',
            endAt: '2027-03-06T19:30:00.000Z'
          }
        ],
        practices: [
          {
            key: 'p1',
            divisionId: 'd1',
            teamId: 't1',
            fieldId: 'f1',
            startAt: at('01:00'),
            endAt: at('02:00')
          }
        ]
      }
    ],
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    ...change
  } as unknown as SchedulePreview
}

describe('schedule bookings', () => {
  it('finds two on one field, or of one team, at one time', () => {
    const one = booking({})
    expect(meetings([one], [one])).deep.equals([])
    expect(
      meetings([one], [booking({ id: 'b', teamIds: ['t2'], start: 30 })])
    ).deep.equals(['a meets b'])
    expect(
      meetings([one], [booking({ id: 'c', fieldId: 'f2', start: 59 })])
    ).deep.equals(['a meets c'])
    expect(
      meetings(
        [one, booking({ id: 'n', teamIds: ['t3'], fieldId: null })],
        [
          booking({ id: 'd', start: 60, end: 90 }),
          booking({ id: 'e', teamIds: ['t2'], fieldId: null }),
          booking({ id: 'f', teamIds: ['t2'], fieldId: 'f2' })
        ]
      )
    ).deep.equals([])
  })

  it('reads a planned game and practice as bookings', () => {
    const { practices } = preview().options[0]
    expect(bookedPractice(practices![0])).deep.equals(
      booking({
        id: 'p1',
        start: Date.parse(at('01:00')),
        end: Date.parse(at('02:00'))
      })
    )
    const game = {
      homeTeamId: 't1',
      awayTeamId: 't2',
      fieldId: 'f1',
      startAt: at('01:00'),
      endAt: at('02:00')
    }
    expect(bookedGame(game)).deep.equals(
      booking({
        id: 'game',
        teamIds: ['t1', 't2'],
        start: Date.parse(at('01:00')),
        end: Date.parse(at('02:00'))
      })
    )
    expect(bookedGame({ ...game, key: 'g1' }).id).equals('g1')
  })

  it('finds a game over one practice of other teams', () => {
    const { game, date, time, practice } = gameOver(
      preview(),
      0,
      'd1',
      'overlap'
    )
    expect(practice.key).equals('p1')
    expect({ date, time }).deep.equals({ date: '2027-03-01', time: '17:00' })
    expect([game.homeTeamId, game.awayTeamId]).not.include('t1')
    expect(game).includes({ size: '46/60', startAt: at('01:00') })
  })

  it('finds a later game on a day its team practices', () => {
    const { game, time } = gameOver(preview(), 0, 'd1', 'sameDay')
    expect(game.homeTeamId).equals('t1')
    // After the practice and the quarter hour kept free before a game.
    expect(time).equals('18:30')
  })

  it('reads the day of a practice on a field only practices use in that field’s zone', () => {
    const [option] = preview().options
    const [practice] = option.practices!
    // 3 to 4 PM there, the day before the evening's games in UTC.
    const early = {
      ...practice,
      fieldId: 'f2',
      startAt: '2027-03-01T23:00:00.000Z',
      endAt: at('00:00')
    }
    const { date, time } = gameOver(
      preview({
        options: [{ ...option, practices: [early] }],
        practiceFields: [
          {
            id: 'f2',
            name: 'Field 2',
            venueName: 'Example Park',
            byVenue: false,
            timezone: 'America/Los_Angeles'
          }
        ]
      }),
      0,
      'd1',
      'sameDay'
    )
    expect({ date, time }).deep.equals({ date: '2027-03-01', time: '17:00' })
  })

  it('says when there is none', () => {
    expect(() => gameOver(preview(), 0, 'd2', 'overlap')).throws(
      'The preview has no practices of this division'
    )
    const [option] = preview().options
    const idle = preview({ options: [{ ...option, games: [] }] })
    expect(() => gameOver(idle, 0, 'd1', 'overlap')).throws(
      'The division plays no games'
    )
    const gone = {
      option: 0,
      rejectedGameKeys: [],
      addedGames: [],
      displacedPracticeKeys: ['p1']
    }
    expect(() => gameOver(preview({ edits: gone }), 0, 'd1', 'overlap')).throws(
      'No game takes the place of one practice alone: overlap'
    )
    const { game } = gameOver(preview(), 0, 'd1', 'sameDay')
    const next = gameOver(preview(), 0, 'd1', 'overlap', [game])
    expect(meetings([bookedGame(next.game)], [bookedGame(game)])).deep.equals(
      []
    )
  })
})
