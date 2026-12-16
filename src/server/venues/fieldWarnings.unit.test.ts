import { mock } from 'node:test'

import { expect } from 'chai'
import { it } from 'mocha'

import { coversGame } from '../../common/fieldAvailability'
import { weeklyWindow } from '../../common/windowPeriods'
import { withQueryReplies } from '../../test/queryReplies'
import { withRolesRead } from '../db/readOnce'
import * as rights from '../groups/rights'
import { fieldFacts, refreshFieldWarnings, warningsOf } from './fieldWarnings'
import * as calendar from './occupancy'
import * as notices from './venueNotices'

it('reads venue and field spans for exact warning checks at their boundaries', async () => {
  const date = '2027-04-10'
  const venue = { date, start: '09:00', end: '10:30' }
  const field = { date, start: '10:30', end: '11:00' }
  const hours = [{ weekday: 6, start: '08:00', end: '17:00' }]
  await withQueryReplies(
    [
      [
        'from "venue_fields"',
        [
          {
            field_id: 'fld_one',
            field_name: 'Field 1',
            name: 'Demo Park',
            sizes: ['50/70'],
            timezone: 'UTC',
            size_switch_minutes: 30,
            default_windows: weeklyWindow(hours),
            default_hours: hours,
            default_blackouts: [],
            default_timed_blackouts: [venue],
            timed_blackouts: [field]
          }
        ]
      ]
    ],
    async db => {
      const facts = (await fieldFacts(db, ['fld_one'])).get('fld_one')!
      expect(facts.availability.timedBlackouts).deep.equals([venue, field])
      expect(
        coversGame(facts.availability, date + 'T08:00:00Z', date + 'T09:00:00Z')
      ).equals(true)
      expect(
        coversGame(facts.availability, date + 'T09:00:00Z', date + 'T10:00:00Z')
      ).equals(false)
      expect(
        coversGame(facts.availability, date + 'T11:00:00Z', date + 'T12:00:00Z')
      ).equals(true)
    }
  )
})

it('applies only the game’s league to field warnings while shared field facts stay open', async () => {
  const hours = [{ weekday: 2, start: '16:00', end: '18:00' }]
  const first = {
    id: 'game-a',
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled' as const,
    start_at: new Date('2027-03-02T16:30:00Z'),
    end_at: new Date('2027-03-02T17:30:00Z'),
    home_team_id: 'home',
    away_team_id: 'away',
    timezone: 'UTC'
  }
  const second = { ...first, id: 'game-b' }
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const events = mock.method(calendar, 'teamEventHolds', async () => ({
    fieldHolds: [],
    teamHolds: [],
    practiceDays: []
  }))
  const bookings = mock.method(calendar, 'occupancy', async () => [])
  try {
    await withQueryReplies(
      [
        [
          'from "venue_fields"',
          [
            {
              field_id: 'field',
              field_name: 'Diamond',
              name: 'Park',
              sizes: ['50/70'],
              timezone: 'UTC',
              size_switch_minutes: 0,
              default_windows: weeklyWindow(hours),
              default_hours: hours,
              default_blackouts: []
            }
          ]
        ],
        [
          'inner join "league_field_windows" as "hours"',
          [
            {
              game_id: 'game-a',
              field_id: 'field',
              windows: null,
              blackouts: ['2027-03-02'],
              timed_blackouts: []
            }
          ],
          query => {
            expect(query.sql).includes('"seasons"."id" = "games"."season_id"')
            expect(query.sql).includes(
              '"hours"."league_id" = "seasons"."league_id"'
            )
            expect(query.sql).includes(
              '"hours"."field_id" = "games"."field_id"'
            )
            expect(query.parameters).deep.equals(['game-a', 'game-b'])
          }
        ]
      ],
      async db => {
        await withRolesRead(db, async () => {
          expect((await warningsOf(db, [], clock)).size).equals(0)
          const before = (await fieldFacts(db, ['field'])).get('field')!
          const warnings = await warningsOf(db, [first, second], clock)
          expect(warnings.get(first.id)?.map(item => item.kind)).deep.equals([
            'outsideAvailability'
          ])
          expect(warnings.get(second.id)).deep.equals([])
          const after = (await fieldFacts(db, ['field'])).get('field')!
          expect(after).equals(before)
          expect(after.availability.blackouts).deep.equals([])
        })
      }
    )
    await withQueryReplies(
      query =>
        query.sql.includes('from "venue_fields"')
          ? [
              {
                field_id: 'field',
                field_name: 'Practice area',
                name: 'Park',
                sizes: [],
                timezone: 'UTC',
                size_switch_minutes: 0,
                default_windows: weeklyWindow(hours),
                default_hours: hours,
                default_blackouts: []
              }
            ]
          : [],
      async db => {
        expect(
          (await warningsOf(db, [first], clock)).get(first.id)
        ).deep.equals([])
      }
    )
  } finally {
    events.mock.restore()
    bookings.mock.restore()
  }
})

