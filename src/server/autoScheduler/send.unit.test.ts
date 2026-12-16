import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import * as information from '../notifications/requestInformation'
import * as approvals from '../schedule/gameApprovals'
import * as setup from '../scheduler/setup'
import * as sync from '../socket/syncRevision'
import * as notices from '../venues/venueNotices'
import * as previews from './previews'
import { markSchedulesChanged } from './scheduleChanges'
import { sendSchedules } from './send'

const actor = { userId: 'admin', isAdmin: false, scopes: [] }
const now = new Date('2027-03-01T16:00:00Z')
const clock = { now: () => now }
describe('sending schedule changes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('marks seasons with or without game settings and leaves the most recent send in place', async () => {
    await withQueryReplies(
      [
        [
          'insert into "season_schedule_sends"',
          [],
          q => {
            expect(q.parameters).to.have.deep.members([
              now,
              'playoffs',
              now,
              'regular',
              now
            ])
            expect(
              q.parameters.filter(value => typeof value === 'string')
            ).deep.equals(['playoffs', 'regular'])
            expect(q.sql).includes(
              'on conflict ("season_id") do update set "changed_at"'
            )
            expect(q.sql).not.includes('sent_at')
          }
        ]
      ],
      async db => {
        await markSchedulesChanged(db, [], now)
        await markSchedulesChanged(db, ['regular', 'playoffs', 'regular'], now)
      }
    )
  })
  it('releases each held request once, with a fresh expiry, and repeats the current team summaries on every send', async () => {
    mock.method(previews, 'lockScheduleForWrite', async () => undefined)
    mock.method(setup, 'seasonRows', async () => [
      { id: 'regular', league_id: 'league' },
      { id: 'playoffs', league_id: 'league' }
    ])
    mock.method(approvals, 'senderName', async () => 'Spring')
    const note = mock.method(sync, 'noteScopeChange', () => undefined)
    const frozen = mock.method(information, 'frozenNamesOf', async () => ({}))
    mock.method(
      rights,
      'schedulingRecipients',
      async (_db: unknown, refs: Array<{ id: string }>) =>
        refs[0].id === 'no-staff' ? [] : ['staff-' + refs[0].id]
    )
    const messages: notices.Notice[][] = []
    mock.method(
      notices,
      'recordNotices',
      async (_db: unknown, sent: notices.Notice[]) => {
        messages.push(sent)
      }
    )
    let awaiting = true
    let stamped = 0
    await withQueryReplies(
      q => {
        if (q.sql.startsWith('update "group_requests"')) {
          expect(q.sql).includes('"held" =')
          expect(q.parameters).includes.members([
            'pending',
            'game',
            'season',
            'regular',
            'playoffs'
          ])
          expect(q.sql).includes('"sender_scope_id" in')
          expect(q.parameters).deep.includes(new Date(+now + 7 * 86400000))
          const rows = awaiting
            ? [
                {
                  id: 'request',
                  sender_id: 'original',
                  sender_scope_type: 'season',
                  sender_scope_id: 'regular',
                  terms: {
                    game: {
                      seasonId: 'regular',
                      homeTeamId: 'a',
                      awayTeamId: 'b'
                    }
                  }
                }
              ]
            : []
          awaiting = false
          return rows
        }
        if (q.sql.startsWith('insert into "notification_events"')) {
          expect(q.parameters).includes.members([
            'groupRequest',
            'request',
            'original'
          ])
          return []
        }
        if (q.sql.includes('calendar as')) {
          expect(q.sql).includes('from pending_schedule_summary_teams')
          expect(q.sql).includes("status <> 'cancelled'")
          expect(q.sql).includes("e.event_type = 'practice'")
          expect(q.sql).includes('from group_requests')
          // Shared practice slots come from the same query: the season's
          // practices joined to each other on field and start.
          expect(q.sql).includes('shared as')
          expect(q.sql).includes(
            'o.field_id = e.field_id and o.start_at = e.start_at'
          )
          expect(q.sql).includes('o.season_id = e.season_id')
          return [
            {
              team_id: 'a',
              team_name: 'Owls',
              season_id: 'regular',
              season_name: 'Spring',
              games: 3,
              awaiting: 1,
              practices: 2,
              first_day: '2027-03-07',
              last_day: '2027-05-14',
              shared_with: ['Hawks', 'Terns']
            },
            {
              team_id: 'a',
              team_name: 'Owls',
              season_id: 'playoffs',
              season_name: 'Playoffs',
              games: 1,
              awaiting: 0,
              practices: 1,
              first_day: '2027-05-15',
              last_day: '2027-05-15',
              shared_with: null
            },
            {
              team_id: 'b',
              team_name: 'Bears',
              season_id: 'regular',
              season_name: 'Spring',
              games: 0,
              awaiting: 0,
              practices: 0,
              first_day: null,
              last_day: null
            },
            {
              team_id: 'no-staff',
              team_name: 'New team',
              season_id: 'regular',
              season_name: 'Spring',
              games: 0,
              awaiting: 0,
              practices: 0,
              first_day: null,
              last_day: null
            }
          ]
        }
        if (q.sql.startsWith('delete from "pending_schedule_summary_teams"')) {
          expect(q.parameters).deep.equals(['playoffs', 'regular'])
          return []
        }
        if (q.sql.startsWith('insert into "season_schedule_sends"')) {
          expect(q.sql).includes('do update set "sent_at"')
          expect(q.sql).not.includes('changed_at')
          stamped++
          return []
        }
        throw new Error(q.sql)
      },
      async db => {
        expect(
          await sendSchedules(
            db,
            actor,
            'league',
            ['regular', 'playoffs'],
            clock
          )
        ).deep.equals({ teams: 2, released: 1 })
        expect(
          await sendSchedules(
            db,
            actor,
            'league',
            ['regular', 'playoffs'],
            clock
          )
        ).deep.equals({ teams: 2, released: 0 })
      }
    )
    expect(note.mock.calls.map(c => c.arguments[1])).deep.equals([
      { teamId: 'a' },
      { teamId: 'b' },
      { seasonId: 'regular' }
    ])
    expect(frozen.mock.callCount()).equals(1)
    expect(stamped).equals(2)
    expect(messages).length(2)
    expect(messages[0]).length(2)
    expect(messages[0]).deep.equals(messages[1])
    expect(messages[0][0]).deep.includes({
      type: 'schedulePublished',
      recipients: ['staff-a'],
      metadata: { teamId: 'a' }
    })
    expect(messages[0][0].description).equals(
      'Spring: 3 games (1 awaiting approval), 2 practices (shared with Hawks, Terns), Mar 7 – May 14\nPlayoffs: 1 game, 1 practice, May 15'
    )
    expect(messages[0][1]).deep.includes({
      description: 'Spring: 0 games, 0 practices',
      metadata: { teamId: 'b', seasonId: 'regular' }
    })
  })
  it('checks that every season belongs to the administered league before releasing anything', async () => {
    mock.method(previews, 'lockScheduleForWrite', async () => undefined)
    mock.method(setup, 'seasonRows', async () => [
      { id: 'wrong', league_id: 'neighbour' }
    ])
    await withQueryReplies([], async db => {
      for (const seasons of [[], ['wrong'], ['missing', 'wrong']])
        await assert.rejects(
          sendSchedules(db, actor, 'league', seasons, clock),
          { code: 'badRequest' }
        )
    })
  })
})
