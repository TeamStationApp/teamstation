import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { teamEventBookings } from '../autoScheduler/teamEventBookings'
import { teamEventHolds } from './occupancy'

const start = new Date('2027-03-15T02:30:00Z')
const end = new Date('2027-03-15T04:00:00Z')
const practice = {
  id: 'practice',
  team_id: 'local',
  field_id: 'field',
  event_type: 'practice',
  start_at: start,
  end_at: end,
  timezone: 'America/New_York'
}
const rows = [
  { ...practice, division_id: 'spring', division_timezone: 'America/Chicago' },
  {
    ...practice,
    id: 'meeting',
    event_type: 'other',
    field_id: null,
    end_at: null
  },
  {
    ...practice,
    id: 'coach',
    team_id: 'outside',
    field_id: 'other-field',
    end_at: null
  },
  { ...practice, id: 'visitor', team_id: 'visitor', end_at: null }
]
describe('published and hand-made events hold team and field time', () => {
  it('reads only scheduled events using either requested team or practice field, with the one-hour missing end', async () => {
    await withQueryReplies(
      [
        [
          'from "team_events"',
          rows,
          query => {
            expect(query.sql).includes('"status" =')
            expect(query.sql).includes('"event_type" =')
            expect(query.parameters).includes('scheduled')
            expect(query.parameters).includes('practice')
            expect(query.parameters).deep.includes(
              new Date(start.getTime() - 3_600_000)
            )
          }
        ]
      ],
      async db => {
        const holds = await teamEventHolds(db, {
          from: start,
          teamIds: ['local', 'outside'],
          fieldIds: ['field']
        })
        // A practice's holds name its team, field and division, where it has
        // them.
        expect(holds.fieldHolds).deep.equals([
          {
            key: 'practice',
            fieldId: 'field',
            start: +start,
            end: +end,
            practice: true,
            divisionId: 'spring',
            teamId: 'local'
          },
          {
            key: 'visitor',
            fieldId: 'field',
            start: +start,
            end: +start + 3_600_000,
            practice: true,
            teamId: 'visitor'
          }
        ])
        expect(holds.teamHolds).deep.equals([
          {
            key: 'practice',
            teamId: 'local',
            start: +start,
            end: +end,
            fieldId: 'field',
            divisionId: 'spring'
          },
          {
            key: 'meeting',
            teamId: 'local',
            start: +start,
            end: +start + 3_600_000
          },
          {
            key: 'coach',
            teamId: 'outside',
            start: +start,
            end: +start + 3_600_000,
            fieldId: 'other-field'
          }
        ])
        expect(holds.practiceDays).deep.equals([
          {
            teamId: 'local',
            divisionId: 'spring',
            divisionTimezone: 'America/Chicago',
            start: +start,
            date: '2027-03-14',
            timezone: 'America/New_York'
          },
          {
            teamId: 'outside',
            start: +start,
            date: '2027-03-14',
            timezone: 'America/New_York'
          }
        ])
        // March 14 spans just 23 hours. Only the team's own day blocks games.
        const bookings = teamEventBookings(
          {
            ...holds,
            practiceDays: [...holds.practiceDays, ...holds.practiceDays]
          },
          new Set(['local'])
        )
        expect(bookings.filter(row => row.holdsManager === false)).deep.equals([
          {
            key: 'practice-day:local:2027-03-14:America/New_York',
            fieldId: null,
            size: null,
            teamIds: ['local'],
            holdsManager: false,
            start: Date.parse('2027-03-14T05:00:00Z'),
            end: Date.parse('2027-03-15T04:00:00Z')
          }
        ])
        expect(
          bookings.find(row => row.key === 'team-event:coach')
        ).deep.equals({
          key: 'team-event:coach',
          fieldId: null,
          size: null,
          teamIds: ['outside'],
          start: +start,
          end: +start + 3_600_000
        })
        expect(
          bookings.find(row => row.key === 'practice-field:practice')
        ).deep.equals({
          key: 'practice-field:practice',
          fieldId: 'field',
          size: null,
          teamIds: [],
          start: +start,
          end: +end
        })
      }
    )
  })
  it('passes over the practices it is told to leave out, in every hold', async () => {
    await withQueryReplies([['from "team_events"', rows]], async db => {
      const holds = await teamEventHolds(db, {
        teamIds: ['local', 'outside'],
        fieldIds: ['field'],
        leaveOut: ['practice', 'visitor']
      })
      expect(holds.fieldHolds).deep.equals([])
      expect(holds.teamHolds.map(hold => hold.key)).deep.equals([
        'meeting',
        'coach'
      ])
      expect(holds.practiceDays.map(day => day.teamId)).deep.equals(['outside'])
    })
  })
  it('skips an empty query, supports a single team or field without a cutoff, and ignores cancelled events in SQL', async () => {
    await withQueryReplies([], async db => {
      expect(await teamEventHolds(db, {})).deep.equals({
        fieldHolds: [],
        teamHolds: [],
        practiceDays: []
      })
    })
    for (const q of [{ fieldIds: ['field'] }, { teamIds: ['local'] }]) {
      await withQueryReplies(
        [
          [
            'from "team_events"',
            [practice],
            stmt => {
              expect(stmt.sql).not.includes('"end_at" >=')
              expect(stmt.parameters).includes('scheduled')
            }
          ]
        ],
        async db => {
          const result = await teamEventHolds(db, q)
          expect(result.fieldHolds.length).equals(
            q.fieldIds === undefined ? 0 : 1
          )
          expect(result.teamHolds.length).equals(
            q.teamIds === undefined ? 0 : 1
          )
        }
      )
    }
  })
})