it('announces a new practice overlap once to staff of both teams and forgets it when the practice is cleared', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:00:00Z')
  const clock = { now: () => new Date('2027-01-01') }
  const game = {
    id: 'game',
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled',
    start_at: start,
    end_at: end,
    home_team_id: 'home',
    away_team_id: 'away',
    timezone: 'UTC'
  }
  const holds = (
    key: string,
    from: number,
    until: number
  ): calendar.EventHolds['fieldHolds'][number] => ({
    key,
    fieldId: 'field',
    start: from,
    end: until,
    practice: true
  })
  const boundary = [
    holds('before', +start - 3600000, +start),
    holds('after', +end, +end + 3600000)
  ]
  let live = [...boundary, holds('practice', +start + 1800000, +end)]
  const known = {
    game_id: 'game',
    kind: 'practiceConflict',
    other_ref: 'practice'
  }
  let stored = false
  let staleRead = false
  const writes: string[] = []
  const cal = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: live
  }))
  const occupancy = mock.method(calendar, 'occupancy', async () => [])
  const staff = mock.method(rights, 'schedulingRecipients', async () => [
    'home-admin',
    'away-admin'
  ])
  const notice = mock.method(notices, 'recordNotice', async () => undefined)
  try {
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('insert into "game_field_warnings"')) {
          expect(query.parameters).deep.equals([
            'game',
            'practiceConflict',
            'practice'
          ])
          if (stored) return []
          stored = true
          writes.push('insert')
          return [{ game_id: 'game' }]
        }
        if (query.sql.startsWith('delete from "game_field_warnings"')) {
          expect(query.parameters).deep.equals([
            'game',
            'practiceConflict',
            'practice'
          ])
          stored = false
          writes.push('delete')
          return []
        }
        if (query.sql.startsWith('select * from "game_field_warnings"'))
          return stored && !staleRead ? [known] : []
        if (query.sql.includes('from "venue_fields"'))
          return [
            {
              field_id: 'field',
              field_name: 'Diamond',
              name: 'Park',
              sizes: ['50/70'],
              timezone: 'UTC',
              size_switch_minutes: 0,
              default_windows: weeklyWindow([
                { weekday: 6, start: '08:00', end: '19:00' }
              ]),
              default_hours: [],
              default_blackouts: []
            }
          ]
        if (query.sql.includes('inner join "league_field_windows"')) return []
        if (query.sql.includes('from "games"')) return [game]
        return []
      },
      async db => {
        await refreshFieldWarnings(db, ['field'], clock, [], 'ignore')
        expect(writes).deep.equals([])
        expect(notice.mock.callCount()).equals(0)
        await refreshFieldWarnings(db, ['field'], clock)
        await refreshFieldWarnings(db, ['field'], clock)
        expect(writes).deep.equals(['insert'])
        expect(staff.mock.calls[0]?.arguments[1]).deep.equals([
          { kind: 'team', id: 'home' },
          { kind: 'team', id: 'away' }
        ])
        expect(notice.mock.callCount()).equals(1)
        const first = notice.mock.calls[0]?.arguments[1]
        expect(first).deep.includes({
          type: 'fieldWarning',
          recipients: ['home-admin', 'away-admin'],
          metadata: { gameId: 'game', kind: 'practiceConflict' }
        })
        expect(first?.description).includes(
          'A practice is booked on Diamond from 4:30 PM to 5:00 PM'
        )
        staleRead = true
        await refreshFieldWarnings(db, ['field'], clock)
        expect(notice.mock.callCount()).equals(1)
        staleRead = false
        live = boundary
        await refreshFieldWarnings(db, ['field'], clock, [], 'ignore')
        expect(writes).deep.equals(['insert', 'delete'])
        live = [holds('practice', +start + 1800000, +end)]
        await refreshFieldWarnings(db, ['field'], clock, [], 'record')
        await refreshFieldWarnings(db, ['field'], clock)
        expect(writes).deep.equals(['insert', 'delete', 'insert'])
        expect(notice.mock.callCount()).equals(1)
      }
    )
  } finally {
    notice.mock.restore()
    staff.mock.restore()
    cal.mock.restore()
    occupancy.mock.restore()
  }
})

