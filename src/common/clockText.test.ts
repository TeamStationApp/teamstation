import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  clockLabel,
  compactClockLabel,
  parseClock,
  parseTimeRange,
  timeRangeText
} from './clockText'

const start = { role: 'start', minuteStep: 5 } as const
const end = { role: 'end', minuteStep: 5 } as const

describe('typed times', () => {
  it('reads bare hours before noon as the morning', () => {
    expect(parseClock('4', start)).equals('04:00')
    expect(parseClock('4:30', start)).equals('04:30')
    expect(parseClock('0', start)).equals('00:00')
  })

  it('reads three or four digits as hours then minutes', () => {
    expect(parseClock('430', start)).equals('04:30')
    expect(parseClock('1630', start)).equals('16:30')
    expect(parseClock('0930', start)).equals('09:30')
  })

  it('reads hours from 12 to 23 on a 24-hour clock', () => {
    expect(parseClock('12', start)).equals('12:00')
    expect(parseClock('16', start)).equals('16:00')
    expect(parseClock('23:55', start)).equals('23:55')
  })

  it('reads am and pm with or without a space, a colon or dots', () => {
    for (const typed of ['4pm', '4 pm', '4p', '4 P.M.', ' 4 PM '])
      expect(parseClock(typed, start), typed).equals('16:00')
    expect(parseClock('4:30p', start)).equals('16:30')
    expect(parseClock('430pm', start)).equals('16:30')
    expect(parseClock('9am', start)).equals('09:00')
    expect(parseClock('9 a', start)).equals('09:00')
    expect(parseClock('12pm', start)).equals('12:00')
    expect(parseClock('1230am', start)).equals('00:30')
  })

  it('makes midnight the start of a day as a start and its end as an end', () => {
    expect(parseClock('12am', start)).equals('00:00')
    expect(parseClock('12am', end)).equals('24:00')
    expect(parseClock('0', end)).equals('24:00')
    expect(parseClock('12:00 AM', end)).equals('24:00')
  })

  it('takes 24 as midnight for an end only', () => {
    expect(parseClock('24', end)).equals('24:00')
    expect(parseClock('24:00', end)).equals('24:00')
    expect(parseClock('2400', end)).equals('24:00')
    expect(parseClock('24', start)).equals(null)
    expect(parseClock('24:30', end)).equals(null)
  })

  it('refuses what is not a time', () => {
    for (const typed of [
      '13pm',
      '0am',
      '25',
      '4:60',
      '4:5',
      '12345',
      'abc',
      '4 pmm',
      ''
    ])
      expect(parseClock(typed, start), typed).equals(null)
  })

  it('rounds a minute between steps to the nearest step', () => {
    expect(parseClock('4:07', start)).equals('04:05')
    expect(parseClock('4:08', start)).equals('04:10')
    expect(parseClock('4:20', { role: 'start', minuteStep: 30 })).equals(
      '04:30'
    )
    expect(parseClock('6:20 pm', { role: 'end', minuteStep: 30 })).equals(
      '18:30'
    )
  })

  it('rounds a tie between steps up', () => {
    const half = { role: 'start', minuteStep: 30 } as const
    expect(parseClock('4:15', half)).equals('04:30')
    expect(parseClock('4:45', half)).equals('05:00')
  })

  it('rounds the last minutes of a day to its end, or its last step for a start', () => {
    expect(parseClock('11:58 pm', end)).equals('24:00')
    expect(parseClock('11:58 pm', start)).equals('23:55')
    expect(parseClock('11:50 pm', { role: 'start', minuteStep: 30 })).equals(
      '23:30'
    )
    expect(parseClock('0:01', end)).equals('24:00')
  })
})

