import { expect } from 'chai'
import { describe, it } from 'mocha'

import { addDays } from './calendarDates'
import {
  type Availability,
  coversGame,
  fieldWindows,
  openAllDay
} from './fieldAvailability'
import {
  asLeagueFieldWindows,
  leagueAvailability,
  type LeagueFieldWindows,
  narrowAvailability,
  ownersTimesCopy,
  storableTimes
} from './leagueFieldWindows'
import type { WindowPeriod } from './windowPeriods'

const tue = { weekday: 2, start: '11:00', end: '18:00' }
const wed = { weekday: 3, start: '11:00', end: '18:00' }
const span = { date: '2027-03-02', start: '16:00', end: '16:30' }
const field: Availability = {
  startsOn: null,
  endsOn: null,
  hours: [tue, wed],
  timezone: 'UTC',
  blackouts: ['2027-03-08'],
  timedBlackouts: [span]
}
const restriction = (windows: WindowPeriod[] | null): LeagueFieldWindows => ({
  fieldId: 'diamond',
  windows,
  blackouts: [],
  timedBlackouts: []
})
const instant = (day: string, at: string): number =>
  Date.parse(day + 'T' + at + ':00Z')

describe('league field windows', () => {
  it('validates the saved windows, whole days and timed spans', () => {
    const period = { from: '2027-03-01', hours: [wed, tue] }
    expect(
      asLeagueFieldWindows({
        windows: [period],
        blackouts: ['2027-03-08', '2027-03-08'],
        timedBlackouts: [span, span]
      })
    ).deep.equals({
      windows: [{ ...period, hours: [tue, wed] }],
      blackouts: ['2027-03-08'],
      timedBlackouts: [span]
    })
    expect(asLeagueFieldWindows({})).deep.equals({
      windows: null,
      blackouts: [],
      timedBlackouts: []
    })
    expect(() => asLeagueFieldWindows(1)).to.throw()
    for (const input of [
      { windows: false },
      { blackouts: null },
      { blackouts: ['2027-02-30'] },
      { timedBlackouts: [{ ...span, start: '16:15' }] }
    ])
      expect(() => asLeagueFieldWindows(input)).to.throw()
  })

  it('keeps field hours for null windows and unions each owner’s closures without changing the source', () => {
    expect(narrowAvailability(field, null)).equals(field)
    const result = narrowAvailability(field, {
      ...restriction(null),
      blackouts: ['2027-03-02', '2027-03-08'],
      timedBlackouts: [span, { ...span, date: '2027-03-09' }]
    })
    expect(result.blackouts).deep.equals(['2027-03-02', '2027-03-08'])
    expect(result.timedBlackouts).has.length(2)
    expect(result.windows).equals(undefined)
    expect(fieldWindows(result, '2027-03-02')).deep.equals([])
    expect(fieldWindows(field, '2027-03-02')).has.length(2)
    expect(field.blackouts).deep.equals(['2027-03-08'])
  })

  it('intersects equal periods, closes disjoint days and treats an empty restriction as closed', () => {
    const dates = { from: '2027-03-01', until: '2027-03-12' }
    const own = { ...field, windows: [{ ...dates, hours: [tue, wed] }] }
    const narrowed = narrowAvailability(
      own,
      restriction([
        {
          ...dates,
          hours: [
            { ...tue, start: '15:00', end: '19:00' },
            { ...wed, start: '18:00', end: '20:00' }
          ]
        }
      ])
    )
    expect(narrowed.windows).deep.equals([
      { ...dates, hours: [{ ...tue, start: '15:00' }] }
    ])
    expect(fieldWindows(narrowed, '2027-03-03')).deep.equals([])
    expect(narrowAvailability(field, restriction([])).windows).deep.equals([])
  })

  it('splits both sets of dated hours and never reopens a gap or an expired period', () => {
    const own = {
      ...field,
      windows: [
        { from: '2027-03-01', hours: [tue, wed] },
        {
          from: '2027-03-11',
          until: '2027-03-16',
          hours: [{ ...tue, start: '16:00' }]
        },
        { from: '2027-03-22', hours: [wed] }
      ]
    }
    const ownBefore = JSON.stringify(own)
    const narrow = narrowAvailability(
      own,
      restriction([
        {
          from: '2027-03-04',
          until: '2027-03-09',
          hours: [{ ...tue, end: '15:00' }]
        },
        { from: '2027-03-10', hours: [{ ...tue, end: '17:00' }, wed] }
      ])
    )
    expect(narrow.windows).deep.equals([
      {
        from: '2027-03-04',
        until: '2027-03-09',
        hours: [{ ...tue, end: '15:00' }]
      },
      {
        from: '2027-03-10',
        until: '2027-03-10',
        hours: [{ ...tue, end: '17:00' }, wed]
      },
      {
        from: '2027-03-11',
        until: '2027-03-16',
        hours: [{ ...tue, start: '16:00', end: '17:00' }]
      },
      { from: '2027-03-22', hours: [wed] }
    ])
    expect(fieldWindows(narrow, '2027-03-09')).deep.equals([
      {
        start: instant('2027-03-09', '11:00'),
        end: instant('2027-03-09', '15:00')
      }
    ])
    expect(fieldWindows(narrow, '2027-03-17')).deep.equals([])
    expect(JSON.stringify(own)).equals(ownBefore)
  })

  it('narrows legacy weekly hours and can close a field for the whole intersection', () => {
    const legacy = { ...field, timedBlackouts: undefined }
    expect(
      narrowAvailability(
        legacy,
        restriction([
          {
            from: '2027-03-01',
            hours: [{ ...tue, start: '18:00', end: '21:00' }]
          }
        ])
      ).windows
    ).deep.equals([])
    const narrow = narrowAvailability(
      legacy,
      restriction([{ from: '2027-03-01', hours: [tue] }])
    )
    expect(narrow.windows).deep.equals([{ from: '2027-03-01', hours: [tue] }])
    expect(narrow.timedBlackouts).deep.equals([])
  })

  describe('a league’s own times', () => {
    const dated: Availability = {
      ...field,
      startsOn: '2027-03-01',
      endsOn: '2027-03-31',
      windows: [{ from: '2027-03-01', hours: [tue, wed] }]
    }
    const wide = restriction([
      {
        from: '2027-02-01',
        until: '2027-04-30',
        hours: [{ ...tue, start: '08:00', end: '21:00' }, wed]
      }
    ])

    it('narrows the field’s times for a league that keeps them, keeping the field’s blackouts', () => {
      const own = { ...wide, blackouts: ['2027-03-10'] }
      const kept = leagueAvailability(dated, own, { owner: true })
      expect(kept).deep.equals(narrowAvailability(dated, own))
      expect(kept.blackouts).deep.equals(['2027-03-08', '2027-03-10'])
      expect(kept.startsOn).equals('2027-03-01')
      // Narrowed, the wide row opens nothing past the field’s own hours.
      expect(fieldWindows(kept, '2027-03-02')[0].start).equals(
        instant('2027-03-02', '11:00')
      )
    })

    it('replaces the field’s times with another league’s row, past the field’s hours and dates', () => {
      const own = leagueAvailability(
        dated,
        { ...wide, blackouts: ['2027-03-23'] },
        { owner: false }
      )
      expect(own.startsOn).equals(null)
      expect(own.endsOn).equals(null)
      expect(own.windows).deep.equals(wide.windows)
      // Its own blackouts only: the field’s are in its copy if it kept them.
      expect(own.blackouts).deep.equals(['2027-03-23'])
      expect(own.timedBlackouts).deep.equals([])
      expect(fieldWindows(own, '2027-03-02')).deep.equals([
        {
          start: instant('2027-03-02', '08:00'),
          end: instant('2027-03-02', '21:00')
        }
      ])
      // Past the field’s dates, and on the field’s blackout day.
      expect(fieldWindows(own, '2027-04-13')).has.length(1)
      expect(fieldWindows(own, '2027-03-08')).deep.equals([])
      expect(
        coversGame(own, '2027-02-02T19:00:00Z', '2027-02-02T20:30:00Z')
      ).equals(true)
      expect(
        coversGame(dated, '2027-02-02T19:00:00Z', '2027-02-02T20:30:00Z')
      ).equals(false)
      // An empty list closes the field to the league.
      expect(
        fieldWindows(
          leagueAvailability(dated, restriction([]), { owner: false }),
          '2027-03-02'
        )
      ).deep.equals([])
    })

    it('reads the owners’ times with no row, and the owners’ windows with its own blackouts for a row with none', () => {
      expect(leagueAvailability(dated, null, { owner: false })).equals(dated)
      const blackouts = leagueAvailability(
        dated,
        {
          ...restriction(null),
          blackouts: ['2027-03-16'],
          timedBlackouts: [{ ...span, date: '2027-03-09' }]
        },
        { owner: false }
      )
      expect(blackouts.windows).deep.equals(dated.windows)
      expect(blackouts.startsOn).equals('2027-03-01')
      expect(blackouts.blackouts).deep.equals(['2027-03-08', '2027-03-16'])
      expect(blackouts.timedBlackouts).deep.equals([
        span,
        { ...span, date: '2027-03-09' }
      ])
    })
  })

  describe('a copy of the owners’ times', () => {
    const now = new Date('2027-02-10T03:00:00Z')

    it('folds the field’s dates into its windows and copies its blackouts', () => {
      const copy = ownersTimesCopy(
        {
          ...field,
          startsOn: '2027-03-01',
          endsOn: '2027-05-31',
          windows: [
            { from: '0001-01-01', hours: [tue] },
            { from: '2027-04-01', until: '2027-04-30', hours: [wed] },
            { from: '2027-05-15', hours: [tue, wed] },
            { from: '2027-07-01', hours: [wed] }
          ]
        },
        now
      )
      expect(copy).deep.equals({
        windows: [
          { from: '2027-03-01', until: '2027-03-31', hours: [tue] },
          { from: '2027-04-01', until: '2027-04-30', hours: [wed] },
          { from: '2027-05-15', until: '2027-05-31', hours: [tue, wed] }
        ],
        blackouts: ['2027-03-08'],
        timedBlackouts: [span]
      })
      // The copy is the league’s own, and reads as the owners’ did.
      const owners: Availability = {
        ...field,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        windows: [{ from: '0001-01-01', hours: [tue] }]
      }
      const own = leagueAvailability(
        owners,
        { fieldId: 'diamond', ...ownersTimesCopy(owners, now) },
        { owner: false }
      )
      for (const day of [
        '2027-02-23',
        '2027-03-02',
        '2027-03-08',
        '2027-06-01'
      ])
        expect(fieldWindows(own, day), day).deep.equals(
          fieldWindows(owners, day)
        )
    })

    it('keeps undated windows of a field with no dates as they are', () => {
      const windows = [{ from: '0001-01-01', hours: [tue] }]
      expect(ownersTimesCopy({ ...field, windows }, now).windows).deep.equals(
        windows
      )
    })

    it('gives a field with no windows one window from today in its zone, every day, all day', () => {
      const open = {
        ...field,
        timezone: 'America/Los_Angeles',
        windows: openAllDay(),
        blackouts: [],
        timedBlackouts: []
      }
      // Still the 9th on the field’s own calendar.
      expect(ownersTimesCopy(open, now)).deep.equals({
        windows: [{ from: '2027-02-09', hours: openAllDay()[0].hours }],
        blackouts: [],
        timedBlackouts: []
      })
      expect(
        ownersTimesCopy(
          { ...open, startsOn: '2027-03-01', endsOn: '2027-03-31' },
          now
        ).windows
      ).deep.equals([
        {
          from: '2027-03-01',
          until: '2027-03-31',
          hours: openAllDay()[0].hours
        }
      ])
      // A field whose dates have passed leaves the copy no window.
      expect(
        ownersTimesCopy(
          { ...open, startsOn: '2026-03-01', endsOn: '2026-03-31' },
          now
        ).windows
      ).deep.equals([])
    })
  })
})

