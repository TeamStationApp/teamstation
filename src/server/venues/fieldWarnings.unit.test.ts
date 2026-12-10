import { mock } from 'node:test'

import { expect } from 'chai'
import { it } from 'mocha'

import { coversGame } from '../../common/fieldAvailability'
import { weeklyWindow } from '../../common/windowPeriods'
import { withQueryReplies } from '../../test/queryReplies'
import { withRolesRead } from '../db/readOnce'
import { fieldFacts, warningsOf } from './fieldWarnings'
import * as calendar from './occupancy'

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
    bookings.mock.restore()
  }
})
