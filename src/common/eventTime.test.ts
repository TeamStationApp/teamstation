import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  effectiveEventEnd,
  eventArrivalTime,
  eventClock,
  eventHeroLines,
  eventLocalFields,
  eventLocalRange,
  eventWallTime,
  eventWeekday,
  nearestFiveMinutes,
  viewerTimezone,
  zoneName
} from './eventTime'
import { gameTime } from './gameTime'

describe('viewer-local event times', () => {
  it('uses three elapsed hours across midnight, month/year and daylight-saving boundaries', () => {
    for (const start of [
      '2027-01-31T23:30:00Z',
      '2027-12-31T23:30:00Z',
      '2027-03-14T09:30:00Z',
      '2027-11-07T08:30:00Z'
    ])
      expect(Date.parse(effectiveEventEnd(start)) - Date.parse(start)).equals(
        10800000
      )
    expect(
      eventLocalFields(effectiveEventEnd('2027-12-31T23:30:00Z'), 'UTC')
    ).deep.equals({ date: '2028-01-01', time: '02:30' })
    expect(
      eventWallTime(
        effectiveEventEnd('2027-03-14T09:30:00Z'),
        'America/Los_Angeles'
      )
    ).equals('05:30')
    expect(
      effectiveEventEnd('2027-01-01T00:00:00Z', '2027-01-01T02:00:00Z')
    ).equals('2027-01-01T02:00:00Z')
    expect(() => gameTime('2027-03-14', '02:30', 'America/Los_Angeles')).throws(
      'does not exist'
    )
  })
  it('renders in the viewer’s zone and only rounds deliberate selections', () => {
    const start = '2027-04-11T06:30:42Z'
    expect(eventLocalFields(start, 'America/Los_Angeles')).deep.equals({
      date: '2027-04-10',
      time: '23:30'
    })
    expect(eventLocalRange(start, null, 'America/Los_Angeles')).equals(
      'Saturday, April 10, 11:30 PM – Sunday, April 11, 2:30 AM'
    )
    expect(eventLocalRange(start, null, 'Asia/Tokyo')).equals(
      'Sunday, April 11, 3:30 PM – 6:30 PM'
    )
    expect(viewerTimezone()).is.a('string')
    expect(eventLocalRange(start)).is.a('string')
    expect(nearestFiveMinutes('23:58')).equals('00:00')
    expect(nearestFiveMinutes('12:02')).equals('12:00')
    expect(nearestFiveMinutes('12:03')).equals('12:05')
    expect(() => eventLocalFields(start, 'invalid')).throws()
  })
  it('makes a zone’s formatters once, however many times it writes', () => {
    const write = (day: number): string[] => {
      const start = `2027-04-${String(day).padStart(2, '0')}T06:30:00Z`
      return [
        eventClock(start, 'America/Denver'),
        eventWeekday(start, 'America/Denver'),
        zoneName(start, 'America/Denver'),
        eventWallTime(start, 'America/Denver'),
        ...eventHeroLines(start, null, 15, 'America/Denver'),
        eventArrivalTime(start, 60, 'America/Denver') ?? ''
      ]
    }
    const written = write(11)
    expect(written.pop()).matches(/^Saturday, April 10.* 11:30 PM$/)
    expect(written).deep.equals([
      '12:30 AM',
      'Sun',
      'MDT',
      '00:30',
      'Sunday, April 11',
      '12:30 AM – 3:30 AM · Arrival 12:15 AM'
    ])
    const real = Intl.DateTimeFormat
    let made = 0
    Intl.DateTimeFormat = new Proxy(real, {
      construct: (target, args) => {
        made++
        return Reflect.construct(target, args)
      }
    })
    try {
      for (let day = 1; day <= 28; day++) write(day)
    } finally {
      Intl.DateTimeFormat = real
    }
    expect(made).equals(0)
  })
})
