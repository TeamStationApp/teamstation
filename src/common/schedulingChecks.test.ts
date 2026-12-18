import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  buildable,
  type CheckedDivision,
  type CheckedField,
  schedulingChecks
} from './schedulingChecks'
import { MAIN_FIELD } from './venues'

const FIELD: CheckedField = {
  id: 'fld_one',
  name: 'Field 1',
  venueName: 'Demo Park',
  byVenue: false,
  sizes: ['50/70'],
  startsOn: null,
  endsOn: null,
  deleted: false
}

function division(
  changes: Partial<CheckedDivision['settings']> = {},
  more: Partial<CheckedDivision> = {}
): CheckedDivision {
  return {
    id: 'sea_one',
    name: 'Demo Regular',
    participants: 8,
    exhibitionTeams: 2,
    ...more,
    settings: {
      fieldIds: ['fld_one'],
      fieldSize: '50/70',
      gameMinutes: 90,
      regularGames: 4,
      exhibitionGames: 1,
      startsOn: '2027-03-01',
      endsOn: '2027-07-31',
      windows: [
        {
          from: '2027-03-01',
          hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
        }
      ],
      ...changes
    }
  }
}

const kinds = (divisions: CheckedDivision[], fields = [FIELD]): string[] =>
  schedulingChecks(divisions, fields).map(check => check.kind)

