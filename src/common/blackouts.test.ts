import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asTimedBlackouts,
  MAX_BLACKOUT_DAYS,
  subtractIntervals,
  timedBlackoutIntervals
} from './blackouts'

const date = '2027-03-14'
const morning = { date, start: '09:00', end: '13:00' }
const late = { date, start: '23:30', end: '24:00' }

describe('timed blackout spans', () => {
  it('sorts and deduplicates spans and accepts an end at midnight', () => {
    expect(asTimedBlackouts([late, morning, morning])).deep.equals([
      morning,
      late
    ])
  })
  it('refuses invalid dates, times, ordering and oversized lists', () => {
    for (const raw of [
      null,
      Array(MAX_BLACKOUT_DAYS + 1).fill(morning),
      [null],
      [{ ...morning, date: '2027-02-30' }],
      [{ ...morning, start: '09:15' }],
      [{ ...morning, start: '24:00' }],
      [{ ...morning, end: '25:00' }],
      [{ ...morning, end: null }],
      [{ ...morning, end: '09:00' }],
      [{ ...morning, end: '08:30' }]
    ])
      expect(() => asTimedBlackouts(raw)).throws(TypeError)
  })
  it('reads a span in its local zone on either side of daylight saving', () => {
    const dates = ['2027-03-13', date]
    const spans = dates.map(day => ({ ...morning, date: day }))
    const zone = 'America/New_York'
    expect(
      dates.map(day =>
        timedBlackoutIntervals(spans, zone, day).map(s =>
          new Date(s.start).toISOString()
        )
      )
    ).deep.equals([['2027-03-13T14:00:00.000Z'], ['2027-03-14T13:00:00.000Z']])
    expect(
      timedBlackoutIntervals(
        [{ date, start: '02:00', end: '03:00' }],
        zone,
        date
      )
    ).deep.equals([])
  })
  it('closes both occurrences of repeated clock labels and keeps the intervening open minutes', () => {
    const day = '2027-11-07'
    const close = (start: string, end: string): string[][] =>
      timedBlackoutIntervals(
        [{ date: day, start, end }],
        'America/New_York',
        day
      ).map(span => [
        new Date(span.start).toISOString(),
        new Date(span.end).toISOString()
      ])
    expect(close('01:00', '01:30')).deep.equals([
      ['2027-11-07T05:00:00.000Z', '2027-11-07T05:30:00.000Z'],
      ['2027-11-07T06:00:00.000Z', '2027-11-07T06:30:00.000Z']
    ])
    expect(close('00:30', '02:30')).deep.equals([
      ['2027-11-07T04:30:00.000Z', '2027-11-07T07:30:00.000Z']
    ])
  })
  it('subtracts overlapping, touching and covering spans without mutating open hours', () => {
    const open = [
      { start: 2, end: 12 },
      { start: 14, end: 17 }
    ]
    expect(
      subtractIntervals(open, [
        { start: 6, end: 8 },
        { start: 3, end: 5 },
        { start: 5, end: 7 },
        { start: 0, end: 2 },
        { start: 12, end: 18 }
      ])
    ).deep.equals([
      { start: 2, end: 3 },
      { start: 8, end: 12 }
    ])
    expect(subtractIntervals(open, [{ start: 0, end: 20 }])).deep.equals([])
    expect(open).deep.equals([
      { start: 2, end: 12 },
      { start: 14, end: 17 }
    ])
  })
})
