import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type Availability, fieldWindows } from './fieldAvailability'
import {
  asLeagueFieldWindows,
  type LeagueFieldWindows,
  narrowAvailability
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
})