describe('times stored as a league’s row', () => {
  const period = (
    from: string,
    until: string | undefined,
    hours = [tue]
  ): WindowPeriod => (until == null ? { from, hours } : { from, until, hours })
  /** `count` ten-day periods from New Year, their hours taking turns. */
  const interleaved = (count: number): WindowPeriod[] =>
    Array.from({ length: count }, (_, i) => {
      const from = addDays('2027-01-01', i * 10)
      return period(from, addDays(from, 9), i % 2 === 0 ? [tue] : [wed])
    })

  it('joins neighbouring periods with the same hours, keeping everything else as it is', () => {
    expect(
      storableTimes(
        {
          windows: [
            period('2027-04-01', '2027-04-30'),
            period('2027-03-01', '2027-03-31'),
            period('2027-05-01', undefined),
            period('2027-07-01', undefined, [wed])
          ],
          blackouts: ['2026-01-02', '2027-03-08'],
          timedBlackouts: [span]
        },
        '2027-02-01'
      )
    ).deep.equals({
      windows: [
        period('2027-03-01', undefined),
        period('2027-07-01', undefined, [wed])
      ],
      blackouts: ['2026-01-02', '2027-03-08'],
      timedBlackouts: [span]
    })
  })

  it('past a limit drops what ended before today, and past it even so keeps the soonest that fit', () => {
    // Ten of the thirty periods, and one blackout of each kind, ended
    // before the hundredth day.
    const today = addDays('2027-01-01', 100)
    expect(
      storableTimes(
        {
          windows: interleaved(30),
          blackouts: ['2027-01-02', '2027-05-01'],
          timedBlackouts: [span, { ...span, date: '2027-05-04' }]
        },
        today
      )
    ).deep.equals({
      windows: interleaved(30).slice(10),
      blackouts: ['2027-05-01'],
      timedBlackouts: [{ ...span, date: '2027-05-04' }]
    })
    // Twenty-one periods, 370 blackout dates and 367 timed blackouts left
    // from today: the farthest of each past its limit go.
    const days = (count: number): string[] =>
      Array.from({ length: count }, (_, i) => addDays(today, i))
    const timed = days(367).map(date => ({ ...span, date }))
    const kept = storableTimes(
      {
        windows: interleaved(31),
        blackouts: [...days(370)].reverse(),
        timedBlackouts: [...timed].reverse()
      },
      today
    )
    expect(kept.windows).deep.equals(interleaved(31).slice(10, 30))
    expect(kept.blackouts).deep.equals(days(366))
    expect(kept.timedBlackouts).deep.equals(timed.slice(0, 366))
    // An open-ended period followed by one that has ended stays closed where
    // that one began: dropping it reopens none of the owners' closed dates.
    expect(
      storableTimes(
        {
          windows: [
            period('2027-01-01', undefined),
            period('2027-02-01', '2027-02-10'),
            period('2027-03-01', undefined)
          ],
          blackouts: days(367),
          timedBlackouts: []
        },
        '2027-02-15'
      ).windows
    ).deep.equals([period('2027-03-01', undefined)])
    // Two on one day go by their start.
    const early = { ...span, date: today }
    const late = { ...early, start: '17:00', end: '17:30' }
    expect(
      storableTimes(
        { windows: null, blackouts: days(367), timedBlackouts: [late, early] },
        today
      ).timedBlackouts
    ).deep.equals([early, late])
  })
})
