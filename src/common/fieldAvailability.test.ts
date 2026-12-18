import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  addDays,
  type Availability,
  coversGame,
  divisionWindows,
  effectiveAvailability,
  fieldWindows,
  intersect,
  openAllDay,
  periodOn,
  wallInstant,
  weekdayOf,
  weekWindows
} from './fieldAvailability'
import { narrowAvailability } from './leagueFieldWindows'
import { weeklyWindow } from './windowPeriods'

const ZONE = 'America/New_York'
const iso = (ms: number): string => new Date(ms).toISOString()

const venue = {
  defaultHours: [
    { weekday: 2, start: '17:00', end: '21:00' },
    { weekday: 6, start: '08:00', end: '18:00' }
  ],
  defaultBlackouts: ['2027-07-04'],
  timezone: ZONE
}
const field = {
  startsOn: '2027-03-01',
  endsOn: '2027-09-30',
  hours: null,
  blackouts: ['2027-04-17']
}

describe('field availability', () => {
  it('inherits the venue hours unless the field has its own, and adds blackouts', () => {
    const inherited = effectiveAvailability(venue, field)
    expect(inherited.hours).deep.equals(venue.defaultHours)
    expect(inherited.blackouts).deep.equals(['2027-04-17', '2027-07-04'])
    expect(inherited.timezone).equals(ZONE)
    const own = effectiveAvailability(venue, {
      ...field,
      hours: [{ weekday: 6, start: '08:00', end: '22:00' }],
      blackouts: ['2027-07-04']
    })
    expect(own.hours).deep.equals([
      { weekday: 6, start: '08:00', end: '22:00' }
    ])
    expect(own.blackouts).deep.equals(['2027-07-04'])
  })

  it('opens on a weekday with hours, inside its dates, off its blackouts', () => {
    const a = effectiveAvailability(venue, field)
    // 2027-04-10 is a Saturday, in daylight time (UTC-4).
    expect(weekdayOf('2027-04-10')).equals(6)
    expect(
      fieldWindows(a, '2027-04-10').map(w => [iso(w.start), iso(w.end)])
    ).deep.equals([['2027-04-10T12:00:00.000Z', '2027-04-10T22:00:00.000Z']])
    expect(fieldWindows(a, '2027-04-11'), 'a Sunday has no hours').deep.equals(
      []
    )
    expect(fieldWindows(a, '2027-04-17'), 'a field blackout').deep.equals([])
    expect(fieldWindows(a, '2027-07-04'), 'a venue blackout').deep.equals([])
    expect(fieldWindows(a, '2027-02-27'), 'before its dates').deep.equals([])
    expect(fieldWindows(a, '2027-10-02'), 'after its dates').deep.equals([])
    const always: Availability = { ...a, startsOn: null, endsOn: null }
    expect(fieldWindows(always, '2026-02-28')).length(1)
  })

  it('keeps wall times across the daylight-saving changes', () => {
    // Spring forward: 2027-03-14. Fall back: 2027-11-07.
    expect(iso(wallInstant('2027-03-13', '08:00', ZONE))).equals(
      '2027-03-13T13:00:00.000Z'
    )
    expect(iso(wallInstant('2027-03-14', '08:00', ZONE))).equals(
      '2027-03-14T12:00:00.000Z'
    )
    expect(iso(wallInstant('2027-11-07', '08:00', ZONE))).equals(
      '2027-11-07T13:00:00.000Z'
    )
    // 02:30 does not exist on the spring date; it becomes 03:00.
    expect(iso(wallInstant('2027-03-14', '02:30', ZONE))).equals(
      '2027-03-14T07:00:00.000Z'
    )
    expect(iso(wallInstant('2027-04-10', '24:00', ZONE))).equals(
      '2027-04-11T04:00:00.000Z'
    )
    expect(addDays('2027-12-31', 1)).equals('2028-01-01')
  })

  it('switches division window periods on their from date', () => {
    const periods = [
      {
        from: '2027-06-01',
        hours: [{ weekday: 2, start: '18:00', end: '21:00' }]
      },
      {
        from: '2027-03-01',
        hours: [{ weekday: 2, start: '17:30', end: '21:00' }]
      }
    ]
    expect(periodOn(periods, '2027-02-01')).equals(null)
    expect(periodOn(periods, '2027-05-25')?.from).equals('2027-03-01')
    expect(periodOn(periods, '2027-06-01')?.from).equals('2027-06-01')
    // 2027-05-25 and 2027-06-01 are Tuesdays.
    expect(
      divisionWindows(periods, ZONE, '2027-05-25').map(w => iso(w.start))
    ).deep.equals(['2027-05-25T21:30:00.000Z'])
    expect(
      divisionWindows(periods, ZONE, '2027-06-01').map(w => iso(w.start))
    ).deep.equals(['2027-06-01T22:00:00.000Z'])
    expect(divisionWindows(periods, ZONE, '2027-02-02')).deep.equals([])
  })

  it('ends a period on its end date, leaving the days before the next with no windows', () => {
    const periods = [
      {
        from: '2027-03-01',
        until: '2027-05-20',
        hours: [{ weekday: 2, start: '17:30', end: '21:00' }]
      },
      {
        from: '2027-06-01',
        hours: [{ weekday: 2, start: '18:00', end: '21:00' }]
      }
    ]
    expect(periodOn(periods, '2027-05-20')?.from).equals('2027-03-01')
    expect(periodOn(periods, '2027-05-21')).equals(null)
    expect(periodOn(periods, '2027-05-31')).equals(null)
    expect(periodOn(periods, '2027-06-01')?.from).equals('2027-06-01')
    // 2027-05-18 and 2027-05-25 are Tuesdays.
    expect(divisionWindows(periods, ZONE, '2027-05-18')).length(1)
    expect(divisionWindows(periods, ZONE, '2027-05-25')).deep.equals([])
    // A last period with no end date runs on to the division's end, and past.
    expect(periodOn(periods, '2027-12-31')?.from).equals('2027-06-01')
    // A period that ends on the day it starts covers that day alone.
    const day = [{ from: '2027-05-25', until: '2027-05-25', hours: [] }]
    expect(periodOn(day, '2027-05-25')?.from).equals('2027-05-25')
    expect(periodOn(day, '2027-05-26')).equals(null)
  })

  it('covers a game only when it fits wholly inside an open interval', () => {
    const a = effectiveAvailability(venue, field)
    expect(
      coversGame(a, '2027-04-10T12:00:00.000Z', '2027-04-10T22:00:00.000Z')
    ).equals(true)
    expect(
      coversGame(a, '2027-04-10T11:55:00.000Z', '2027-04-10T13:00:00.000Z')
    ).equals(false)
    expect(
      coversGame(a, '2027-04-10T21:00:00.000Z', '2027-04-10T22:05:00.000Z')
    ).equals(false)
    expect(
      coversGame(a, '2027-04-11T14:00:00.000Z', '2027-04-11T16:00:00.000Z')
    ).equals(false)
  })

  it('covers a game across touching windows, past midnight as well, as the engine places it', () => {
    // 2027-04-10 is a Saturday: open until midnight, and again from it.
    const late: Availability = {
      startsOn: null,
      endsOn: null,
      hours: [
        { weekday: 6, start: '18:00', end: '24:00' },
        { weekday: 0, start: '00:00', end: '03:00' }
      ],
      blackouts: [],
      timezone: 'UTC'
    }
    expect(
      coversGame(late, '2027-04-10T23:00:00.000Z', '2027-04-11T01:00:00.000Z')
    ).equals(true)
    expect(
      coversGame(late, '2027-04-11T02:00:00.000Z', '2027-04-11T04:00:00.000Z')
    ).equals(false)
  })

  it('intersects interval lists', () => {
    expect(
      intersect(
        [
          { start: 0, end: 10 },
          { start: 20, end: 30 }
        ],
        [{ start: 5, end: 25 }]
      )
    ).deep.equals([
      { start: 5, end: 10 },
      { start: 20, end: 25 }
    ])
    expect(
      intersect([{ start: 0, end: 5 }], [{ start: 5, end: 9 }])
    ).deep.equals([])
  })
})