describe('typed time ranges', () => {
  it('reads a range written with a dash, a word or a line each, on 30-minute steps', () => {
    for (const [text, from, until] of [
      ['4 pm - 7 pm', '16:00', '19:00'],
      ['4:30-7:30', '16:30', '19:30'],
      ['430-7', '16:30', '19:00'],
      ['4:15-6', '16:30', '18:00'],
      ['4:30 PM\n7:00 PM', '16:30', '19:00'],
      ['4–7', '16:00', '19:00'],
      ['4 — 7', '16:00', '19:00'],
      ['4 to 7', '16:00', '19:00'],
      ['16:30-19', '16:30', '19:00']
    ])
      expect(parseTimeRange(text), text).deep.equals({
        start: from,
        end: until
      })
  })

  it('takes an hour from 1 to 9 as an afternoon’s, 10 and 11 as morning, and 12 as noon, unless either side says', () => {
    expect(parseTimeRange('10-12')).deep.equals({
      start: '10:00',
      end: '12:00'
    })
    expect(parseTimeRange('11-1')).deep.equals({ start: '11:00', end: '13:00' })
    expect(parseTimeRange('8-10 am')).deep.equals({
      start: '08:00',
      end: '10:00'
    })
    expect(parseTimeRange('7 p.m. - 10')).deep.equals({
      start: '19:00',
      end: '22:00'
    })
  })

  it('takes a start with no mark of its own as a morning’s when the afternoon would come after the end', () => {
    for (const [text, from, until] of [
      ['9-11', '09:00', '11:00'],
      ['9-12', '09:00', '12:00'],
      ['8:30-10:30 am', '08:30', '10:30'],
      ['7-12', '07:00', '12:00'],
      ['10-1pm', '10:00', '13:00'],
      ['11-12 pm', '11:00', '12:00'],
      ['7-4', '07:00', '16:00'],
      // One that is an evening's stays one.
      ['5-7', '17:00', '19:00'],
      ['5-7 pm', '17:00', '19:00']
    ])
      expect(parseTimeRange(text), text).deep.equals({
        start: from,
        end: until
      })
  })

  it('asks for a mark where the morning and the evening are as likely', () => {
    for (const text of ['7-10', '8:30-10:30', '5-11'])
      expect(parseTimeRange(text), text).equals('unclear')
    expect(parseTimeRange('7-10 pm')).deep.equals({
      start: '19:00',
      end: '22:00'
    })
    expect(parseTimeRange('7 am-10')).deep.equals({
      start: '07:00',
      end: '10:00'
    })
  })

  it('reads midnight to midnight as all day, and its own text back', () => {
    const allDay = { start: '00:00', end: '24:00' }
    expect(parseTimeRange('12:00 AM\n12:00 AM')).deep.equals(allDay)
    expect(timeRangeText('00:00', '24:00')).equals('12:00 AM - 12:00 AM')
    expect(parseTimeRange(timeRangeText('00:00', '24:00'))).deep.equals(allDay)
    expect(timeRangeText('16:30', '19:00')).equals('4:30 PM - 7:00 PM')
  })

  it('says whether text is no range or one that ends before it starts', () => {
    for (const text of [
      '7 pm - 4',
      '9 pm - 11 am',
      '4-4:10',
      '12-12 pm',
      '5 pm - 5 pm'
    ])
      expect(parseTimeRange(text), text).equals('order')
    for (const text of ['', 'abc', '4', '4-5-6', '4-x', '13 pm - 2', '4\n'])
      expect(parseTimeRange(text), text).equals('notTime')
  })
})

describe('clock labels', () => {
  it('writes midnight at either end of a day as 12:00 AM', () => {
    expect(clockLabel('00:00')).equals('12:00 AM')
    expect(clockLabel('24:00')).equals('12:00 AM')
  })

  it('writes the afternoon with PM and noon as 12:00 PM', () => {
    expect(clockLabel('16:30')).equals('4:30 PM')
    expect(clockLabel('12:00')).equals('12:00 PM')
    expect(clockLabel('09:05')).equals('9:05 AM')
  })

  it('writes a compact time with no minutes on the hour', () => {
    expect(compactClockLabel('09:00')).equals('9a')
    expect(compactClockLabel('17:30')).equals('5:30p')
    expect(compactClockLabel('12:00')).equals('12p')
    expect(compactClockLabel('00:00')).equals('12a')
    expect(compactClockLabel('24:00')).equals('12a')
    expect(compactClockLabel('23:05')).equals('11:05p')
  })
})
