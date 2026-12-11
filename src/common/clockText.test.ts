import { expect } from 'chai'
import { describe, it } from 'mocha'

import { clockLabel, compactClockLabel, parseClock } from './clockText'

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
