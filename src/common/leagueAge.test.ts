import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asLeagueAgeCutoff,
  asRegistrationBirthDate,
  leagueAgeOn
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
