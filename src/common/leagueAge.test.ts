import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asLeagueAgeCutoff,
  asRegistrationBirthDate,
  latestCalendarDate,
  leagueAgeOn,
  localCalendarDate
} from './leagueAge'

describe('league age on a full civil cutoff', () => {
  it('accepts finite real civil dates and rejects invalid or partial dates', () => {
    for (const value of [
      '0001-01-01',
      '0099-12-31',
      '2000-02-29',
      '9999-12-31'
    ])
      expect(asLeagueAgeCutoff(value)).eq(value)
    for (const value of [
      null,
      Infinity,
      'infinity',
      '-infinity',
      '0000-01-01',
      '1900-02-29',
      '2024-02-30',
      '2024-02',
      '2024-02-29T00:00:00Z'
    ])
      expect(() => asLeagueAgeCutoff(value)).to.throw(TypeError)
  })
  it('returns only completed years that are certain from month and year', () => {
    expect(leagueAgeOn('2026-08-31', 2015, 8)).eq(11)
    expect(leagueAgeOn('2026-08-30', 2015, 8)).eq(null)
    expect(leagueAgeOn('2026-08-01', 2015, 7)).eq(11)
    expect(leagueAgeOn('2025-12-31', 2015, 1)).eq(10)
    expect(leagueAgeOn('2026-08-31', 2015, 9)).eq(10)
    expect(leagueAgeOn('2026-08-31', 2026, 9)).eq(null)
    expect(leagueAgeOn('2026-08-31', 2026, 8)).eq(0)
    expect(leagueAgeOn('2026-08-31', 2027, 1)).eq(null)
    expect(leagueAgeOn(null, 2015, 8)).eq(null)
    for (const year of [null, Number.NaN, -1, 0, 2015.5])
      expect(leagueAgeOn('2026-08-31', year, 1)).eq(null)
    for (const month of [null, 0, 13, Number.NaN, 2.5])
      expect(leagueAgeOn('2026-08-31', 2015, month)).eq(null)
  })
  it('uses the last possible anniversary of all four February year combinations', () => {
    expect(leagueAgeOn('2024-02-28', 2015, 2)).eq(9)
    expect(leagueAgeOn('2024-02-27', 2015, 2)).eq(null)
    expect(leagueAgeOn('2024-02-28', 2016, 2)).eq(null)
    expect(leagueAgeOn('2024-02-29', 2016, 2)).eq(8)
    expect(leagueAgeOn('2025-02-28', 2016, 2)).eq(9)
    expect(leagueAgeOn('2025-02-28', 2015, 2)).eq(10)
    expect(leagueAgeOn('2100-02-28', 2000, 2)).eq(100)
    expect(leagueAgeOn('0096-02-28', 4, 2)).eq(null)
  })
  it('accepts exact past and present registration dates and explicit clears', () => {
    for (const value of [
      '2000-02-29',
      new Date().toISOString().slice(0, 10),
      null
    ])
      expect(asRegistrationBirthDate(value)).eq(value)
    for (const value of [
      undefined,
      '0000-01-01',
      '2015-08',
      '2015-02-29',
      '08/15/2015',
      '9999-01-01'
    ])
      expect(() => asRegistrationBirthDate(value)).to.throw('valid birth date')
  })
  it('takes today as the latest date anywhere, just before and after UTC midnight', () => {
    // 23:59 UTC on 31 December: already 1 January east of UTC, as far as
    // UTC+14, so that date is today for someone there.
    const late = new Date(Date.UTC(2025, 11, 31, 23, 59))
    expect(latestCalendarDate(late)).eq('2026-01-01')
    expect(asRegistrationBirthDate('2026-01-01', late)).eq('2026-01-01')
    expect(() => asRegistrationBirthDate('2026-01-02', late)).to.throw(
      'valid birth date'
    )
    // 09:59 UTC is 23:59 at UTC+14; at 10:00 the next day begins there.
    const before = new Date(Date.UTC(2026, 0, 1, 9, 59))
    expect(latestCalendarDate(before)).eq('2026-01-01')
    expect(() => asRegistrationBirthDate('2026-01-02', before)).to.throw(
      'valid birth date'
    )
    const after = new Date(Date.UTC(2026, 0, 1, 10, 0))
    expect(asRegistrationBirthDate('2026-01-02', after)).eq('2026-01-02')
  })
  it('reads the device’s own calendar date, not the UTC one', () => {
    // Built from local fields, so the answer is the same in every zone.
    expect(localCalendarDate(new Date(2025, 11, 31, 23, 59))).eq('2025-12-31')
    expect(localCalendarDate(new Date(2026, 0, 1, 0, 1))).eq('2026-01-01')
    const early = new Date(2026, 6, 4)
    early.setFullYear(812)
    expect(localCalendarDate(early)).eq('0812-07-04')
  })
  it('uses the precise birthday before, on and after the cutoff, including leap anniversaries', () => {
    const age = (cutoff: string | null, birthDate: string): number | null =>
      leagueAgeOn(cutoff, 1999, 1, birthDate)
    expect(age('2026-08-15', '2015-08-14')).eq(11)
    expect(age('2026-08-15', '2015-08-15')).eq(11)
    expect(age('2026-08-15', '2015-08-16')).eq(10)
    expect(age('2026-08-15', '2015-09-15')).eq(10)
    expect(age('2024-02-28', '2016-02-29')).eq(7)
    expect(age('2024-02-29', '2016-02-29')).eq(8)
    expect(age('2025-02-28', '2016-02-29')).eq(9)
    expect(age('2015-01-01', '2015-01-02')).eq(null)
    expect(age(null, '2015-01-02')).eq(null)
  })
})
