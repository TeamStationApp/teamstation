import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asDivisionScheduleSettings,
  asScheduleSettings,
  asSetupDivision,
  asSetupField,
  asWindowPeriods,
  boundedDivisionWindows,
  copyWindowPeriods,
  defaultScheduleSettings,
  windowRange
} from './divisionScheduling'
import type { WindowPeriod } from './fieldAvailability'

const EVENINGS = [{ weekday: 2, start: '17:30', end: '21:00' }]
const LATER = [{ weekday: 2, start: '18:00', end: '21:00' }]

/** A spring division's periods: Mar 1 – May 31, then from Jun 1. */
const SPRING = {
  startsOn: '2027-03-01',
  windows: [
    { from: '2027-03-01', until: '2027-05-31', hours: EVENINGS },
    { from: '2027-06-01', hours: LATER }
  ]
}

const division = (
  startsOn: string,
  endsOn: string
): { startsOn: string; endsOn: string } => ({ startsOn, endsOn })

/** The copy, which must also be periods a save accepts as they are. */
function copied(
  source: { startsOn: string; windows: WindowPeriod[] },
  target: { startsOn: string; endsOn: string }
): WindowPeriod[] {
  const windows = copyWindowPeriods(source, target)
  expect(asWindowPeriods(windows)).deep.equals(windows)
  return windows
}

describe('division scheduling', () => {
  it('reads a period’s end date, on or after its start and before the next period', () => {
    expect(
      asWindowPeriods([
        { from: '2027-06-01', until: null, hours: LATER },
        { from: '2027-03-01', until: '2027-05-20', hours: EVENINGS }
      ])
    ).deep.equals([
      { from: '2027-03-01', until: '2027-05-20', hours: EVENINGS },
      { from: '2027-06-01', hours: LATER }
    ])
    // A period may end on the day it starts, and the next may start the day
    // after.
    expect(
      asWindowPeriods([
        { from: '2027-03-01', until: '2027-03-01', hours: [] },
        { from: '2027-03-02', hours: [] }
      ])
    ).length(2)
    expect(() =>
      asWindowPeriods([{ from: '2027-03-01', until: '2027-02-28', hours: [] }])
    ).throws('End each period of game windows on or after the day it starts')
    expect(() =>
      asWindowPeriods([
        { from: '2027-03-01', until: '2027-06-01', hours: [] },
        { from: '2027-06-01', hours: [] }
      ])
    ).throws('Periods of game windows can’t overlap')
    expect(() =>
      asWindowPeriods([{ from: '2027-03-01', until: '2027-02-30', hours: [] }])
    ).throws('Choose a valid calendar date')
  })

  it('keeps a period’s end date in a settings answer, and adds none to a period without one', () => {
    const answer = asDivisionScheduleSettings({
      divisionId: 'sea_a',
      saved: true,
      settings: {
        ...defaultScheduleSettings({
          ...SPRING,
          endsOn: '2027-07-31',
          year: 2027
        }),
        windows: SPRING.windows
      }
    })
    expect(answer.settings.windows).deep.equals(SPRING.windows)
    expect(Object.keys(answer.settings.windows[1])).not.includes('until')
  })

  it('copies another division’s periods as they are when the divisions start together', () => {
    expect(copied(SPRING, division('2027-03-01', '2027-07-31'))).deep.equals(
      SPRING.windows
    )
  })

  it('moves the periods by the days between the divisions’ starts, keeping their lengths and order', () => {
    // March 1 to August 1 is 153 days.
    expect(copied(SPRING, division('2027-08-01', '2027-12-31'))).deep.equals([
      { from: '2027-08-01', until: '2027-10-31', hours: EVENINGS },
      { from: '2027-11-01', hours: LATER }
    ])
    // A later source copies back into an earlier division the same way.
    expect(
      copied(
        {
          startsOn: '2027-08-01',
          windows: [{ from: '2027-08-15', hours: [] }]
        },
        division('2027-03-01', '2027-07-31')
      )
    ).deep.equals([{ from: '2027-03-15', hours: [] }])
  })

  it('drops periods that start after the division ends, and ends the rest with it', () => {
    expect(copied(SPRING, division('2027-08-01', '2027-10-15'))).deep.equals([
      { from: '2027-08-01', until: '2027-10-15', hours: EVENINGS }
    ])
    // A division that ends on a period's first day keeps that day.
    expect(copied(SPRING, division('2027-03-01', '2027-06-01'))).deep.equals([
      SPRING.windows[0],
      { from: '2027-06-01', hours: LATER }
    ])
  })

  it('copies a division that spans New Year into the next one', () => {
    const winter = {
      startsOn: '2026-11-01',
      windows: [
        { from: '2026-11-01', until: '2026-12-19', hours: EVENINGS },
        { from: '2027-01-04', hours: LATER }
      ]
    }
    // A year and six days later.
    expect(copied(winter, division('2027-11-07', '2028-03-05'))).deep.equals([
      { from: '2027-11-07', until: '2027-12-25', hours: EVENINGS },
      { from: '2028-01-10', hours: LATER }
    ])
  })

  it('copies nothing when every period would start after the division ends', () => {
    expect(
      copyWindowPeriods(
        { startsOn: '2027-03-01', windows: [SPRING.windows[1]] },
        division('2027-03-01', '2027-05-31')
      )
    ).deep.equals([])
    expect(
      copyWindowPeriods(
        { ...SPRING, windows: [] },
        division('2027-03-01', '2027-05-31')
      )
    ).deep.equals([])
  })

  it('copies the weekly hours, not the source’s own list', () => {
    const [period] = copyWindowPeriods(
      SPRING,
      division('2027-03-01', '2027-07-31')
    )
    expect(period.hours).deep.equals(EVENINGS)
    expect(period.hours).not.equals(EVENINGS)
    expect(period.hours[0]).not.equals(EVENINGS[0])
  })
})