describe('schedulingChecks', () => {
  it('is silent when everything divides evenly and has room', () => {
    expect(schedulingChecks([division()], [FIELD])).deep.equals([])
    expect(buildable([])).equals(true)
  })

  it('names an odd regular-season total', () => {
    const [odd] = schedulingChecks(
      [division({ regularGames: 3 }, { participants: 7 })],
      [FIELD]
    ).filter(check => check.kind === 'oddTotal')
    expect(odd).deep.equals({
      kind: 'oddTotal',
      divisionId: 'sea_one',
      message:
        'Demo Regular: 7 teams × 3 games is 21 team games, an odd number, so one team plays one regular-season game fewer.',
      blocking: false
    })
    expect(
      kinds([division({ regularGames: 4 }, { participants: 7 })])
    ).not.includes('oddTotal')
  })

  it('names the split of exhibition games that don’t divide evenly', () => {
    const message = (participants: number, teams: number): string[] =>
      schedulingChecks(
        [division({}, { participants, exhibitionTeams: teams })],
        [FIELD]
      )
        .filter(check => check.kind === 'unevenExhibition')
        .map(check => check.message)
    expect(message(7, 2)).deep.equals([
      'Demo Regular: 7 exhibition games don’t split evenly over 2 exhibition teams: 4 for one, 3 for the other.'
    ])
    expect(message(8, 3)).deep.equals([
      'Demo Regular: 8 exhibition games don’t split evenly over 3 exhibition teams: 3 for some, 2 for the other.'
    ])
    expect(message(7, 3)).deep.equals([
      'Demo Regular: 7 exhibition games don’t split evenly over 3 exhibition teams: 3 for one, 2 for the others.'
    ])
    expect(message(8, 2)).deep.equals([])
  })

  it('warns of exhibition games with no exhibition teams, without blocking', () => {
    const checks = schedulingChecks(
      [division({}, { exhibitionTeams: 0 })],
      [FIELD]
    )
    expect(checks.map(check => check.kind)).deep.equals(['noExhibitionTeams'])
    expect(buildable(checks)).equals(true)
    expect(
      kinds([division({ exhibitionGames: 0 }, { exhibitionTeams: 0 })])
    ).deep.equals([])
  })

  it('blocks a run with no division, no games, no field of the size or no windows', () => {
    expect(kinds([])).deep.equals(['noDivisions'])
    expect(
      kinds([division({ regularGames: 0, exhibitionGames: 0 })])
    ).deep.equals(['noGames'])
    const noField = schedulingChecks(
      [division({ fieldSize: '60/90' })],
      [FIELD]
    )
    expect(noField.map(check => check.message)).deep.equals([
      'Demo Regular has no chosen field that sets up as 60/90.'
    ])
    expect(buildable(noField)).equals(false)
    // T-ball is a size of its own: a 46/60 field does not set up as it.
    expect(
      schedulingChecks(
        [division({ fieldSize: 'T-ball' })],
        [{ ...FIELD, sizes: ['46/60'] }]
      ).map(check => check.message)
    ).deep.equals(['Demo Regular has no chosen field that sets up as T-ball.'])
    expect(kinds([division()], [{ ...FIELD, deleted: true }])).deep.equals([
      'noField'
    ])
    expect(kinds([division({ windows: [] })])).deep.equals(['noWindows'])
    expect(
      kinds([division({ windows: [{ from: '2027-03-01', hours: [] }] })])
    ).deep.equals(['noWindows'])
  })

  it('blocks a division whose weekly maxima are both 0, and only then', () => {
    expect(kinds([division({ maxGamesOnWeekdays: 0 })])).deep.equals([])
    expect(kinds([division({ maxGamesOnWeekend: 0 })])).deep.equals([])
    const checks = schedulingChecks(
      [division({ maxGamesOnWeekdays: 0, maxGamesOnWeekend: 0 })],
      [FIELD]
    )
    expect(checks).deep.equals([
      {
        kind: 'noGameDays',
        divisionId: 'sea_one',
        message:
          'Demo Regular: Max weekday games and Max weekend games are both 0, so no game can be scheduled. Raise one of them.',
        blocking: true
      }
    ])
    expect(buildable(checks)).equals(false)
  })

  it('warns of a field whose dates don’t cover the division', () => {
    expect(
      schedulingChecks(
        [division()],
        [{ ...FIELD, startsOn: '2027-04-01', endsOn: '2027-10-31' }]
      ).map(check => check.message)
    ).deep.equals([
      'Field 1 at Demo Park is open Apr 1 to Oct 31, not all of Demo Regular.'
    ])
    // A venue's only Main field is named by its venue alone.
    expect(
      schedulingChecks(
        [division()],
        [
          {
            ...FIELD,
            name: MAIN_FIELD,
            byVenue: true,
            startsOn: '2027-04-01',
            endsOn: '2027-10-31'
          }
        ]
      ).map(check => check.message)
    ).deep.equals([
      'Demo Park is open Apr 1 to Oct 31, not all of Demo Regular.'
    ])
    expect(
      kinds(
        [division()],
        [{ ...FIELD, startsOn: '2027-01-01', endsOn: '2027-06-30' }]
      )
    ).deep.equals(['fieldDates'])
    expect(
      kinds(
        [division()],
        [{ ...FIELD, startsOn: '2027-01-01', endsOn: '2027-12-31' }]
      )
    ).deep.equals([])
  })

  it('warns of a game window shorter than a game', () => {
    expect(
      schedulingChecks(
        [
          division({
            windows: [
              {
                from: '2027-06-01',
                hours: [
                  { weekday: 2, start: '18:00', end: '19:00' },
                  { weekday: 6, start: '08:00', end: '18:00' }
                ]
              }
            ]
          })
        ],
        [FIELD]
      ).map(check => check.message)
    ).deep.equals([
      'Demo Regular has no game windows Mar 1 – May 31.',
      'Demo Regular: the Tuesday window 18:00–19:00 from Jun 1 is shorter than a 90-minute game.'
    ])
    // A period with an end date names it.
    expect(
      schedulingChecks(
        [
          division({
            windows: [
              {
                from: '2027-03-01',
                until: '2027-05-31',
                hours: [{ weekday: 2, start: '18:00', end: '19:00' }]
              },
              {
                from: '2027-06-01',
                hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
              }
            ]
          })
        ],
        [FIELD]
      ).map(check => check.message)
    ).deep.equals([
      'Demo Regular: the Tuesday window 18:00–19:00 from Mar 1 to May 31 is shorter than a 90-minute game.'
    ])
  })

  it('names the days of the division no period covers, without blocking the run', () => {
    const gaps = (
      windows: CheckedDivision['settings']['windows']
    ): Array<{ message: string; blocking: boolean }> =>
      schedulingChecks([division({ windows })], [FIELD])
        .filter(check => check.kind === 'windowGap')
        .map(({ message, blocking }) => ({ message, blocking }))
    const hours = [{ weekday: 6, start: '08:00', end: '18:00' }]
    // An end date before the next period, and after the last one.
    expect(
      gaps([
        { from: '2027-03-01', until: '2027-05-20', hours },
        { from: '2027-06-01', until: '2027-07-30', hours }
      ])
    ).deep.equals([
      {
        message: 'Demo Regular has no game windows May 21 – May 31.',
        blocking: false
      },
      { message: 'Demo Regular has no game windows Jul 31.', blocking: false }
    ])
    // Periods without end dates, and ones that run past the division, leave
    // nothing out; periods before or after the division are ignored.
    expect(
      gaps([
        { from: '2027-01-01', until: '2027-01-31', hours },
        { from: '2027-02-15', hours },
        { from: '2027-06-01', until: '2027-12-31', hours }
      ])
    ).deep.equals([])
    expect(
      gaps([
        { from: '2027-03-01', until: '2027-03-01', hours },
        { from: '2027-03-02', hours },
        { from: '2027-09-01', hours }
      ])
    ).deep.equals([])
    // A division with no hours at all is blocked instead.
    expect(
      gaps([{ from: '2027-03-10', until: '2027-03-12', hours: [] }])
    ).deep.equals([])
    expect(kinds([division({ windows: [] })])).deep.equals(['noWindows'])
  })

  it('says a single team and game plainly', () => {
    expect(
      schedulingChecks(
        [
          division({ regularGames: 1, exhibitionGames: 0 }, { participants: 1 })
        ],
        [FIELD]
      ).map(check => check.message)
    ).deep.equals([
      'Demo Regular: 1 team × 1 game is 1 team game, an odd number, so one team plays one regular-season game fewer.'
    ])
  })
})
