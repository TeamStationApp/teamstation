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

describe('the scheduler input’s divisions', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('sends a flagged team as a participant, no exhibition games to place, and a fixed exhibition game as fixed', async () => {
    const flagged = 'tem_otters'
    mock.method(setup, 'scheduleSetup', async () => ({
      divisionIds: [division.id],
      fieldIds: [venue.id],
      divisions: [
        {
          ...division,
          settings: { ...division.settings, exhibitionGames: 2 },
          teams: [...division.participants, flagged].map(id => ({
            id,
            name: id,
            exhibition: id === flagged
          }))
        }
      ]
    }))
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map([[venue.id, { ...venue, venueId: 'ven', switchMs: 0 }]])
    )
    mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
    mock.method(
      ownership,
      'venueRoles',
      async () => new Map([['ven', { owners: ['lea_x'], keepers: new Set() }]])
    )
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    const played = {
      id: 'gam_exhibition',
      home_team_id: home,
      away_team_id: flagged,
      division_id: division.id,
      start_at: new Date(start),
      end_at: new Date(end),
      status: 'scheduled',
      exhibition: true,
      field_id: venue.id,
      field_size: '50/70'
    }
    await withQueryReplies(
      query =>
        query.sql.includes('from "games"')
          ? [played]
          : query.sql.includes('from "teams"')
            ? [{ id: home }]
            : [],
      async db => {
        const snap = await snapshot(
          db,
          {
            leagueId: 'lea_x',
            existing: 'workAround',
            teamIds: null,
            required: [],
            requireReplaced: false,
            keep: [],
            reschedules: []
          },
          clock
        )
        const [sent] = snap.engine.divisions
        expect(sent.participants).deep.equals([
          ...division.participants,
          flagged
        ])
        expect(sent).not.have.property('exhibitionTeams')
        expect(sent.settings).not.have.property('exhibitionGames')
        expect(sent.settings.regularGames).equals(
          division.settings.regularGames
        )
        expect(snap.engine.fixed).deep.equals([
          {
            key: 'gam_exhibition',
            divisionId: division.id,
            homeTeamId: home,
            awayTeamId: flagged,
            exhibition: true,
            fieldId: venue.id,
            size: '50/70',
            start,
            end
          }
        ])
        // The device's copy keeps the flagged team's own id.
        expect(deviceInput(snap.engine).divisions[0].participants).includes(
          flagged
        )
      }
    )
  })

  it('sends each division’s number on every run field it can use, in tenths, and the device those alone', async () => {
    const small = field({ id: 'fld_small', sizes: ['46/60'] })
    const plain = field({ id: 'fld_plain' })
    const settings = {
      ...division.settings,
      exhibitionGames: 0,
      fieldIds: [venue.id, plain.id, small.id],
      // fld_gone has left the run since it was numbered.
      fieldRanks: { [venue.id]: 4.9, fld_small: 7, fld_gone: 9 }
    }
    mock.method(setup, 'scheduleSetup', async () => ({
      divisionIds: [division.id],
      fieldIds: [],
      divisions: [{ ...division, settings, teams: [] }]
    }))
    mock.method(
      facts,
      'fieldFacts',
      async () =>
        new Map(
          [venue, plain, small].map(each => [
            each.id,
            { ...each, venueId: 'ven', switchMs: 0 }
          ])
        )
    )
    mock.method(leagueWindows, 'leagueFieldWindowsOf', async () => new Map())
    mock.method(
      ownership,
      'venueRoles',
      async () => new Map([['ven', { owners: ['lea_x'], keepers: new Set() }]])
    )
    mock.method(calendar, 'occupancy', async () => [])
    mock.method(calendar, 'teamEventHolds', async () => ({
      fieldHolds: [],
      teamHolds: [],
      practiceDays: []
    }))
    await withQueryReplies(
      () => [],
      async db => {
        const { engine } = await snapshot(
          db,
          {
            leagueId: 'lea_x',
            existing: 'workAround',
            teamIds: null,
            reschedules: []
          },
          clock
        )
        const ranks = { [venue.id]: 49, [plain.id]: 10 }
        expect(engine.divisions[0].settings.fieldRanks).deep.equals(ranks)
        const device = deviceInput(engine)
        expect(device.divisions[0].settings.fieldRanks).deep.equals(ranks)
        const { fieldRanks: _none, ...older } = engine.divisions[0].settings
        const [first] = engine.divisions
        for (const [sent, wanted] of [
          [{ ...older, fieldRanks: { ...ranks, fld_gone: 90 } }, ranks],
          // A preview stored before the numbers has none.
          [older, undefined]
        ] as const)
          expect(
            deviceInput({
              ...engine,
              divisions: [{ ...first, settings: sent }]
            }).divisions[0].settings.fieldRanks
          ).deep.equals(wanted)
      }
    )
  })
})