it('names a warning’s field with its venue, or by the venue alone for its venue’s only Main field', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:00:00Z')
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const game = {
    id: 'game',
    field_id: 'field',
    field_size: '60/90',
    status: 'scheduled' as const,
    start_at: start,
    end_at: end,
    home_team_id: 'home',
    away_team_id: 'away',
    timezone: 'UTC'
  }
  const events = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: [
      {
        key: 'practice',
        fieldId: 'field',
        start: +start,
        end: +end,
        practice: true
      }
    ]
  }))
  const other: calendar.Booking = {
    key: 'other',
    pending: false,
    fieldId: 'field',
    size: '60/90',
    homeTeamId: 'visitors',
    awayTeamId: 'guests',
    seasonId: null,
    start: +start,
    end: +end
  }
  const bookings = mock.method(calendar, 'occupancy', async () => [other])
  try {
    for (const byVenue of [true, false]) {
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "venue_fields"')) {
            // The venue alone names an only, live field still named Main field.
            expect(query.sql).includes(
              `"venue_fields"."deleted_at" is null and "venue_fields"."name" = 'Main field' and not exists`
            )
            return [
              {
                field_id: 'field',
                field_name: byVenue ? 'Main field' : 'Diamond',
                name: 'Park',
                sizes: ['50/70'],
                timezone: 'UTC',
                size_switch_minutes: 0,
                default_windows: weeklyWindow([
                  { weekday: 6, start: '08:00', end: '12:00' }
                ]),
                default_hours: [],
                default_blackouts: [],
                ...(byVenue ? { by_venue: true } : {})
              }
            ]
          }
          return []
        },
        async db => {
          const facts = (await fieldFacts(db, ['field'])).get('field')!
          expect(facts.byVenue).equals(byVenue)
          const where = byVenue ? 'Park' : 'Diamond at Park'
          expect(
            (await warningsOf(db, [game], clock))
              .get('game')!
              .map(warning => warning.message)
          ).deep.equals([
            `${where} can no longer be set up as 60/90. Choose another field or size for this game.`,
            `${where} is not open for all of this game.`,
            `A practice is booked on ${byVenue ? 'Park' : 'Diamond'} from 4:00 PM to 5:00 PM`,
            `Another game is booked on ${where} at the same time.`
          ])
        }
      )
    }
  } finally {
    events.mock.restore()
    bookings.mock.restore()
  }
})

it('warns a game over a practice slot two teams share once for each practice, as for any two practices', async () => {
  const start = new Date('2027-04-10T16:00:00Z')
  const end = new Date('2027-04-10T17:30:00Z')
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  const game = {
    id: 'game',
    field_id: 'field',
    field_size: '50/70',
    status: 'scheduled' as const,
    start_at: start,
    end_at: end,
    home_team_id: 'home',
    away_team_id: 'away',
    timezone: 'UTC'
  }
  const shared = (
    key: string,
    teamId: string
  ): calendar.EventHolds['fieldHolds'][number] => ({
    key,
    fieldId: 'field',
    start: +start,
    end: +end,
    practice: true,
    seasonId: 'spring',
    teamId
  })
  const events = mock.method(calendar, 'teamEventHolds', async () => ({
    teamHolds: [],
    practiceDays: [],
    fieldHolds: [shared('hawks', 'one'), shared('owls', 'two')]
  }))
  const bookings = mock.method(calendar, 'occupancy', async () => [])
  try {
    await withQueryReplies(
      query =>
        query.sql.includes('from "venue_fields"')
          ? [
              {
                field_id: 'field',
                field_name: 'Diamond',
                name: 'Park',
                sizes: ['50/70'],
                timezone: 'UTC',
                size_switch_minutes: 0,
                default_windows: weeklyWindow([
                  { weekday: 6, start: '08:00', end: '19:00' }
                ]),
                default_hours: [],
                default_blackouts: []
              }
            ]
          : [],
      async db => {
        const warnings = (await warningsOf(db, [game], clock)).get('game')!
        expect(
          warnings.map(warning => [warning.kind, warning.otherRef])
        ).deep.equals([
          ['practiceConflict', 'hawks'],
          ['practiceConflict', 'owls']
        ])
      }
    )
  } finally {
    events.mock.restore()
    bookings.mock.restore()
  }
})
