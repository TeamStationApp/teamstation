import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asLeagueTimes,
  leagueTimesSummary,
  leagueWindowsEmpty,
  NO_LEAGUE_WINDOWS,
  USES_FIELD_WINDOWS
} from './leagueTimesSummary'
import { LEGACY_WINDOW_START } from './windowPeriods'

const TODAY = '2027-01-15'
const weekdays = (
  ...days: number[]
): Array<{
  weekday: number
  start: string
  end: string
}> => days.map(weekday => ({ weekday, start: '17:00', end: '20:00' }))

describe('a league’s times in short', () => {
  it('reads one dated window and the days a week it has hours', () => {
    expect(
      leagueTimesSummary(
        [
          {
            from: '2027-03-01',
            until: '2027-06-30',
            hours: weekdays(1, 2, 3, 4, 5)
          }
        ],
        TODAY
      )
    ).equals('Mar 1 – Jun 30 · 5 days a week')
    // Two ranges on one day are one day.
    expect(
      leagueTimesSummary(
        [
          {
            from: '2027-03-01',
            until: '2027-06-30',
            hours: [
              { weekday: 6, start: '08:00', end: '10:00' },
              { weekday: 6, start: '14:00', end: '18:00' }
            ]
          }
        ],
        TODAY
      )
    ).equals('Mar 1 – Jun 30 · 1 day a week')
    // A year that is not today's is written out.
    expect(
      leagueTimesSummary(
        [{ from: '2028-03-01', until: '2028-06-30', hours: weekdays(2, 4) }],
        TODAY
      )
    ).equals('Mar 1, 2028 – Jun 30, 2028 · 2 days a week')
  })

  it('reads an open-ended window from its start, and hours from before dates as existing hours', () => {
    expect(
      leagueTimesSummary([{ from: '2027-03-01', hours: weekdays(2, 4) }], TODAY)
    ).equals('From Mar 1 · 2 days a week')
    expect(
      leagueTimesSummary(
        [{ from: LEGACY_WINDOW_START, hours: weekdays(0, 1, 2, 3, 4, 5, 6) }],
        TODAY
      )
    ).equals('Existing hours · 7 days a week')
    expect(
      leagueTimesSummary(
        [{ from: LEGACY_WINDOW_START, until: '2027-05-31', hours: [] }],
        TODAY
      )
    ).equals('Until May 31 · 0 days a week')
  })

  it('counts several windows, says when there are none, and names the field’s for none of its own', () => {
    expect(
      leagueTimesSummary(
        [
          { from: '2027-03-01', until: '2027-04-30', hours: weekdays(2) },
          { from: '2027-05-01', hours: weekdays(4) }
        ],
        TODAY
      )
    ).equals('2 date windows')
    expect(leagueTimesSummary([], TODAY)).equals('No date windows')
    expect(leagueTimesSummary(null, TODAY)).equals('The field’s date windows')
  })

  it('gives the league’s screen its empty Step 1 only while no window shows', () => {
    expect(leagueWindowsEmpty(null)).equals(USES_FIELD_WINDOWS)
    expect(USES_FIELD_WINDOWS).equals('Uses the field’s date windows.')
    expect(leagueWindowsEmpty([])).equals(NO_LEAGUE_WINDOWS)
    expect(NO_LEAGUE_WINDOWS).equals(
      'No date windows. No games or practices can be scheduled.'
    )
    expect(
      leagueWindowsEmpty([{ from: '2027-03-01', hours: weekdays(1) }])
    ).equals(undefined)
  })
})

describe('the league times answer', () => {
  const league = {
    leagueId: 'lea_a',
    name: 'Demo League North',
    imageUrl: null,
    owner: true,
    canEdit: false,
    windows: null,
    blackouts: ['2027-04-17'],
    timedBlackouts: [{ date: '2027-04-18', start: '09:00', end: '12:00' }]
  }
  const answer = {
    fieldName: 'Main field',
    venueName: 'Example Park',
    byVenue: true,
    fieldWindows: [{ from: '2027-03-01', hours: weekdays(1) }],
    leagues: [league],
    viewerLeagues: [{ leagueId: 'lea_b', name: 'Demo League C', owner: false }]
  }

  it('cleans each league, with or without windows, and an asked league or none', () => {
    expect(asLeagueTimes(answer)).deep.equals({ ...answer, asked: undefined })
    const dated = {
      ...league,
      imageUrl: 'https://images.example.test/league.png',
      windows: [{ from: '2027-03-01', until: '2027-06-30', hours: weekdays(2) }]
    }
    const asked = {
      leagueId: 'lea_c',
      name: 'Demo League Central',
      imageUrl: null,
      owner: false
    }
    expect(asLeagueTimes({ ...answer, leagues: [dated], asked })).deep.equals({
      ...answer,
      leagues: [dated],
      asked
    })
    expect(asLeagueTimes({ ...answer, asked: null }).asked).equals(null)
  })

  it('refuses an answer missing what the list reads', () => {
    expect(() => asLeagueTimes({ ...answer, viewerLeagues: undefined })).throws(
      TypeError
    )
    expect(() =>
      asLeagueTimes({ ...answer, leagues: [{ ...league, owner: 'yes' }] })
    ).throws(TypeError)
    expect(() =>
      asLeagueTimes({ ...answer, asked: { leagueId: 'lea_c' } })
    ).throws(TypeError)
  })
})