it('subtracts the union of venue and field blackout spans from each local day', () => {
  const date = '2027-04-10'
  const fromVenue = { date, start: '10:00', end: '11:30' }
  const fromField = { date, start: '11:00', end: '12:00' }
  const a = effectiveAvailability(
    {
      ...venue,
      defaultHours: [{ weekday: 6, start: '08:00', end: '17:00' }],
      defaultTimedBlackouts: [fromVenue]
    },
    { ...field, timedBlackouts: [fromField, fromVenue] }
  )
  expect(a.timedBlackouts).deep.equals([fromVenue, fromField])
  expect(
    fieldWindows(a, date).map(w => [iso(w.start), iso(w.end)])
  ).deep.equals([
    ['2027-04-10T12:00:00.000Z', '2027-04-10T14:00:00.000Z'],
    ['2027-04-10T16:00:00.000Z', '2027-04-10T21:00:00.000Z']
  ])
  expect(coversGame(a, '2027-04-10T13:00:00Z', '2027-04-10T14:00:00Z')).equals(
    true
  )
  expect(coversGame(a, '2027-04-10T13:30:00Z', '2027-04-10T14:30:00Z')).equals(
    false
  )
})

describe('a venue or field with no date windows', () => {
  const bare = { defaultHours: [], defaultBlackouts: [], timezone: ZONE }
  const free = { startsOn: null, endsOn: null, hours: null, blackouts: [] }
  const spans = (a: Availability, date: string): string[][] =>
    fieldWindows(a, date).map(w => [iso(w.start), iso(w.end)])
  // 2027-04-10 is a Saturday in daylight time (UTC-4), 2027-03-14 springs
  // forward to a 23-hour day, and 2027-12-01 is in standard time (UTC-5).
  const allDay: Record<string, string[][]> = {
    '2027-04-10': [['2027-04-10T04:00:00.000Z', '2027-04-11T04:00:00.000Z']],
    '2027-03-14': [['2027-03-14T05:00:00.000Z', '2027-03-15T04:00:00.000Z']],
    '2027-12-01': [['2027-12-01T05:00:00.000Z', '2027-12-02T05:00:00.000Z']]
  }
  const openOnEveryDate = (a: Availability, label: string): void => {
    for (const [date, expected] of Object.entries(allDay))
      expect(spans(a, date), `${label} on ${date}`).deep.equals(expected)
  }

  it('builds one undated window open all day, every day', () => {
    expect(openAllDay()).deep.equals([
      {
        from: '0001-01-01',
        hours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
          weekday,
          start: '00:00',
          end: '24:00'
        }))
      }
    ])
    // A new list each time, so no reader changes another's.
    expect(openAllDay()).not.equals(openAllDay())
    expect(weekWindows([])).deep.equals([])
    expect(weekWindows(venue.defaultHours)).deep.equals(
      weeklyWindow(venue.defaultHours)
    )
  })

  it('opens a venue and field with no windows or hours all day on any date', () => {
    const a = effectiveAvailability(bare, free)
    expect(a.windows).deep.equals(openAllDay())
    openOnEveryDate(a, 'no windows or hours')
    expect(
      coversGame(a, '2027-04-10T11:00:00.000Z', '2027-04-10T12:30:00.000Z'),
      'a game at 7:00 AM'
    ).equals(true)
    openOnEveryDate(
      effectiveAvailability(bare, { ...free, windows: null }),
      'on the venue’s hours'
    )
    // An empty week of the field's own, as an older input holds it.
    openOnEveryDate(
      effectiveAvailability(bare, { ...free, hours: [] }),
      'an empty week of its own'
    )
  })

  it('opens a venue stored with no date windows, its fields on its hours, and a field whose own list is empty', () => {
    const none = { ...bare, defaultWindows: [] }
    openOnEveryDate(
      effectiveAvailability(none, { ...free, windows: null }),
      'on the venue’s hours'
    )
    openOnEveryDate(
      effectiveAvailability(none, free),
      'an input from before windows'
    )
    openOnEveryDate(
      effectiveAvailability(
        { ...venue, defaultWindows: weeklyWindow(venue.defaultHours) },
        { ...free, windows: [] }
      ),
      'its own empty list, beside a venue with hours'
    )
  })

  it('still closes the dates of a window with every day off', () => {
    const closed = [
      [{ from: '0001-01-01', hours: [] }],
      [{ from: '2027-01-01', hours: [] }],
      [{ from: '2027-03-01', until: '2027-12-31', hours: [] }]
    ]
    for (const windows of closed)
      for (const a of [
        effectiveAvailability(
          { ...bare, defaultWindows: windows },
          { ...free, windows: null }
        ),
        effectiveAvailability(bare, { ...free, windows })
      ])
        for (const date of Object.keys(allDay))
          expect(
            spans(a, date),
            `${JSON.stringify(windows)} on ${date}`
          ).deep.equals([])
  })

  it('keeps its dates, blackouts and timed blackouts closing it', () => {
    const a = effectiveAvailability(
      {
        ...bare,
        defaultWindows: [],
        defaultBlackouts: ['2027-04-10'],
        defaultTimedBlackouts: [
          { date: '2027-12-01', start: '09:00', end: '12:00' }
        ]
      },
      {
        ...free,
        windows: null,
        startsOn: '2027-03-01',
        endsOn: '2027-12-31',
        blackouts: ['2027-03-14']
      }
    )
    expect(spans(a, '2027-04-10'), 'a venue blackout').deep.equals([])
    expect(spans(a, '2027-03-14'), 'a field blackout').deep.equals([])
    expect(spans(a, '2027-12-01'), 'around a timed blackout').deep.equals([
      ['2027-12-01T05:00:00.000Z', '2027-12-01T14:00:00.000Z'],
      ['2027-12-01T17:00:00.000Z', '2027-12-02T05:00:00.000Z']
    ])
    expect(spans(a, '2027-02-27'), 'before its dates').deep.equals([])
    expect(spans(a, '2028-01-05'), 'after its dates').deep.equals([])
    expect(spans(a, '2027-04-11'), 'any other date').deep.equals([
      ['2027-04-11T04:00:00.000Z', '2027-04-12T04:00:00.000Z']
    ])
  })

  it('lets a field’s own windows or hours override a venue with none', () => {
    const saturday = [{ weekday: 6, start: '08:00', end: '12:00' }]
    const none = { ...bare, defaultWindows: [] }
    for (const a of [
      effectiveAvailability(none, {
        ...free,
        windows: weeklyWindow(saturday)
      }),
      effectiveAvailability(none, { ...free, hours: saturday })
    ]) {
      expect(spans(a, '2027-04-10')).deep.equals([
        ['2027-04-10T12:00:00.000Z', '2027-04-10T16:00:00.000Z']
      ])
      expect(spans(a, '2027-04-11'), 'a Sunday').deep.equals([])
    }
  })

  it('narrows the all-day window to a league’s times, which close it when there are none', () => {
    const a = effectiveAvailability(
      { ...bare, defaultWindows: [] },
      { ...free, windows: null }
    )
    const league = {
      fieldId: 'fld_one',
      blackouts: [],
      timedBlackouts: []
    }
    const times = [
      {
        from: '2027-03-01',
        hours: [
          { weekday: 0, start: '13:00', end: '24:00' },
          { weekday: 6, start: '08:00', end: '12:00' }
        ]
      }
    ]
    const narrowed = narrowAvailability(a, { ...league, windows: times })
    expect(narrowed.windows).deep.equals(times)
    expect(spans(narrowed, '2027-04-10'), 'a Saturday').deep.equals([
      ['2027-04-10T12:00:00.000Z', '2027-04-10T16:00:00.000Z']
    ])
    expect(spans(narrowed, '2027-04-07'), 'a Wednesday').deep.equals([])
    expect(spans(narrowed, '2027-02-27'), 'before the league’s').deep.equals([])
    const shut = narrowAvailability(a, { ...league, windows: [] })
    expect(shut.windows).deep.equals([])
    expect(spans(shut, '2027-04-10')).deep.equals([])
    expect(
      narrowAvailability(a, { ...league, windows: null }).windows,
      'with league hours off'
    ).deep.equals(openAllDay())
  })
})
