import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { SchedulePreview } from '../../../src/common/schedulePreviews'
import {
  bookedGame,
  bookedPractice,
  type Booking,
  gameOver,
  gameOverNext,
  meetings,
  PAIRED_EVENINGS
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

  it('finds a game for each cause in every schedule of the paired evenings', () => {
    const teams = {
      d1: ['a', 'b', 'c', 'd', 'e'],
      d2: ['m', 'n', 'o', 'p', 'q', 'r']
    }
    const divisionIds = ['d1', 'd2'] as const
    const startOf = (day: number, start: string): number =>
      Date.parse(`2027-03-0${day}T${start}:00.000-08:00`)
    type Practice = NonNullable<
      SchedulePreview['options'][number]['practices']
    >[number]
    const practice = (
      which: 0 | 1,
      teamId: string,
      day: number,
      fieldId: string
    ): Practice => {
      const { start, end } = PAIRED_EVENINGS[which][day - 1]
      return {
        key: teamId,
        divisionId: divisionIds[which],
        teamId,
        fieldId,
        startAt: new Date(startOf(day, start)).toISOString(),
        endAt: new Date(startOf(day, end)).toISOString()
      }
    }
    /** How many practices each weekday can have, of so many in the week. */
    const weeks = (left: number, days = 5): number[][] =>
      days === 0
        ? left === 0
          ? [[]]
          : []
        : [0, 1, 2]
            .filter(count => count <= left)
            .flatMap(count =>
              weeks(left - count, days - 1).map(rest => [count, ...rest])
            )
    /** A division's week; a day's one practice is on the `single` field. */
    const placed = (which: 0 | 1, week: number[], single: string): Practice[] =>
      week
        .flatMap((count, index) =>
          (count === 2 ? ['f1', 'f2'] : count === 1 ? [single] : []).map(
            fieldId => ({ day: index + 1, fieldId })
          )
        )
        .map(({ day, fieldId }, index) =>
          practice(which, teams[divisionIds[which]][index], day, fieldId)
        )
    const shown = preview()
    const [base] = shown.options
    const built = (
      practices: Practice[],
      games = base.games
    ): SchedulePreview => ({
      ...shown,
      divisions: divisionIds.map(id => ({
        ...shown.divisions[0],
        id,
        participants: teams[id]
      })),
      fields: ['f1', 'f2'].map(id => ({ ...shown.fields[0], id })),
      options: [{ ...base, games, practices }]
    })
    let schedules = 0
    // The days are alike: of the first division's weeks that differ by their
    // order alone, one stands for all.
    const falling = weeks(5).filter(week =>
      week.every((count, day) => day === 0 || count <= week[day - 1])
    )
    for (const first of falling)
      for (const second of weeks(6)) {
        const single = ++schedules % 2 === 0 ? 'f1' : 'f2'
        const practices = [
          ...placed(0, first, 'f1'),
          ...placed(1, second, single)
        ]
        const over = gameOver(built(practices), 0, 'd1', 'overlap')
        const next = gameOverNext(built(practices), 0, 'd1', over)
        expect(next.date).not.equals(over.date)
        expect(next.practice.key).not.equals(over.practice.key)
        // Recalculated: the game stays, and its practice has another start.
        const kept = practices.filter(({ key }) => key !== over.practice.key)
        const game = { ...over.game, key: 'over' }
        const which = over.practice.divisionId === 'd1' ? 0 : 1
        const free = [1, 2, 3, 4, 5]
          .flatMap(day =>
            ['f1', 'f2'].map(fieldId =>
              practice(which, over.practice.teamId, day, fieldId)
            )
          )
          .filter(
            each =>
              meetings(
                [bookedPractice(each)],
                [...kept.map(bookedPractice), bookedGame(game)]
              ).length === 0
          )
        expect(free).not.deep.equals([])
        for (const again of [free[0], free[free.length - 1]])
          gameOver(
            built([...kept, again], [...base.games, game]),
            0,
            'd1',
            'sameDay'
          )
      }
    expect(schedules).equals(3 * 45)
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