describe('a division’s dated windows', () => {
  it('ends every saved window at the next one or the division’s saved last day, and starts migrated hours on its first', () => {
    const migrated = [{ from: '0001-01-01', hours: EVENINGS }]
    expect(
      boundedDivisionWindows(migrated, '2027-03-01', '2027-07-31')
    ).deep.equals([
      { from: '2027-03-01', until: '2027-07-31', hours: EVENINGS }
    ])
    const bounded = boundedDivisionWindows(
      SPRING.windows,
      '2027-03-01',
      '2027-07-31'
    )
    expect(bounded.map(period => [period.from, period.until])).deep.equals([
      ['2027-03-01', '2027-05-31'],
      ['2027-06-01', '2027-07-31']
    ])
    expect(asWindowPeriods(bounded)).deep.equals(bounded)
  })
  it('takes the division’s dates from its windows, or none without any', () => {
    expect(
      windowRange([
        { from: '2027-06-01', until: '2027-06-30', hours: LATER },
        { from: '2027-04-01', until: '2027-04-15', hours: EVENINGS }
      ])
    ).deep.equals({ startsOn: '2027-04-01', endsOn: '2027-06-30' })
    expect(windowRange([])).equals(null)
  })
})

it('validates timed blackouts in division settings and reads old responses with an empty list', () => {
  const spans = [{ date: '2027-04-04', start: '09:00', end: '13:00' }]
  const settings = defaultScheduleSettings({
    ...SPRING,
    endsOn: '2027-07-31',
    year: 2027
  })
  delete settings.timedBlackouts
  expect(
    asScheduleSettings({ ...settings, timedBlackouts: spans }).timedBlackouts
  ).deep.equals(spans)
  expect(() =>
    asScheduleSettings({ ...settings, timedBlackouts: null })
  ).throws()
  expect(
    asDivisionScheduleSettings({
      divisionId: 'division',
      saved: true,
      settings
    }).settings.timedBlackouts
  ).deep.equals([])
})

describe('a run field', () => {
  const FIELD = {
    id: 'fld_main',
    name: 'Main field',
    venueId: 'ven_a',
    venueName: 'Example Park',
    sizes: ['50/70'],
    startsOn: null,
    endsOn: null,
    deleted: false,
    ours: true,
    ownerNames: ['Demo League A']
  }
  it('reads whether its venue alone names it, false from a server that does not say', () => {
    expect(asSetupField({ ...FIELD, byVenue: true }).byVenue).equals(true)
    expect(asSetupField({ ...FIELD, byVenue: false }).byVenue).equals(false)
    expect(asSetupField(FIELD).byVenue).equals(false)
  })
})

it('sets up a division nobody has set up on 46/60 fields', () => {
  expect(
    defaultScheduleSettings({
      startsOn: '2027-03-01',
      endsOn: '2027-07-31',
      year: 2027
    }).fieldSize
  ).equals('46/60')
  expect(
    defaultScheduleSettings({ startsOn: null, endsOn: null, year: 2027 })
  ).deep.include({
    fieldSize: '46/60',
    startsOn: '2027-01-01',
    endsOn: '2027-12-31'
  })
})

describe('a division’s field priorities', () => {
  const settings = defaultScheduleSettings({
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    year: 2027
  })
  it('are checked in a save, and left out when it has none', () => {
    const fieldRanks = { north: 5, south: 4.9 }
    expect(
      asScheduleSettings({ ...settings, fieldRanks }).fieldRanks
    ).deep.equals(fieldRanks)
    expect(asScheduleSettings(settings)).not.have.property('fieldRanks')
    for (const bad of [null, [], { north: 0.9 }, { north: 5.25 }, { '': 5 }])
      expect(() => asScheduleSettings({ ...settings, fieldRanks: bad })).throws(
        TypeError
      )
  })
  it('are read with the settings and the practice fields, none from a server that does not send them', () => {
    const division = {
      id: 'majors',
      name: 'Majors',
      year: 2027,
      timezone: 'UTC',
      participants: 0,
      teams: [],
      saved: true,
      settings
    }
    const old = asSetupDivision(division)
    expect(old.settings.fieldRanks).deep.equals({})
    expect(old.practices).deep.equals({ fieldIds: [], fieldRanks: {} })
    const practices = { fieldIds: ['north'], fieldRanks: { north: 2.5 } }
    const read = asSetupDivision({
      ...division,
      settings: { ...settings, fieldRanks: { north: 5 } },
      practices
    })
    expect(read.settings.fieldRanks).deep.equals({ north: 5 })
    expect(read.practices).deep.equals(practices)
  })
})
