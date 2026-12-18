import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import {
  division as makeDivision,
  field
} from '../../common/autoScheduler/fixtures.test'
import type { EngineBooking } from '../../common/autoScheduler/types'
import { withQueryReplies } from '../../test/queryReplies'
import * as setup from '../scheduler/setup'
import * as facts from '../venues/fieldWarnings'
import * as leagueWindows from '../venues/leagueFieldWindows'
import * as calendar from '../venues/occupancy'
import * as ownership from '../venues/ownership'
import { deviceInput, snapshot } from './snapshot'

const clock = { now: () => new Date('2027-01-01') }
const venue = field()
const division = makeDivision()
const [home, away] = division.participants
const start = Date.parse('2027-03-06T16:00:00Z')
const end = Date.parse('2027-03-06T17:30:00Z')

/** A game of `leagueId` on the run's field, between two outside teams. */
const booked = (
  key: string,
  leagueId: string | undefined,
  homeTeamId = `${key}-home`
): calendar.Booking => ({
  key,
  pending: false,
  fieldId: venue.id,
  size: '50/70',
  homeTeamId,
  awayTeamId: `${key}-away`,
  divisionId: null,
  ...(leagueId != null && { leagueId }),
  start,
  end
})

/** League `leagueId`'s snapshot, its field's venue owned by `owners`. */
async function build(
  leagueId: string,
  owners: string[],
  bookings: calendar.Booking[],
  practiceLeague?: string
): Promise<Map<string, EngineBooking>> {
  mock.method(setup, 'scheduleSetup', async () => ({
    divisionIds: [division.id],
    fieldIds: [venue.id],
    divisions: [
      {
        ...division,
        teams: division.participants.map(id => ({
          id,
          name: id,
          exhibition: false
        }))
      }
    ]
  }))
  mock.method(
    facts,
    'fieldFacts',
    async () => new Map([[venue.id, { ...venue, venueId: 'ven', switchMs: 0 }]])
  )
  mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
  mock.method(
    ownership,
    'venueRoles',
    async () => new Map([['ven', { owners, keepers: new Set(owners) }]])
  )
  mock.method(calendar, 'occupancy', async () => bookings)
  mock.method(calendar, 'teamEventHolds', async () => ({
    fieldHolds:
      practiceLeague === undefined
        ? []
        : [
            {
              key: 'practice',
              fieldId: venue.id,
              start,
              end,
              practice: true,
              leagueId: practiceLeague
            }
          ],
    teamHolds: [],
    practiceDays: []
  }))
  let engine: EngineBooking[] = []
  await withQueryReplies(
    query => (query.sql.includes('from "teams"') ? [{ id: home }] : []),
    async db => {
      const snap = await snapshot(
        db,
        {
          leagueId,
          existing: 'workAround',
          teamIds: null,
          required: [],
          requireReplaced: false,
          keep: [],
          reschedules: []
        },
        clock
      )
      engine = snap.engine.bookings
      // What the device gets: each booking's soft time, no league.
      const sent = JSON.stringify(deviceInput(snap.engine).bookings)
      expect(sent).not.includes('leagueId')
      for (const other of ['lea_own', 'lea_co', 'lea_x', 'lea_y'])
        expect(sent).not.includes(other)
      expect(sent.includes('"soft":true')).equals(
        engine.some(booking => booking.soft === true)
      )
    }
  )
  return new Map(engine.map(booking => [booking.key, booking]))
}

describe('the scheduler input around other leagues’ bookings', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('marks another league’s booking soft on a field of a venue the run’s league does not own', async () => {
    const bookings = await build(
      'lea_x',
      ['lea_own'],
      [
        booked('owners', 'lea_own'),
        booked('others', 'lea_y'),
        booked('ours', 'lea_x'),
        booked('none', undefined)
      ],
      'lea_own'
    )
    expect(bookings.get('owners')).deep.include({
      fieldId: venue.id,
      soft: true,
      leagueId: 'lea_own'
    })
    expect(bookings.get('others')).deep.include({ soft: true })
    expect(bookings.get('practice-field:practice')).deep.include({
      fieldId: venue.id,
      soft: true,
      leagueId: 'lea_own'
    })
    // Its own league's booking and one of no league hold the field.
    for (const key of ['ours', 'none']) {
      expect(bookings.get(key)?.fieldId).equals(venue.id)
      expect(bookings.get(key)).not.have.property('soft')
    }
  })

  it('leaves the field holds of leagues that do not own the venue out of an owner’s run and keeps their teams held', async () => {
    const bookings = await build(
      'lea_own',
      ['lea_own', 'lea_co'],
      [
        booked('visitors', 'lea_x', home),
        booked('stranger', 'lea_y'),
        booked('co', 'lea_co')
      ],
      'lea_x'
    )
    // The run's team still plays then; the field is the owner's.
    expect(bookings.get('visitors')).deep.include({
      fieldId: null,
      teamIds: [home]
    })
    expect(bookings.get('visitors')).not.have.property('soft')
    // Holding neither the field nor a team of the run, it goes.
    expect(bookings.has('stranger')).equals(false)
    expect(bookings.has('practice-field:practice')).equals(false)
    // A co-owner's booking holds the field.
    expect(bookings.get('co')?.fieldId).equals(venue.id)
    expect(bookings.get('co')).not.have.property('soft')
  })

  it('sends no soft booking for a run with no other league’s booking on its fields', async () => {
    const bookings = await build(
      'lea_x',
      ['lea_own'],
      [booked('ours', 'lea_x'), booked('none', undefined, away)]
    )
    expect(
      [...bookings.values()].some(booking => booking.soft === true)
    ).equals(false)
  })
})
